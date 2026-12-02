import { readLimitedResponse, withReadingTimeout } from './readingSourceHttp'
import { fetch as tauriFetch } from '@tauri-apps/plugin-http'
import { isTauri } from './native'
import bundledReadingPackUrl from './readingPacks/b778fe6b.json?url'

const REPOSITORY = 'https://gcore.jsdelivr.net/gh/yuedu520/yuedu/'
const RAW_REPOSITORY = 'https://raw.githubusercontent.com/yuedu520/yuedu/main/'

export const READING_SOURCE_PACKS = [
  { id: 'b778fe6b', title: '阅读精选（内置）', count: 3907, compatibleCount: 661, kind: '小说', url: bundledReadingPackUrl, featured: true },
  { id: '250422', title: '新手书源', count: 2159, kind: '小说', url: REPOSITORY + '250422.json' },
  { id: '250410', title: '单站小说书源', count: 1, kind: '小说', url: REPOSITORY + '250410.json' },
  { id: '250412', title: '69书源（起点）', count: 1, kind: '小说', url: REPOSITORY + '250412.json' },
  { id: '250415', title: '超级精品书源', count: 997, kind: '小说', url: REPOSITORY + '250415.json' },
  { id: '250416', title: '三五中文网书源', count: 1, kind: '小说', url: REPOSITORY + '250416.json' },
  { id: '250424', title: '精品漫画书源', count: 83, kind: '漫画', url: REPOSITORY + '250424.json' },
  { id: '2504241', title: '精品听书书源', count: 49, kind: '听书', url: REPOSITORY + '2504241.json' },
  { id: '772', title: '新整理书源', count: 1301, kind: '小说', url: 'https://www.yckceo.com/yuedu/shuyuans/json/id/772.json' },
  { id: 'xiu2', title: 'XIU2 自用书源', count: 22, kind: '小说', url: 'https://yuedu.xiu2.xyz/shuyuan' },
  { id: '202003', title: '夜雨聆风书源', count: 1537, kind: '小说', url: 'https://cdn.jsdelivr.net/gh/yeyulingfeng01/yuedu.github.io@1.1/202003.txt' },
] as const

export type ReadingSourcePack = typeof READING_SOURCE_PACKS[number]

export function readingSourceLabel(name: string): string {
  return name.replace(/番茄(?:小说)?/gu, '小说站')
}

export interface ReadingSource {
  id?: string
  name: string
  group?: string
  updatedAt?: number
  enabled?: boolean
  checkKeyword?: string
  /** 随应用内置、仍会参与同样的实时检测和淘汰。 */
  curated?: boolean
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
  source.base, source.searchUrl, source.search, source.detail, source.toc, source.chapter,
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

export function readingUrl(raw: string, base?: string): URL {
  if (!raw || raw.length > 4096) throw new Error('书源地址无效')
  const url = new URL(raw, base)
  if (url.protocol === 'http:' && !url.port) url.protocol = 'https:'
  if (url.protocol !== 'https:' || url.port || url.username || url.password ||
    !/^[a-z0-9.-]+\.[a-z][a-z0-9-]*$/i.test(url.hostname) ||
    /\.(?:localhost|local|internal|lan|home|onion)$/i.test(url.hostname)) {
    throw new Error('书源须使用公开 HTTPS 网址')
  }
  if (base && url.origin !== new URL(base).origin) throw new Error('书源链接指向另一个站点')
  url.hash = ''
  return url
}

/** 只保留使用到的声明式字段。清理后缀与脚本扩展不进入执行环境。 */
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

function rules(value: Record<string, unknown>, keys: string[]): Record<string, string> {
  return Object.fromEntries(keys.flatMap(key => {
    const raw = sourceText(value[key])
    const rule = raw.split('##', 1)[0].trim()
    if (!rule || rule.length > 1000 || /@(?:js|put|get):|<js>|[{}]{2}/i.test(rule)) return []
    return [[key, rule]]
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
  const optionsStart = source.searchUrl.search(/,(?=\s*\{)/)
  const path = optionsStart === -1 ? source.searchUrl : source.searchUrl.slice(0, optionsStart)
  const optionsText = optionsStart === -1 ? '' : source.searchUrl.slice(optionsStart + 1)
  const options: unknown = optionsText ? JSON.parse(optionsText) : {}
  if (!isRuleObject(options)) throw new Error('搜索请求配置无效')
  const method = sourceText(options.method).toUpperCase() || 'GET'
  if (method !== 'GET' && method !== 'POST') throw new Error('书源搜索请求类型不兼容')
  if (options.webView || options.js || options.headers || options.header) throw new Error('书源需要扩展请求')
  const charset = sourceText(options.charset)
  const encoded = encodeSearchKeyword(keyword, charset)
  const substitute = (value: string) => value.replace(/\{\{\s*key\s*\}\}/g, encoded)
    .replace(/\{\{\s*page\s*\}\}/g, '1')
  const address = substitute(path.trim())
  const body = method === 'POST' ? substitute(sourceText(options.body)) : undefined
  if (/\{\{|@js:|<js>/i.test(address + (body ?? '')) ||
    (body !== undefined && (!body || body.length > 4096 || body.startsWith('[') || body.startsWith('{')))) {
    throw new Error('书源搜索模板不兼容')
  }
  return { url: readingUrl(address, source.base).href, body, charset }
}

function isNormalizedSource(value: unknown): value is ReadingSource {
  return isRuleObject(value) && typeof value.base === 'string' && typeof value.searchUrl === 'string'
    && isRuleObject(value.search) && isRuleObject(value.detail) && isRuleObject(value.toc)
    && isRuleObject(value.chapter) && typeof value.name === 'string'
}

function parseSource(value: unknown): ReadingSource | null {
  if (isNormalizedSource(value)) {
    try {
      readingSearchRequest(value, '小说')
      return { ...value, requestGapMs: Math.max(500, Math.min(value.requestGapMs || 500, 5000)) }
    } catch { return null }
  }
  if (!isRuleObject(value) || !['0', ''].includes(String(value.bookSourceType ?? ''))) return null
  const name = sourceText(value.bookSourceName).slice(0, 120)
  const rawBase = sourceText(value.bookSourceUrl)
  const legacy = !value.searchUrl && typeof value.ruleSearchUrl === 'string'
  const searchFields: Record<string, unknown> = legacy ? {
    bookList: value.ruleSearchList, name: value.ruleSearchName, author: value.ruleSearchAuthor,
    bookUrl: value.ruleSearchNoteUrl, intro: value.ruleSearchIntroduce,
  } : ruleObject(value.ruleSearch)
  const searchUrl = legacy
    ? sourceText(value.ruleSearchUrl).replace(/\bsearchKey\b(?!\s*=)/g, '{{key}}').replace(/\bsearchPage\b(?!\s*=)/g, '{{page}}')
    : sourceText(value.searchUrl) || sourceText(searchFields.url)
  if (!name || !rawBase || !/\{\{\s*key\s*\}\}/.test(searchUrl) || searchUrl.length > 4096 ||
      sourceText(value.loginUrl) || sourceText(value.loginCheckJs)) return null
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
  const search = rules(searchFields, ['bookList', 'name', 'author', 'bookUrl', 'intro'])
  const detail = rules(detailFields, ['name', 'author', 'intro', 'tocUrl'])
  const toc = rules(tocFields, ['chapterList', 'chapterName', 'chapterUrl', 'nextTocUrl', 'isVip', 'isPay'])
  const chapter = rules(chapterFields, ['content', 'nextContentUrl'])
  if (!search.bookList || !search.name || !search.bookUrl || !toc.chapterList || !toc.chapterName ||
    !toc.chapterUrl || !chapter.content) return null
  try {
    const address = /^[a-z][a-z0-9+.-]*:\/\//i.test(rawBase) ? rawBase : 'https://' + rawBase
    const base = readingUrl(address).href
    // Legado 用完整的书源地址区分同站点的多套规则，实际请求使用去掉片段的地址。
    const id = base + new URL(address).hash
    const rawToc = sourceText(detailFields.tocUrl)
    // 三五中文网的目录地址只依赖书籍 ID，使用固定路径模板。
    if (rawToc && !detail.tocUrl &&
      !(new URL(base).hostname === 'www.xkushu.info' && /ajax_novels\/chapterlist\//.test(rawToc))) return null
    const rawNextToc = sourceText(tocFields.nextTocUrl)
    const rawNextChapter = sourceText(chapterFields.nextContentUrl)
    if ((rawNextToc && !toc.nextTocUrl) || (rawNextChapter && !chapter.nextContentUrl)) return null
    const rate = /^\d+$/.test(String(value.concurrentRate ?? '')) ? Number(value.concurrentRate) : 500
    const updatedAt = Number(value.lastUpdateTime)
    const source = {
      id, name, base, searchUrl, search, detail, toc, chapter, requestGapMs: Math.max(500, Math.min(rate, 5000)),
      group: sourceText(value.bookSourceGroup).slice(0, 100),
      updatedAt: Number.isFinite(updatedAt) ? updatedAt : 0,
      enabled: value.enabled !== false && value.enable !== false,
      checkKeyword: sourceText(searchFields.checkKeyWord ?? searchFields.checkKeyword).slice(0, 60),
    }
    readingSearchRequest(source, '小说')
    return source
  } catch {
    return null
  }
}

export function parseReadingPack(raw: unknown): ReadingPackSummary {
  const rows = Array.isArray(raw) ? raw : isRuleObject(raw) && Array.isArray(raw.data) ? raw.data : [raw]
  if (!rows.length || !rows.some(row => isNormalizedSource(row) || (isRuleObject(row) && typeof row.bookSourceName === 'string'))) {
    throw new Error('这个文件不是《阅读》书源 JSON')
  }
  const compatible: ReadingSource[] = []
  for (const row of rows) {
    let source: ReadingSource | null
    try { source = parseSource(row) } catch { continue }
    if (source) compatible.push(source)
  }
  const sources = mergeReadingSources(compatible)
  const first = rows.find(row => isRuleObject(row) && typeof row.bookSourceName === 'string')
  return { total: rows.length, sources, duplicates: compatible.length - sources.length, skipped: rows.length - compatible.length,
    firstSourceName: isRuleObject(first) ? sourceText(first.bookSourceName).slice(0, 120) : undefined }
}

export async function loadReadingPack(pack: ReadingSourcePack, signal: AbortSignal): Promise<ReadingPackSummary> {
  const cached = cachedPacks.get(pack.id)
  if (cached && Date.now() - cached.loadedAt < PACK_TTL) return cached.summary
  const urls = pack.url.startsWith(REPOSITORY) ? [pack.url, RAW_REPOSITORY + pack.id + '.json'] : [pack.url]
  let lastError: unknown
  for (const url of urls) {
    try {
      const bytes = await withReadingTimeout(signal, 15_000, async requestSignal => {
        const fetchPack = isTauri() ? tauriFetch : fetch
        const response = await fetchPack(url, {
          signal: requestSignal, credentials: 'omit', referrerPolicy: 'no-referrer', cache: 'no-cache',
        })
        if (!response.ok) throw new Error('书源包暂时无法下载（HTTP ' + response.status + '）')
        return readLimitedResponse(response, PACK_LIMIT)
      })
      const result = parseReadingPack(JSON.parse(new TextDecoder().decode(bytes)))
      if (pack.kind !== '小说') result.sources = []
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
