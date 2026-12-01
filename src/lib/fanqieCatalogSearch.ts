import { mapWithConcurrency } from './concurrency'
import { decodeFanqieText } from './fanqieFont'
import type { FanqieSearchItem } from './fanqieFqweb'
import { httpText } from './http'
import { rankNovelSearchItems } from './novelSearch'

const SITE = 'https://fanqienovel.com'
const CATALOG_PAGES = ['0', '11', '38', '44']
const CACHE_TTL = 30 * 60_000
const cached = new Map<string, { loadedAt: number; items: FanqieSearchItem[] }>()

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

export async function searchFanqieCatalog(query: string, signal: AbortSignal): Promise<FanqieSearchItem[]> {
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
  return rankNovelSearchItems(query, pages.flat())
}
