import { readLimitedResponse, withReadingTimeout } from './readingSourceHttp'
import { isBlockedPaidReadingSource, splitRuleRegex } from './readingContentGuard'
import { fetch as tauriFetch } from '@tauri-apps/plugin-http'
import { isTauri } from './native'

const REPOSITORY = 'https://gcore.jsdelivr.net/gh/yuedu520/yuedu/'
const RAW_REPOSITORY = 'https://raw.githubusercontent.com/yuedu520/yuedu/main/'

export interface ReadingSourcePack {
  id: string
  title: string
  description?: string
  count?: number
  kind: '小说'
  url: string
  fallbackUrls?: readonly string[]
  featured?: boolean
}

/**
 * 社区持续维护的免费订阅源清单（仅供书源管理面板手动订阅或离线筛选脚本拉取；
 * 日常搜索绝不在线盲拉大包，只查已验活的免费全本源池）。
 */
export const READING_SOURCE_PACKS: readonly ReadingSourcePack[] = [
  {
    id: 'yckceo-1340',
    title: '源仓库 2026 正常书源（无18+）',
    description: '社区整理 601 条正常书源合集（自动过滤付费与不兼容）',
    kind: '小说',
    url: 'https://www.yckceo.com/yuedu/shuyuans/json/id/1340.json',
    featured: true,
  },
  {
    id: 'yckceo-1336',
    title: '源仓库 2026 校验 400+ 合集',
    description: '近期人工校验精选免费源合集',
    kind: '小说',
    url: 'https://www.yckceo.com/yuedu/shuyuans/json/id/1336.json',
    featured: true,
  },
  {
    id: 'yckceo-1316',
    title: '源仓库 26.10.15 全校验合集',
    description: '1,378 条近期全量校验合集',
    kind: '小说',
    url: 'https://www.yckceo.com/yuedu/shuyuans/json/id/1316.json',
    featured: true,
  },
  {
    id: 'yckceo-1325',
    title: '源仓库 2026 验证两遍合集',
    description: '1,466 条双重验证合集',
    kind: '小说',
    url: 'https://www.yckceo.com/yuedu/shuyuans/json/id/1325.json',
  },
  {
    id: 'xiu2',
    title: 'XIU2 自用精品书源',
    description: '长期人工维护、偏纯免费无广告站点',
    kind: '小说',
    url: 'https://yuedu.xiu2.xyz/shuyuan',
    fallbackUrls: ['https://bitbucket.org/xiu2/yuedu/raw/master/shuyuan'],
    featured: true,
  },
  {
    id: 'aoaostar',
    title: 'AOAOSTAR 聚合书源',
    description: '社区同步维护大型书源合集',
    kind: '小说',
    url: 'https://jihulab.com/aoaostar/legado/-/raw/release/cache/3fc2c64c5489c491de6284dca2c2dfce7f551bc9.json',
  },
  {
    id: '250415',
    title: '社区精品小说源（yuedu520）',
    description: '精选合集（导入后自动过滤付费站并三点验活）',
    kind: '小说',
    url: REPOSITORY + '250415.json',
    fallbackUrls: [RAW_REPOSITORY + '250415.json'],
  },
] as const

export function readingSourceLabel(name: string): string {
  return name.replace(/番茄(?:小说)?/gu, '小说站')
}

export interface ReadingSource {
  id?: string
  name: string
  group?: string
  /** 作者在 bookSourceComment 中填写的使用说明或更新日志。 */
  comment?: string
  updatedAt?: number
  enabled?: boolean
  checkKeyword?: string
  /** 随应用内置、通过首/中/尾三点免费全本实测的黄金源。 */
  curated?: boolean
  /** 书源原始地址使用 http:// 时，HTTPS 握手失败自动回落 HTTP。 */
  httpFallback?: boolean
  /** 允许的静态安全请求头（Referer / User-Agent / Accept / Content-Type / X-Requested-With）。 */
  headers?: Record<string, string>
  base: string
  searchUrl: string
  search: Record<string, string>
  detail: Record<string, string>
  toc: Record<string, string>
  chapter: Record<string, string>
  requestGapMs: number
}

export interface ReadingBookSource {
  source: ReadingSource
  bookUrl: string
}

export interface ReadingPackSummary {
  total: number
  sources: ReadingSource[]
  duplicates?: number
  skipped?: number
  blockedPaid?: number
  firstSourceName?: string
}

const PACK_LIMIT = 16 * 1024 * 1024
const PACK_TTL = 30 * 60_000
const cachedPacks = new Map<string, { loadedAt: number; summary: ReadingPackSummary }>()

export function cachedReadingRuleCount(pack: ReadingSourcePack): number | undefined {
  return cachedPacks.get(pack.id)?.summary.sources.length
}

const isRuleObject = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value)
const sourceText = (value: unknown): string => typeof value === 'string' ? value.trim() : ''

export const readingSourceId = (source: ReadingSource) => source.id ?? source.base

export const readingRuleSignature = (source: ReadingSource) => JSON.stringify([
  source.base, source.searchUrl, source.search, source.detail, source.toc, source.chapter, source.headers ?? null,
])

export function mergeReadingSources(sources: readonly ReadingSource[]): ReadingSource[] {
  const byId = new Map<string, ReadingSource>()
  for (const source of sources) {
    const id = readingSourceId(source)
    const previous = byId.get(id)
    if (!previous || (source.updatedAt ?? 0) > (previous.updatedAt ?? 0)) byId.set(id, source)
  }
  const seen = new Set<string>()
  return [...byId.values()].filter(source => {
    const signature = readingRuleSignature(source)
    if (seen.has(signature)) return false
    seen.add(signature)
    return true
  })
}

const STANDARD_SUBDOMAINS = new Set([
  'www', 'm', 'wap', 'h5', 'read', 'book', 'books', 'so', 'search', 'api', 'app', 'chapter', 'xs', 'novel',
  'www1', 'www2', 'www3', 'm1', 'm2', 'm3',
])

const MULTI_PART_TLDS = new Set([
  'com.cn', 'net.cn', 'org.cn', 'gov.cn', 'edu.cn', 'co.uk', 'co.jp', 'com.tw', 'com.hk', 'org.hk',
])

function splitHost(hostname: string): { prefix: string; root: string } {
  const labels = hostname.toLowerCase().split('.').filter(Boolean)
  if (labels.length <= 2) return { prefix: '', root: labels.join('.') }
  const lastTwo = labels.slice(-2).join('.')
  const rootSize = MULTI_PART_TLDS.has(lastTwo) && labels.length >= 3 ? 3 : 2
  return {
    prefix: labels.slice(0, labels.length - rootSize).join('.'),
    root: labels.slice(labels.length - rootSize).join('.'),
  }
}

function isSameReadingSite(targetHost: string, baseHost: string): boolean {
  const a = targetHost.toLowerCase()
  const b = baseHost.toLowerCase()
  if (a === b) return true
  const sa = splitHost(a)
  const sb = splitHost(b)
  if (sa.root !== sb.root) return false
  const okA = !sa.prefix || STANDARD_SUBDOMAINS.has(sa.prefix)
  const okB = !sb.prefix || STANDARD_SUBDOMAINS.has(sb.prefix)
  return okA && okB
}

export function readingUrl(raw: string, base?: string): URL {
  if (!raw || raw.length > 4096) throw new Error('书源地址无效')
  const url = new URL(raw, base)
  if (url.protocol === 'http:' && !url.port) url.protocol = 'https:'
  if (url.protocol !== 'https:' || url.port || url.username || url.password ||
    !/^[a-z0-9.-]+\.[a-z][a-z0-9-]*$/i.test(url.hostname) ||
    /\.(?:localhost|local|internal|lan|home|onion)$/i.test(url.hostname)) {
    throw new Error('书源须使用公开 HTTPS 网址')
  }
  if (base) {
    const baseUrl = new URL(base)
    if (!isSameReadingSite(url.hostname, baseUrl.hostname)) {
      throw new Error('书源链接指向另一个站点')
    }
  }
  url.hash = ''
  return url
}

const ALLOWED_HEADER_KEYS = new Set([
  'referer', 'user-agent', 'accept', 'accept-language', 'content-type', 'x-requested-with',
])

/**
 * 安全解析 Legado 配置对象字面量（支持标准 JSON 以及 Legado 常见的单引号键值 `{'method':'post','body':'...'}`）。
 * 绝不使用 eval/Function，遇到任何非法表达式直接抛出异常。
 */
function parseLegadoObjectLiteral(text: string): unknown {
  const trimmed = text.trim()
  if (!trimmed.startsWith('{') || !trimmed.endsWith('}')) throw new Error('请求配置不是有效对象')
  try {
    return JSON.parse(trimmed)
  } catch { /* 尝试安全归一化单引号字符串字面量 */ }
  let normalized = ''
  let i = 0
  while (i < trimmed.length) {
    const ch = trimmed[i]
    if (ch === '"') {
      normalized += ch
      i++
      while (i < trimmed.length) {
        const c = trimmed[i]
        normalized += c
        i++
        if (c === '\\' && i < trimmed.length) {
          normalized += trimmed[i]
          i++
        } else if (c === '"') {
          break
        }
      }
      continue
    }
    if (ch === '\'') {
      normalized += '"'
      i++
      while (i < trimmed.length) {
        const c = trimmed[i]
        if (c === '\\' && i + 1 < trimmed.length) {
          const next = trimmed[i + 1]
          normalized += next === '\'' ? '\'' : '\\' + next
          i += 2
          continue
        }
        if (c === '\'') {
          normalized += '"'
          i++
          break
        }
        normalized += c === '"' ? '\\"' : c
        i++
      }
      continue
    }
    normalized += ch
    i++
  }
  return JSON.parse(normalized)
}

/**
 * 若 searchUrl 只是把静态网址字符串包了一层 `@js:url="..."`，安全解包出纯字符串字面量；
 * 含任何动态 JS 逻辑时原样返回（后续由安全校验拦截）。
 */
function unwrapStaticSearchUrl(raw: string): string {
  const trimmed = raw.trim()
  if (!/^@js:/i.test(trimmed)) return trimmed
  const body = trimmed.slice(4).trim()
  const match = /^(?:(?:let|const|var)\s+)?url\s*=\s*(?:"((?:[^"\\]|\\.)*)"|'((?:[^'\\]|\\.)*)')\s*;?\s*(?:url\s*;?)?$/s.exec(body)
  if (!match) return trimmed
  const literal = match[1] ?? match[2] ?? ''
  return literal.replace(/\\(['"\\])/g, '$1').trim()
}

function parseSafeHeaders(raw: unknown): Record<string, string> | undefined {
  let obj: Record<string, unknown> | undefined
  if (isRuleObject(raw)) obj = raw
  else if (typeof raw === 'string' && raw.trim().startsWith('{')) {
    try {
      const parsed: unknown = parseLegadoObjectLiteral(raw)
      if (isRuleObject(parsed)) obj = parsed
    } catch { return undefined }
  }
  if (!obj) return undefined
  const out: Record<string, string> = {}
  for (const [k, v] of Object.entries(obj)) {
    const lower = k.trim().toLowerCase()
    if (!ALLOWED_HEADER_KEYS.has(lower)) continue
    if (typeof v !== 'string') continue
    const val = v.trim()
    if (!val || val.length > 512 || /[\r\n\0]/.test(val) || /\{\{|@js:|<js>/i.test(val)) continue
    out[lower] = val
  }
  return Object.keys(out).length ? out : undefined
}

function ruleObject(value: unknown): Record<string, unknown> {
  if (isRuleObject(value)) return value
  if (typeof value === 'string') {
    try {
      const parsed: unknown = JSON.parse(value)
      if (isRuleObject(parsed)) return parsed
    } catch { /* 无法识别的规则组按空规则处理 */ }
  }
  return {}
}

/** 判断规则是否只使用安全的声明式语法（允许 {{$.jsonPath}} 模板插值与安全 ##正则## 净化，禁止 JS 执行）。 */
const SAFE_TEMPLATE_RE = /\{\{\s*(?:\$(?:\.[a-zA-Z0-9_$\-.[\]*'"]+)+|baseUrl|page)\s*\}\}/g

function hasUnsafeScript(rule: string): boolean {
  if (/@js:|<js>|@put:|@get:|\bjava\./i.test(rule)) return true
  const withoutSafeTemplates = rule.replace(SAFE_TEMPLATE_RE, '')
  return /\{\{|\}\}/.test(withoutSafeTemplates)
}

const DISPLAY_TEXT_FIELDS = new Set(['name', 'author', 'intro', 'chapterName', 'content', 'lastChapter', 'wordCount'])

/**
 * 2026 源仓库大量静态 HTML 源会在纯文本/正文选择器尾部附加 `@js:qsContent(result)` 仅做排版清洗。
 * 对纯文本展示字段，若 `@js:` / `<js>` 之前已存在完整声明式选择器，安全剥离尾部排版 JS（不执行任何脚本），
 * 后续由 Kairos 自带 HTML 清洗与三点内容守卫验证质量；URL 与列表定位字段绝不剥离。
 */
function stripSafeTrailingDisplayJs(key: string, raw: string): string {
  if (!DISPLAY_TEXT_FIELDS.has(key)) return raw
  const jsIdx = raw.search(/@js:|<js>/i)
  if (jsIdx <= 0) return raw
  const prefix = raw.slice(0, jsIdx).trim().replace(/^@(?=(?:text|html|ownText|textNodes)\b)/i, '')
  if (!prefix || /@js:|<js>|@put:|@get:|\bjava\./i.test(prefix)) return raw
  return prefix
}

function rules(value: Record<string, unknown>, keys: string[]): Record<string, string> {
  return Object.fromEntries(keys.flatMap(key => {
    const raw = stripSafeTrailingDisplayJs(key, sourceText(value[key]))
    if (!raw || raw.length > 1500) return []
    const parsed = splitRuleRegex(raw)
    if (!parsed.baseRule || parsed.baseRule.length > 1000 || hasUnsafeScript(parsed.baseRule)) return []
    const normalized = parsed.pattern
      ? `${parsed.baseRule}##${parsed.pattern}${parsed.replacement !== undefined ? '##' + parsed.replacement : ''}${parsed.onlyFirst ? '##' : ''}`
      : parsed.baseRule
    return [[key, normalized]]
  }))
}

let gbkBytes: Map<string, number> | undefined
function encodeSearchKeyword(keyword: string, charset: string) {
  if (!/^(?:gbk|gb2312|cp936)$/i.test(charset)) return encodeURIComponent(keyword)
  if (!gbkBytes) {
    gbkBytes = new Map()
    const decoder = new TextDecoder('gbk')
    const pair = new Uint8Array(2)
    for (let lead = 0x81; lead <= 0xfe; lead++) {
      pair[0] = lead
      for (let trail = 0x40; trail <= 0xfe; trail++) {
        if (trail === 0x7f) continue
        pair[1] = trail
        const char = decoder.decode(pair)
        if (char.length === 1 && char !== '\uFFFD' && !gbkBytes.has(char)) gbkBytes.set(char, lead * 256 + trail)
      }
    }
  }
  return Array.from(keyword, char => {
    if (char.charCodeAt(0) < 128) return encodeURIComponent(char)
    const bytes = gbkBytes!.get(char)
    if (bytes === undefined) throw new Error('此书源的编码不支持搜索词中的字符')
    return '%' + (bytes >> 8).toString(16).toUpperCase() + '%' + (bytes & 255).toString(16).toUpperCase()
  }).join('')
}

export function readingSearchRequest(source: ReadingSource, keyword: string) {
  const normalizedSearchUrl = unwrapStaticSearchUrl(source.searchUrl)
  const optionsStart = normalizedSearchUrl.search(/,(?=\s*\{)/)
  const path = optionsStart === -1 ? normalizedSearchUrl : normalizedSearchUrl.slice(0, optionsStart)
  const optionsText = optionsStart === -1 ? '' : normalizedSearchUrl.slice(optionsStart + 1)
  const options: unknown = optionsText ? parseLegadoObjectLiteral(optionsText) : {}
  if (!isRuleObject(options)) throw new Error('搜索请求配置无效')
  const method = sourceText(options.method).toUpperCase() || 'GET'
  if (method !== 'GET' && method !== 'POST') throw new Error('书源搜索请求类型不兼容')
  if (options.webView || options.js) throw new Error('书源需要扩展请求')
  const rawHeaders = options.headers ?? options.header
  const optionHeaders = parseSafeHeaders(rawHeaders)
  if (rawHeaders && !optionHeaders) throw new Error('书源需要扩展请求')
  const charset = sourceText(options.charset)
  const rawBody = method === 'POST' ? sourceText(options.body) : undefined
  const isJsonBody = rawBody !== undefined && (rawBody.startsWith('{') || rawBody.startsWith('['))
  const encodedUrlKey = encodeSearchKeyword(keyword, charset)
  const jsonSafeKey = JSON.stringify(keyword).slice(1, -1)
  const substituteUrl = (value: string) => value.replace(/\{\{\s*key\s*\}\}/g, encodedUrlKey).replace(/\{\{\s*page\s*\}\}/g, '1')
  const substituteBody = (value: string) => isJsonBody
    ? value.replace(/\{\{\s*key\s*\}\}/g, jsonSafeKey).replace(/\{\{\s*page\s*\}\}/g, '1')
    : substituteUrl(value)
  const address = substituteUrl(path.trim())
  const body = rawBody !== undefined ? substituteBody(rawBody) : undefined
  if (/\{\{|@js:|<js>/i.test(address + (body ?? '')) || (body !== undefined && (!body || body.length > 4096))) {
    throw new Error('书源搜索模板不兼容')
  }
  const mergedHeaders: Record<string, string> = { ...(source.headers ?? {}), ...(optionHeaders ?? {}) }
  if (isJsonBody && !mergedHeaders['content-type']) {
    mergedHeaders['content-type'] = 'application/json'
  }
  return {
    url: readingUrl(address, source.base).href,
    body,
    charset,
    headers: Object.keys(mergedHeaders).length ? mergedHeaders : undefined,
    httpFallback: source.httpFallback,
  }
}

function isNormalizedSource(value: unknown): value is ReadingSource {
  return isRuleObject(value) && typeof value.base === 'string' && typeof value.searchUrl === 'string'
    && isRuleObject(value.search) && isRuleObject(value.detail) && isRuleObject(value.toc)
    && isRuleObject(value.chapter) && typeof value.name === 'string'
}

function parseSource(value: unknown, options: { allowPaid?: boolean } = {}): { source: ReadingSource | null; blockedPaid?: boolean } {
  if (isNormalizedSource(value)) {
    if (!options.allowPaid && isBlockedPaidReadingSource(value.base, value.name, value.group)) {
      return { source: null, blockedPaid: true }
    }
    try {
      readingSearchRequest(value, '小说')
      return { source: { ...value, requestGapMs: Math.max(300, Math.min(value.requestGapMs || 500, 5000)) } }
    } catch { return { source: null } }
  }
  if (!isRuleObject(value) || !['0', ''].includes(String(value.bookSourceType ?? ''))) return { source: null }
  const name = sourceText(value.bookSourceName).slice(0, 120)
  const group = sourceText(value.bookSourceGroup).slice(0, 100)
  const rawBase = sourceText(value.bookSourceUrl)
  if (!name || !rawBase) return { source: null }
  if (!options.allowPaid && isBlockedPaidReadingSource(rawBase, name, group)) {
    return { source: null, blockedPaid: true }
  }
  const legacy = !value.searchUrl && typeof value.ruleSearchUrl === 'string'
  const searchFields: Record<string, unknown> = legacy ? {
    bookList: value.ruleSearchList, name: value.ruleSearchName, author: value.ruleSearchAuthor,
    bookUrl: value.ruleSearchNoteUrl, intro: value.ruleSearchIntroduce,
  } : ruleObject(value.ruleSearch)
  const searchUrl = unwrapStaticSearchUrl(legacy
    ? sourceText(value.ruleSearchUrl).replace(/\bsearchKey\b(?!\s*=)/g, '{{key}}').replace(/\bsearchPage\b(?!\s*=)/g, '{{page}}')
    : sourceText(value.searchUrl) || sourceText(searchFields.url))
  if (!/\{\{\s*key\s*\}\}/.test(searchUrl) || searchUrl.length > 4096 ||
      sourceText(value.loginUrl) || sourceText(value.loginCheckJs)) return { source: null }
  const detailFields = legacy ? {
    name: value.ruleBookName, author: value.ruleBookAuthor, intro: value.ruleIntroduce, tocUrl: value.ruleContentUrl,
  } : ruleObject(value.ruleBookInfo)
  const tocFields = legacy ? {
    chapterList: value.ruleChapterList, chapterName: value.ruleChapterName,
    chapterUrl: value.ruleChapterUrl, nextTocUrl: value.ruleChapterUrlNext,
  } : ruleObject(value.ruleToc)
  const chapterFields = legacy ? {
    content: value.ruleBookContent, nextContentUrl: value.ruleContentUrlNext,
  } : ruleObject(value.ruleContent)
  const search = rules(searchFields, ['bookList', 'name', 'author', 'bookUrl', 'intro', 'coverUrl', 'lastChapter', 'wordCount'])
  const detail = rules(detailFields, ['name', 'author', 'intro', 'tocUrl', 'coverUrl', 'lastChapter', 'wordCount'])
  const toc = rules(tocFields, ['chapterList', 'chapterName', 'chapterUrl', 'nextTocUrl', 'isVip', 'isPay'])
  const chapter = rules(chapterFields, ['content', 'nextContentUrl'])
  if (!search.bookList || !search.name || !search.bookUrl || !toc.chapterList || !toc.chapterName ||
    !toc.chapterUrl || !chapter.content) return { source: null }
  try {
    const httpFallback = /^http:\/\//i.test(rawBase)
    const address = /^[a-z][a-z0-9+.-]*:\/\//i.test(rawBase) ? rawBase : 'https://' + rawBase
    const base = readingUrl(address).href
    if (!options.allowPaid && isBlockedPaidReadingSource(base, name, group)) {
      return { source: null, blockedPaid: true }
    }
    const id = base + new URL(address).hash
    const rawToc = sourceText(detailFields.tocUrl)
    if (rawToc && !detail.tocUrl &&
      !(new URL(base).hostname === 'www.xkushu.info' && /ajax_novels\/chapterlist\//.test(rawToc))) return { source: null }
    const rawNextToc = sourceText(tocFields.nextTocUrl)
    const rawNextChapter = sourceText(chapterFields.nextContentUrl)
    if ((rawNextToc && !toc.nextTocUrl) || (rawNextChapter && !chapter.nextContentUrl)) return { source: null }
    const rate = /^\d+$/.test(String(value.concurrentRate ?? '')) ? Number(value.concurrentRate) : 500
    const updatedAt = Number(value.lastUpdateTime)
    const headers = parseSafeHeaders(value.header)
    const comment = sourceText(value.bookSourceComment).replace(/\r\n?/g, '\n').slice(0, 600)
    const source: ReadingSource = {
      id, name, base, searchUrl, search, detail, toc, chapter,
      requestGapMs: Math.max(300, Math.min(rate, 5000)),
      group,
      ...(comment ? { comment } : {}),
      updatedAt: Number.isFinite(updatedAt) ? updatedAt : 0,
      enabled: value.enabled !== false && value.enable !== false,
      checkKeyword: sourceText(searchFields.checkKeyWord ?? searchFields.checkKeyword).slice(0, 60),
      ...(httpFallback ? { httpFallback: true } : {}),
      ...(headers ? { headers } : {}),
    }
    readingSearchRequest(source, '小说')
    return { source }
  } catch {
    return { source: null }
  }
}

export function parseReadingPack(raw: unknown): ReadingPackSummary {
  const rows = Array.isArray(raw) ? raw : isRuleObject(raw) && Array.isArray(raw.data) ? raw.data : [raw]
  if (!rows.length || !rows.some(row => isNormalizedSource(row) || (isRuleObject(row) && typeof row.bookSourceName === 'string'))) {
    throw new Error('这个文件不是《阅读》书源 JSON')
  }
  const compatible: ReadingSource[] = []
  let blockedPaid = 0
  for (const row of rows) {
    try {
      const parsed = parseSource(row)
      if (parsed.blockedPaid) blockedPaid++
      if (parsed.source) compatible.push(parsed.source)
    } catch { /* skip malformed row */ }
  }
  const sources = mergeReadingSources(compatible)
  const first = rows.find(row => isRuleObject(row) && typeof row.bookSourceName === 'string')
  return {
    total: rows.length,
    sources,
    duplicates: compatible.length - sources.length,
    skipped: rows.length - compatible.length,
    blockedPaid,
    firstSourceName: isRuleObject(first) ? sourceText(first.bookSourceName).slice(0, 120) : undefined,
  }
}

export async function fetchReadingPackFromUrl(rawUrl: string, signal: AbortSignal): Promise<ReadingPackSummary> {
  const url = readingUrl(rawUrl.trim()).href
  const bytes = await withReadingTimeout(signal, 20_000, async requestSignal => {
    const fetchPack = isTauri() ? tauriFetch : fetch
    const response = await fetchPack(url, {
      signal: requestSignal,
      credentials: 'omit',
      referrerPolicy: 'no-referrer',
      cache: 'no-cache',
    })
    if (!response.ok) throw new Error('订阅源暂时无法下载（HTTP ' + response.status + '）')
    return readLimitedResponse(response, PACK_LIMIT)
  })
  const text = new TextDecoder().decode(bytes).replace(/^\uFEFF/, '').trim()
  let json: unknown
  try { json = JSON.parse(text) } catch { throw new Error('订阅地址返回的不是有效的书源 JSON') }
  return parseReadingPack(json)
}

export async function loadReadingPack(pack: ReadingSourcePack, signal: AbortSignal): Promise<ReadingPackSummary> {
  const cached = cachedPacks.get(pack.id)
  if (cached && Date.now() - cached.loadedAt < PACK_TTL) return cached.summary
  const urls = [pack.url, ...(pack.fallbackUrls ?? [])]
  let lastError: unknown
  for (const url of urls) {
    try {
      const result = await fetchReadingPackFromUrl(url, signal)
      cachedPacks.set(pack.id, { loadedAt: Date.now(), summary: result })
      return result
    } catch (error) {
      signal.throwIfAborted()
      lastError = error
    }
  }
  if (cached) return cached.summary
  throw lastError
}
