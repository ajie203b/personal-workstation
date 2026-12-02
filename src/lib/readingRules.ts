import { chapterHtmlToText, type FanqieBookInfo, type FanqieChapterMeta } from './fanqie'
import { FqwebError, type FanqieSearchItem } from './fanqieFqweb'
import { httpText } from './http'
import { compactNovelSearchText, normalizeNovelSearchQuery, rankNovelSearchItems } from './novelSearch'
import { readSourcePage } from './readingSourceHttp'
import { readingSearchRequest, readingUrl, type ReadingBookSource, type ReadingSource } from './readingSources'

function parsePage(html: string): Document {
  const doc = document.implementation.createHTMLDocument('')
  const template = doc.createElement('template')
  template.innerHTML = html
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

function jsonValues(value: unknown, expression: string): unknown[] {
  const path = expression.replace(/^@json:/i, '').trim()
  if (!path.startsWith('$')) return []
  const segment = /\.([\w\p{L}-]+)|\[(\d+|\*)\]|\["([^"]+)"\]|\['([^']+)'\]/uy
  let values = [value]
  let offset = 1
  while (offset < path.length) {
    segment.lastIndex = offset
    const match = segment.exec(path)
    if (!match) return []
    offset = segment.lastIndex
    const key = match[1] ?? match[2] ?? match[3] ?? match[4]
    values = values.flatMap(row => {
      if (!row || typeof row !== 'object') return []
      if (match[2] === '*') return Array.isArray(row) ? row.slice(0, 10_000) : []
      return Object.hasOwn(row, key) ? [(row as Record<string, unknown>)[key]] : []
    }).slice(0, 10_000)
    if (!values.length) break
  }
  return values
}

function xpath(scope: Scope, expression: string): Node[] {
  const doc = scope.nodeType === 9 ? scope as Document : scope.ownerDocument!
  const result = doc.evaluate(expression, scope, null, XPathResult.ORDERED_NODE_SNAPSHOT_TYPE, null)
  return Array.from({ length: Math.min(result.snapshotLength, 10_000) }, (_, index) => result.snapshotItem(index)!)
}

function select(scope: Scope, selector: string): Element[] {
  if (selector.startsWith('text.')) {
    return Array.from(scope.querySelectorAll('a, button')).filter(node => node.textContent?.trim() === selector.slice(5))
  }
  const index = /(?:\.(-?\d+)|\[(-?\d+)\])$/.exec(selector)
  const raw = index ? selector.slice(0, index.index).trim() : selector
  const css = raw.replace(/^class\./, '.').replace(/^id\./, '#').replace(/^tag\./, '')
  const nodes = Array.from(scope.querySelectorAll(css === 'children' ? ':scope > *' : css))
  if (!index) return nodes
  const node = nodes.at(Number(index[1] ?? index[2]))
  return node ? [node] : []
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
  for (const option of (rule ?? '').split('||').filter(Boolean)) {
    try {
      const reverse = option.startsWith('-')
      const selector = reverse ? option.slice(1) : option
      const result = 'json' in scope
        ? jsonValues(scope.json, selector).flat().slice(0, 10_000).map(json => ({ json }))
        : elements(scope, selector)
      if (result.length) return reverse ? result.reverse() : result
    } catch { /* 继续尝试下一个声明式选择器 */ }
  }
  return []
}

function readNodes(scope: RuleScope, expression: string): string[] {
  if ('json' in scope) return jsonValues(scope.json, expression).flat().flatMap(value => {
    if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') return [String(value)]
    return []
  })
  if (isXPath(expression)) return xpath(scope, expression.replace(/^@xpath:/i, '')).map(node => node.textContent ?? '')
  const parts = expression.replace(/^@css:/i, '').split(ruleParts).map(piece => piece.trim()).filter(Boolean)
  const attr = parts.at(-1) ?? ''
  const hasAttribute = /^(?:text|ownText|textNodes|html|href|content|value|title|name|src|data-[a-z-]+)$/i.test(attr)
  const selector = (hasAttribute ? parts.slice(0, -1) : parts).join('@')
  const nodes = selector ? elements(scope, selector) : [scope]
  return nodes.map(node => {
    switch (hasAttribute ? attr : 'text') {
      case 'text': return node.textContent ?? ''
      case 'html': return node.nodeType === 1 ? chapterHtmlToText((node as Element).innerHTML) : ''
      case 'ownText':
      case 'textNodes': return Array.from(node.childNodes).filter(child => child.nodeType === 3)
        .map(child => child.textContent?.trim() ?? '').filter(Boolean).join('\n')
      default: return node.nodeType === 1 ? (node as Element).getAttribute(attr) ?? '' : ''
    }
  })
}

function field(scope: RuleScope, rule?: string): string[] {
  for (const choice of (rule ?? '').split('||').filter(Boolean)) {
    try {
      const result = choice.split('&&').flatMap(part => readNodes(scope, part.trim())).map(value => value.trim()).filter(Boolean)
      if (result.length) return result
    } catch { /* 可选字段的选择器不影响其他字段 */ }
  }
  return []
}

const first = (scope: RuleScope, rule?: string) => field(scope, rule)[0] ?? ''
const inline = (text: string) => text.replace(/\s+/g, ' ').trim()

function localLink(raw: string, page: string, source: ReadingSource): string | undefined {
  if (!raw || raw.startsWith('#')) return undefined
  try { return readingUrl(readingUrl(raw, page).href, source.base).href }
  catch { return undefined }
}

function bookKey({ source, bookUrl }: ReadingBookSource): string {
  return 'reading-' + encodeURIComponent(new URL(source.base).origin + '\n' + bookUrl)
}

const ZONGHENG = 'https://book.zongheng.com/'
const zonghengSource: ReadingSource = {
  name: '纵横中文网', base: ZONGHENG, searchUrl: '', search: {}, detail: {},
  toc: {
    chapterList: '.chapter-list li:not(.vip) > a[href]',
    chapterName: 'text', chapterUrl: 'href',
  },
  chapter: { content: '#Jcontent .content@html' }, requestGapMs: 1000,
}

export async function searchZonghengCatalog(keyword: string, signal: AbortSignal): Promise<FanqieSearchItem[]> {
  const url = 'https://search.zongheng.com/search/book?' + new URLSearchParams({ keyword, pageNo: '1', pageSize: '20' })
  const { body } = await httpText(url, { timeoutMs: 6_000, proxyFallback: true, signal })
  signal.throwIfAborted()
  const data = JSON.parse(body)
  const rows = data?.data?.datas?.list
  if (data?.code !== 0 || !Array.isArray(rows)) throw new Error('纵横未返回公开书目')
  const books: FanqieSearchItem[] = []
  const unhighlight = (value: unknown) => typeof value === 'string'
    ? inline(value.replace(/<\/?font\b[^>]*>/gi, '')) : ''
  for (const row of rows) {
    if (!row || !/^\d{1,16}$/.test(String(row.bookId))) continue
    const title = unhighlight(row.name)
    if (!title) continue
    const readingSource = { source: zonghengSource, bookUrl: ZONGHENG + 'showchapter/' + row.bookId + '.html' }
    books.push({
      bookId: bookKey(readingSource), title, author: unhighlight(row.authorName), readingSource,
      abstract: unhighlight(row.description).slice(0, 300),
      wordCount: Number.isSafeInteger(row.totalWord) ? row.totalWord : undefined,
    })
  }
  return rankNovelSearchItems(keyword, books)
}

function readBookPage(url: string, signal?: AbortSignal) {
  // 纵横目录列出旧版章节地址。公开阅读页已迁至 read 子域。
  const address = new URL(url)
  if (address.origin + '/' === ZONGHENG && !address.search) {
    const chapter = /^\/chapter\/\d+\/\d+\.html$/.test(address.pathname)
    if (chapter || /^\/showchapter\/\d+\.html$/.test(address.pathname)) {
      if (chapter) address.hostname = 'read.zongheng.com'
      return httpText(address.href, { signal, timeoutMs: 10_000, proxyFallback: true }).then(result => result.body)
    }
  }
  return readSourcePage({ url }, signal)
}

const SEVENTEEN_K_BASE = 'https://www.17k.com/'
const seventeenKSource: ReadingSource = {
  name: '17K 小说网',
  base: SEVENTEEN_K_BASE,
  searchUrl: '',
  search: {},
  detail: { name: 'h1@text', author: '.Author a@text' },
  toc: {
    chapterList: '.Volume dd a[href^="/chapter/"]:not([class*="vip" i]):not(:has([class*="vip" i], .lock, [title*="付费"]))',
    chapterName: '.ellipsis@text',
    chapterUrl: 'href',
  },
  chapter: { content: '#readArea .p@html' },
  requestGapMs: 1000,
}

function seventeenKBook(id: string) {
  const readingSource = { source: seventeenKSource, bookUrl: `${SEVENTEEN_K_BASE}list/${id}.html` }
  return { bookId: bookKey(readingSource), readingSource }
}

export function parse17kBookLink(text: string) {
  const id = /https?:\/\/(?:www\.|h5\.)?17k\.com\/(?:book|list)\/(\d{1,16})\.html(?=$|[?#\s，。；！、）】》<>"'])/i.exec(text)?.[1]
  return id ? { ...seventeenKBook(id), title: '' } : null
}

async function load17kCatalog(path: string, signal: AbortSignal) {
  const { body } = await httpText(new URL(path, SEVENTEEN_K_BASE).href, {
    headers: { Accept: 'text/html' }, timeoutMs: 5_000, signal, proxyFallback: true,
  })
  const doc = parsePage(body)
  const items: FanqieSearchItem[] = []
  const topics = new Map<string, string>()
  for (const row of doc.querySelectorAll('tr:has(.td3 a[href])')) {
    const title = inline(first(row, '.td3 a@text'))
    const link = localLink(first(row, '.td3 a@href'), SEVENTEEN_K_BASE, seventeenKSource)
    const bookId = link && /^\/book\/(\d+)\.html$/.exec(new URL(link).pathname)?.[1]
    if (!title || !bookId) continue
    const topic = inline(first(row, '.td2 a@text'))
    const topicLink = first(row, '.td2 a@href')
    if (topic && /^\/all\/book\/[\d_]+\.html$/.test(topicLink)) topics.set(topic, topicLink)
    items.push({
      ...seventeenKBook(bookId), title,
      author: inline(first(row, '.td6 a@text||.zz a@text')) || undefined,
      topics: topic ? [topic] : undefined,
    })
  }
  if (!items.length) throw new Error('17K 公开书库未返回可识别的书目')
  return { items, topics }
}

export async function search17kCatalog(keyword: string, signal: AbortSignal): Promise<FanqieSearchItem[]> {
  const basePages = ['/all/book/2_0_0_1_1_0_1_0_1.html', '/all/book/3_0_0_1_1_0_1_0_1.html']
  const settled = await Promise.allSettled(basePages.map(path => load17kCatalog(path, signal)))
  signal.throwIfAborted()
  const pages = settled.flatMap(page => page.status === 'fulfilled' ? [page.value] : [])
  if (!pages.length) throw new Error('17K 公开书库暂时不可用')
  const key = compactNovelSearchText(keyword)
  const topicPages = new Set<string>()
  for (const { topics } of pages) {
    for (const [topic, path] of topics) {
      if (key.length >= 2 && compactNovelSearchText(topic).includes(key)) topicPages.add(path)
    }
  }
  const extraPages = await Promise.allSettled([...topicPages].slice(0, 2).map(path => load17kCatalog(path, signal)))
  signal.throwIfAborted()
  const items = [...pages.flatMap(page => page.items), ...extraPages.flatMap(page => page.status === 'fulfilled' ? page.value.items : [])]
  return rankNovelSearchItems(keyword, [...new Map(items.map(item => [item.bookId, item])).values()])
}

export async function searchReadingSource(source: ReadingSource, keyword: string, signal?: AbortSignal): Promise<FanqieSearchItem[]> {
  const query = normalizeNovelSearchQuery(keyword)
  if (!compactNovelSearchText(query)) return []
  const request = readingSearchRequest(source, query)
  const doc = parseRulePage(await readSourcePage(request, signal))
  const results: FanqieSearchItem[] = []
  for (const node of tryList(doc, source.search.bookList)) {
    const title = inline(first(node, source.search.name))
    const bookUrl = localLink(first(node, source.search.bookUrl), request.url, source)
    if (!title || !bookUrl) continue
    const readingSource = { source, bookUrl }
    results.push({
      bookId: bookKey(readingSource), title, readingSource,
      author: inline(first(node, source.search.author)).replace(/^作者[:：]\s*/, ''),
      abstract: inline(first(node, source.search.intro)).slice(0, 300),
    })
  }
  const seen = new Set<string>()
  return rankNovelSearchItems(query, results).filter(({ bookId }) => {
    if (seen.has(bookId)) return false
    seen.add(bookId)
    return true
  })
}

export async function fetchReadingBook(
  item: FanqieSearchItem, signal?: AbortSignal, probeBeforeRequest?: () => Promise<void>,
): Promise<FanqieBookInfo> {
  if (!item.readingSource) throw new Error('缺少书源信息')
  const { source, bookUrl } = item.readingSource
  const url = readingUrl(bookUrl, source.base).href
  await probeBeforeRequest?.()
  const doc = parseRulePage(await readBookPage(url, signal))
  const sanwuId = new URL(source.base).hostname === 'www.xkushu.info' ? /\/book\/(\d+)/.exec(url)?.[1] : undefined
  const tocLink = sanwuId ? '/ajax_novels/chapterlist/' + sanwuId + '.html' : first(doc, source.detail.tocUrl)
  const tocUrl = localLink(tocLink, url, source) ?? url
  const chapters: FanqieChapterMeta[] = []
  const seenChapters = new Set<string>()
  const queue = new Set([tocUrl])
  const visited = new Set<string>()
  for (const pageUrl of queue) {
    if (visited.size >= 24) throw new Error('目录页数超过当前书源支持的范围')
    visited.add(pageUrl)
    let page = doc
    if (pageUrl !== url) {
      await probeBeforeRequest?.()
      page = parseRulePage(await readBookPage(pageUrl, signal))
    }
    for (const node of tryList(page, source.toc.chapterList)) {
      const itemId = localLink(first(node, source.toc.chapterUrl), pageUrl, source)
      const title = inline(first(node, source.toc.chapterName))
      if (!itemId || !title || seenChapters.has(itemId)) continue
      seenChapters.add(itemId)
      const paid = /^(?:1|true|vip|付费)$/i.test(first(node, source.toc.isPay) || first(node, source.toc.isVip))
      chapters.push({ itemId, title, index: chapters.length + 1, locked: paid, paid })
    }
    if (probeBeforeRequest) break
    for (const raw of field(page, source.toc.nextTocUrl)) {
      const next = localLink(raw, pageUrl, source)
      if (next && !visited.has(next)) queue.add(next)
    }
  }
  if (!chapters.length) throw new Error('书源没有返回可识别的章节目录')
  return {
    bookId: bookKey(item.readingSource),
    title: inline(first(doc, source.detail.name)) || item.title,
    author: inline(first(doc, source.detail.author)).replace(/^作者[:：]\s*/, '') || item.author || '',
    abstract: first(doc, source.detail.intro).slice(0, 3000) || item.abstract || '',
    status: '', statusKind: 'unknown', tags: [source.name], chapterCount: chapters.length, chapters,
    fetchedAt: Date.now(), fontChanged: false, readingSource: item.readingSource,
  }
}

export async function fetchReadingChapter(
  source: ReadingSource, meta: FanqieChapterMeta, catalog: ReadonlySet<string>, signal?: AbortSignal,
  beforeRequest?: () => Promise<void>, firstPageOnly = false,
): Promise<{ content: string; unknownGlyphs: boolean }> {
  const chunks: string[] = []
  const visited = new Set<string>()
  let url: string | undefined = readingUrl(meta.itemId, source.base).href
  while (url && !visited.has(url)) {
    if (visited.size >= 10) throw new Error('章节分页过多')
    visited.add(url)
    let page: RuleScope
    await beforeRequest?.()
    try { page = parseRulePage(await readBookPage(url, signal)) }
    catch (error) {
      if (/HTTP 429\b/.test(String(error))) throw new FqwebError('RATE_LIMITED', '书源请求过多')
      throw error instanceof Error ? error : new Error(String(error))
    }
    const content = field(page, source.chapter.content).join('\n\n')
    if (!content) throw new Error('书源没有返回可识别的正文')
    chunks.push(content)
    if (firstPageOnly) break
    const next = localLink(first(page, source.chapter.nextContentUrl), url, source)
    url = next && !catalog.has(next) ? next : undefined
  }
  return { content: chunks.join('\n\n'), unknownGlyphs: false }
}

export type ReadingProbeResult =
  | { state: 'available' }
  | { state: 'inconclusive' | 'failed'; stage: 'search' | 'toc' | 'chapter'; reason: string }

export async function probeReadingSource(
  source: ReadingSource, signal: AbortSignal, beforeRequest: () => Promise<void>,
): Promise<ReadingProbeResult> {
  let stage: 'search' | 'toc' | 'chapter' = 'search'
  try {
    await beforeRequest()
    const keyword = source.checkKeyword || '重生'
    const [item] = await searchReadingSource(source, keyword, signal)
    if (!item) return { state: 'inconclusive', stage, reason: `未找到“${keyword}”的测试书目` }
    stage = 'toc'
    const book = await fetchReadingBook(item, signal, beforeRequest)
    const sample = book.chapters.find(chapter => !chapter.locked)
    if (!sample) return { state: 'inconclusive', stage, reason: '目录首页无可试读章节' }
    stage = 'chapter'
    await fetchReadingChapter(source, sample, new Set(), signal, beforeRequest, true)
    return { state: 'available' }
  } catch (error) {
    signal.throwIfAborted()
    return { state: 'failed', stage, reason: error instanceof Error ? error.message : String(error) }
  }
}
