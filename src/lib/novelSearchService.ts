import { mapWithConcurrency } from './concurrency'
import { searchFanqieCatalog } from './fanqieCatalogSearch'
import { fetchFanqieBookById, searchFanqieBooks, type FanqieSearchItem } from './fanqieFqweb'
import { compactNovelSearchText, normalizeNovelSearchQuery, novelSearchScore, rankNovelSearchItems } from './novelSearch'
import { fetchReadingBook, search17kCatalog, searchReadingSource } from './readingRules'
import { loadReadingPack, READING_SOURCE_PACKS } from './readingSources'

export interface NovelSearchResult extends FanqieSearchItem {
  otherSources?: FanqieSearchItem[]
}

export interface NovelSearchSnapshot {
  items: NovelSearchResult[]
  searched: number
  failed: number
  forbidden: number
  failedPacks: number
  timedOut: boolean
}

const SEARCH_BUDGET_MS = 27_000
const PACK_CONCURRENCY = 4
const SITE_CONCURRENCY_PER_PACK = 2
const SITES_PER_PACK = 4
const COOLDOWN_MS = 5 * 60_000
const rejectedUntil = new Map<string, number>()
const packs = READING_SOURCE_PACKS.filter(pack => pack.kind === '小说')
  .sort((a, b) => a.count - b.count)

function groupResults(query: string, items: FanqieSearchItem[]): NovelSearchResult[] {
  const ordered = rankNovelSearchItems(query, items)
    .sort((a, b) => Number(Boolean(a.indexedTitle)) - Number(Boolean(b.indexedTitle)))
  const groups = new Map<string, NovelSearchResult>()
  for (const item of ordered) {
    const title = compactNovelSearchText(item.title)
    const author = compactNovelSearchText(item.author ?? '')
    const key = author && !/^(?:佚名|未知|不详|未知作者)$/.test(author)
      ? `${title}\n${author}` : item.bookId
    const group = groups.get(key)
    if (!group) {
      groups.set(key, { ...item })
    } else if (group.readingSource && !item.readingSource && !item.indexedTitle) {
      const { otherSources = [], ...preferred } = group
      groups.set(key, {
        ...item, cover: item.cover || preferred.cover, abstract: item.abstract || preferred.abstract,
        otherSources: [preferred, ...otherSources],
      })
    } else {
      group.otherSources ??= []
      group.otherSources.push(item)
    }
  }
  return [...groups.values()]
}

export async function searchNovelSources(
  query: string,
  signal: AbortSignal,
  onUpdate?: (snapshot: NovelSearchSnapshot) => void,
): Promise<NovelSearchSnapshot> {
  signal.throwIfAborted()
  const keyword = normalizeNovelSearchQuery(query)
  const status = { searched: 0, failed: 0, forbidden: 0, failedPacks: 0, timedOut: false }
  if (!compactNovelSearchText(keyword)) return { ...status, items: [] }
  const controller = new AbortController()
  const cancel = () => controller.abort(signal.reason)
  signal.addEventListener('abort', cancel, { once: true })
  const timer = setTimeout(() => {
    status.timedOut = true
    controller.abort()
  }, SEARCH_BUDGET_MS)
  const requestSignal = controller.signal
  const stopped = new Promise<void>(resolve => requestSignal.addEventListener('abort', () => resolve(), { once: true }))
  const byId = new Map<string, FanqieSearchItem>()
  const score = novelSearchScore(keyword)
  const tried = new Set<string>()
  for (const [host, until] of rejectedUntil) {
    if (until <= Date.now()) rejectedUntil.delete(host)
  }
  const snapshot = (): NovelSearchSnapshot => ({ ...status, items: groupResults(keyword, [...byId.values()]) })
  const update = () => { if (!requestSignal.aborted && onUpdate) onUpdate(snapshot()) }
  const collect = (items: FanqieSearchItem[]) => {
    if (requestSignal.aborted) return
    for (const item of items) {
      const previous = byId.get(item.bookId)
      if (!previous) {
        byId.set(item.bookId, item)
        continue
      }
      const preferTitle = (!item.indexedTitle && previous.indexedTitle)
        || (item.indexedTitle === previous.indexedTitle && score(item) > score(previous))
      byId.set(item.bookId, {
        ...previous, ...item,
        title: preferTitle ? item.title : previous.title,
        indexedTitle: previous.indexedTitle && item.indexedTitle,
        author: item.author || previous.author,
        aliases: item.aliases ?? previous.aliases,
        cover: item.cover || previous.cover,
        abstract: item.abstract || previous.abstract,
      })
    }
  }

  const runSource = async (request: () => Promise<FanqieSearchItem[]>, host?: string) => {
    if (requestSignal.aborted) return
    try {
      collect(await request())
    } catch (error) {
      if (requestSignal.aborted) return
      status.failed++
      const message = error instanceof Error ? error.message : String(error)
      if (/\bHTTP\s+403\b/i.test(message)) status.forbidden++
      if (host && /\bHTTP\s+(403|429)\b/i.test(message)) rejectedUntil.set(host, Date.now() + COOLDOWN_MS)
    }
    if (requestSignal.aborted) return
    status.searched++
    update()
  }

  try {
    await Promise.race([
      Promise.all([
        runSource(() => searchFanqieBooks(keyword, items => { collect(items); update() }, requestSignal)),
        runSource(() => searchFanqieCatalog(keyword, requestSignal, items => { collect(items); update() })),
        runSource(() => search17kCatalog(keyword, requestSignal)),
        mapWithConcurrency(packs, PACK_CONCURRENCY, async pack => {
          if (requestSignal.aborted) return
          let packSources
          try {
            packSources = (await loadReadingPack(pack, requestSignal)).sources
          } catch {
            if (!requestSignal.aborted) { status.failedPacks++; update() }
            return
          }
          if (requestSignal.aborted) return
          const candidates = []
          for (const source of packSources) {
            const host = new URL(source.base).hostname.replace(/^www\./, '')
            if (tried.has(host) || rejectedUntil.has(host)) continue
            tried.add(host)
            candidates.push({ host, source })
            if (candidates.length === SITES_PER_PACK) break
          }
          await mapWithConcurrency(candidates, SITE_CONCURRENCY_PER_PACK, ({ host, source }) =>
            runSource(() => searchReadingSource(source, keyword, requestSignal), host),
          )
        }),
      ]),
      stopped,
    ])
    signal.throwIfAborted()
    return snapshot()
  } finally {
    clearTimeout(timer)
    signal.removeEventListener('abort', cancel)
  }
}

/** 搜索时确认是同一作品的链接，打开目录失败后依次使用。 */
export async function fetchNovelSearchResult(result: NovelSearchResult, signal: AbortSignal) {
  let firstError: unknown
  for (const item of [result, ...(result.otherSources ?? [])]) {
    signal.throwIfAborted()
    try {
      const detail = item.readingSource ? await fetchReadingBook(item, signal) : await fetchFanqieBookById(item.bookId)
      signal.throwIfAborted()
      if (detail.bookId !== item.bookId) throw new Error('书源返回了其他书籍，请尝试另一个结果')
      if (item.indexedTitle && compactNovelSearchText(detail.title) !== compactNovelSearchText(item.title)) {
        throw new Error(`书单里的书名已更新（现为《${detail.title}》），请尝试其他结果`)
      }
      return detail
    } catch (error) {
      signal.throwIfAborted()
      firstError ??= error
    }
  }
  throw firstError
}
