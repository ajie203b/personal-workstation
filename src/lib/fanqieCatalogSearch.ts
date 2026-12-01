import { mapWithConcurrency } from './concurrency'
import { parseBookPage } from './fanqie'
import { decodeFanqieText } from './fanqieFont'
import { parseFqwebSearch, type FanqieSearchItem } from './fanqieFqweb'
import { httpText } from './http'
import { compactNovelSearchText, rankNovelSearchItems } from './novelSearch'

const SITE = 'https://fanqienovel.com'
const CATALOG_PAGES = ['0', '11', '38', '44']
const CACHE_TTL = 30 * 60_000
const cached = new Map<string, { loadedAt: number; items: FanqieSearchItem[] }>()
const categoryBooks = new Map<number, { loadedAt: number; items: FanqieSearchItem[] }>()
let cachedCategories: { loadedAt: number; byName: Map<string, { id: number; name: string }> } | undefined
const PRIVATE_GLYPHS = /\p{Co}/u

export function parseFanqieCatalog(html: string): FanqieSearchItem[] {
  // 官网书单把 URL 和标题作为 JSON 字符串内嵌在页面里，斜线可能写成 \u002F。
  const entries = html.matchAll(/"url"\s*:\s*("(?:[^"\\]|\\.)*")\s*,\s*"title"\s*:\s*("(?:[^"\\]|\\.)*")/g)
  const items = new Map<string, FanqieSearchItem>()
  for (const [, rawUrl, rawTitle] of entries) {
    try {
      const url = new URL(JSON.parse(rawUrl), SITE)
      const id = /^\/page\/(\d{6,20})\/?$/.exec(url.pathname)?.[1]
      if (url.origin !== SITE || !id) continue
      const title = decodeFanqieText(JSON.parse(rawTitle)).trim()
      if (title && !items.has(id)) items.set(id, { bookId: id, title, indexedTitle: true })
    } catch { /* 畸形条目不影响同页其他作品 */ }
  }
  return [...items.values()]
}

async function loadFanqieCategories(signal: AbortSignal) {
  if (cachedCategories && Date.now() - cachedCategories.loadedAt < CACHE_TTL) return cachedCategories.byName
  const { body } = await httpText(`${SITE}/api/author/book/category_list/v0/?gender=-1`, {
    timeoutMs: 5_000, signal, proxyFallback: true,
  })
  const { code, data } = JSON.parse(body)
  if (code !== 0 || !Array.isArray(data)) throw new Error('番茄官网分类暂时不可用')
  const byName = new Map<string, { id: number; name: string }>()
  for (const entry of data) {
    if (!Number.isSafeInteger(entry?.category_id) || entry.category_id <= 0 || typeof entry?.name !== 'string') continue
    byName.set(compactNovelSearchText(entry.name), { id: entry.category_id, name: entry.name })
  }
  cachedCategories = { loadedAt: Date.now(), byName }
  return byName
}

async function searchFanqieCategory(
  query: string, signal: AbortSignal, onCategory?: (items: FanqieSearchItem[]) => void,
): Promise<FanqieSearchItem[] | undefined> {
  const key = compactNovelSearchText(query)
  if (key.length < 2 || key.length > 4) return
  const category = (await loadFanqieCategories(signal)).get(key)
  if (!category) return
  const cachedBooks = categoryBooks.get(category.id)
  if (cachedBooks && Date.now() - cachedBooks.loadedAt < CACHE_TTL) {
    signal.throwIfAborted()
    onCategory?.(cachedBooks.items)
    return cachedBooks.items
  }
  const url = new URL('/api/library/book_list', SITE)
  url.search = new URLSearchParams({
    category_id: String(category.id), gender: '-1', creation_status: '-1', word_count: '-1',
    book_type: '-1', sort: '0', page_index: '0', page_count: '8',
  }).toString()
  const { body } = await httpText(url.href, { timeoutMs: 5_000, signal, proxyFallback: true })
  const response = JSON.parse(body)
  if (response?.code !== 0 || !Array.isArray(response?.data?.book_list)) throw new Error('番茄官网分类书目暂时不可用')
  const entries = parseFqwebSearch(response).slice(0, 8)
  const books = await mapWithConcurrency(entries, 4, async entry => {
    signal.throwIfAborted()
    let book = { ...entry, topics: [category.name] }
    if (PRIVATE_GLYPHS.test(entry.title + (entry.author ?? '') + (entry.abstract ?? ''))) {
      // 分类接口使用独立的网页字体，公开作品页提供正常书名和作者。
      if (!/^\d{6,20}$/.test(entry.bookId)) return
      try {
        const { body: html } = await httpText(`${SITE}/page/${entry.bookId}`, {
          timeoutMs: 4_000, signal, proxyFallback: true,
        })
        const { bookId, title, author, abstract } = parseBookPage(html)
        if (bookId !== entry.bookId || PRIVATE_GLYPHS.test(title + author)) return
        book = { ...book, title, author, abstract: PRIVATE_GLYPHS.test(abstract) ? undefined : abstract }
      } catch {
        signal.throwIfAborted()
        return
      }
    }
    signal.throwIfAborted()
    onCategory?.([book])
    return book
  })
  const items = books.filter(book => book !== undefined)
  if (entries.length && !items.length) throw new Error('番茄官网分类书目暂时无法打开')
  if (items.length === entries.length) categoryBooks.set(category.id, { loadedAt: Date.now(), items })
  return items
}

async function loadFanqieSitemapBooks(signal: AbortSignal): Promise<FanqieSearchItem[]> {
  let lastError: unknown
  let loaded = 0
  const pages = await mapWithConcurrency(CATALOG_PAGES, 2, async id => {
    const hit = cached.get(id)
    if (hit && Date.now() - hit.loadedAt < CACHE_TTL) {
      loaded++
      return hit.items
    }
    try {
      const { body } = await httpText(`${SITE}/sitemap-page-${id}`, {
        headers: { Accept: 'text/html' }, timeoutMs: 5_000, signal, proxyFallback: true,
      })
      const items = parseFanqieCatalog(body)
      if (!items.length) throw new Error('官网书单未返回可识别的条目')
      loaded++
      cached.set(id, { loadedAt: Date.now(), items })
      return items
    } catch (error) {
      signal.throwIfAborted()
      lastError = error
      return []
    }
  })
  if (!loaded) throw lastError
  return pages.flat()
}

export async function searchFanqieCatalog(
  query: string, signal: AbortSignal, onCategory?: (items: FanqieSearchItem[]) => void,
): Promise<FanqieSearchItem[]> {
  const [category, sitemap] = await Promise.allSettled([
    searchFanqieCategory(query, signal, onCategory),
    loadFanqieSitemapBooks(signal),
  ])
  signal.throwIfAborted()
  const categoryItems = category.status === 'fulfilled' ? category.value : undefined
  if (!categoryItems && sitemap.status === 'rejected') throw sitemap.reason
  const books = sitemap.status === 'fulfilled' ? sitemap.value : []
  const byId = new Map(books.map(item => [item.bookId, item]))
  for (const book of categoryItems ?? []) byId.set(book.bookId, book)
  return rankNovelSearchItems(query, [...byId.values()])
}
