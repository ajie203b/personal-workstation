import { fetchSubscriptionUrl } from './containerBridge'
import { expandPageTemplate, parseLegadoRequestSpec, parseSafeHeaders, parseSortUrls } from './legadoParser'
import { runAstSandboxedJs } from './sandboxJs'
import type { LegadoRequestSpec, RssArticleItem, RssSource, RssSourceRules, SortCategory } from './types'

const DEFAULT_RULE_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36'
const JSOUP_NODE = Symbol('jsoupNode')

function resolveUrl(href: string | undefined, baseUrl: string): string {
  if (!href?.trim()) return ''
  const trimmed = href.trim()
  // 保留 Legado 请求配置后缀（如 `/play/1,{"method":"POST"}`）的相对路径解析
  const optIdx = trimmed.search(/,\s*\{/)
  const urlPart = optIdx > 0 ? trimmed.slice(0, optIdx).trim() : trimmed
  const suffix = optIdx > 0 ? trimmed.slice(optIdx) : ''
  try {
    const u = new URL(urlPart, baseUrl)
    return u.protocol === 'http:' || u.protocol === 'https:' ? `${u.toString()}${suffix}` : ''
  } catch {
    return ''
  }
}

function stripTags(html: string): string {
  return html
    .replace(/<script[\s\S]*?<\/script>/gi, '')
    .replace(/<style[\s\S]*?<\/style>/gi, '')
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

function normalizeArticleTitle(raw: string): string {
  const clean = raw.replace(/\s+/g, ' ').trim()
  return clean.length > 120 ? `${clean.slice(0, 118)}…` : clean
}

function extractImageUrl(raw: string | undefined, baseUrl: string): string {
  if (!raw?.trim()) return ''
  const trimmed = raw.trim()
  if (/^data:image\/(?:png|jpe?g|gif|webp|avif|bmp);base64,[A-Za-z0-9+/=\s]+$/i.test(trimmed)) return trimmed
  const bgMatch = trimmed.match(/url\(\s*['"]?([^'")\s]+)['"]?\s*\)/i)
  const target = bgMatch ? bgMatch[1] : trimmed
  return resolveUrl(target, baseUrl)
}

/** 轻量正文 HTML 净化：移除 script/事件属性与危险协议，安全还原懒加载图/背景封面图与公网 HTTPS 播放器 iframe/video */
export function sanitizeArticleHtml(html: string, baseUrl: string): string {
  if (!html.trim()) return ''
  const parser = new DOMParser()
  const doc = parser.parseFromString(html, 'text/html')

  for (const bad of doc.querySelectorAll('script, style, object, embed, form, meta, link, base, svg, math, template, noscript')) {
    bad.remove()
  }

  for (const el of Array.from(doc.querySelectorAll('*'))) {
    // 在移除 style 前，抢救动漫/图集站常见的 background-image 封面图
    const inlineStyle = el.getAttribute('style') ?? ''
    if (inlineStyle && /background(?:-image)?\s*:/i.test(inlineStyle) && !el.querySelector('img')) {
      const bgUrl = extractImageUrl(inlineStyle, baseUrl)
      if (bgUrl) {
        const img = doc.createElement('img')
        img.setAttribute('src', bgUrl)
        img.setAttribute('loading', 'lazy')
        img.setAttribute('referrerpolicy', 'no-referrer')
        el.prepend(img)
      }
    }

    for (const attr of Array.from(el.attributes)) {
      const name = attr.name.toLowerCase()
      if (name.startsWith('on') || name === 'srcdoc' || name === 'style') {
        el.removeAttribute(attr.name)
      }
    }

    if (el.tagName === 'IFRAME') {
      const rawSrc = el.getAttribute('data-src') || el.getAttribute('src') || undefined
      const resolved = resolveUrl(rawSrc, baseUrl)
      if (resolved && resolved.startsWith('https://')) {
        el.setAttribute('src', resolved)
        el.setAttribute('sandbox', 'allow-scripts allow-same-origin allow-forms allow-presentation')
        el.setAttribute('allowfullscreen', '')
        el.setAttribute('referrerpolicy', 'no-referrer')
        el.setAttribute('loading', 'lazy')
      } else {
        el.remove()
      }
      continue
    }

    if (el.tagName === 'A') {
      const resolved = resolveUrl(el.getAttribute('href') ?? undefined, baseUrl)
      if (resolved) {
        el.setAttribute('href', resolved)
        el.removeAttribute('target')
        el.setAttribute('rel', 'noopener noreferrer')
      } else {
        el.removeAttribute('href')
      }
    }
    if (el.tagName === 'IMG' || (el.tagName === 'SOURCE' && el.parentElement?.tagName === 'PICTURE')) {
      const rawSrc =
        el.getAttribute('z-image-loader-url')
        || el.getAttribute('data-original')
        || el.getAttribute('data-src')
        || el.getAttribute('data-lazy-src')
        || el.getAttribute('data-lazy')
        || el.getAttribute('data-echo')
        || el.getAttribute('data-url')
        || (el.getAttribute('data-srcset') || el.getAttribute('srcset'))?.trim().split(/[\s,]+/)[0]
        || el.getAttribute('lay-src')
        || el.getAttribute('src')
        || undefined
      const resolved = extractImageUrl(rawSrc, baseUrl)
      el.removeAttribute('srcset')
      if (el.tagName === 'SOURCE') {
        if (resolved) el.setAttribute('srcset', resolved)
        else el.remove()
        continue
      }
      if (resolved) {
        el.setAttribute('src', resolved)
        el.setAttribute('loading', 'lazy')
        el.setAttribute('referrerpolicy', 'no-referrer')
      } else {
        el.remove()
      }
    }
    if (el.tagName === 'VIDEO' || el.tagName === 'AUDIO') {
      const rawSrc = el.getAttribute('data-src') || el.getAttribute('src') || undefined
      if (rawSrc) {
        const resolved = resolveUrl(rawSrc, baseUrl)
        if (resolved) el.setAttribute('src', resolved)
        else el.removeAttribute('src')
      }
      const poster = el.getAttribute('poster') || undefined
      if (poster) {
        const resolvedPoster = extractImageUrl(poster, baseUrl)
        if (resolvedPoster) el.setAttribute('poster', resolvedPoster)
        else el.removeAttribute('poster')
      }
      el.setAttribute('controls', '')
      el.setAttribute('playsinline', '')
      el.setAttribute('preload', 'metadata')
    }
    if (el.tagName === 'SOURCE') {
      const rawSrc = el.getAttribute('data-src') || el.getAttribute('src') || undefined
      const resolved = resolveUrl(rawSrc, baseUrl)
      if (resolved) el.setAttribute('src', resolved)
      else el.remove()
    }
  }

  return doc.body.innerHTML.trim()
}

function stableItemId(link: string, title: string, idx: number): string {
  const key = `${link}|${title}|${idx}`
  let h = 0x811c9dc5
  for (let i = 0; i < key.length; i++) {
    h = Math.imul(h ^ key.charCodeAt(i), 0x01000193)
  }
  return `art_${(h >>> 0).toString(36)}_${idx}`
}

/** 解析标准 RSS 2.0 / Atom 1.0 / JSON Feed */
function feedContent(html: string, entry: Element, baseUrl: string): string | undefined {
  const attachments = Array.from(entry.children).filter(el =>
    el.localName === 'enclosure' || (el.localName === 'link' && el.getAttribute('rel') === 'enclosure') ||
    (el.localName === 'content' && el.hasAttribute('url')))
  const media = attachments.flatMap(el => {
    const src = resolveUrl(el.getAttribute('url') || el.getAttribute('href') || undefined, baseUrl)
    const type = el.getAttribute('type')?.split('/')[0] || el.getAttribute('medium')
    const tag = type === 'image' ? 'img' : type === 'video' || type === 'audio' ? type : undefined
    if (!src || !tag || html.includes(src)) return []
    const node = document.createElement(tag)
    node.setAttribute('src', src)
    return [node.outerHTML]
  })
  return sanitizeArticleHtml([html, ...media].join('\n'), baseUrl) || undefined
}

export function parseFeedText(text: string, baseUrl: string): RssArticleItem[] {
  const trimmed = text.trim()
  if (!trimmed) return []

  if (trimmed.startsWith('{')) {
    try {
      const data = JSON.parse(trimmed) as { items?: Array<Record<string, unknown>> }
      if (Array.isArray(data.items)) {
        return data.items
          .map((item, idx): RssArticleItem | null => {
            const title = typeof item.title === 'string' ? item.title.trim() : ''
            const link = resolveUrl(
              typeof item.url === 'string' ? item.url : typeof item.external_url === 'string' ? item.external_url : '',
              baseUrl,
            )
            if (!title && !link) return null
            const contentHtml = typeof item.content_html === 'string' ? item.content_html : undefined
            const contentText = typeof item.content_text === 'string' ? item.content_text : undefined
            const summary = typeof item.summary === 'string' ? item.summary : undefined
            return {
              id: stableItemId(link, title, idx),
              title: title || link,
              link: link || baseUrl,
              pubDate: typeof item.date_published === 'string' ? item.date_published : undefined,
              image: resolveUrl(typeof item.image === 'string' ? item.image : undefined, baseUrl) || undefined,
              description: summary ?? (contentText ? contentText.slice(0, 240) : contentHtml ? stripTags(contentHtml).slice(0, 240) : undefined),
              content: contentHtml ? sanitizeArticleHtml(contentHtml, link || baseUrl) : contentText,
            }
          })
          .filter((x): x is RssArticleItem => x !== null)
      }
    } catch {
      return []
    }
  }

  const parser = new DOMParser()
  const doc = parser.parseFromString(trimmed, 'application/xml')
  if (doc.querySelector('parsererror')) return []

  const rssItems = Array.from(doc.querySelectorAll('item'))
  if (rssItems.length > 0) {
    return rssItems.map((el, idx) => {
      const title = el.querySelector('title')?.textContent?.trim() || '无标题'
      const rawLink = el.querySelector('link')?.textContent?.trim() || el.querySelector('guid')?.textContent?.trim() || ''
      const link = resolveUrl(rawLink, baseUrl) || baseUrl
      const pubDate = el.querySelector('pubDate')?.textContent?.trim() || el.querySelector('date')?.textContent?.trim() || undefined
      const desc = el.querySelector('description')?.textContent?.trim()
      const encoded = Array.from(el.children).find((c) => c.localName === 'encoded')?.textContent?.trim()
      const enclosureImg = el.querySelector('enclosure[type^="image"]')?.getAttribute('url') ?? undefined
      const mediaImg = Array.from(el.children).find((c) => c.localName === 'thumbnail' || (c.localName === 'content' && (c.getAttribute('medium') === 'image' || c.getAttribute('type')?.startsWith('image/'))))?.getAttribute('url') ?? undefined
      const rawHtml = encoded || desc || ''
      return {
        id: stableItemId(link, title, idx),
        title,
        link,
        pubDate,
        image: resolveUrl(enclosureImg || mediaImg, link) || undefined,
        description: desc ? stripTags(desc).slice(0, 260) : undefined,
        content: feedContent(rawHtml, el, link),
      }
    })
  }

  const atomEntries = Array.from(doc.querySelectorAll('entry'))
  if (atomEntries.length > 0) {
    return atomEntries.map((el, idx) => {
      const title = el.querySelector('title')?.textContent?.trim() || '无标题'
      const linkEl = el.querySelector('link[rel="alternate"]') ?? el.querySelector('link[href]') ?? el.querySelector('link')
      const rawLink = linkEl?.getAttribute('href') || linkEl?.textContent?.trim() || ''
      const link = resolveUrl(rawLink, baseUrl) || baseUrl
      const pubDate = el.querySelector('updated')?.textContent?.trim() || el.querySelector('published')?.textContent?.trim() || undefined
      const summary = el.querySelector('summary')?.textContent?.trim()
      const content = el.querySelector('content')?.textContent?.trim()
      const rawHtml = content || summary || ''
      return {
        id: stableItemId(link, title, idx),
        title,
        link,
        pubDate,
        description: summary ? stripTags(summary).slice(0, 260) : content ? stripTags(content).slice(0, 260) : undefined,
        content: feedContent(rawHtml, el, link),
      }
    })
  }

  return []
}

/* ==================== 基础 DOM / JSONPath / 正则提取 ==================== */

function applyRegexReplace(expr: string): { core: string; transformed?: (s: string) => string } {
  const idx = expr.indexOf('##')
  if (idx < 0) return { core: expr.trim() }
  const core = expr.slice(0, idx).trim()
  const rest = expr.slice(idx + 2)
  // Legado `##pattern##replacement###`（末尾三个 #）表示仅提取首个匹配项并按 replacement 替换分组
  const firstOnly = rest.endsWith('###')
  const trimmedRest = firstOnly ? rest.slice(0, -3) : rest
  const parts = trimmedRest.split('##')
  const pattern = parts[0] ?? ''
  const replacement = parts[1] ?? ''
  if (!pattern) return { core }
  return {
    core,
    transformed: (s: string) => {
      try {
        if (firstOnly) {
          const m = s.match(new RegExp(pattern))
          if (!m) return ''
          if (!replacement) return m[0]
          return m[0].replace(new RegExp(pattern), replacement)
        }
        return s.replace(new RegExp(pattern, 'g'), replacement)
      } catch {
        return s
      }
    },
  }
}

function expandIndexRange(spec: string, len: number): number[] {
  const out: number[] = []
  for (const part of spec.split(':')) {
    const trimmed = part.trim()
    if (!trimmed) continue
    const rangeMatch = trimmed.match(/^(-?\d+)\s*~\s*(-?\d+)$/)
    if (rangeMatch) {
      let a = Number.parseInt(rangeMatch[1], 10)
      let b = Number.parseInt(rangeMatch[2], 10)
      if (a < 0) a += len
      if (b < 0) b += len
      const step = a <= b ? 1 : -1
      for (let i = a; step > 0 ? i <= b : i >= b; i += step) {
        if (i >= 0 && i < len) out.push(i)
      }
      continue
    }
    let n = Number.parseInt(trimmed, 10)
    if (!Number.isFinite(n)) continue
    if (n < 0) n += len
    if (n >= 0 && n < len) out.push(n)
  }
  return out
}

function parseLegadoSegment(segment: string): { selector: string; textFilter?: string; indexSpec?: string; excludeSpec?: string } {
  let s = segment.trim()
  let excludeSpec: string | undefined
  const bangIdx = s.indexOf('!')
  if (bangIdx > 0) {
    excludeSpec = s.slice(bangIdx + 1)
    s = s.slice(0, bangIdx)
  }

  // 支持 Legado `text.<关键词>` 按文本内容筛选元素
  const textMatch = s.match(/^text\.(.+)$/i)
  if (textMatch) {
    return { selector: '*', textFilter: textMatch[1].trim(), excludeSpec }
  }

  const matchLegadoPrefix = s.match(/^(class|id|tag)\.([^.]+)(?:\.(-?\d+(?:[:~]-?\d+)*))?$/i)
  if (matchLegadoPrefix) {
    const [, kind, name, idxStr] = matchLegadoPrefix
    const k = kind.toLowerCase()
    const selector = k === 'class' ? `.${name.trim().split(/\s+/).join('.')}` : k === 'id' ? `#${name}` : name
    return { selector, indexSpec: idxStr, excludeSpec }
  }

  const trailingIndex = s.match(/^(.+?)\.(-?\d+(?:[:~]-?\d+)*)$/)
  if (trailingIndex && !trailingIndex[1].endsWith('\\')) {
    return { selector: trailingIndex[1], indexSpec: trailingIndex[2], excludeSpec }
  }

  return { selector: s, excludeSpec }
}

function selectElementsCss(root: ParentNode, rawExpr: string): Element[] {
  const expr = rawExpr.replace(/^@?css:/i, '').trim()
  if (!expr) return []
  const parts = expr.split('@').map((p) => p.trim()).filter(Boolean)
  let current: ParentNode[] = [root]

  for (let stepIdx = 0; stepIdx < parts.length; stepIdx++) {
    const part = parts[stepIdx]
    if (part.toLowerCase() === 'children') {
      const next: Element[] = []
      for (const node of current) {
        if (node instanceof Element) next.push(...Array.from(node.children))
      }
      current = next
      if (current.length === 0) break
      continue
    }

    const { selector, textFilter, indexSpec, excludeSpec } = parseLegadoSegment(part)
    if (!selector) continue
    const next: Element[] = []
    for (const node of current) {
      let found: Element[] = []
      try {
        if (textFilter) {
          for (const child of Array.from(node.querySelectorAll('*'))) {
            if (child.children.length === 0 && (child.textContent ?? '').includes(textFilter)) {
              found.push(child)
            }
          }
        } else {
          if (stepIdx === 0 && node instanceof Element && node.matches(selector)) {
            found.push(node)
          }
          for (const child of Array.from(node.querySelectorAll(selector))) {
            if (!found.includes(child)) found.push(child)
          }
        }
      } catch {
        found = []
      }
      if (indexSpec) {
        const picked = expandIndexRange(indexSpec, found.length).map((i) => found[i])
        found = picked
      }
      if (excludeSpec) {
        const drop = new Set(expandIndexRange(excludeSpec, found.length))
        found = found.filter((_, idx) => !drop.has(idx))
      }
      next.push(...found)
    }
    current = next
    if (current.length === 0) break
  }

  return current.filter((n): n is Element => n instanceof Element)
}

/**
 * 对齐 Legado JXNode 的 XPath 语义：
 * 当在单个卡片元素（contextNode !== doc）上执行以 `//` 或 `/` 开头的子规则时，
 * 自动改写为相对当前卡片的 `.//` 或 `./`（含 `|` 联合路径），防止跨卡片抓回整页所有内容。
 */
function scopeRelativeXPath(expr: string, isSubElement: boolean): string {
  if (!isSubElement) return expr
  return expr
    .split('|')
    .map((branch) => {
      const b = branch.trim()
      if (b.startsWith('//')) return `.${b}`
      if (b.startsWith('/') && !b.startsWith('./')) return `.${b}`
      return b
    })
    .join(' | ')
}

function selectByXPath(doc: Document, contextNode: Node, rawExpr: string): Node[] {
  const stripped = rawExpr.replace(/^@?xpath:/i, '').trim()
  if (!stripped) return []
  const expr = scopeRelativeXPath(stripped, contextNode !== doc)
  try {
    const snap = doc.evaluate(expr, contextNode, null, XPathResult.ORDERED_NODE_SNAPSHOT_TYPE, null)
    const out: Node[] = []
    for (let i = 0; i < snap.snapshotLength; i++) {
      const node = snap.snapshotItem(i)
      if (node) out.push(node)
    }
    return out
  } catch {
    return []
  }
}

const ATTR_TOKEN_RE = /^(?:text|textNodes|ownText|html|all|href|src|srcset|content|title|alt|value|poster|style|id|class|name|rel|type|role|z-image-loader-url|aria-[a-z0-9_-]+|data-[a-z0-9_-]+)$/i

function extractValueFromDomSingle(doc: Document, scope: Element | Document, rawRule: string, content = false): string {
  const { core, transformed } = applyRegexReplace(rawRule)
  if (!core) return ''

  let value = ''
  if (/^@?xpath:|^\/\//i.test(core) || core.startsWith('./')) {
    const nodes = selectByXPath(doc, scope, core)
    // 若 XPath 指向属性（如 /@href、/@src、/@data-original），取首个非空值避免多 URL 换行拼坏
    if (nodes.length > 0 && nodes.every((n) => n instanceof Attr)) {
      const values = nodes.map((n) => (n as Attr).value.trim()).filter(Boolean)
      value = content ? values.join('\n') : values[0] ?? ''
    } else {
      value = nodes.map((n) => (n instanceof Attr ? n.value : content && n instanceof Element ? n.outerHTML : n.textContent ?? '').trim()).filter(Boolean).join('\n').trim()
    }
  } else {
    const tokens = core.replace(/^@?css:/i, '').split('@').map((t) => t.trim()).filter(Boolean)
    let attrMode = 'text'
    let selectorTokens = tokens
    if (tokens.length > 0 && ATTR_TOKEN_RE.test(tokens[tokens.length - 1])) {
      attrMode = tokens[tokens.length - 1].toLowerCase()
      selectorTokens = tokens.slice(0, -1)
    }

    const targets: Element[] = selectorTokens.length > 0
      ? selectElementsCss(scope, selectorTokens.join('@'))
      : (scope instanceof Element ? [scope] : [])

    if (targets.length > 0) {
      if (attrMode === 'html' || attrMode === 'all') {
        value = targets.map(el => attrMode === 'all' || (content && el.matches('video,audio,iframe,img,picture'))
          ? el.outerHTML : el.innerHTML).join('\n').trim()
      } else if (attrMode === 'owntext' || attrMode === 'textnodes') {
        value = targets
          .map((el) => Array.from(el.childNodes)
            .filter((n) => n.nodeType === Node.TEXT_NODE)
            .map((n) => n.textContent?.trim() ?? '')
            .filter(Boolean)
            .join(attrMode === 'textnodes' ? '\n' : ' '))
          .filter(Boolean)
          .join('\n')
          .trim()
      } else if (attrMode === 'text') {
        value = targets.map((el) => el.textContent?.trim() ?? '').filter(Boolean).join('\n').trim()
      } else {
        const values = targets.map((el) => el.getAttribute(attrMode)?.trim()).filter(Boolean)
        value = content ? values.join('\n') : values[0] ?? ''
      }
    }
  }

  return transformed ? transformed(value) : value
}

/** 支持 `ruleA || ruleB` 备选与 `ruleA && ruleB` 拼接 */
function extractValueFromDom(doc: Document, scope: Element | Document, rawRule?: string, content = false): string {
  if (!rawRule?.trim()) return ''
  const trimmed = rawRule.trim()
  if (trimmed.includes('||')) {
    for (const part of trimmed.split('||')) {
      const val = extractValueFromDom(doc, scope, part, content)
      if (val) return val
    }
    return ''
  }
  if (trimmed.includes('&&')) {
    return trimmed
      .split('&&')
      .map((part) => extractValueFromDomSingle(doc, scope, part, content))
      .filter(Boolean)
      .join('\n')
  }
  return extractValueFromDomSingle(doc, scope, trimmed, content)
}

function collectDescendantKey(node: unknown, key: string, out: unknown[], depth = 0): void {
  if (depth > 16 || !node || typeof node !== 'object') return
  if (Array.isArray(node)) {
    for (const item of node) collectDescendantKey(item, key, out, depth + 1)
    return
  }
  const obj = node as Record<string, unknown>
  if (key in obj && obj[key] !== undefined && obj[key] !== null) {
    out.push(obj[key])
  }
  for (const val of Object.values(obj)) {
    if (val && typeof val === 'object') collectDescendantKey(val, key, out, depth + 1)
  }
}

function evalJsonPath(root: unknown, rawPath: string): unknown[] {
  const cleaned = rawPath.replace(/^@?json:/i, '').trim()
  if (!cleaned || cleaned === '$') return [root]
  const body = cleaned.startsWith('$..')
    ? cleaned.slice(1)
    : cleaned.startsWith('$.')
      ? cleaned.slice(2)
      : cleaned.startsWith('$')
        ? cleaned.slice(1)
        : cleaned

  // 按 `..` 拆出递归下降段，再按 `.` 拆常规段
  const tokens: Array<{ recursive: boolean; seg: string }> = []
  let rest = body
  while (rest.length > 0) {
    if (rest.startsWith('..')) {
      rest = rest.slice(2)
      const nextSep = rest.search(/\./)
      if (nextSep < 0) {
        if (rest) tokens.push({ recursive: true, seg: rest })
        break
      }
      if (nextSep > 0) tokens.push({ recursive: true, seg: rest.slice(0, nextSep) })
      rest = rest.slice(nextSep)
    } else if (rest.startsWith('.')) {
      rest = rest.slice(1)
    } else {
      const nextSep = rest.search(/\./)
      if (nextSep < 0) {
        tokens.push({ recursive: false, seg: rest })
        break
      }
      tokens.push({ recursive: false, seg: rest.slice(0, nextSep) })
      rest = rest.slice(nextSep)
    }
  }

  let current: unknown[] = [root]

  for (const { recursive, seg } of tokens) {
    const match = seg.match(/^([^[]*)(?:\[(\*|-?\d+)\])?$/)
    if (!match) return []
    const [, key, bracket] = match
    const next: unknown[] = []
    for (const item of current) {
      let candidates: unknown[]
      if (recursive && key) {
        candidates = []
        collectDescendantKey(item, key, candidates)
      } else if (key) {
        if (Array.isArray(item)) {
          candidates = item
            .filter((el) => el && typeof el === 'object' && !Array.isArray(el))
            .map((el) => (el as Record<string, unknown>)[key])
            .filter((v) => v !== undefined && v !== null)
        } else if (item && typeof item === 'object') {
          const v = (item as Record<string, unknown>)[key]
          candidates = v !== undefined && v !== null ? [v] : []
        } else {
          candidates = []
        }
      } else {
        candidates = [item]
      }

      for (const val of candidates) {
        if (bracket === '*') {
          if (Array.isArray(val)) next.push(...val)
        } else if (bracket !== undefined) {
          if (Array.isArray(val)) {
            const i = Number.parseInt(bracket, 10)
            const pos = i < 0 ? val.length + i : i
            if (pos >= 0 && pos < val.length) next.push(val[pos])
          }
        } else if (val !== undefined && val !== null) {
          next.push(val)
        }
      }
    }
    current = next
    if (current.length === 0) break
  }
  return current
}

function extractJsonFieldSingle(item: unknown, rawRule: string, content = false): string {
  const { core, transformed } = applyRegexReplace(rawRule)
  const values = evalJsonPath(item, core)
  const primitives = (content ? values.flat() : values).filter((v) => typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean')
  const strVal = content ? primitives.join('\n') : String(primitives[0] ?? '').trim()
  return transformed ? transformed(strVal) : strVal
}

function extractJsonField(item: unknown, rawRule?: string, content = false): string {
  if (!rawRule?.trim()) return ''
  const trimmed = rawRule.trim()
  if (trimmed.includes('||')) {
    for (const part of trimmed.split('||')) {
      const val = extractJsonField(item, part, content)
      if (val) return val
    }
    return ''
  }
  if (trimmed.includes('&&')) {
    return trimmed
      .split('&&')
      .map((part) => extractJsonFieldSingle(item, part, content))
      .filter(Boolean)
      .join(' ')
  }
  return extractJsonFieldSingle(item, trimmed, content)
}

/* ==================== 受控 Legado 规则 JS 沙箱兼容层 ==================== */

export interface SourceLoginUiItem {
  name: string
  type: 'text' | 'password' | 'button'
  action?: string
  viewName?: string
}

export interface SourceExtensions {
  searchUrl?: string
  searchRules?: Pick<RssSourceRules, 'articles' | 'title' | 'link' | 'pubDate' | 'image' | 'description'>
  loginUrl?: string
  loginUi: SourceLoginUiItem[]
}

export interface RuleRuntimeContext {
  source: Pick<RssSource, 'id' | 'url' | 'name' | 'headerJson' | 'icon' | 'jsLib' | 'rawJson'>
  baseUrl: string
  bookUrl?: string
  page: number
  searchKey?: string
  vars: Map<string, string>
  cache: Map<string, string>
  loginInfo?: Record<string, string>
  resolvedHeaders?: Record<string, string>
  exploreDirty?: boolean
  lastScriptError?: string
  onToast?: (message: string) => void
  onOpenUrl?: (url: string) => void
  /** 可注入自定义 fetcher 供单测使用，默认走防 SSRF 的 fetchSubscriptionUrl */
  fetcher?: (specUrl: string, opts?: { headerJson?: string; headers?: Record<string, string>; method?: 'GET' | 'POST'; body?: string }) => Promise<{ status: number; finalUrl: string; body: string }>
}

export function createRuleRuntimeContext(
  source: Pick<RssSource, 'id' | 'url' | 'name' | 'headerJson' | 'icon' | 'jsLib' | 'rawJson'>,
  baseUrl?: string,
  page = 1,
): RuleRuntimeContext {
  return {
    source,
    baseUrl: baseUrl || source.url,
    page,
    vars: new Map(),
    cache: new Map(),
  }
}

const SOURCE_VARS_PREFIX = 'kairos:rss-vars:'

export function loadPersistedSourceVars(sourceId: string): Map<string, string> {
  const map = new Map<string, string>()
  if (!sourceId || typeof localStorage === 'undefined') return map
  try {
    const raw = localStorage.getItem(`${SOURCE_VARS_PREFIX}${sourceId}`)
    if (!raw) return map
    const parsed = JSON.parse(raw) as Record<string, unknown>
    if (parsed && typeof parsed === 'object') {
      for (const [k, v] of Object.entries(parsed)) {
        if (typeof v === 'string') map.set(k, v)
      }
    }
  } catch { /* ignore */ }
  return map
}

export function savePersistedSourceVars(sourceId: string, vars: Map<string, string>): void {
  if (!sourceId || typeof localStorage === 'undefined') return
  try {
    const obj: Record<string, string> = {}
    for (const [k, v] of vars.entries()) {
      if (k === '__source_var__' || k.startsWith('src:')) obj[k] = v
    }
    localStorage.setItem(`${SOURCE_VARS_PREFIX}${sourceId}`, JSON.stringify(obj))
  } catch { /* ignore */ }
}

/** 从 source.rules 或 rawJson 提取搜索规则与自定义登录/切线路面板配置 */
export function extractSourceExtensions(source: Pick<RssSource, 'rules' | 'rawJson'>): SourceExtensions {
  let raw: Record<string, unknown> = {}
  if (source.rawJson) {
    try {
      const parsed = JSON.parse(source.rawJson) as unknown
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        raw = parsed as Record<string, unknown>
      }
    } catch { /* ignore */ }
  }
  const strVal = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim() : undefined)
  const rawSearch = raw.ruleSearch && typeof raw.ruleSearch === 'object' && !Array.isArray(raw.ruleSearch)
    ? (raw.ruleSearch as Record<string, unknown>)
    : undefined

  const searchUrl = source.rules?.searchUrl ?? strVal(raw.searchUrl)
  const searchRules = source.rules?.search ?? (rawSearch && strVal(rawSearch.bookList)
    ? {
        articles: strVal(rawSearch.bookList),
        title: strVal(rawSearch.name),
        link: strVal(rawSearch.bookUrl),
        image: strVal(rawSearch.coverUrl),
        description: strVal(rawSearch.intro),
      }
    : undefined)
  const loginUrl = strVal(raw.loginUrl)
  const loginUi: SourceLoginUiItem[] = []
  const rawLoginUi = raw.loginUi
  let uiList: unknown[] = []
  if (Array.isArray(rawLoginUi)) {
    uiList = rawLoginUi
  } else if (typeof rawLoginUi === 'string' && rawLoginUi.trim().startsWith('[')) {
    try {
      const parsed = JSON.parse(rawLoginUi) as unknown
      if (Array.isArray(parsed)) uiList = parsed
    } catch { /* ignore */ }
  }
  for (const item of uiList) {
    if (!item || typeof item !== 'object') continue
    const obj = item as Record<string, unknown>
    const name = strVal(obj.name)
    const type = strVal(obj.type)?.toLowerCase()
    if (!name || (type !== 'text' && type !== 'password' && type !== 'button')) continue
    loginUi.push({
      name,
      type,
      action: strVal(obj.action),
      viewName: strVal(obj.viewName),
    })
  }
  return { searchUrl, searchRules, loginUrl, loginUi }
}

function getEffectiveJsLib(source: RuleRuntimeContext['source']): string {
  if (source.jsLib?.trim()) return source.jsLib
  if (!source.rawJson) return ''
  try {
    const parsed = JSON.parse(source.rawJson) as { jsLib?: unknown }
    return typeof parsed.jsLib === 'string' ? parsed.jsLib : ''
  } catch {
    return ''
  }
}

interface JsoupElem {
  [JSOUP_NODE]: Element | Document
  select: (css: string) => JsoupElems
  selectFirst: (css: string) => JsoupElem | null
  attr: (name: string) => string
  hasAttr: (name: string) => boolean
  text: () => string
  ownText: () => string
  html: () => string
  outerHtml: () => string
  tagName: () => string
  id: () => string
  className: () => string
  children: () => JsoupElems
  parent: () => JsoupElem | null
  toString: () => string
  valueOf: () => string
}

interface JsoupElems {
  readonly length: number
  size: () => number
  isEmpty: () => boolean
  get: (index: number) => JsoupElem | null
  first: () => JsoupElem | null
  last: () => JsoupElem | null
  select: (css: string) => JsoupElems
  selectFirst: (css: string) => JsoupElem | null
  attr: (name: string) => string
  text: () => string
  ownText: () => string
  html: () => string
  outerHtml: () => string
  eachText: () => string[]
  toArray: () => JsoupElem[]
  toString: () => string
  [Symbol.iterator]: () => Iterator<JsoupElem>
}

function isJsoupElem(v: unknown): v is JsoupElem {
  return typeof v === 'object' && v !== null && JSOUP_NODE in v
}

/** 轻量 Jsoup 兼容适配器：支持绝大多数 Legado 脚本使用的 Packages.org.jsoup.Jsoup.parse(...) */
function createJsoupAdapter() {
  const wrapEl = (node: Element | Document, baseUrl: string): JsoupElem => ({
    [JSOUP_NODE]: node,
    select(css: string) {
      let matched: Element[] = []
      try {
        if (node instanceof Element && node.matches(css)) matched.push(node)
        for (const el of Array.from(node.querySelectorAll(css))) {
          if (!matched.includes(el)) matched.push(el)
        }
      } catch {
        matched = []
      }
      return wrapList(matched, baseUrl)
    },
    selectFirst(css: string) {
      return this.select(css).first()
    },
    attr(name: string) {
      if (!(node instanceof Element)) return ''
      const abs = name.startsWith('abs:')
      const key = abs ? name.slice(4) : name
      const raw = node.getAttribute(key) ?? ''
      return abs && raw ? resolveUrl(raw, baseUrl) : raw
    },
    hasAttr(name: string) {
      return node instanceof Element ? node.hasAttribute(name) : false
    },
    text() {
      return (node instanceof Document ? node.body?.textContent : node.textContent)?.trim() ?? ''
    },
    ownText() {
      if (!(node instanceof Element)) return ''
      return Array.from(node.childNodes)
        .filter((n) => n.nodeType === Node.TEXT_NODE)
        .map((n) => n.textContent ?? '')
        .join(' ')
        .trim()
    },
    html() {
      return node instanceof Element ? node.innerHTML : node.documentElement?.innerHTML ?? ''
    },
    outerHtml() {
      return node instanceof Element ? node.outerHTML : node.documentElement?.outerHTML ?? ''
    },
    tagName() {
      return node instanceof Element ? node.tagName.toLowerCase() : '#root'
    },
    id() {
      return node instanceof Element ? node.id : ''
    },
    className() {
      return node instanceof Element ? node.className : ''
    },
    children() {
      return wrapList(node instanceof Element ? Array.from(node.children) : [], baseUrl)
    },
    parent() {
      return node instanceof Element && node.parentElement ? wrapEl(node.parentElement, baseUrl) : null
    },
    toString() {
      return this.outerHtml()
    },
    valueOf() {
      return this.outerHtml()
    },
  })

  const wrapList = (els: Element[], baseUrl: string): JsoupElems => {
    const wrapped = els.map((e) => wrapEl(e, baseUrl))
    return {
      get length() { return wrapped.length },
      size: () => wrapped.length,
      isEmpty: () => wrapped.length === 0,
      get: (i: number) => wrapped[i] ?? null,
      first: () => wrapped[0] ?? null,
      last: () => wrapped[wrapped.length - 1] ?? null,
      select(css: string) {
        const merged: Element[] = []
        for (const el of els) {
          try {
            if (el.matches(css) && !merged.includes(el)) merged.push(el)
            for (const sub of Array.from(el.querySelectorAll(css))) {
              if (!merged.includes(sub)) merged.push(sub)
            }
          } catch { /* ignore */ }
        }
        return wrapList(merged, baseUrl)
      },
      selectFirst(css: string) {
        return this.select(css).first()
      },
      attr: (name: string) => wrapped[0]?.attr(name) ?? '',
      text: () => wrapped.map((w) => w.text()).filter(Boolean).join(' '),
      ownText: () => wrapped.map((w) => w.ownText()).filter(Boolean).join(' '),
      html: () => wrapped.map((w) => w.html()).join('\n'),
      outerHtml: () => wrapped.map((w) => w.outerHtml()).join('\n'),
      eachText: () => wrapped.map((w) => w.text()),
      toArray: () => wrapped,
      toString: () => wrapped.map((w) => w.outerHtml()).join('\n'),
      [Symbol.iterator]: () => wrapped[Symbol.iterator](),
    }
  }

  return {
    parse(html: string, baseUrl = '') {
      const doc = new DOMParser().parseFromString(String(html ?? ''), 'text/html')
      return wrapEl(doc, String(baseUrl || ''))
    },
    wrapEl,
    wrapList,
  }
}

/** 拆出规则中的 `<js>...</js>` 或 `@js:...` 后缀脚本 */
function splitRuleAndJs(rawRule: string): { prefix: string; jsBlocks: string[] } {
  const jsBlocks: string[] = []
  let rest = rawRule.trim()

  // 1) 提取 <js>...</js>
  rest = rest.replace(/<js>([\s\S]*?)<\/js>/gi, (_, code: string) => {
    jsBlocks.push(code.trim())
    return ''
  }).trim()

  // 2) 提取 @js:...
  const atJsIdx = rest.search(/@js:/i)
  if (atJsIdx >= 0) {
    jsBlocks.push(rest.slice(atJsIdx + 4).trim())
    rest = rest.slice(0, atJsIdx).trim()
  }

  return { prefix: rest, jsBlocks }
}

function base64DecodeBytesSafe(input: string): Uint8Array {
  try {
    const bin = atob(input.replace(/\s+/g, ''))
    return Uint8Array.from(bin, (c) => c.charCodeAt(0))
  } catch {
    return new TextEncoder().encode(input)
  }
}

class JavaByteArray extends Uint8Array {
  override toString(): string {
    return new TextDecoder('utf-8').decode(this)
  }
}

function JavaLangString(this: unknown, val: unknown, charset?: unknown): unknown {
  let decoded: string
  if (val instanceof Uint8Array) {
    const enc = typeof charset === 'string' && charset.trim() ? charset.trim().toLowerCase() : 'utf-8'
    try {
      decoded = new TextDecoder(enc).decode(val)
    } catch {
      decoded = new TextDecoder('utf-8').decode(val)
    }
  } else {
    decoded = val === undefined || val === null ? '' : String(val)
  }
  if (new.target) {
    return new String(decoded)
  }
  return decoded
}

function base64DecodeSafe(input: string): string {
  try {
    return new TextDecoder('utf-8').decode(base64DecodeBytesSafe(input))
  } catch {
    return input
  }
}

function base64EncodeSafe(input: string | Uint8Array): string {
  try {
    const bytes = input instanceof Uint8Array ? input : new TextEncoder().encode(input)
    let bin = ''
    for (const b of bytes) bin += String.fromCharCode(b)
    return btoa(bin)
  } catch {
    return String(input ?? '')
  }
}

function hexDecodeSafe(hex: string): string {
  try {
    const clean = hex.replace(/\s+/g, '')
    const bytes = new Uint8Array(clean.length / 2)
    for (let i = 0; i < bytes.length; i++) {
      bytes[i] = Number.parseInt(clean.slice(i * 2, i * 2 + 2), 16)
    }
    return new TextDecoder('utf-8').decode(bytes)
  } catch {
    return hex
  }
}

async function runSandboxedJs(
  code: string,
  initialResult: unknown,
  ctx: RuleRuntimeContext,
  scopeNode?: { doc?: Document; el?: Element | Document; json?: unknown },
): Promise<unknown> {
  if (!code.trim() || code.length > 128_000) return initialResult
  ctx.lastScriptError = undefined

  let contentHtml = typeof initialResult === 'string' ? initialResult : ''
  let contentDoc: Document | undefined = scopeNode?.doc
  let contentScope: Element | Document | undefined = scopeNode?.el
  let contentJson: unknown = scopeNode?.json
  let currentBase = ctx.baseUrl

  const ensureDom = (): { doc: Document; scope: Element | Document } => {
    if (contentDoc && contentScope) return { doc: contentDoc, scope: contentScope }
    const parser = new DOMParser()
    const d = parser.parseFromString(contentHtml || '', 'text/html')
    contentDoc = d
    contentScope = d
    return { doc: d, scope: d }
  }

  const jsoup = createJsoupAdapter()

  // 常用 Java 标准库轻量兼容层（支持黑料网 / 啪啪TV 等高级源的 `new Packages.java.util.ArrayList()` / `java.util.Base64` / `new java.lang.String(...)` 等写法）
  class JavaArrayList {
    private readonly items: unknown[] = []
    constructor(initial?: Iterable<unknown>) {
      if (initial && typeof (initial as Iterable<unknown>)[Symbol.iterator] === 'function') {
        for (const x of initial) this.items.push(x)
      }
    }
    add(v: unknown) { this.items.push(v); return true }
    addAll(col: unknown) {
      const arr = col instanceof JavaArrayList ? col.toArray() : Array.isArray(col) ? col : []
      for (const x of arr) this.items.push(x)
      return true
    }
    get(i: number) { return this.items[i] }
    set(i: number, v: unknown) { const prev = this.items[i]; this.items[i] = v; return prev }
    remove(i: number) { return this.items.splice(i, 1)[0] }
    size() { return this.items.length }
    isEmpty() { return this.items.length === 0 }
    contains(v: unknown) { return this.items.includes(v) }
    clear() { this.items.length = 0 }
    toArray() { return [...this.items] }
    [Symbol.iterator]() { return this.items[Symbol.iterator]() }
  }

  class JavaHashMap {
    private readonly map = new Map<string, unknown>()
    put(k: unknown, v: unknown) { const ks = String(k); const prev = this.map.get(ks); this.map.set(ks, v); return prev ?? null }
    get(k: unknown) { return this.map.get(String(k)) ?? null }
    containsKey(k: unknown) { return this.map.has(String(k)) }
    remove(k: unknown) { const ks = String(k); const prev = this.map.get(ks); this.map.delete(ks); return prev ?? null }
    size() { return this.map.size }
    isEmpty() { return this.map.size === 0 }
    clear() { this.map.clear() }
    keySet() { return new JavaArrayList(this.map.keys()) }
  }

  class JavaHashSet {
    private readonly set = new Set<unknown>()
    add(v: unknown) { const had = this.set.has(v); this.set.add(v); return !had }
    contains(v: unknown) { return this.set.has(v) }
    remove(v: unknown) { return this.set.delete(v) }
    size() { return this.set.size }
    isEmpty() { return this.set.size === 0 }
    clear() { this.set.clear() }
    toArray() { return [...this.set] }
  }

  const packagesApi = {
    org: { jsoup: { Jsoup: jsoup } },
    java: {
      util: {
        ArrayList: JavaArrayList,
        LinkedList: JavaArrayList,
        HashMap: JavaHashMap,
        LinkedHashMap: JavaHashMap,
        HashSet: JavaHashSet,
        LinkedHashSet: JavaHashSet,
        Base64: {
          getDecoder: () => ({ decode: (s: string) => new JavaByteArray(base64DecodeBytesSafe(String(s ?? ''))) }),
          getEncoder: () => ({ encodeToString: (s: string | Uint8Array) => base64EncodeSafe(s) }),
        },
      },
      lang: {
        String: JavaLangString,
        Thread: {
          sleep: () => undefined,
        },
      },
      net: {
        URLEncoder: { encode: (s: string) => encodeURIComponent(String(s ?? '')) },
        URLDecoder: { decode: (s: string) => { try { return decodeURIComponent(String(s ?? '')) } catch { return String(s ?? '') } } },
      },
    },
  }

  const doFetchResp = async (
    rawTarget: string,
    overrideMethod?: 'GET' | 'POST',
    overrideBody?: string,
    extraHeaders?: Record<string, string>,
  ): Promise<{ status: number; finalUrl: string; body: string }> => {
    const spec = parseLegadoRequestSpec(rawTarget, currentBase, ctx.page)
    if (!spec) return { status: 0, finalUrl: currentBase, body: '' }
    const method = overrideMethod ?? spec.method
    const body = overrideBody ?? spec.body
    const headers = {
      ...(ctx.resolvedHeaders ?? {}),
      ...(spec.headers ?? {}),
      ...(extraHeaders ?? {}),
    }
    const fn = ctx.fetcher ?? fetchSubscriptionUrl
    return fn(spec.url, {
      headerJson: ctx.resolvedHeaders ? undefined : ctx.source.headerJson,
      headers: Object.keys(headers).length ? headers : undefined,
      method,
      body,
    })
  }

  const doFetch = async (
    rawTarget: string,
    overrideMethod?: 'GET' | 'POST',
    overrideBody?: string,
    extraHeaders?: Record<string, string>,
  ): Promise<string> => (await doFetchResp(rawTarget, overrideMethod, overrideBody, extraHeaders)).body

  const toHeaderMap = (raw: unknown): Record<string, string> | undefined => {
    if (!raw || typeof raw !== 'object') return undefined
    const out: Record<string, string> = {}
    for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
      if (v !== undefined && v !== null) out[k] = String(v)
    }
    return out
  }

  const javaApi = {
    util: packagesApi.java.util,
    lang: packagesApi.java.lang,
    net: packagesApi.java.net,
    ajax: (u: string) => doFetch(String(u ?? '')),
    post: async (u: string, b?: string, h?: Record<string, unknown>) => {
      const resp = await doFetchResp(String(u ?? ''), 'POST', b ? String(b) : '', toHeaderMap(h))
      return { body: () => resp.body, statusCode: () => resp.status, url: () => resp.finalUrl }
    },
    connect: (u: string, h?: Record<string, unknown>) => doFetch(String(u ?? ''), undefined, undefined, toHeaderMap(h)),
    getWebViewUA: () => DEFAULT_RULE_UA,
    /** 兼容线路测速类订阅源调用的 java.webView(...)：避免阻塞崩溃，返回安全降级结果 */
    webView: (htmlOrNull: unknown, _url?: string, _js?: string) => {
      const s = String(htmlOrNull ?? '')
      // 探测是否为多线路延时测速脚本（如 AI风月 / AI女友），返回占位数组让全部线路立即可见可点
      const arrMatch = s.match(/checkUrls\s*\(\s*(\[[\s\S]*?\])\s*\)|targets\s*=\s*(\[[\s\S]*?\])/)
      if (arrMatch) {
        try {
          const urls = JSON.parse(arrMatch[1] || arrMatch[2] || '[]') as unknown[]
          return JSON.stringify(urls.map(() => 200))
        } catch { /* ignore */ }
      }
      return '[]'
    },
    startBrowserAwait: () => ({ body: () => '' }),
    startBrowser: (u?: unknown) => {
      const target = String(u ?? '').trim()
      if (/^https?:\/\//i.test(target)) ctx.onOpenUrl?.(target)
    },
    openUrl: (u?: unknown) => {
      const target = String(u ?? '').trim()
      if (/^https?:\/\//i.test(target)) ctx.onOpenUrl?.(target)
    },
    put: (k: string, v: unknown) => {
      const s = v === undefined || v === null ? '' : String(v)
      ctx.vars.set(String(k), s)
      return s
    },
    get: (k: string, headers?: Record<string, unknown>) => {
      if (headers !== undefined && /^https?:\/\//i.test(String(k ?? ''))) {
        return doFetchResp(String(k), 'GET', undefined, toHeaderMap(headers)).then((resp) => ({
          body: () => resp.body,
          statusCode: () => resp.status,
          url: () => resp.finalUrl,
        }))
      }
      return ctx.vars.get(String(k)) ?? ''
    },
    setContent: (val: unknown, nextBase?: string) => {
      if (nextBase) currentBase = String(nextBase)
      if (typeof val === 'string') {
        contentHtml = val
        contentDoc = undefined
        contentScope = undefined
        if (val.trim().startsWith('{') || val.trim().startsWith('[')) {
          try { contentJson = JSON.parse(val) } catch { contentJson = undefined }
        }
      } else if (isJsoupElem(val)) {
        const node = val[JSOUP_NODE]
        contentDoc = node instanceof Document ? node : (node.ownerDocument ?? undefined)
        contentScope = node
        contentHtml = val.outerHtml()
      } else {
        contentJson = val
      }
    },
    getString: (rule: string, targetOrIsUrl?: unknown, isUrlFlag?: unknown) => {
      const r = String(rule ?? '').trim()
      if (!r) return ''
      const isUrl = targetOrIsUrl === true || isUrlFlag === true
      let out = ''
      if (targetOrIsUrl !== undefined && targetOrIsUrl !== null && typeof targetOrIsUrl !== 'boolean') {
        if (isJsoupElem(targetOrIsUrl)) {
          const node = targetOrIsUrl[JSOUP_NODE]
          const ownerDoc = node instanceof Document ? node : node.ownerDocument
          out = ownerDoc ? extractValueFromDom(ownerDoc, node, r) : ''
        } else if (typeof targetOrIsUrl === 'string' && targetOrIsUrl.trim().startsWith('<')) {
          const parsedDoc = new DOMParser().parseFromString(targetOrIsUrl, 'text/html')
          out = extractValueFromDom(parsedDoc, parsedDoc.body.firstElementChild ?? parsedDoc.body, r)
        } else if (typeof targetOrIsUrl === 'object') {
          out = extractJsonField(targetOrIsUrl, r)
        }
      } else if (contentJson !== undefined && !/^@?(?:css|xpath):|^\/\//i.test(r)) {
        out = extractJsonField(contentJson, r)
      } else {
        const { doc, scope } = ensureDom()
        out = extractValueFromDom(doc, scope, r)
      }
      return isUrl && out ? resolveUrl(out, currentBase) : out
    },
    getStringList: (rule: string, targetOrIsUrl?: unknown, isUrlFlag?: unknown) => {
      const val = javaApi.getString(rule, targetOrIsUrl, isUrlFlag)
      return val ? val.split('\n').filter(Boolean) : []
    },
    getElements: (rule: string) => {
      const { doc, scope } = ensureDom()
      const r = String(rule ?? '').trim()
      if (/^@?xpath:|^\/\//i.test(r)) {
        const els = selectByXPath(doc, scope, r).filter((n): n is Element => n instanceof Element)
        return jsoup.wrapList(els, currentBase)
      }
      return jsoup.wrapList(selectElementsCss(scope, r), currentBase)
    },
    base64Decode: (s: string) => base64DecodeSafe(String(s ?? '')),
    base64Encode: (s: string) => base64EncodeSafe(String(s ?? '')),
    hexDecodeToString: (s: string) => hexDecodeSafe(String(s ?? '')),
    encodeURI: (s: string) => encodeURIComponent(String(s ?? '')),
    decodeURI: (s: string) => {
      try { return decodeURIComponent(String(s ?? '')) } catch { return String(s ?? '') }
    },
    toURL: (u: string, b?: string) => resolveUrl(String(u ?? ''), b ? String(b) : currentBase),
    timeFormat: (ts: number | string) => {
      const n = Number(ts)
      if (!Number.isFinite(n)) return ''
      const ms = n < 1e12 ? n * 1000 : n
      return new Date(ms).toLocaleString('zh-CN', { hour12: false })
    },
    t2s: (s: string) => String(s ?? ''),
    s2t: (s: string) => String(s ?? ''),
    refreshExplore: () => { ctx.exploreDirty = true },
    reLoginView: () => undefined,
    log: () => undefined,
    toast: (msg?: unknown) => {
      const s = String(msg ?? '').trim()
      if (s) ctx.onToast?.(s)
    },
    longToast: (msg?: unknown) => {
      const s = String(msg ?? '').trim()
      if (s) ctx.onToast?.(s)
    },
  }

  const sourceApi = {
    sourceUrl: ctx.source.url,
    sourceName: ctx.source.name,
    sourceIcon: ctx.source.icon ?? '',
    getKey: () => ctx.source.url,
    getTag: () => ctx.source.name,
    get: (k: string) => ctx.vars.get(`src:${k}`) ?? '',
    put: (k: string, v: unknown) => {
      const s = v === undefined || v === null ? '' : String(v)
      ctx.vars.set(`src:${k}`, s)
      return s
    },
    getVariable: () => ctx.vars.get('__source_var__') ?? '',
    setVariable: (v: unknown) => { ctx.vars.set('__source_var__', String(v ?? '')) },
    getLoginInfo: () => JSON.stringify(ctx.loginInfo ?? {}),
    getLoginInfoMap: () => ({ ...(ctx.loginInfo ?? {}) }),
    getLoginHeader: () => '',
    getLoginHeaderMap: () => ({}),
    getHeaderMap: () => ({ ...(ctx.resolvedHeaders ?? parseSafeHeaders(ctx.source.headerJson)) }),
    refreshExplore: () => { ctx.exploreDirty = true },
  }

  const cacheApi = {
    get: (k: string) => ctx.cache.get(String(k)) ?? null,
    put: (k: string, v: unknown) => { ctx.cache.set(String(k), String(v ?? '')) },
    delete: (k: string) => { ctx.cache.delete(String(k)) },
  }

  const cookieApi = {
    getCookie: () => '',
    getKey: () => '',
    removeCookie: () => undefined,
  }

  const jsLibCode = getEffectiveJsLib(ctx.source)
  const bookApi = {
    name: '',
    author: '',
    coverUrl: '',
    type: 0,
    bookUrl: ctx.bookUrl || currentBase,
    tocUrl: '',
    getVariable: (k: string) => ctx.vars.get(`book:${k}`) ?? '',
    putVariable: (k: string, v: unknown) => {
      const s = v === undefined || v === null ? '' : String(v)
      ctx.vars.set(`book:${k}`, s)
      return s
    },
    refreshTocUrl: () => undefined,
  }

  // 用局部沙箱对象承载 jsLib 里的隐式全局变量（如 `datas = [...]`），绝不泄漏到真实 window
  const sandboxScope: Record<string, unknown> = {
    result: initialResult,
    src: initialResult,
    baseUrl: currentBase,
    page: ctx.page,
    key: ctx.searchKey ?? '',
    chapter: { url: currentBase, title: '' },
    java: javaApi,
    source: sourceApi,
    book: bookApi,
    cache: cacheApi,
    cookie: cookieApi,
    Packages: packagesApi,
    org: packagesApi.org,
    Jsoup: jsoup,
  }

  // 仅放行纯 JS 标准内置对象，屏蔽一切宿主/浏览器危险全局
  const safeBuiltins: Record<string, unknown> = {
    Object, Array, String, Number, Boolean, Math, Date, RegExp, JSON,
    Map, Set, WeakMap, WeakSet, Promise, Error, TypeError, RangeError, SyntaxError,
    parseInt, parseFloat, isNaN, isFinite, NaN, Infinity, undefined,
    encodeURI, decodeURI, encodeURIComponent, decodeURIComponent, escape, unescape, atob, btoa,
    URL, URLSearchParams, Int8Array, Uint8Array, TextEncoder, TextDecoder,
    console: { log: () => {}, warn: () => {}, error: () => {} },
  }

  const fullScript = jsLibCode ? `${jsLibCode};\n${code}` : code
  try {
    const out = await runAstSandboxedJs(fullScript, {
      scope: sandboxScope,
      builtins: safeBuiltins,
      thisArg: sandboxScope,
    })
    if (out !== undefined) return out
    return sandboxScope.result !== initialResult ? sandboxScope.result : initialResult
  } catch (err) {
    ctx.lastScriptError = err instanceof Error ? err.message : String(err)
    return initialResult
  }
}

/** 支持规则字段中的 `{{expr}}` 插值（如 `https://site.com/v/{{$.id}}` 或 `{{java.get('k')}}`） */
async function interpolateTemplates(
  raw: string,
  itemValue: unknown,
  ctx: RuleRuntimeContext,
  scopeNode?: { doc?: Document; el?: Element | Document; json?: unknown },
): Promise<string> {
  if (!raw.includes('{{')) return raw
  const expanded = expandPageTemplate(raw, ctx.page)
  const matches = Array.from(expanded.matchAll(/\{\{([\s\S]+?)\}\}/g))
  if (matches.length === 0) return expanded

  let out = expanded
  for (const m of matches) {
    const expr = m[1].trim()
    let replacement = ''
    if (scopeNode?.json !== undefined && (expr.startsWith('$') || expr.startsWith('@json:'))) {
      replacement = extractJsonField(scopeNode.json, expr)
    } else if (scopeNode?.doc && scopeNode?.el && (/^(@css:|@xpath:|\/\/|class\.|id\.|tag\.)/i.test(expr) || expr.includes('@'))) {
      replacement = extractValueFromDom(scopeNode.doc, scopeNode.el, expr)
    } else {
      const evaluated = await runSandboxedJs(expr, itemValue, ctx, scopeNode)
      replacement = evaluated === null || evaluated === undefined ? '' : String(evaluated)
    }
    out = out.replace(m[0], replacement)
  }
  return out
}

async function evalFieldRuleAsync(
  rawRule: string | undefined,
  ctx: RuleRuntimeContext,
  target: { doc?: Document; el?: Element | Document; json?: unknown; rawValue: unknown },
): Promise<string> {
  if (!rawRule?.trim()) return ''
  const { prefix, jsBlocks } = splitRuleAndJs(rawRule)

  let current: unknown = target.rawValue
  if (prefix) {
    if (prefix.includes('{{') && !prefix.startsWith('$') && !prefix.startsWith('@')) {
      current = await interpolateTemplates(prefix, target.rawValue, ctx, target)
    } else if (target.json !== undefined && !/^@?(?:css|xpath):|^\/\//i.test(prefix)) {
      // 响应条目本身为 JSON 时，兼容省略 `$.` 的裸字段路径（如 `title` / `data.url`）
      current = extractJsonField(target.json, prefix)
    } else if (target.doc && target.el) {
      current = extractValueFromDom(target.doc, target.el, prefix)
    }
  }

  for (const code of jsBlocks) {
    current = await runSandboxedJs(code, current, ctx, target)
  }

  if (current === null || current === undefined) return ''
  if (jsBlocks.length > 0 && !prefix && current === target.rawValue && isJsoupElem(current)) {
    return ''
  }
  const strOut = typeof current === 'string' ? current.trim() : String(current).trim()
  return strOut.includes('{{') ? interpolateTemplates(strOut, target.rawValue, ctx, target) : strOut
}

/** 解析动态 `header`（支持静态 JSON 以及 `@js:` / `<js>` 动态生成请求头，如啪啪TV） */
export async function resolveSourceHeadersAsync(
  source: Pick<RssSource, 'id' | 'url' | 'name' | 'headerJson' | 'icon' | 'jsLib' | 'rawJson'>,
  ctx?: RuleRuntimeContext,
): Promise<Record<string, string>> {
  const raw = source.headerJson?.trim()
  if (!raw) return {}
  if (ctx?.resolvedHeaders) return ctx.resolvedHeaders
  if (!/^@js:|<js>/i.test(raw)) {
    const parsed = parseSafeHeaders(raw)
    if (ctx) ctx.resolvedHeaders = parsed
    return parsed
  }
  const runtime = ctx ?? createRuleRuntimeContext(source, source.url, 1)
  const { jsBlocks } = splitRuleAndJs(raw)
  let out: unknown = ''
  for (const code of jsBlocks) {
    out = await runSandboxedJs(code, out, runtime)
  }
  const serialized = typeof out === 'string' ? out : out && typeof out === 'object' ? JSON.stringify(out) : ''
  const parsed = parseSafeHeaders(serialized)
  if (ctx) ctx.resolvedHeaders = parsed
  return parsed
}

/** 异步解析 Legado 请求串（支持 `@js:` / `<js>` 动态地址、`{{key}}` 搜索关键词与 `{{page == 1 ? ...}}` 分页表达式） */
export async function resolveLegadoRequestSpecAsync(
  rawSpec: string,
  baseUrl: string,
  page: number,
  ctx: RuleRuntimeContext,
  searchKey?: string,
): Promise<LegadoRequestSpec | null> {
  const trimmed = rawSpec.trim()
  if (!trimmed) return null
  const prevPage = ctx.page
  const prevKey = ctx.searchKey
  ctx.page = Math.max(1, Math.floor(page))
  if (searchKey !== undefined) ctx.searchKey = searchKey

  try {
    let working = trimmed
    if (/^@js:|<js>/i.test(working)) {
      const { jsBlocks } = splitRuleAndJs(working)
      let out: unknown = ''
      for (const code of jsBlocks) {
        out = await runSandboxedJs(code, out, ctx)
      }
      working = typeof out === 'string' ? out.trim() : out ? String(out).trim() : ''
      if (!working) return null
    }

    if (searchKey !== undefined && working.includes('{{')) {
      working = working.replace(/\{\{\s*key\s*\}\}/gi, encodeURIComponent(searchKey))
    }

    working = expandPageTemplate(working, ctx.page)

    if (working.includes('{{')) {
      const matches = Array.from(working.matchAll(/\{\{([\s\S]+?)\}\}/g))
      for (const m of matches) {
        const expr = m[1].trim()
        const evaluated = await runSandboxedJs(expr, '', ctx)
        working = working.replace(m[0], evaluated === null || evaluated === undefined ? '' : String(evaluated))
      }
    }

    return parseLegadoRequestSpec(working, baseUrl, ctx.page)
  } finally {
    ctx.page = prevPage
    ctx.searchKey = prevKey
  }
}

/** 执行 Legado `loginUi` 按钮动作（如切线路、测速、切换搜索类型） */
export async function runSourceLoginActionAsync(
  source: Pick<RssSource, 'id' | 'url' | 'name' | 'headerJson' | 'icon' | 'jsLib' | 'rawJson' | 'rules'>,
  actionCode: string,
  ctx: RuleRuntimeContext,
  loginInfo?: Record<string, string>,
): Promise<unknown> {
  const ext = extractSourceExtensions(source)
  if (loginInfo) ctx.loginInfo = { ...loginInfo }
  const code = ext.loginUrl ? `${ext.loginUrl}\n${actionCode}` : actionCode
  return runSandboxedJs(code, '', ctx)
}

/** 评估 Legado `loginUi` 按钮的动态 `viewName`（如显示已测速线路名称） */
export async function evalSourceLoginViewNameAsync(
  source: Pick<RssSource, 'id' | 'url' | 'name' | 'headerJson' | 'icon' | 'jsLib' | 'rawJson' | 'rules'>,
  viewNameCode: string,
  ctx: RuleRuntimeContext,
): Promise<string> {
  const out = await runSourceLoginActionAsync(source, viewNameCode, ctx)
  return typeof out === 'string' ? out.trim() : out ? String(out).trim() : ''
}

/** 解析动态 `sortUrl`（同时支持静态 `名称::URL`、`{{source.get(...) || '...'}}` 模板和 `@js:` / `<js>` 动态生成分类） */
export async function resolveSortCategoriesAsync(
  source: Pick<RssSource, 'id' | 'url' | 'name' | 'headerJson' | 'icon' | 'jsLib' | 'rawJson' | 'sortUrl'>,
  ctx?: RuleRuntimeContext,
): Promise<SortCategory[]> {
  let raw = source.sortUrl?.trim()
  if (!raw) return []
  const runtime = ctx ?? createRuleRuntimeContext(source, source.url, 1)

  if (/^@js:|<js>/i.test(raw)) {
    const { jsBlocks } = splitRuleAndJs(raw)
    let out: unknown = ''
    for (const code of jsBlocks) {
      out = await runSandboxedJs(code, out, runtime)
    }
    raw = Array.isArray(out) ? JSON.stringify(out) : typeof out === 'string' ? out.trim() : ''
    if (!raw) return []
  }

  // 展开 sortUrl 里不含 page 的 Legado JS 表达式（如 `{{source.get('yz_host')+''||'https://youzidj.com'}}`），
  // 含 page 的表达式（如 `{{page == 1 ? '' : '?p=' + page}}`）必须保留到分页请求时再动态求值！
  if (raw.includes('{{')) {
    const matches = Array.from(raw.matchAll(/\{\{([\s\S]+?)\}\}/g))
    for (const m of matches) {
      const expr = m[1].trim()
      if (/\bpage\b/i.test(expr)) continue
      const evaluated = await runSandboxedJs(expr, '', runtime)
      if (evaluated !== undefined && evaluated !== null) {
        raw = raw.replace(m[0], String(evaluated))
      }
    }
  }

  return parseSortUrls(raw, source.url)
}

/** 当源规则的 ruleTitle 因目标站改版/混淆类名而取空时，从已命中的卡片元素智能提取标题兜底 */
function fallbackTitleFromElement(el: Element): string {
  const heading = el.querySelector('h1, h2, h3, h4, bdi, [class*="title"], [class*="name"]')
  const headingText = heading?.textContent?.replace(/\s+/g, ' ').trim()
  if (headingText && headingText.length >= 2) return headingText

  const linkEl = el.matches('a[href]') ? el : el.querySelector('a[href]')
  const attrTitle = linkEl?.getAttribute('title')?.trim() || el.querySelector('img[alt]')?.getAttribute('alt')?.trim()
  if (attrTitle && attrTitle.length >= 2) return attrTitle

  if (linkEl) {
    // 从主链接内找最长的非短标签/非时长文本块
    const candidates: string[] = []
    const walker = linkEl.ownerDocument.createTreeWalker(linkEl, NodeFilter.SHOW_TEXT)
    let node: Node | null
    while ((node = walker.nextNode())) {
      const txt = node.textContent?.replace(/\s+/g, ' ').trim() ?? ''
      if (txt.length >= 4 && !/^\d{1,2}:\d{2}(?::\d{2})?$/.test(txt) && !/^(?:HD|4K|VIP|NEW|91)$/i.test(txt)) {
        candidates.push(txt)
      }
    }
    candidates.sort((a, b) => b.length - a.length)
    if (candidates[0]) return candidates[0]
  }

  return ''
}

/** 同步版规则列表解析（用于纯 CSS / XPath / JSONPath 无脚本场景与单测） */
export function parseRuleArticles(body: string, baseUrl: string, rules?: RssSourceRules): RssArticleItem[] {
  const trimmed = body.trim()
  if (!trimmed) return []

  if (/<(?:rss|feed|rdf:RDF)\b/i.test(trimmed.slice(0, 1024))) {
    const feedItems = parseFeedText(trimmed, baseUrl)
    if (feedItems.length > 0) return feedItems
  }

  if (!rules?.articles) return []

  if ((trimmed.startsWith('{') || trimmed.startsWith('[')) && (rules.articles.startsWith('$') || rules.articles.startsWith('@json:'))) {
    try {
      const json = JSON.parse(trimmed) as unknown
      const rawNodes = evalJsonPath(json, rules.articles)
      const list = rawNodes.length === 1 && Array.isArray(rawNodes[0]) ? rawNodes[0] : rawNodes
      return list
        .map((node, idx): RssArticleItem | null => {
          const title = extractJsonField(node, rules.title)
          const link = resolveUrl(extractJsonField(node, rules.link), baseUrl) || baseUrl
          if (!title) return null
          return {
            id: stableItemId(link, title, idx),
            title,
            link,
            pubDate: extractJsonField(node, rules.pubDate) || undefined,
            image: resolveUrl(extractJsonField(node, rules.image), baseUrl) || undefined,
            description: extractJsonField(node, rules.description) || undefined,
          }
        })
        .filter((x): x is RssArticleItem => x !== null)
    } catch {
      return []
    }
  }

  const parser = new DOMParser()
  const doc = parser.parseFromString(trimmed, 'text/html')
  const { core: listExpr } = applyRegexReplace(rules.articles)

  const elements: Element[] = /^@xpath:|^\/\//i.test(listExpr)
    ? selectByXPath(doc, doc, listExpr).filter((n): n is Element => n instanceof Element)
    : selectElementsCss(doc, listExpr)

  return elements
    .map((el, idx): RssArticleItem | null => {
      const title = extractValueFromDom(doc, el, rules.title)
      const rawLink = extractValueFromDom(doc, el, rules.link)
      const link = resolveUrl(rawLink, baseUrl) || baseUrl
      if (!title) return null
      const rawImg = extractValueFromDom(doc, el, rules.image)
      const pubDate = extractValueFromDom(doc, el, rules.pubDate) || undefined
      const desc = extractValueFromDom(doc, el, rules.description) || undefined
      return {
        id: stableItemId(link, title, idx),
        title,
        link,
        pubDate,
        image: resolveUrl(rawImg, baseUrl) || undefined,
        description: desc ? stripTags(desc).slice(0, 260) : undefined,
      }
    })
    .filter((x): x is RssArticleItem => x !== null)
}

/**
 * 异步增强版规则列表解析：完整支持 `@js:` / `<js>`、受控 `java.ajax`、`{{...}}` 模板插值、
 * JSON 数组脚本变换以及 CSS / XPath / JSONPath 混合提取。
 */
export async function parseRuleArticlesAsync(
  body: string,
  baseUrl: string,
  rules: RssSourceRules | undefined,
  ctx: RuleRuntimeContext,
): Promise<RssArticleItem[]> {
  const trimmed = body.trim()
  if (!trimmed) return []

  if (/<(?:rss|feed|rdf:RDF)\b/i.test(trimmed.slice(0, 1024))) {
    const feedItems = parseFeedText(trimmed, baseUrl)
    if (feedItems.length > 0) return feedItems
  }

  if (!rules?.articles) {
    if (!trimmed.startsWith('<')) return []
    const doc = new DOMParser().parseFromString(trimmed, 'text/html')
    const root = doc.querySelector('main, [role=main]') ?? doc.body
    const items = new Map<string, RssArticleItem>()
    for (const anchor of root.querySelectorAll('a[href]')) {
      if (anchor.closest('header,nav,footer,aside,[role=navigation]')) continue
      const href = anchor.getAttribute('href')?.trim()
      if (!href || href.startsWith('#')) continue
      const link = resolveUrl(href, baseUrl)
      if (!link || link === baseUrl) continue
      const img = anchor.querySelector('img')
      const title = normalizeArticleTitle(anchor.getAttribute('title') || anchor.textContent?.trim() || img?.alt || '')
      if (!title) continue
      const image = extractImageUrl(img?.dataset.src || img?.dataset.original || img?.getAttribute('src') || '', baseUrl)
      const existing = items.get(link)
      if (existing) {
        existing.image ||= image || undefined
        continue
      }
      items.set(link, { id: stableItemId(link, title, items.size), title, link, image: image || undefined })
      if (items.size >= 300) break
    }
    return Array.from(items.values())
  }

  const { prefix: listPrefix, jsBlocks: listJs } = splitRuleAndJs(rules.articles)

  let listData: unknown = trimmed
  const isJsonBody = trimmed.startsWith('{') || trimmed.startsWith('[')
  let parsedJson: unknown
  if (isJsonBody) {
    try { parsedJson = JSON.parse(trimmed) } catch { parsedJson = undefined }
  }

  let domDoc: Document | undefined
  let domNodes: Element[] | undefined

  if (listPrefix) {
    const forceDom = /^@?(?:css|xpath):|^\/\//i.test(listPrefix)
    if (parsedJson !== undefined && !forceDom) {
      const rawNodes = evalJsonPath(parsedJson, listPrefix)
      listData = rawNodes.length === 1 && Array.isArray(rawNodes[0]) ? rawNodes[0] : rawNodes
    } else {
      domDoc = new DOMParser().parseFromString(trimmed, 'text/html')
      const { core } = applyRegexReplace(listPrefix)
      domNodes = /^@?xpath:|^\/\//i.test(core)
        ? selectByXPath(domDoc, domDoc, core).filter((n): n is Element => n instanceof Element)
        : selectElementsCss(domDoc, core)
      listData = domNodes.map((el) => el.outerHTML)
    }
  }

  // 执行列表段附带的 @js: / <js> 脚本
  for (const code of listJs) {
    listData = await runSandboxedJs(code, listData, ctx, { doc: domDoc, el: domDoc, json: parsedJson })
    domNodes = undefined
  }

  // 解包 JavaArrayList / JsoupElems 等带 toArray() 的集合对象
  if (!Array.isArray(listData) && listData && typeof listData === 'object' && typeof (listData as { toArray?: unknown }).toArray === 'function') {
    listData = (listData as { toArray: () => unknown[] }).toArray()
  }

  // 若脚本返回 JSON 字符串，自动解析
  if (typeof listData === 'string') {
    const s = listData.trim()
    if (s.startsWith('[') || s.startsWith('{')) {
      try { listData = JSON.parse(s) } catch { /* ignore */ }
    }
  }

  // 容错解包：如果列表结果是单个包装对象而非数组，自动解包常见数组字段
  if (!Array.isArray(listData) && listData && typeof listData === 'object') {
    const obj = listData as Record<string, unknown>
    for (const k of ['list', 'items', 'records', 'rows', 'data', 'result']) {
      if (Array.isArray(obj[k])) {
        listData = obj[k]
        break
      }
    }
  }

  // 情况 A：数组条目（来自 JSONPath 或 JS 脚本返回的数组，保留 JsoupElem 包装节点供子规则调用 .select() / .attr() / java.getString(..., result)）
  if (Array.isArray(listData) && !domNodes) {
    const jsoup = createJsoupAdapter()
    const out: RssArticleItem[] = []
    for (let idx = 0; idx < listData.length; idx++) {
      const rawNode = listData[idx]
      let target: { doc?: Document; el?: Element | Document; json?: unknown; rawValue: unknown }
      if (isJsoupElem(rawNode)) {
        const domNode = rawNode[JSOUP_NODE]
        const ownerDoc = domNode instanceof Document ? domNode : (domNode.ownerDocument ?? undefined)
        target = { doc: ownerDoc, el: domNode, rawValue: rawNode }
      } else {
        const node = rawNode && typeof rawNode === 'object' && typeof (rawNode as { outerHtml?: unknown }).outerHtml === 'function'
          ? (rawNode as { outerHtml: () => string }).outerHtml()
          : rawNode
        if (typeof node === 'string' && node.trim().startsWith('<')) {
          const d = new DOMParser().parseFromString(node, 'text/html')
          const rootEl = d.body.firstElementChild ?? d.body
          target = { doc: d, el: rootEl, rawValue: jsoup.wrapEl(rootEl, baseUrl) }
        } else if (typeof node === 'string' && (node.trim().startsWith('{') || node.trim().startsWith('['))) {
          let parsedItem: unknown = node
          try { parsedItem = JSON.parse(node) } catch { /* keep raw string */ }
          target = { json: parsedItem, rawValue: node }
        } else {
          target = { json: node, rawValue: node }
        }
      }

      const rawLink = await evalFieldRuleAsync(rules.link, ctx, target)
      const link = resolveUrl(rawLink, baseUrl) || baseUrl
      const rawTitle = (await evalFieldRuleAsync(rules.title, ctx, target))
        || (target.el instanceof Element && rawLink ? fallbackTitleFromElement(target.el) : '')
      const title = normalizeArticleTitle(rawTitle)
      if (!title) continue
      const rawImg = await evalFieldRuleAsync(rules.image, ctx, target)
      const pubDate = (await evalFieldRuleAsync(rules.pubDate, ctx, target)) || undefined
      const desc = (await evalFieldRuleAsync(rules.description, ctx, target)) || undefined

      out.push({
        id: stableItemId(link, title, idx),
        title,
        link,
        pubDate,
        image: extractImageUrl(rawImg, baseUrl) || undefined,
        description: desc ? stripTags(desc).slice(0, 260) : undefined,
      })
    }
    return out
  }

  // 情况 B：HTML DOM 元素列表
  if (domDoc && domNodes) {
    const jsoup = createJsoupAdapter()
    const out: RssArticleItem[] = []
    for (let idx = 0; idx < domNodes.length; idx++) {
      const el = domNodes[idx]
      const target = { doc: domDoc, el, rawValue: jsoup.wrapEl(el, baseUrl) }
      const rawLink = await evalFieldRuleAsync(rules.link, ctx, target)
      const link = resolveUrl(rawLink, baseUrl) || baseUrl
      const rawTitle = (await evalFieldRuleAsync(rules.title, ctx, target))
        || (rawLink ? fallbackTitleFromElement(el) : '')
      const title = normalizeArticleTitle(rawTitle)
      if (!title) continue
      const rawImg = await evalFieldRuleAsync(rules.image, ctx, target)
      const pubDate = (await evalFieldRuleAsync(rules.pubDate, ctx, target)) || undefined
      const desc = (await evalFieldRuleAsync(rules.description, ctx, target)) || undefined
      out.push({
        id: stableItemId(link, title, idx),
        title,
        link,
        pubDate,
        image: extractImageUrl(rawImg, baseUrl) || undefined,
        description: desc ? stripTags(desc).slice(0, 260) : undefined,
      })
    }
    return out
  }

  return []
}

/** 同步版正文抓取（保留供单测与无脚本场景） */
export function parseRuleContent(body: string, pageUrl: string, contentRule?: string): string {
  const trimmed = body.trim()
  if (!trimmed) return ''
  const parser = new DOMParser()
  const doc = parser.parseFromString(trimmed, 'text/html')

  if (contentRule?.trim() && !/@js:|<js>/i.test(contentRule)) {
    const rule = /@(?:html|all|text|textNodes)$/i.test(contentRule.trim()) || /^@xpath:|^\/\//i.test(contentRule.trim())
      ? contentRule.trim()
      : `${contentRule.trim()}@html`
    const extracted = extractValueFromDom(doc, doc, rule)
    if (extracted) return sanitizeArticleHtml(extracted, pageUrl)
  }

  const fallback = doc.querySelector('article') ?? doc.querySelector('main') ?? doc.body
  return fallback ? sanitizeArticleHtml(fallback.innerHTML, pageUrl) : ''
}

export interface ParsedArticleContent {
  /** 'rich' = 完整自包含 HTML 交互页（如短剧选集播放器），需放入无同源权限的 sandbox iframe；'clean' = 净化图文 */
  mode: 'rich' | 'clean'
  html: string
  needsOriginalPlayer?: boolean
  /** 若 ruleContent 脚本执行报错而退回通用净化正文，附带错误摘要方便排查或切原网页 */
  scriptError?: string
}

export async function resolveBookTocUrl(body: string, rule: string, ctx: RuleRuntimeContext) {
  let json: unknown
  try { json = JSON.parse(body) } catch { /* HTML book detail */ }
  const doc = json === undefined ? new DOMParser().parseFromString(body, 'text/html') : undefined
  const value = await evalFieldRuleAsync(rule, ctx, { rawValue: body, json, doc, el: doc })
  return resolveUrl(value, ctx.baseUrl)
}

function cleanContent(fragment: string, pageUrl: string, original: string, page: Document | undefined): ParsedArticleContent {
  const plainTextParagraphs = fragment && !/<[a-z][\s\S]*>/i.test(fragment) && /\r?\n/.test(fragment)
    ? fragment
        .split(/\r?\n+/)
        .map(line => line.trim())
        .filter(Boolean)
        .map(line => `<p>${line.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')}</p>`)
        .join('\n')
    : fragment
  const doc = new DOMParser().parseFromString(plainTextParagraphs, 'text/html')
  for (const el of doc.querySelectorAll('nav,footer,aside,[role=navigation],.navbar')) el.remove()
  for (const header of doc.querySelectorAll('header')) {
    if (!header.closest('article,main')) header.remove()
  }
  for (const frame of doc.querySelectorAll('iframe')) {
    if (resolveUrl(frame.getAttribute('src') ?? undefined, pageUrl) === pageUrl) frame.remove()
  }
  for (const player of doc.querySelectorAll('video:not([src]):not([data-src])')) {
    if (!player.querySelector('source[src],source[data-src]')) player.remove()
  }
  const root = doc.querySelector('article,main,[role=main]') ?? doc.body
  const html = sanitizeArticleHtml(root.innerHTML, pageUrl)
  if (/<(?:video|audio|iframe)\b/i.test(html)) return { mode: 'clean', html }

  // A description-only rule can omit the player. Prefer the site's explicit media
  // element (including extensionless URLs and <source type=...>) over script hints.
  const player = page?.querySelector('video[src],video[data-src],video:has(source[src]),video:has(source[data-src])')
  if (player) return { mode: 'clean', html: sanitizeArticleHtml(player.outerHTML, pageUrl) + html }
  const metadata = page?.querySelector('meta[property="og:video:url"],meta[property="og:video:secure_url"],meta[property="og:video"],meta[itemprop="contentUrl"]')
  const metadataUrl = resolveUrl(metadata?.getAttribute('content') ?? undefined, pageUrl)
  const src = /\.(?:mp4|webm|m3u8)(?:[?#]|$)/i.test(metadataUrl) ? metadataUrl : probeEmbeddedVideoUrl(original, pageUrl)
  if (!src) return { mode: 'clean', html, needsOriginalPlayer: Boolean(page?.querySelector('video,#player,.video-js,meta[property="og:video"]')) }
  const video = doc.createElement('video')
  video.setAttribute('src', src)
  return { mode: 'clean', html: sanitizeArticleHtml(video.outerHTML, pageUrl) + html }
}

/** 从动漫/影视详情页常见脚本（如苹果 CMS player_aaaa / videoConfig / #video-player[data-src]）里兜底探测直链视频流 */
function probeEmbeddedVideoUrl(html: string, baseUrl: string): string | null {
  // 1) MacCMS / 樱花动漫类通用 `var player_aaaa = {... "url":"https://...m3u8" ...}`
  const maccms = html.match(/player_aaaa\s*=\s*(\{[\s\S]{10,4000}?\})\s*;?\s*<\/script>/i)
  if (maccms) {
    try {
      const obj = JSON.parse(maccms[1]) as { url?: unknown; encrypt?: unknown }
      if (typeof obj.url === 'string' && obj.url.trim()) {
        let u = obj.url.trim()
        if (obj.encrypt === 1 || obj.encrypt === '1') {
          try { u = decodeURIComponent(u) } catch { /* ignore */ }
        } else if (obj.encrypt === 2 || obj.encrypt === '2') {
          try { u = decodeURIComponent(atob(u)) } catch { /* ignore */ }
        }
        const resolved = resolveUrl(u, baseUrl)
        if (resolved && /\.(?:m3u8|mp4|webm)(?:[?#]|$)/i.test(resolved)) return resolved
      }
    } catch { /* ignore */ }
  }
  // 2) #video-player / 播放器容器上的 data-src
  const dataSrc = html.match(/<(?:div|section|video)[^>]+(?:id=["']video-player["']|data-svf-video)[^>]+data-src=["']([^"']+)["']/i)
  if (dataSrc) {
    const resolved = resolveUrl(dataSrc[1].replace(/&amp;/g, '&'), baseUrl)
    if (resolved) return resolved
  }
  // 3) window.videoConfig = { url: "..." }
  const vc = html.match(/window\.videoConfig\s*=\s*(\{[\s\S]{10,4000}?\})\s*;/i)
  if (vc) {
    try {
      const obj = JSON.parse(vc[1]) as { url?: unknown }
      if (typeof obj.url === 'string') {
        const resolved = resolveUrl(obj.url.replace(/\\\//g, '/'), baseUrl)
        if (resolved) return resolved
      }
    } catch { /* ignore */ }
  }
  // 4) 直接出现的 .m3u8 / .mp4 / .webm 直链
  const direct = html.match(/["'](https?:\\?\/\\?\/[^"'\s<>]+\.(?:m3u8|mp4|webm)(?:\?[^"'\s<>]*)?)["']/i)
  if (direct) {
    const cleaned = direct[1].replace(/\\\//g, '/').replace(/&amp;/g, '&')
    const resolved = resolveUrl(cleaned, baseUrl)
    if (resolved) return resolved
  }
  return null
}

/** 异步增强版正文抓取：支持 `@js:` / `<js>`、`jsLib`、Jsoup 适配器、完整 HTML 播放页与视频直链自动渲染 */
export async function parseRuleContentAsync(
  body: string,
  pageUrl: string,
  contentRule: string | undefined,
  ctx: RuleRuntimeContext,
): Promise<ParsedArticleContent> {
  const trimmed = body.trim()
  if (!trimmed) return { mode: 'clean', html: '' }

  let parsedJson: unknown
  if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
    try { parsedJson = JSON.parse(trimmed) } catch { parsedJson = undefined }
  }
  const doc = parsedJson === undefined ? new DOMParser().parseFromString(trimmed, 'text/html') : undefined

  if (contentRule?.trim()) {
    const { prefix, jsBlocks } = splitRuleAndJs(contentRule)
    const normalizedPrefix = prefix && !jsBlocks.length && doc && !ATTR_TOKEN_RE.test(prefix.split('@').pop() ?? '') && !/^@?xpath:|^\/\//i.test(prefix) && !prefix.includes('{{')
      ? `${prefix}@html`
      : prefix

    let result: unknown = trimmed
    if (normalizedPrefix) {
      if (parsedJson !== undefined && !/^@?(?:css|xpath):|^\/\//i.test(normalizedPrefix)) {
        result = extractJsonField(parsedJson, normalizedPrefix, true)
      } else if (doc) {
        result = extractValueFromDom(doc, doc, normalizedPrefix, true)
      }
    }
    let scriptError: string | undefined
    for (const code of jsBlocks) {
      result = await runSandboxedJs(code, result, ctx, { doc, el: doc, json: parsedJson })
      if (ctx.lastScriptError) scriptError = ctx.lastScriptError
    }
    const strRes = typeof result === 'string' ? result.trim() : result ? String(result).trim() : ''
    if (strRes) {
      const lines = strRes.split(/\r?\n/).map(line => line.trim()).filter(Boolean)
      const media = lines.map(line => {
        if (/[\s"'<>]/.test(line)) return null
        const url = resolveUrl(line, pageUrl)
        if (!url) return null
        const path = new URL(url).pathname
        const tag = /\.(?:mp4|webm|m3u8|mov|m4v)$/i.test(path) || /\.m3u8(?:[?#]|$)/i.test(url) ? 'video'
          : /\.(?:png|jpe?g|webp|avif|gif|bmp)$/i.test(path) ? 'img' : null
        if (!tag) return null
        const el = document.createElement(tag)
        el.setAttribute('src', url)
        return el.outerHTML
      })
      if (media.length && media.every(Boolean)) {
        return { mode: 'clean', html: sanitizeArticleHtml(media.join('\n'), pageUrl) }
      }
      if (jsBlocks.length && strRes !== trimmed && !trimmed.includes(strRes)
          && /<(?:html|style|script)\b/i.test(strRes)) {
        return { mode: 'rich', html: strRes }
      }
      const cleaned = cleanContent(strRes, pageUrl, trimmed, doc)
      return scriptError ? { ...cleaned, scriptError } : cleaned
    }
    if (scriptError) {
      return { ...cleanContent(doc?.body.innerHTML ?? '', pageUrl, trimmed, doc), scriptError }
    }
  }

  return cleanContent(doc?.body.innerHTML ?? '', pageUrl, trimmed, doc)
}
