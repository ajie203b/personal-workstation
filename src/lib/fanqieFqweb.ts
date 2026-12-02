import { isNative, isTauri } from './native'
import { mapWithConcurrency } from './concurrency'
import { BROWSER_UA, LOCAL_PROXY, httpText } from './http'
import type { FanqieBookInfo, FanqieChapterMeta, FanqieRef } from './fanqie'
import {
  chapterHtmlToText,
  decodeHtmlEntities,
  parseBookPage,
  parseChapterJson,
  parseChapterPage,
  parseDirectoryJson,
  mergeFanqieCatalogs,
  withCatalogStatus,
} from './fanqie'
import { decodeFanqieText, hasUnknownFanqieGlyphs } from './fanqieFont'
import { compactNovelSearchText as compact, declaredNovelAliases, normalizeNovelSearchQuery, novelSearchScore, rankNovelSearchItems } from './novelSearch'
import type { ReadingBookSource } from './readingSources'

/**
 * 正文/目录优先来自公开的 FQWeb 节点（番茄 App 协议服务），失败时回退官网 SSR / 目录接口。
 * 搜索同时参考 FQWeb 与搜索引擎索引。
 */
const DEFAULT_FQWEB_BASES = [
  'https://fq-book.nat.netsite.cc:8043',
  'https://fq-book.netsite.cc',
] as const

const CUSTOM_FQWEB_KEY = 'kairos:fqweb-custom-base-v2'
const HEALTH_OK_TTL_MS = 3 * 60_000
const HEALTH_FAIL_TTL_MS = 2 * 60_000
let fqwebHealthCache: { ok: boolean; checkedAt: number } | undefined

export function normalizeCustomFqwebBase(raw: string): string {
  const trimmed = raw.trim().replace(/\/+$/, '')
  if (!trimmed) return ''
  let url: URL
  try { url = new URL(trimmed) } catch { throw new Error('请输入有效的 http:// 或 https:// 节点地址') }
  if ((url.protocol !== 'https:' && url.protocol !== 'http:') || url.username || url.password) {
    throw new Error('节点地址仅支持公开 HTTP/HTTPS 网址')
  }
  if (/^(?:localhost|127\.|10\.|192\.168\.|172\.(?:1[6-9]|2\d|3[01])\.|0\.)/i.test(url.hostname)
    || /\.(?:localhost|local|internal|lan|home|onion)$/i.test(url.hostname)) {
    throw new Error('节点地址不能指向本机或内网地址')
  }
  return url.toString().replace(/\/+$/, '')
}

export function getCustomFqwebBase(): string {
  try {
    const raw = globalThis.localStorage?.getItem(CUSTOM_FQWEB_KEY) ?? ''
    return raw ? normalizeCustomFqwebBase(raw) : ''
  } catch {
    return ''
  }
}

export function setCustomFqwebBase(raw: string): string {
  const normalized = normalizeCustomFqwebBase(raw)
  try {
    if (normalized) globalThis.localStorage?.setItem(CUSTOM_FQWEB_KEY, normalized)
    else globalThis.localStorage?.removeItem(CUSTOM_FQWEB_KEY)
  } catch { /* ignore storage restrictions */ }
  resetFqwebHealthCache()
  return normalized
}

export function resetFqwebHealthCache(): void {
  fqwebHealthCache = undefined
  preferredBases.clear()
}

function getFqwebBases(): string[] {
  const custom = getCustomFqwebBase()
  return custom ? [custom, ...DEFAULT_FQWEB_BASES.filter(base => base !== custom)] : [...DEFAULT_FQWEB_BASES]
}

/** 轻量检测 FQWeb 完整正文节点是否健康；异常时返回 false，避免退化为官网试读锁章。 */
export async function checkFqwebHealth(signal?: AbortSignal, force = false): Promise<boolean> {
  if (!force && fqwebHealthCache) {
    const ttl = fqwebHealthCache.ok ? HEALTH_OK_TTL_MS : HEALTH_FAIL_TTL_MS
    if (Date.now() - fqwebHealthCache.checkedAt < ttl) return fqwebHealthCache.ok
  }
  try {
    await fqwebRequest('/search', { query: '诡秘之主', page: 1 }, 2_500, (raw) => {
      const outer = obj(obj(raw)?.data)
      const code = outer?.code
      const hasData = obj(outer?.data) !== null || Array.isArray(outer?.data)
      if (!hasData || (code != null && !['0', '200'].includes(String(code)))) {
        throw new FqwebError('BAD_DATA', 'FQWeb 节点返回异常')
      }
      return true
    }, signal)
    fqwebHealthCache = { ok: true, checkedAt: Date.now() }
    return true
  } catch {
    signal?.throwIfAborted()
    fqwebHealthCache = { ok: false, checkedAt: Date.now() }
    return false
  }
}

const BING_SEARCH = 'https://cn.bing.com/search'
const FANQIE_SITE = 'https://fanqienovel.com'
const SEARCH_TIMEOUT = 5_000
const CATALOG_FALLBACK_DELAY = 800
const CATALOG_TTL = 5 * 60_000
const CATALOG_CACHE_LIMIT = 24
const catalogCache = new Map<string, { startedAt: number; result: Promise<FanqieBookInfo>; summary?: FanqieSearchItem }>()

export const FANQIE_WEB_CORS_HINT =
  '网页版受浏览器跨域限制，请使用 Kairos 桌面/安卓版，或在本机运行跨域代理 127.0.0.1:8787'

export type FqwebErrorCode =
  | 'UNAVAILABLE'
  | 'BAD_DATA'
  | 'EMPTY'
  | 'NOT_FOUND'
  | 'RATE_LIMITED'

export class FqwebError extends Error {
  code: FqwebErrorCode
  constructor(code: FqwebErrorCode, message: string) {
    super(message)
    this.name = 'FqwebError'
    this.code = code
  }
}

export interface FanqieSearchItem {
  bookId: string
  title: string
  aliases?: string[]
  topics?: string[]
  indexedTitle?: true
  author?: string
  cover?: string
  abstract?: string
  status?: string
  wordCount?: number
  chapterCount?: number
  readingSource?: ReadingBookSource
}

export interface FqwebChapterContent {
  title: string
  content: string
  bookId?: string
  sectionHeading?: true
  unknownGlyphs: boolean
}

const preferredBases = new Map<string, string>()

/* ---------------- 基础请求与 URL 去重 ---------------- */

function chinaDate(): string {
  return new Date(Date.now() + 8 * 3600_000).toISOString().slice(0, 10)
}

/** 去重 URL 查询参数（防止重定向或拼接后出现重复 nt= 参数） */
export function dedupeQueryParams(rawUrl: string): string {
  const url = new URL(rawUrl)
  const deduped = new URLSearchParams()
  for (const [k, v] of url.searchParams.entries()) {
    deduped.set(k, v)
  }
  url.search = deduped.toString()
  return url.toString()
}

export function buildFqwebUrl(base: string, path: string, params?: Record<string, string | number>): string {
  const url = new URL(base)
  const cleanBasePath = url.pathname.replace(/\/+$/, '')
  const cleanPath = path.replace(/^\/+/, '')
  url.pathname = cleanPath ? `${cleanBasePath}/${cleanPath}` : cleanBasePath || '/'
  // 先去重（例如跳转前已附带 nt=），再按最新参数覆盖
  const merged = new URLSearchParams()
  for (const [k, v] of url.searchParams.entries()) {
    if (k !== 'nt') merged.set(k, v)
  }
  for (const [k, v] of Object.entries(params ?? {})) merged.set(k, String(v))
  merged.set('nt', chinaDate())
  url.search = merged.toString()
  return url.toString()
}

function isWebCorsFailure(err: unknown): boolean {
  if (isNative() || isTauri()) return false
  const msg = err instanceof Error ? err.message : String(err ?? '')
  return /failed to fetch|networkerror|load failed|network request failed|cors/i.test(msg)
}

function checkStatus(status: number) {
  if (status === 429) throw new FqwebError('RATE_LIMITED', '书源请求过多，请稍后重试')
  if (status < 200 || status >= 300) throw new Error(`HTTP ${status}`)
}

async function fetchText(
  url: string,
  timeoutMs: number,
  accept = 'application/json, text/plain, */*',
  proxyFallback = !url.startsWith(LOCAL_PROXY),
  signal?: AbortSignal,
) {
  const target = dedupeQueryParams(url)
  const headers: Record<string, string> = isNative() || isTauri() ? { 'User-Agent': BROWSER_UA, Accept: accept } : { Accept: accept }
  const { body } = await httpText(target, {
    headers,
    timeoutMs,
    connectTimeoutMs: Math.min(timeoutMs, 5_000),
    proxyFallback,
    signal,
    onStatus: checkStatus,
  })
  return body
}

async function fqwebRequest<T>(
  path: string,
  params: Record<string, string | number>,
  timeoutMs: number,
  parse: (raw: unknown) => T,
  signal?: AbortSignal,
): Promise<T> {
  const allBases = getFqwebBases()
  const preferred = preferredBases.get(path)
  const bases = preferred && allBases.includes(preferred)
    ? [preferred, ...allBases.filter((base) => base !== preferred)]
    : allBases
  let dataError: FqwebError | undefined
  let sawWebCors = false
  for (const base of bases) {
    try {
      const text = await fetchText(buildFqwebUrl(base, path, params), timeoutMs, undefined, true, signal)
      signal?.throwIfAborted()
      let raw: unknown
      try {
        raw = JSON.parse(text)
      } catch {
        throw new FqwebError('BAD_DATA', '书源返回的不是有效 JSON')
      }
      const result = parse(raw)
      preferredBases.set(path, base)
      return result
    } catch (e) {
      signal?.throwIfAborted()
      if (e instanceof FqwebError) {
        if (e.code === 'RATE_LIMITED') throw e
        if (!dataError || e.code === 'NOT_FOUND') dataError = e
      } else if (isWebCorsFailure(e)) {
        sawWebCors = true
      }
    }
  }
  if (dataError) throw dataError
  if (sawWebCors) throw new FqwebError('UNAVAILABLE', FANQIE_WEB_CORS_HINT)
  throw new FqwebError('UNAVAILABLE', '书源暂时连不上')
}

function obj(v: unknown): Record<string, unknown> | null {
  return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null
}

function str(v: unknown): string {
  return typeof v === 'string' ? v : typeof v === 'number' ? String(v) : ''
}

function num(v: unknown): number | undefined {
  const n = typeof v === 'string' ? Number(v.replace(/,/g, '')) : v
  return typeof n === 'number' && Number.isFinite(n) ? n : undefined
}

function msFromSeconds(v: unknown): number | undefined {
  const n = num(v)
  if (!n) return undefined
  return n > 10_000_000_000 ? n : n * 1000
}

/** FQWeb 统一外壳：{ data: { code:"0", data: {...}, message } } */
function payload(raw: unknown): Record<string, unknown> {
  const outer = obj(obj(raw)?.data)
  if (!outer) throw new FqwebError('BAD_DATA', '接口没有返回 data')
  const code = outer.code
  if (String(code) === '429') throw new FqwebError('RATE_LIMITED', '书源请求过多，请稍后重试')
  if (code != null && String(code) !== '0' && String(code) !== '200') {
    throw new FqwebError('BAD_DATA', str(outer.message) || `接口 code=${String(code)}`)
  }
  const inner = obj(outer.data)
  if (!inner) throw new FqwebError('BAD_DATA', '接口 data 为空')
  return inner
}

/* ---------------- 书籍信息 / 目录 / 正文 ---------------- */

function tagsOf(raw: Record<string, unknown>): string[] {
  const tags = raw.tags
  if (Array.isArray(tags)) return tags.map((t) => str(t)).filter(Boolean).slice(0, 6)
  if (typeof tags === 'string') return tags.split(/[,，、]/).map((t) => t.trim()).filter(Boolean).slice(0, 6)
  const cat = str(raw.category)
  return cat ? [cat] : []
}

function bookFromRaw(raw: Record<string, unknown>, chapters: FanqieChapterMeta[] = []): FanqieBookInfo {
  const bookId = str(raw.book_id)
  if (!bookId) throw new FqwebError('BAD_DATA', '书籍信息缺少 book_id')
  const completed = num(raw.creation_status) === 0
  return withCatalogStatus({
    bookId,
    title: str(raw.book_name) || str(raw.book_short_name) || `小说 ${bookId}`,
    author: str(raw.author) || '佚名',
    cover: str(raw.detail_page_thumb_url) || str(raw.thumb_url) || str(raw.audio_thumb_uri) || undefined,
    abstract: str(raw.abstract) || str(raw.book_abstract_v2) || '',
    status: completed ? '已完结' : '连载中',
    statusKind: completed ? 'done' : 'serial',
    wordCount: num(raw.word_number),
    chapterCount: Math.max(chapters.length, num(raw.serial_count) ?? 0),
    tags: tagsOf(raw),
    lastChapterTitle: str(raw.last_chapter_title) || undefined,
    updatedAt: msFromSeconds(raw.last_chapter_update_time ?? raw.last_publish_time),
    chapters,
    fetchedAt: Date.now(),
    fontChanged: false,
  })
}

function chapterFromRaw(raw: unknown, index: number): FanqieChapterMeta | null {
  const ch = obj(raw)
  if (!ch) return null
  const itemId = str(ch.item_id)
  if (!itemId) return null
  return {
    itemId,
    title: decodeHtmlEntities(str(ch.title)),
    index,
    volume: decodeHtmlEntities(str(ch.volume_name)) || undefined,
    // FQWeb 的 content 接口对目录里标记锁定的章也返回完整正文
    locked: false,
    paid: false,
    wordCount: num(ch.chapter_word_number),
  }
}

/** /catalog：一次拿书信息 + 全目录（约 1MB） */
export function parseFqwebCatalog(raw: unknown): FanqieBookInfo {
  const inner = payload(raw)
  const infoRaw = obj(inner.book_info)
  if (!infoRaw) throw new FqwebError('BAD_DATA', '目录里没有书籍信息')
  const list = Array.isArray(inner.item_data_list)
    ? inner.item_data_list
    : Array.isArray(inner.catalog_data)
      ? inner.catalog_data
      : []
  const chapters: FanqieChapterMeta[] = []
  const seen = new Set<string>()
  for (const item of list) {
    const ch = chapterFromRaw(item, chapters.length + 1)
    if (!ch || seen.has(ch.itemId)) continue
    seen.add(ch.itemId)
    chapters.push(ch)
  }
  if (!chapters.length) throw new FqwebError('NOT_FOUND', '没有拿到目录')
  return bookFromRaw(infoRaw, chapters)
}

async function fetchOfficialBookById(bookId: string, signal: AbortSignal): Promise<FanqieBookInfo> {
  const html = await fetchText(`${FANQIE_SITE}/page/${bookId}`, 12_000, 'text/html,*/*', true, signal)
  const info = parseBookPage(html)
  if (info.chapters.length < info.chapterCount) {
    try {
      const dirRaw = JSON.parse(
        await fetchText(`${FANQIE_SITE}/api/reader/directory/detail?bookId=${bookId}`, 12_000, undefined, true, signal),
      ) as unknown
      const chapters = parseDirectoryJson(dirRaw)
      if (chapters.length) return mergeFanqieCatalogs(info, { ...info, chapters, chapterCount: chapters.length })
    } catch {
      signal.throwIfAborted()
    }
  }
  if (!info.chapters.length) throw new FqwebError('NOT_FOUND', '官网书籍页没有返回章节目录')
  return info
}

/** 响应快不是唯一标准：不完整目录必须与另一条链路比较后再返回。 */
async function loadCatalog(bookId: string, requestSignal?: AbortSignal): Promise<FanqieBookInfo> {
  const controller = new AbortController()
  const { signal } = controller
  const cancel = () => controller.abort(requestSignal?.reason)
  requestSignal?.addEventListener('abort', cancel, { once: true })
  if (requestSignal?.aborted) cancel()
  let startFallback = () => {}
  let timer: ReturnType<typeof setTimeout> | undefined
  const fallback = new Promise<FanqieBookInfo>((resolve, reject) => {
    startFallback = () => {
      clearTimeout(timer)
      startFallback = () => {}
      void fetchOfficialBookById(bookId, signal).then(resolve, reject)
    }
    timer = setTimeout(() => startFallback(), CATALOG_FALLBACK_DELAY)
  })
  let primaryInfo: FanqieBookInfo | undefined
  const primary = fqwebRequest('/catalog', { book_id: bookId }, 12_000, parseFqwebCatalog, signal).then(info => {
    primaryInfo = info
    return info
  })
  const primaryWithFallback = primary.catch(error => {
    if (!signal.aborted) startFallback()
    throw error
  })
  try {
    let first: FanqieBookInfo
    try {
      first = await Promise.any([primaryWithFallback, fallback])
    } catch (error) {
      startFallback()
      try { first = await fallback }
      catch { throw error }
    }
    if (first.catalogComplete) return first
    startFallback()
    const other = first === primaryInfo ? fallback : primary
    const candidate = await other.catch(() => undefined)
    return candidate ? mergeFanqieCatalogs(first, candidate) : first
  } finally {
    clearTimeout(timer)
    requestSignal?.removeEventListener('abort', cancel)
    controller.abort()
  }
}

export function fetchFanqieBookById(bookId: string, refresh = false, signal?: AbortSignal): Promise<FanqieBookInfo> {
  const previous = catalogCache.get(bookId)
  if (!refresh && previous && Date.now() - previous.startedAt < CATALOG_TTL) return previous.result
  const result = loadCatalog(bookId, signal).then(info => {
    const entry = catalogCache.get(bookId)
    if (entry?.result === result && info.bookId === bookId) entry.summary = summarizeBook(info)
    return info
  }).catch(error => {
    if (catalogCache.get(bookId)?.result === result) catalogCache.delete(bookId)
    throw error
  })
  catalogCache.delete(bookId)
  catalogCache.set(bookId, { startedAt: Date.now(), result })
  if (catalogCache.size > CATALOG_CACHE_LIMIT) catalogCache.delete(catalogCache.keys().next().value!)
  return result
}

function summarizeBook({ bookId, title, author, cover, abstract, status, wordCount, chapterCount }: FanqieBookInfo): FanqieSearchItem {
  const aliases = declaredNovelAliases(title, abstract)
  return { bookId, title, author, cover, abstract, status, wordCount, chapterCount, aliases }
}

function cleanContent(raw: string, title: string): string {
  let text = raw.replace(/\r\n?/g, '\n')
  if (/<p[\s>]|<br\s*\/?>|<div[\s>]/i.test(text)) text = chapterHtmlToText(text)
  else text = decodeHtmlEntities(text)
  text = decodeFanqieText(text)
  text = text
    .replace(/[\u200b-\u200d\u2060\ufeff]/g, '')
    .split('\n')
    .map((line) => line.replace(/^[\u3000\t ]+/, '').trimEnd())
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
  const lines = text.split('\n')
  if (title && lines[0]?.trim() === title.trim()) lines.shift()
  return lines.join('\n').trim()
}

/** /content：完整正文（含锁定章），纯文本或出版书的 HTML */
export function parseFqwebContent(raw: unknown): FqwebChapterContent {
  const inner = payload(raw)
  const contentRaw = str(inner.content)
  if (!contentRaw.trim()) throw new FqwebError('EMPTY', '这一章没有返回正文')
  const title = decodeHtmlEntities(str(inner.title)).trim()
  const content = cleanContent(contentRaw, title)
  if (!content) throw new FqwebError('EMPTY', '这一章清洗后是空的')
  const bookId = str(obj(inner.novel_data)?.book_id) || undefined
  if (/^本章节内容为空[，,]请翻页[。！!]?$/u.test(content)) {
    // 出版书的分部扉页可只有标题，普通章节的空正文仍需尝试回退书源。
    if (/^(?:[上中下][部卷篇]|第[一二三四五六七八九十百零〇\d]+[部卷篇])(?:[\s：:·、—-]|$)/u.test(title)) {
      return { title, content: title, bookId, sectionHeading: true, unknownGlyphs: false }
    }
    throw new FqwebError('EMPTY', '书源没有返回正文')
  }
  return {
    title,
    content,
    bookId,
    unknownGlyphs: hasUnknownFanqieGlyphs(content),
  }
}

async function fetchOfficialChapterContent(itemId: string, signal?: AbortSignal): Promise<FqwebChapterContent> {
  try {
    const jsonText = await fetchText(`${FANQIE_SITE}/api/reader/full?itemId=${itemId}`, 12_000, undefined, true, signal)
    const parsed = parseChapterJson(JSON.parse(jsonText))
    if (parsed && !parsed.truncated && parsed.content.trim()) {
      return {
        title: parsed.title,
        content: parsed.content,
        bookId: parsed.bookId,
        unknownGlyphs: parsed.unknownGlyphs,
      }
    }
  } catch {
    signal?.throwIfAborted()
  }
  const html = await fetchText(`${FANQIE_SITE}/reader/${itemId}`, 12_000, 'text/html,*/*', true, signal)
  const pageData = parseChapterPage(html)
  if (pageData.truncated) {
    throw new FqwebError('EMPTY', '原网页仅提供试读，暂时无法获取该章节的完整正文')
  }
  if (!pageData.content.trim()) {
    throw new FqwebError('EMPTY', '官网章节正文为空')
  }
  return {
    title: pageData.title,
    content: pageData.content,
    bookId: pageData.bookId,
    unknownGlyphs: pageData.unknownGlyphs,
  }
}

export async function fetchFanqieChapterContent(itemId: string, signal?: AbortSignal): Promise<FqwebChapterContent> {
  try {
    return await fqwebRequest('/content', { item_id: itemId }, 12_000, parseFqwebContent, signal)
  } catch (fqErr) {
    signal?.throwIfAborted()
    if (fqErr instanceof FqwebError && fqErr.code === 'RATE_LIMITED') throw fqErr
    try {
      return await fetchOfficialChapterContent(itemId, signal)
    } catch (officialErr) {
      signal?.throwIfAborted()
      if (officialErr instanceof FqwebError && officialErr.code === 'EMPTY') throw officialErr
      throw fqErr
    }
  }
}

/** 把章节链接解析成书籍：先查章节的 novel_data.book_id，再拉目录 */
export async function fetchFanqieBookByRef(ref: FanqieRef): Promise<FanqieBookInfo> {
  if (ref.kind === 'book') return fetchFanqieBookById(ref.id)
  if (ref.kind === 'topic') {
    const item = await fetchTopicBook(ref.id)
    if (!item) throw new FqwebError('NOT_FOUND', '没有找到该链接对应的书籍')
    return fetchFanqieBookById(item.bookId)
  }
  if (ref.kind === 'chapter') {
    const content = await fetchFanqieChapterContent(ref.id)
    if (!content.bookId) throw new FqwebError('BAD_DATA', '章节里没有所属书籍 ID')
    return fetchFanqieBookById(content.bookId)
  }
  // 纯数字：先当书 ID 试目录，失败再当章节 ID
  try {
    return await fetchFanqieBookById(ref.id)
  } catch (e) {
    if (e instanceof FqwebError && e.code === 'RATE_LIMITED') throw e
    const content = await fetchFanqieChapterContent(ref.id)
    if (!content.bookId) throw new FqwebError('BAD_DATA', '章节里没有所属书籍 ID')
    return fetchFanqieBookById(content.bookId)
  }
}

/* ---------------- 搜索 ---------------- */

function extractSearchItems(raw: unknown): FanqieSearchItem[] {
  const out: FanqieSearchItem[] = []
  const seen = new Set<string>()
  const visit = (v: unknown, depth: number) => {
    if (!v || depth > 12) return
    if (Array.isArray(v)) {
      for (const item of v) visit(item, depth + 1)
      return
    }
    const o = obj(v)
    if (!o) return
    const id = str(o.book_id)
    const name = str(o.book_name)
    if (id && name && !seen.has(id)) {
      seen.add(id)
      const completed = num(o.creation_status) === 0
      out.push({
        bookId: id,
        title: decodeHtmlEntities(name),
        author: decodeHtmlEntities(str(o.author)) || undefined,
        cover: str(o.thumb_url) || str(o.detail_page_thumb_url) || undefined,
        abstract: decodeHtmlEntities(str(o.abstract)) || undefined,
        status: completed ? '已完结' : '连载中',
        wordCount: num(o.word_number) ?? num(o.word_count),
        chapterCount: num(o.serial_count) || num(o.chapter_number),
      })
      return
    }
    for (const key of ['search_tabs', 'book_data', 'data', 'book_list', 'books', 'list']) {
      if (key in o) visit(o[key], depth + 1)
    }
  }
  visit(raw, 0)
  return out
}

export function parseFqwebSearch(raw: unknown): FanqieSearchItem[] {
  return extractSearchItems(raw)
}

function decodeXml(s: string): string {
  return decodeHtmlEntities(s.replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1'))
}

function stripIndexedTitle(s: string): string {
  return s
    .replace(/\s*[_|-]\s*番茄小说.*$/i, '')
    .replace(/\s*[-_]\s*fanqienovel.*$/i, '')
    .replace(/完整版.*$/i, '')
    .trim()
}

function parseBingLinks(xml: string, page: 'page' | 'author-page' | 'keyword'): Array<{ id: string; title: string }> {
  const out: Array<{ id: string; title: string }> = []
  const seen = new Set<string>()
  const target = new RegExp(`https?://(?:www\\.)?fanqienovel\\.com/${page}/(\\d{6,20})(?!\\d)`, 'i')
  for (const m of xml.matchAll(/<item>([\s\S]*?)<\/item>/gi)) {
    const block = m[1]
    const title = decodeXml(/<title>([\s\S]*?)<\/title>/i.exec(block)?.[1] ?? '')
    const link = decodeXml(/<link>([\s\S]*?)<\/link>/i.exec(block)?.[1] ?? '')
    const desc = decodeXml(/<description>([\s\S]*?)<\/description>/i.exec(block)?.[1] ?? '')
    const hit = target.exec(`${link} ${desc} ${block}`)
    if (!hit || seen.has(hit[1])) continue
    seen.add(hit[1])
    out.push({ id: hit[1], title })
  }
  return out
}

export function parseBingRss(xml: string): Array<{ bookId: string; title: string }> {
  return parseBingLinks(xml, 'page').map(({ id, title }) => ({ bookId: id, title: stripIndexedTitle(title) || `小说 ${id}` }))
}

export function fanqieWebSearchUrl(query: string): string {
  const url = new URL(BING_SEARCH)
  url.searchParams.set('q', `site:fanqienovel.com/page ${query}`)
  return url.toString()
}

async function fetchBingRss(url: URL, signal?: AbortSignal): Promise<string> {
  url.searchParams.set('format', 'rss')
  const target = isNative() || isTauri() ? url.href : LOCAL_PROXY + encodeURIComponent(url.href)
  const xml = await fetchText(target, SEARCH_TIMEOUT, 'application/rss+xml, application/xml, text/xml, */*', false, signal)
  if (!/<rss[\s>]/i.test(xml)) throw new FqwebError('BAD_DATA', '网页索引暂时不可用')
  return xml
}

async function searchBing(query: string, signal?: AbortSignal): Promise<FanqieSearchItem[]> {
  return parseBingRss(await fetchBingRss(new URL(fanqieWebSearchUrl(query)), signal))
}

const titleText = (html: string) => decodeHtmlEntities(html.replace(/<[^>]*>/g, '')).trim()

function topicTitle(title: string): string {
  return titleText(title).replace(/\s*[-_｜|]\s*番茄小说(?:官网)?\s*$/u, '').replace(/\s*相关帖子\s*$/u, '').trim()
}

function topicMatch(query: string, title: string): number {
  const key = compact(query)
  const alias = compact(title)
  if (key && key === alias) return 2
  return key.length >= 4 && alias.includes(key) ? 1 : 0
}

async function fetchTopicBook(id: string, signal?: AbortSignal): Promise<FanqieSearchItem | null> {
  if (!/^\d{6,20}$/.test(id)) return null
  const url = `${FANQIE_SITE}/keyword/${id}`
  const html = await fetchText(url, SEARCH_TIMEOUT, 'text/html', undefined, signal)
  const alias = topicTitle(/<title\b[^>]*>([\s\S]*?)<\/title>/i.exec(html)?.[1] ?? '')
  const detail = /<div\b[^>]*\bclass=["'][^"']*\bbook-detail\b[^"']*["'][^>]*>/i.exec(html)
  if (!detail) return null
  // 话题页的「作品详情」有明确关联的书。帖子和推荐列表里的链接不是该别名的依据。
  const card = html.slice(detail.index, detail.index + 12_000)
  const book = /<a\b(?=[^>]*\bclass=["'][^"']*\bbook-title\b[^"']*["'])[^>]*\bhref=["'](?:https:\/\/(?:www\.)?fanqienovel\.com)?\/page\/(\d{6,20})(?:[/?#][^"']*)?["'][^>]*>\s*<h3\b[^>]*>([\s\S]*?)<\/h3>/i.exec(card)
  if (!book) return null
  const title = decodeFanqieText(titleText(book[2]))
  if (!title) return null
  const authorHtml = /<div\b[^>]*\bclass=["']author["'][^>]*>([\s\S]*?)<\/div>/i.exec(card.slice(book.index + book[0].length))?.[1]
  const author = authorHtml ? decodeFanqieText(titleText(authorHtml)).replace(/\s*[/／]\s*著$/u, '') : undefined
  const aliasKey = compact(alias)
  const authorKey = compact(author ?? '')
  return {
    bookId: book[1], title, author,
    aliases: aliasKey && !aliasKey.includes(compact(title)) && !(authorKey.length >= 2 && aliasKey.includes(authorKey))
      ? [alias] : undefined,
  }
}

async function searchTopicBooks(query: string, signal?: AbortSignal): Promise<FanqieSearchItem[]> {
  if (compact(query).length < 4) return []
  const terms = query.replace(/^[^:：]{1,12}[:：]/u, '').replace(/[^\p{L}\p{N}]+/gu, ' ').trim()
  if (!terms) return []
  const url = new URL(BING_SEARCH)
  url.searchParams.set('q', `site:fanqienovel.com/keyword ${terms}`)
  const xml = await fetchBingRss(url, signal)
  // 同一个索引也会直接返回图书页，例如完整书名在 /page 搜索漏掉时。
  const direct = parseBingRss(xml)
  const hits = parseBingLinks(xml, 'keyword')
  const candidates = hits.map(({ id, title }) => ({ id, match: topicMatch(query, topicTitle(title)) }))
    .filter(({ match }) => match > 0).sort((a, b) => b.match - a.match).slice(0, 2)
  const books = await Promise.allSettled(candidates.map(({ id }) => fetchTopicBook(id, signal)))
  return [...direct, ...books.flatMap((book) => {
    if (book.status !== 'fulfilled' || !book.value) return []
    const item = book.value
    return novelSearchScore(query)(item) > 0 ? [item] : []
  })]
}

async function searchSoBooks(query: string, signal?: AbortSignal): Promise<FanqieSearchItem[]> {
  const url = new URL('https://www.so.com/s')
  url.searchParams.set('q', `site:fanqienovel.com ${query}`)
  const html = await fetchText(url.href, SEARCH_TIMEOUT, 'text/html', undefined, signal)
  const links = html.matchAll(/<a\b[^>]*\bdata-mdurl=["']https?:\/\/(?:www\.)?fanqienovel\.com\/(page|keyword)\/(\d{6,20})(?:[/?#][^"']*)?["'][^>]*>([\s\S]*?)<\/a>/gi)
  const key = compact(query)
  const items: FanqieSearchItem[] = []
  const topics = new Set<string>()
  for (const [, kind, bookId, title] of links) {
    if (kind === 'page') items.push({ bookId, title: stripIndexedTitle(titleText(title)) })
    else if (key.length <= 2 && compact(topicTitle(title)).includes(key)) topics.add(bookId)
  }
  const topicBooks = await mapWithConcurrency([...topics].slice(0, 6), 3, async id => {
    try {
      const book = await fetchTopicBook(id, signal)
      if (!book || !compact(book.title).includes(key)) return []
      return [{ bookId: book.bookId, title: book.title, author: book.author }]
    } catch {
      signal?.throwIfAborted()
      return []
    }
  })
  return [...items, ...topicBooks.flat()]
}

async function searchAuthorBooks(query: string, signal?: AbortSignal): Promise<FanqieSearchItem[]> {
  const firstTerm = query.split(/\s+/, 1)[0]
  const authorKey = compact(firstTerm)
  if (authorKey.length < 2) return []
  const lookup = async (scope: 'author-page' | 'keyword') => {
    const url = new URL(BING_SEARCH)
    url.searchParams.set('q', `site:fanqienovel.com/${scope} ${firstTerm}`)
    const xml = await fetchBingRss(url, signal).catch(() => { signal?.throwIfAborted(); return '' })
    const authors = parseBingLinks(xml, 'author-page').map(({ id, title }) => ({
      id,
      name: stripIndexedTitle(title.split(/\s*[_｜|]\s*代表作/u, 1)[0])
        .replace(/^番茄小说(?:网)?签约作者\s*/u, ''),
    }))
    return authors.find(({ name }) => compact(name) === authorKey)
      ?? authors.find(({ name }) => compact(name).startsWith(authorKey))
  }
  const match = await lookup('author-page') ?? await lookup('keyword')
  if (!match) return []
  const html = await fetchText(`${FANQIE_SITE}/author-page/${match.id}`, SEARCH_TIMEOUT, 'text/html', undefined, signal)
  const cards = html.matchAll(/<h2\b[^>]*>\s*<a\b[^>]*\bhref=["']\/page\/(\d{6,20})["'][^>]*>([\s\S]*?)<\/a>\s*<\/h2>/gi)
  const items = Array.from(cards, ([, bookId, title]) => ({
    bookId, title: decodeFanqieText(titleText(title)), author: match.name,
  }))
  return items
}

async function searchFqweb(query: string, signal?: AbortSignal): Promise<FanqieSearchItem[]> {
  return fqwebRequest('/search', { query, page: 1 }, 2_500, (raw) => {
    const items = parseFqwebSearch(raw)
    if (!items.length) {
      // 接口出错时可能仍返回 HTTP 200。确认确实有结果列表（包括空列表）。
      const outer = obj(obj(raw)?.data)
      const code = outer?.code
      const hasData = obj(outer?.data) !== null || Array.isArray(outer?.data)
      if (!hasData || (code != null && !['0', '200'].includes(String(code)))) {
        throw new FqwebError('BAD_DATA', '书源搜索暂时不可用')
      }
    }
    return items
  }, signal)
}

/** 补查单个书名片段，不启动作者、话题等整套兜底。 */
export async function searchFanqieTitleClue(clue: string, signal: AbortSignal): Promise<FanqieSearchItem[]> {
  const [node, index] = await Promise.allSettled([searchFqweb(clue, signal), searchBing(clue, signal)])
  signal.throwIfAborted()
  if (node.status === 'rejected' && index.status === 'rejected') throw node.reason
  return [node, index].flatMap(response => response.status === 'fulfilled' ? response.value : [])
}

const searchCache = new Map<string, { at: number; items: FanqieSearchItem[] }>()
const SEARCH_TTL = 10 * 60_000
const VERIFIED_FANQIE_ALIASES: FanqieSearchItem[] = [
  {
    // 官网话题 7551526397173450771 的同名帖子单独推荐了该作品，首章链接指向此书号。
    bookId: '7501902210347830334',
    title: '公考逆袭：从面试开始一路攀登',
    author: '元明小阳',
    aliases: ['她上岸提分手，我转身成领导秘书'],
  },
]

function mergeSearchItem(items: Map<string, FanqieSearchItem>, item: FanqieSearchItem, score: (item: FanqieSearchItem) => number) {
  const previous = items.get(item.bookId)
  if (!previous) items.set(item.bookId, item)
  else {
    items.set(item.bookId, {
      ...previous,
      title: score(item) > score(previous) ? item.title : previous.title,
      author: previous.author || item.author,
      cover: previous.cover || item.cover,
      abstract: previous.abstract || item.abstract,
      status: previous.status || item.status,
      wordCount: previous.wordCount ?? item.wordCount,
      chapterCount: previous.chapterCount ?? item.chapterCount,
      aliases: item.aliases?.length ? [...new Set([...(previous.aliases ?? []), ...item.aliases])] : previous.aliases,
    })
  }
}

export async function completeFanqieResultCard(item: FanqieSearchItem, signal?: AbortSignal): Promise<FanqieSearchItem> {
  if (item.author || !/^\d{6,20}$/.test(item.bookId)) return item
  try {
    const html = await fetchText(`${FANQIE_SITE}/page/${item.bookId}`, 3_000, 'text/html', true, signal)
    const detail = parseBookPage(html)
    if (detail.bookId !== item.bookId || compact(detail.title) !== compact(item.title)) return item
    const verified = summarizeBook(detail)
    return { ...item, ...verified, aliases: verified.aliases ?? item.aliases }
  } catch {
    signal?.throwIfAborted()
    return item
  }
}

/** 常用来源漏掉书名或作者时，再查询补充索引和番茄作者页。 */
export async function searchFanqieBooks(
  query: string,
  onResults?: (items: FanqieSearchItem[]) => void,
  signal?: AbortSignal,
): Promise<FanqieSearchItem[]> {
  signal?.throwIfAborted()
  const keyword = normalizeNovelSearchQuery(query)
  if (!compact(keyword)) return []
  const key = keyword.toLowerCase()
  const score = novelSearchScore(keyword)
  const known = new Map(VERIFIED_FANQIE_ALIASES.map(item => [item.bookId, item]))
  for (const { startedAt, summary } of catalogCache.values()) {
    if (summary && Date.now() - startedAt < CATALOG_TTL && score(summary) > 0) mergeSearchItem(known, summary, score)
  }
  const knownMatches = rankNovelSearchItems(keyword, [...known.values()])
  const cached = searchCache.get(key)
  if (cached && Date.now() - cached.at < SEARCH_TTL) {
    const combined = new Map(knownMatches.map(item => [item.bookId, item]))
    for (const item of cached.items) mergeSearchItem(combined, item, score)
    return rankNovelSearchItems(keyword, [...combined.values()])
  }

  const preview = new Map(knownMatches.map(item => [item.bookId, item]))
  if (knownMatches.length) onResults?.(knownMatches)
  const collect = (requests: Promise<FanqieSearchItem[]>[]) => Promise.allSettled(requests.map(async (request) => {
    const found = await request
    if (!signal?.aborted && onResults && found.some((item) => score(item) > 0)) {
      for (const item of found) mergeSearchItem(preview, item, score)
      onResults(rankNovelSearchItems(keyword, [...preview.values()]))
    }
    return found
  }))
  const nativeSearch = isNative() || isTauri()
  const shortQuery = nativeSearch && compact(keyword).length <= 2
  const primary = [searchFqweb(keyword, signal), searchBing(keyword, signal)]
  if (shortQuery) primary.push(searchSoBooks(keyword, signal))
  const sources = await collect(primary)
  signal?.throwIfAborted()
  const primaryResults = sources.flatMap((source) => source.status === 'fulfilled' ? source.value : [])
  const hasMatch = primaryResults.some((item) => score(item) > 0)
  const hasExact = primaryResults.some((item) => score(item) === 5)
  if (!hasMatch || (keyword.includes(':') && !hasExact)) {
    const fallback = [searchTopicBooks(keyword, signal)]
    if (!hasMatch) {
      fallback.push(searchAuthorBooks(keyword, signal))
      if (nativeSearch && !shortQuery) fallback.unshift(searchSoBooks(keyword, signal))
    }
    sources.push(...await collect(fallback))
  }
  signal?.throwIfAborted()
  if (!knownMatches.length && sources.every((source) => source.status === 'rejected')) {
    const limited = sources.find((source) => source.status === 'rejected' && source.reason instanceof FqwebError && source.reason.code === 'RATE_LIMITED')
    if (limited?.status === 'rejected') throw limited.reason
    const corsErr = sources.find((source) => source.status === 'rejected' && (
      isWebCorsFailure(source.reason) || (source.reason instanceof FqwebError && source.reason.message === FANQIE_WEB_CORS_HINT)
    ))
    if (corsErr) throw new FqwebError('UNAVAILABLE', FANQIE_WEB_CORS_HINT)
    throw new FqwebError('UNAVAILABLE', '在线搜索暂时不可用')
  }
  const byId = new Map(knownMatches.map(item => [item.bookId, item]))
  for (const source of sources) {
    if (source.status !== 'fulfilled') continue
    for (const item of source.value) mergeSearchItem(byId, item, score)
  }
  const items = rankNovelSearchItems(keyword, [...byId.values()])
  if (items[0]) {
    const populated = await completeFanqieResultCard(items[0], signal)
    if (populated !== items[0]) {
      items[0] = populated
      onResults?.(items)
    }
  }
  if (items.length) searchCache.set(key, { at: Date.now(), items })
  return items
}
