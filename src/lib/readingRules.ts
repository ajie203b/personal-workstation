import { chapterHtmlToText, withCatalogStatus, type FanqieBookInfo, type FanqieChapterMeta } from './fanqie'
import { FqwebError, type FanqieSearchItem } from './fanqieFqweb'
import { compactNovelSearchText, normalizeNovelSearchQuery, rankNovelSearchItems } from './novelSearch'
import {
  applyRuleRegex, inspectCatalogQuality, inspectChapterContent, isLockedOrPaidChapter, isNonStoryNoticeChapter, isSafeRuleRegex, splitRuleRegex,
} from './readingContentGuard'
import { readSourcePageWithMeta } from './readingSourceHttp'
import { classifyReadingSourceError, withReadingSourceRetry, type ReadingProbeResult, type ReadingSourceStage } from './readingSourceQuality'
import { readingSearchRequest, readingUrl, type ReadingBookSource, type ReadingSource } from './readingSources'

export type { ReadingProbeResult } from './readingSourceQuality'

const MAX_TOC_PAGES = 120
const MAX_CHAPTER_PAGES = 12

function parsePage(html: string): Document {
  // 在进入 DOM 解析前先用正则剥离大段 script/style/svg/注释，显著降低整本 1000 章下载时的主线程解析开销
  const stripped = html
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, '')
    .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, '')
    .replace(/<svg\b[^>]*>[\s\S]*?<\/svg>/gi, '')
    .replace(/<!--[\s\S]*?-->/g, '')
  const doc = document.implementation.createHTMLDocument('')
  const template = doc.createElement('template')
  template.innerHTML = stripped
  template.content.querySelectorAll('script, style, iframe, frame, object, embed, link, base, img, picture, audio, video, source, svg, meta[http-equiv]')
    .forEach(node => node.remove())
  doc.body.append(template.content)
  return doc
}

type Scope = Document | Element
type RuleScope = Scope | { json: unknown }

function parseRulePage(body: string): RuleScope {
  if (/^\s*[[{]/.test(body)) {
    try { return { json: JSON.parse(body) } } catch { /* 尝试作为 HTML 解析 */ }
  }
  return parsePage(body)
}

function collectRecursive(value: unknown, key: string, out: unknown[], limit: number): void {
  if (out.length >= limit || !value || typeof value !== 'object') return
  if (Array.isArray(value)) {
    for (const item of value) {
      collectRecursive(item, key, out, limit)
      if (out.length >= limit) return
    }
    return
  }
  const obj = value as Record<string, unknown>
  if (Object.hasOwn(obj, key)) out.push(obj[key])
  for (const child of Object.values(obj)) {
    if (child && typeof child === 'object') {
      collectRecursive(child, key, out, limit)
      if (out.length >= limit) return
    }
  }
}

function matchJsonFilter(item: unknown, expr: string): boolean {
  if (!item || typeof item !== 'object' || Array.isArray(item)) return false
  const rec = item as Record<string, unknown>
  const cmp = /^@\.([\w\p{L}-]+)\s*(==|!=)\s*(?:'([^']*)'|"([^"]*)"|(\d+(?:\.\d+)?|true|false))$/u.exec(expr.trim())
  if (!cmp) return true
  const actual = rec[cmp[1]]
  const expected = cmp[3] ?? cmp[4] ?? (cmp[5] === 'true' ? true : cmp[5] === 'false' ? false : Number(cmp[5]))
  const eq = String(actual) === String(expected)
  return cmp[2] === '==' ? eq : !eq
}

function jsonValues(value: unknown, expression: string): unknown[] {
  let path = expression.replace(/^@json:/i, '').trim()
  if (!path) return []
  if (!path.startsWith('$')) {
    // 兼容 Legado JSON 规则省略 `$.` 前缀（如 `bookName` 或 `data.list`）
    if (/^[\w\p{L}-]+(?:\.[\w\p{L}-]+|\[\d+|\[\*\])*$/u.test(path)) path = '$.' + path
    else return []
  }
  const segment = /(\.\.)([\w\p{L}-]+)|\.([\w\p{L}-]+)|\[(\d+|\*)\]|\["([^"]+)"\]|\['([^']+)'\]|\[\?\(([^)]+)\)\]/uy
  let values = [value]
  let offset = 1
  while (offset < path.length) {
    segment.lastIndex = offset
    const match = segment.exec(path)
    if (!match) return []
    offset = segment.lastIndex
    if (match[1] === '..' && match[2]) {
      const found: unknown[] = []
      for (const row of values) collectRecursive(row, match[2], found, 10_000)
      values = found
    } else if (match[7]) {
      const filterExpr = match[7]
      values = values.flatMap(row => Array.isArray(row) ? row.filter(item => matchJsonFilter(item, filterExpr)) : [])
        .slice(0, 10_000)
    } else {
      const key = match[3] ?? match[4] ?? match[5] ?? match[6]
      values = values.flatMap(row => {
        if (!row || typeof row !== 'object') return []
        if (match[4] === '*') return Array.isArray(row) ? row.slice(0, 10_000) : Object.values(row as Record<string, unknown>).slice(0, 10_000)
        return Object.hasOwn(row, key) ? [(row as Record<string, unknown>)[key]] : []
      }).slice(0, 10_000)
    }
    if (!values.length) break
  }
  return values
}

function xpath(scope: Scope, expression: string): Node[] {
  const doc = scope.nodeType === 9 ? scope as Document : scope.ownerDocument!
  const result = doc.evaluate(expression, scope, null, XPathResult.ORDERED_NODE_SNAPSHOT_TYPE, null)
  return Array.from({ length: Math.min(result.snapshotLength, 10_000) }, (_, index) => result.snapshotItem(index)!)
}

type IndexModifier =
  | { kind: 'single'; index: number }
  | { kind: 'exclude'; indices: number[] }
  | { kind: 'slice'; start?: number; end?: number; step?: number; exclude?: boolean }
  | { kind: 'list'; indices: number[]; exclude?: boolean }

function parseIndexModifier(selector: string): { raw: string; modifier?: IndexModifier } {
  const trimmed = selector.trim()
  // 1) `!0`, `.!0`, `!0:1:2:...:11`, `.!-1`, `!0,1,2`
  const bang = /\.?!(-?\d+(?:[:,-]-?\d+)*)$/.exec(trimmed)
  if (bang) {
    const raw = trimmed.slice(0, bang.index).trim()
    const body = bang[1]
    const tokens = body.split(/[:,]/).map(Number).filter(Number.isInteger)
    if (tokens.length) return { raw, modifier: { kind: 'exclude', indices: tokens } }
  }
  // 2) `[!0,1]`, `[0:19]`, `[1:-1]`, `[0,2,4]`, `[-1]`
  const bracket = /\[(!?[\d:,\s-]+)\]$/.exec(trimmed)
  if (bracket && !/^\[\s*[\w-]+\s*=/.test(bracket[0])) {
    const raw = trimmed.slice(0, bracket.index).trim()
    let inner = bracket[1].trim()
    const exclude = inner.startsWith('!')
    if (exclude) inner = inner.slice(1).trim()
    if (inner.includes(':')) {
      const parts = inner.split(':').map(p => p.trim())
      if (parts.length <= 3 && parts.every(p => p === '' || /^-?\d+$/.test(p))) {
        const start = parts[0] === '' ? undefined : Number(parts[0])
        const end = parts[1] === '' ? undefined : Number(parts[1])
        const step = parts[2] === undefined || parts[2] === '' ? 1 : Number(parts[2])
        if (step !== 0) return { raw, modifier: { kind: 'slice', start, end, step, exclude } }
      }
    } else if (inner.includes(',')) {
      const indices = inner.split(',').map(p => Number(p.trim())).filter(Number.isInteger)
      if (indices.length) return { raw, modifier: { kind: 'list', indices, exclude } }
    } else if (/^-?\d+$/.test(inner)) {
      const idx = Number(inner)
      return { raw, modifier: exclude ? { kind: 'exclude', indices: [idx] } : { kind: 'single', index: idx } }
    }
  }
  // 3) `.0`, `.-1`
  const dot = /\.(-?\d+)$/.exec(trimmed)
  if (dot) {
    return { raw: trimmed.slice(0, dot.index).trim(), modifier: { kind: 'single', index: Number(dot[1]) } }
  }
  return { raw: trimmed }
}

function applyIndexModifier<T>(items: T[], modifier?: IndexModifier): T[] {
  if (!modifier || !items.length) return items
  const len = items.length
  const resolve = (idx: number) => idx < 0 ? len + idx : idx
  if (modifier.kind === 'single') {
    const item = items.at(modifier.index)
    return item !== undefined ? [item] : []
  }
  if (modifier.kind === 'exclude') {
    const skip = new Set(modifier.indices.map(resolve))
    return items.filter((_, i) => !skip.has(i))
  }
  if (modifier.kind === 'list') {
    if (modifier.exclude) {
      const skip = new Set(modifier.indices.map(resolve))
      return items.filter((_, i) => !skip.has(i))
    }
    const out: T[] = []
    for (const rawIdx of modifier.indices) {
      const i = resolve(rawIdx)
      if (i >= 0 && i < len) out.push(items[i])
    }
    return out
  }
  // slice: Legado `[start:end]` is inclusive of end
  const step = modifier.step ?? 1
  const rawStart = modifier.start === undefined ? (step > 0 ? 0 : len - 1) : resolve(modifier.start)
  const rawEnd = modifier.end === undefined ? (step > 0 ? len - 1 : 0) : resolve(modifier.end)
  const start = Math.max(0, Math.min(len - 1, rawStart))
  const end = Math.max(0, Math.min(len - 1, rawEnd))
  const picked = new Set<number>()
  const ordered: T[] = []
  if (step > 0) {
    for (let i = start; i <= end; i += step) { picked.add(i); ordered.push(items[i]) }
  } else {
    for (let i = start; i >= end; i += step) { picked.add(i); ordered.push(items[i]) }
  }
  return modifier.exclude ? items.filter((_, i) => !picked.has(i)) : ordered
}

function normalizeLegadoCssStep(raw: string): string {
  if (raw === 'children') return ':scope > *'
  if (raw.startsWith('class.')) {
    // 关键兼容：Legado `class.list clearfix` 表示同时具备 list 和 clearfix 两个类，即 `.list.clearfix`
    const classes = raw.slice(6).trim().split(/\s+/).filter(Boolean)
    return classes.map(cls => '.' + cls).join('')
  }
  if (raw.startsWith('id.')) return '#' + raw.slice(3).trim()
  if (raw.startsWith('tag.')) return raw.slice(4).trim()
  // 处理属性选择器里未加引号的含空格值，如 `[class=nav clearfix]` -> `[class="nav clearfix"]`
  return raw.replace(/\[([a-zA-Z0-9_-]+)=([^"'\]]+\s+[^"'\]]+)\]/g, '[$1="$2"]')
}

function queryWithJsoupPseudo(scope: Scope, css: string): Element[] {
  const pseudoMatch = /:(containsOwn|contains|matches|lt|gt|eq)\(([^)]*)\)/i.exec(css)
  if (!pseudoMatch) {
    return Array.from(scope.querySelectorAll(css))
  }
  const baseCss = (css.slice(0, pseudoMatch.index) + css.slice(pseudoMatch.index + pseudoMatch[0].length)).trim() || '*'
  const candidates = queryWithJsoupPseudo(scope, baseCss)
  const fn = pseudoMatch[1].toLowerCase()
  const arg = pseudoMatch[2].trim().replace(/^['"]|['"]$/g, '')
  if (fn === 'contains') return candidates.filter(el => (el.textContent ?? '').includes(arg))
  if (fn === 'containsown') {
    return candidates.filter(el => Array.from(el.childNodes)
      .filter(n => n.nodeType === 3)
      .map(n => n.textContent ?? '')
      .join('').includes(arg))
  }
  if (fn === 'matches') {
    if (!isSafeRuleRegex(arg)) return []
    const re = new RegExp(arg)
    return candidates.filter(el => re.test(el.textContent ?? ''))
  }
  const num = Number(arg)
  if (!Number.isInteger(num)) return candidates
  if (fn === 'lt') return candidates.filter((_, i) => i < num)
  if (fn === 'gt') return candidates.filter((_, i) => i > num)
  if (fn === 'eq') return candidates[num] ? [candidates[num]] : []
  return candidates
}

function select(scope: Scope, selector: string): Element[] {
  const { raw, modifier } = parseIndexModifier(selector)
  if (!raw) return []
  if (raw.startsWith('text.')) {
    const needle = raw.slice(5).trim()
    if (!needle) return []
    // 兼容链式规则如 `class.prenext@tag.a@text.下一页@href`：若当前元素本身已是交互节点或叶子节点，先检查自身。
    if (scope.nodeType === 1) {
      const self = scope as Element
      const selfText = self.textContent?.trim() ?? ''
      const isInteractiveOrLeaf = self.children.length === 0
        || self.tagName === 'A' || self.tagName === 'BUTTON' || self.tagName === 'OPTION'
      if (isInteractiveOrLeaf) {
        if (selfText === needle || selfText.includes(needle)) return applyIndexModifier([self], modifier)
        return []
      }
    }
    // Legado `text.下一页` 支持匹配链接、按钮或含该文案的任意元素；精确匹配优先，其次子串包含。
    const preferred = Array.from(scope.querySelectorAll('a, button, span, li, option, div'))
    const exact = preferred.filter(node => node.textContent?.trim() === needle)
    const matched = exact.length
      ? exact
      : preferred.filter(node => (node.textContent?.trim() ?? '').includes(needle) && node.children.length <= 2)
    return applyIndexModifier(matched, modifier)
  }
  const css = normalizeLegadoCssStep(raw)
  const nodes = queryWithJsoupPseudo(scope, css)
  return applyIndexModifier(nodes, modifier)
}

const ruleParts = /@(?=(?:[^"'[\]]|"[^"]*"|'[^']*'|\[[^\]]*\])*$)/
const isXPath = (rule: string) => /^@xpath:|^\s*(?:\.?\/\/|\/\w)/i.test(rule)

function elements(scope: Scope, rule: string): Element[] {
  if (isXPath(rule)) {
    return xpath(scope, rule.replace(/^@xpath:/i, '')).filter((node): node is Element => node.nodeType === 1)
  }
  const css = rule.replace(/^@css:/i, '')
  let scopes: Scope[] = [scope]
  for (const part of css.split(ruleParts).map(value => value.trim()).filter(Boolean)) {
    scopes = scopes.flatMap(node => select(node, part))
  }
  return scopes.filter((node): node is Element => node.nodeType === 1)
}

function tryList(scope: RuleScope, rule?: string): RuleScope[] {
  const parsed = splitRuleRegex(rule ?? '')
  for (const rawOption of parsed.baseRule.split('||').map(s => s.trim()).filter(Boolean)) {
    try {
      const reverse = rawOption.startsWith('-')
      const selector = (reverse || rawOption.startsWith('+')) ? rawOption.slice(1).trim() : rawOption
      const result = 'json' in scope
        ? jsonValues(scope.json, selector).flat().slice(0, 10_000).map(json => ({ json }))
        : elements(scope, selector)
      if (result.length) return reverse ? result.reverse() : result
    } catch { /* 继续尝试下一个声明式选择器 */ }
  }
  return []
}

function interpolateTemplate(scope: RuleScope, expression: string, pageUrl?: string): string | undefined {
  if (!expression.includes('{{')) return undefined
  let replaced = false
  const result = expression.replace(/\{\{\s*([^}]+?)\s*\}\}/g, (_, token: string) => {
    const key = token.trim()
    if (key === 'baseUrl' && pageUrl) { replaced = true; return pageUrl }
    if (key === 'page') { replaced = true; return '1' }
    if ('json' in scope && key.startsWith('$')) {
      const val = jsonValues(scope.json, key).flat()[0]
      if (typeof val === 'string' || typeof val === 'number' || typeof val === 'boolean') {
        replaced = true
        return String(val)
      }
    }
    return ''
  })
  return replaced && result.trim() ? result.trim() : undefined
}

function readNodes(scope: RuleScope, expression: string, pageUrl?: string): string[] {
  const templated = interpolateTemplate(scope, expression, pageUrl)
  if (templated !== undefined) return [templated]
  if ('json' in scope) {
    return jsonValues(scope.json, expression).flat().flatMap(value => {
      if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') return [String(value)]
      return []
    })
  }
  if (isXPath(expression)) return xpath(scope, expression.replace(/^@xpath:/i, '')).map(node => node.textContent ?? '')
  const parts = expression.replace(/^@css:/i, '').split(ruleParts).map(piece => piece.trim()).filter(Boolean)
  const attr = parts.at(-1) ?? ''
  const hasAttribute = /^(?:text|ownText|textNodes|html|outerHtml|all|href|content|value|title|name|src|alt|data-[a-z0-9_-]+)$/i.test(attr)
  const selector = (hasAttribute ? parts.slice(0, -1) : parts).join('@')
  const nodes = selector ? elements(scope, selector) : [scope]
  const attrLower = hasAttribute ? attr.toLowerCase() : 'text'
  return nodes.map(node => {
    switch (attrLower) {
      case 'text': return node.textContent ?? ''
      case 'html':
      case 'all': return node.nodeType === 1 ? chapterHtmlToText((node as Element).innerHTML) : ''
      case 'outerhtml': return node.nodeType === 1 ? chapterHtmlToText((node as Element).outerHTML) : ''
      case 'owntext':
      case 'textnodes': return Array.from(node.childNodes).filter(child => child.nodeType === 3)
        .map(child => child.textContent?.trim() ?? '').filter(Boolean).join('\n')
      default: return node.nodeType === 1 ? (node as Element).getAttribute(attr) ?? '' : ''
    }
  })
}

function evaluateChoice(scope: RuleScope, choice: string, pageUrl?: string): string[] {
  if (choice.includes('%%')) {
    const groups = choice.split('%%').map(part => part.trim()).filter(Boolean).map(part => readNodes(scope, part, pageUrl))
    const maxLen = Math.max(0, ...groups.map(g => g.length))
    const zipped: string[] = []
    for (let i = 0; i < maxLen; i++) {
      for (const group of groups) {
        const val = group[i]?.trim()
        if (val) zipped.push(val)
      }
    }
    return zipped
  }
  return choice.split('&&').flatMap(part => readNodes(scope, part.trim(), pageUrl)).map(value => value.trim()).filter(Boolean)
}

function field(scope: RuleScope, rule?: string, pageUrl?: string): string[] {
  if (!rule) return []
  const parsed = splitRuleRegex(rule)
  for (const choice of parsed.baseRule.split('||').map(s => s.trim()).filter(Boolean)) {
    try {
      const raw = evaluateChoice(scope, choice, pageUrl)
      const cleaned = raw.map(value => applyRuleRegex(value, parsed).trim()).filter(Boolean)
      if (cleaned.length) return cleaned
    } catch { /* 可选字段的选择器不影响其他字段 */ }
  }
  return []
}

const first = (scope: RuleScope, rule?: string, pageUrl?: string) => field(scope, rule, pageUrl)[0] ?? ''
const inline = (text: string) => text.replace(/\s+/g, ' ').trim()

function localLink(raw: string, page: string, source: ReadingSource): string | undefined {
  if (!raw || raw.startsWith('#') || /^javascript:/i.test(raw)) return undefined
  try { return readingUrl(readingUrl(raw, page).href, source.base).href }
  catch { return undefined }
}

function bookKey({ source, bookUrl }: ReadingBookSource): string {
  return 'reading-' + encodeURIComponent(new URL(source.base).origin + '\n' + bookUrl)
}

function readBookPageWithMeta(url: string, source: ReadingSource, signal?: AbortSignal) {
  return readSourcePageWithMeta({
    url,
    headers: source.headers,
    httpFallback: source.httpFallback,
  }, signal)
}

function readBookPageWithRetry(url: string, source: ReadingSource, signal: AbortSignal | undefined, retries: number) {
  return withReadingSourceRetry(() => readBookPageWithMeta(url, source, signal), { signal, retries })
}

export async function searchReadingSource(
  source: ReadingSource, keyword: string, signal?: AbortSignal, requestRetries = 0,
): Promise<FanqieSearchItem[]> {
  const query = normalizeNovelSearchQuery(keyword)
  if (!compactNovelSearchText(query)) return []
  const request = readingSearchRequest(source, query)
  const { body, finalUrl } = await withReadingSourceRetry(
    () => readSourcePageWithMeta(request, signal),
    { signal, retries: requestRetries },
  )
  const doc = parseRulePage(body)
  const pageUrl = finalUrl || request.url
  const results: FanqieSearchItem[] = []
  for (const node of tryList(doc, source.search.bookList)) {
    const title = inline(first(node, source.search.name, pageUrl))
    const bookUrl = localLink(first(node, source.search.bookUrl, pageUrl), pageUrl, source)
    if (!title || !bookUrl) continue
    const readingSource = { source, bookUrl }
    const cover = localLink(first(node, source.search.coverUrl, pageUrl), pageUrl, source)
    results.push({
      bookId: bookKey(readingSource), title, readingSource,
      author: inline(first(node, source.search.author, pageUrl)).replace(/^作者[:：]\s*/, ''),
      abstract: inline(first(node, source.search.intro, pageUrl)).slice(0, 300),
      cover,
    })
  }
  // 杰奇 CMS 等站点在精确搜索书名时会直接 302 跳转到书籍详情页，此时 bookList 为空，改用 detail 规则兜底识别！
  if (!results.length) {
    const redirectedUrl = localLink(pageUrl, source.base, source)
    const detailTitle = inline(first(doc, source.detail.name, pageUrl))
    const looksLikeDetail = redirectedUrl && detailTitle && (
      pageUrl !== request.url
      || Boolean(first(doc, source.detail.tocUrl, pageUrl))
      || tryList(doc, source.toc.chapterList).length > 0
    )
    if (looksLikeDetail) {
      const readingSource = { source, bookUrl: redirectedUrl }
      results.push({
        bookId: bookKey(readingSource),
        title: detailTitle,
        readingSource,
        author: inline(first(doc, source.detail.author, pageUrl)).replace(/^作者[:：]\s*/, ''),
        abstract: inline(first(doc, source.detail.intro, pageUrl)).slice(0, 300),
        cover: localLink(first(doc, source.detail.coverUrl, pageUrl), pageUrl, source),
      })
    }
  }
  const seen = new Set<string>()
  return rankNovelSearchItems(query, results).filter(({ bookId }) => {
    if (seen.has(bookId)) return false
    seen.add(bookId)
    return true
  })
}

export async function fetchReadingBook(
  item: FanqieSearchItem,
  signal?: AbortSignal,
  probeBeforeRequest?: () => Promise<void>,
  requestRetries = 0,
  probeMaxTocPages = 1,
): Promise<FanqieBookInfo> {
  if (!item.readingSource) throw new Error('缺少书源信息')
  const { source, bookUrl } = item.readingSource
  const url = readingUrl(bookUrl, source.base).href
  await probeBeforeRequest?.()
  const detailResp = await readBookPageWithRetry(url, source, signal, requestRetries)
  const detailUrl = detailResp.finalUrl || url
  const doc = parseRulePage(detailResp.body)
  const sanwuId = new URL(source.base).hostname === 'www.xkushu.info' ? /\/book\/(\d+)/.exec(detailUrl)?.[1] : undefined
  const tocLink = sanwuId ? '/ajax_novels/chapterlist/' + sanwuId + '.html' : first(doc, source.detail.tocUrl, detailUrl)
  const tocUrl = localLink(tocLink, detailUrl, source) ?? detailUrl
  const chapters: FanqieChapterMeta[] = []
  const seenChapters = new Set<string>()
  const queue = new Set([tocUrl])
  const visited = new Set<string>()
  let hasMoreCatalogPages = false
  const pageLimit = probeBeforeRequest ? Math.max(1, probeMaxTocPages) : MAX_TOC_PAGES
  for (const pageUrl of queue) {
    if (visited.size >= pageLimit) {
      if (probeBeforeRequest) {
        hasMoreCatalogPages = true
        break
      }
      throw new Error('目录页数超过当前书源支持的范围')
    }
    visited.add(pageUrl)
    let page = doc
    let currentPageUrl = detailUrl
    if (pageUrl !== detailUrl) {
      await probeBeforeRequest?.()
      const resp = await readBookPageWithRetry(pageUrl, source, signal, requestRetries)
      currentPageUrl = resp.finalUrl || pageUrl
      page = parseRulePage(resp.body)
    }
    const beforeCount = chapters.length
    for (const node of tryList(page, source.toc.chapterList)) {
      const itemId = localLink(first(node, source.toc.chapterUrl, currentPageUrl), currentPageUrl, source)
      const title = inline(first(node, source.toc.chapterName, currentPageUrl))
      if (!itemId || !title || seenChapters.has(itemId)) continue
      seenChapters.add(itemId)
      const paidFlag = /^(?:1|true|vip|付费|收费|锁定|需要订阅)$/i.test(
        first(node, source.toc.isPay, currentPageUrl) || first(node, source.toc.isVip, currentPageUrl),
      )
      const paid = paidFlag || isLockedOrPaidChapter({ title, locked: false, paid: false })
      chapters.push({ itemId, title, index: chapters.length + 1, locked: paid, paid })
    }
    const nextPages = field(page, source.toc.nextTocUrl, currentPageUrl).flatMap(raw => {
      const next = localLink(raw, currentPageUrl, source)
      return next && !visited.has(next) ? [next] : []
    })
    if (probeBeforeRequest && visited.size >= pageLimit) {
      hasMoreCatalogPages = nextPages.length > 0
      break
    }
    // 防止某些站点下一页一直返回重复目录死循环
    if (visited.size > 1 && chapters.length === beforeCount) break
    for (const next of nextPages) queue.add(next)
  }
  if (!chapters.length) throw new Error('书源没有返回可识别的章节目录')
  const lastChapterTitle = inline(first(doc, source.detail.lastChapter, detailUrl)) || undefined
  const info = withCatalogStatus({
    bookId: bookKey(item.readingSource),
    title: inline(first(doc, source.detail.name, detailUrl)) || item.title,
    author: inline(first(doc, source.detail.author, detailUrl)).replace(/^作者[:：]\s*/, '') || item.author || '',
    cover: localLink(first(doc, source.detail.coverUrl, detailUrl), detailUrl, source) || item.cover,
    abstract: first(doc, source.detail.intro, detailUrl).slice(0, 3000) || item.abstract || '',
    status: '', statusKind: 'unknown', tags: [source.name],
    lastChapterTitle,
    chapterCount: chapters.length + Number(hasMoreCatalogPages), chapters,
    fetchedAt: Date.now(), fontChanged: false, readingSource: item.readingSource,
  })
  return info
}

export async function fetchReadingChapter(
  source: ReadingSource, meta: FanqieChapterMeta, catalog: ReadonlySet<string>, signal?: AbortSignal,
  beforeRequest?: () => Promise<void>, firstPageOnly = false,
): Promise<{ content: string; unknownGlyphs: boolean; pageCount?: number }> {
  const chunks: string[] = []
  const visited = new Set<string>()
  let url: string | undefined = readingUrl(meta.itemId, source.base).href
  while (url && !visited.has(url)) {
    if (visited.size >= MAX_CHAPTER_PAGES) throw new Error('章节分页过多')
    visited.add(url)
    let page: RuleScope
    let currentPageUrl: string
    await beforeRequest?.()
    try {
      const resp = await readBookPageWithMeta(url, source, signal)
      currentPageUrl = resp.finalUrl || url
      page = parseRulePage(resp.body)
    } catch (error) {
      if (/HTTP 429\b/.test(String(error))) throw new FqwebError('RATE_LIMITED', '书源请求过多')
      throw error instanceof Error ? error : new Error(String(error))
    }
    const content = field(page, source.chapter.content, currentPageUrl).join('\n\n')
    if (!content) throw new Error('书源没有返回可识别的正文')
    chunks.push(content)
    if (firstPageOnly) break
    const next = localLink(first(page, source.chapter.nextContentUrl, currentPageUrl), currentPageUrl, source)
    url = next && !catalog.has(next) && !visited.has(next) ? next : undefined
  }
  return { content: chunks.join('\n\n'), unknownGlyphs: false, pageCount: visited.size }
}

/** 抽检一本书的尾段正文章节，跳过末尾「新书已发/完本感言/请假条」等作者单章，避免误杀完本好书。 */
export async function verifyBookTailChapter(
  book: FanqieBookInfo,
  signal?: AbortSignal,
  beforeRequest?: () => Promise<void>,
): Promise<{ ok: boolean; reason?: string; contentLength?: number; latencyMs?: number; paginated?: boolean }> {
  if (!book.readingSource) return { ok: true }
  const catalogCheck = inspectCatalogQuality(book)
  if (!catalogCheck.ok) return { ok: false, reason: catalogCheck.reason }
  const unlocked = book.chapters.filter(ch => !isLockedOrPaidChapter(ch))
  if (!unlocked.length) return { ok: false, reason: '目录中没有可免费阅读的章节' }
  const story = unlocked.filter(ch => !isNonStoryNoticeChapter(ch.title))
  const pool = story.length ? story : unlocked
  const candidates: FanqieChapterMeta[] = []
  const pushUnique = (idx: number) => {
    const ch = pool[Math.max(0, Math.min(pool.length - 1, idx))]
    if (ch && !candidates.some(c => c.itemId === ch.itemId)) candidates.push(ch)
  }
  pushUnique(pool.length >= 6 ? pool.length - 2 : pool.length - 1)
  if (pool.length >= 12) pushUnique(Math.floor(pool.length * 0.85))
  const catalog = new Set(book.chapters.map(ch => ch.itemId))
  let lastReason = ''
  for (const target of candidates) {
    try {
      const startedAt = Date.now()
      const data = await fetchReadingChapter(book.readingSource.source, target, catalog, signal, beforeRequest, false)
      const latencyMs = Date.now() - startedAt
      const check = inspectChapterContent(data.content, target.title, { minChars: 120, allowShortHeading: false })
      if (check.ok) {
        return {
          ok: true,
          contentLength: check.visibleLength,
          latencyMs,
          paginated: (data.pageCount ?? 1) > 1,
        }
      }
      lastReason = `尾章《${target.title}》校验未通过：${check.reason}`
      // 明确命中付费墙、导流原站或反爬占位立即拒绝，不再重试前章
      if (check.issue && ['paywall', 'redirect', 'anticrawl'].includes(check.issue)) {
        return { ok: false, reason: lastReason, contentLength: check.visibleLength }
      }
    } catch (error) {
      signal?.throwIfAborted()
      lastReason = classifyReadingSourceError(error).reason
    }
  }
  return { ok: false, reason: lastReason || '尾章校验未通过' }
}

function pickProbeChapters(chapters: FanqieChapterMeta[]): FanqieChapterMeta[] {
  const unlocked = chapters.filter(ch => !isLockedOrPaidChapter(ch))
  if (!unlocked.length) return []
  const story = unlocked.filter(ch => !isNonStoryNoticeChapter(ch.title))
  const pool = story.length >= 3 ? story : unlocked
  if (pool.length <= 2) return [pool[0]]
  const earlyIdx = pool.length >= 5 ? 1 : 0
  const midIdx = Math.floor(pool.length * 0.5)
  const lateIdx = Math.max(midIdx + 1, pool.length - Math.min(3, Math.floor(pool.length * 0.1) + 1))
  const indices = [...new Set([earlyIdx, midIdx, Math.min(lateIdx, pool.length - 1)])]
  return indices.map(i => pool[i])
}

function probeFailure(stage: ReadingSourceStage, error: unknown, startedAt: number): ReadingProbeResult {
  const failure = classifyReadingSourceError(error)
  return { state: 'failed', stage, ...failure, latencyMs: Date.now() - startedAt }
}

function probeInconclusive(stage: ReadingSourceStage, reason: string, startedAt: number): ReadingProbeResult {
  const failure = classifyReadingSourceError(reason)
  return { state: 'inconclusive', stage, ...failure, reason, latencyMs: Date.now() - startedAt }
}

const DEFAULT_PROBE_KEYWORDS = ['重生', '凡人修仙传', '诡秘之主']

export async function probeReadingSource(
  source: ReadingSource, signal: AbortSignal, beforeRequest: () => Promise<void>,
): Promise<ReadingProbeResult> {
  const startedAt = Date.now()
  let stage: ReadingSourceStage = 'search'
  try {
    const keywords = source.checkKeyword
      ? [source.checkKeyword, ...DEFAULT_PROBE_KEYWORDS.filter(k => k !== source.checkKeyword)]
      : DEFAULT_PROBE_KEYWORDS
    let item: FanqieSearchItem | undefined
    let resultCount = 0
    for (const keyword of keywords.slice(0, 2)) {
      await beforeRequest()
      const found = await searchReadingSource(source, keyword, signal, 1)
      if (found.length) {
        item = found[0]
        resultCount = found.length
        break
      }
    }
    const searchLatencyMs = Date.now() - startedAt
    if (!item) return probeInconclusive(stage, `未找到“${keywords[0]}”的测试书目`, startedAt)

    stage = 'toc'
    // 探测阶段最多测试 3 页目录，既能验证 nextTocUrl 分页可用，又控制探测耗时
    const book = await fetchReadingBook(item, signal, beforeRequest, 1, 3)
    const tocLatencyMs = Date.now() - startedAt - searchLatencyMs
    const catalogCheck = inspectCatalogQuality({
      chapters: book.chapters,
      chapterCount: book.chapters.length,
      catalogComplete: true,
    })
    if (!catalogCheck.ok) {
      return probeFailure(stage, new Error(catalogCheck.reason || '目录包含付费章节或不完整'), startedAt)
    }

    const samples = pickProbeChapters(book.chapters)
    if (!samples.length) return probeFailure(stage, new Error('目录中没有可免费阅读的章节'), startedAt)

    stage = 'chapter'
    const chapterStartedAt = Date.now()
    const catalog = new Set(book.chapters.map(ch => ch.itemId))
    let totalVisible = 0
    let tailVerified = false
    for (let i = 0; i < samples.length; i++) {
      const sample = samples[i]
      // 完整拉取分页正文（firstPageOnly = false），确保分页规则真正生效且无截断
      const chapter = await fetchReadingChapter(source, sample, catalog, signal, beforeRequest, false)
      const check = inspectChapterContent(chapter.content, sample.title, { minChars: 120, allowShortHeading: false })
      if (!check.ok) {
        const position = i === 0 ? '首章' : i === samples.length - 1 ? '尾章' : '中段章'
        return probeFailure(stage, new Error(`${position}《${sample.title}》${check.reason}`), startedAt)
      }
      totalVisible += check.visibleLength
      if (i === samples.length - 1 && samples.length >= 2) tailVerified = true
    }
    return {
      state: 'available',
      latencyMs: Date.now() - startedAt,
      searchLatencyMs,
      tocLatencyMs,
      chapterLatencyMs: Date.now() - chapterStartedAt,
      resultCount,
      chapterCount: book.chapterCount,
      loadedChapterCount: book.chapters.length,
      contentLength: Math.round(totalVisible / samples.length),
      sampledChapters: samples.length,
      tailVerified,
    }
  } catch (error) {
    signal.throwIfAborted()
    return probeFailure(stage, error, startedAt)
  }
}
