import { currentReadingCheck, isReadingSourceEnabled, loadReadingSourceLibrary, type ReadingSourceCheck } from '@/db/readingSources'
import { mapWithConcurrency } from './concurrency'
import { searchFanqieCatalog } from './fanqieCatalogSearch'
import { completeFanqieResultCard, fetchFanqieBookById, searchFanqieBooks, searchFanqieTitleClue, type FanqieSearchItem } from './fanqieFqweb'
import { compactNovelSearchText, normalizeNovelSearchQuery, novelQueryClues, novelSearchScore, rankNovelSearchItems } from './novelSearch'
import { PUBLIC_CLASSICS, searchIreaderCatalog, searchWereadCatalog, suggestNovelTitleCorrection } from './novelPublicCatalog'
import { fetchReadingBook, search17kCatalog, searchReadingSource, searchZonghengCatalog } from './readingRules'
import { loadReadingPack, readingRuleSignature, readingSourceId, READING_SOURCE_PACKS, type ReadingSource } from './readingSources'

export interface NovelSearchResult extends FanqieSearchItem {
  otherSources?: FanqieSearchItem[]
  external?: { name: string; href: string }
  approximate?: true
  partialTitle?: true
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
const FIRST_PASS_GRACE_MS = 600
const PACK_CONCURRENCY = 4
const SITE_CONCURRENCY_PER_PACK = 2
const MATCHING_SITES_PER_PACK = 4
const MAX_ATTEMPTS_PER_PACK = 12
const COOLDOWN_MS = 5 * 60_000
const FAILURE_COOLDOWN_MS = 90_000
const sourceCooldownUntil = new Map<string, number>()
const productiveHosts = new Set<string>()
const lastTriedAt = new Map<string, number>()
const packs = READING_SOURCE_PACKS.filter(pack => pack.kind === '小说')
  .sort((a, b) => a.count - b.count)

function sourcePriority(item: NovelSearchResult) {
  if (item.readingSource?.source.base === 'https://book.zongheng.com/') return 0
  if (item.bookId.startsWith('weread:')) return 1
  if (item.indexedTitle) return 5
  if (item.external) return 4
  return item.readingSource ? 3 : 2
}

function groupResults(query: string, items: NovelSearchResult[]): NovelSearchResult[] {
  const ordered = rankNovelSearchItems(query, items.sort((a, b) => sourcePriority(a) - sourcePriority(b)))
  const groups = new Map<string, NovelSearchResult>()
  for (const item of ordered) {
    // 不同电子版保留独立书号和原站入口。
    if (item.external) {
      groups.set(item.bookId, item)
      continue
    }
    const title = compactNovelSearchText(item.title)
    const author = compactNovelSearchText(item.author ?? '')
    const key = author && !/^(?:佚名|未知|不详|未知作者)$/.test(author)
      ? `${title}\n${author}` : item.bookId
    const group = groups.get(key)
    if (!group) {
      groups.set(key, { ...item })
    } else {
      group.cover ||= item.cover
      group.abstract ||= item.abstract
      group.otherSources ??= []
      group.otherSources.push(item)
    }
  }
  const score = novelSearchScore(query)
  let approximateCount = 0
  return [...groups.values()].flatMap(item => {
    const match = score(item)
    if (match === 3 || match === 4) return [{ ...item, partialTitle: true as const }]
    if (match >= 1) return [item]
    return ++approximateCount <= 8 ? [{ ...item, approximate: true as const }] : []
  })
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
  let graceTimer: ReturnType<typeof setTimeout> | undefined
  const requestSignal = controller.signal
  const stopped = new Promise<void>(resolve => requestSignal.addEventListener('abort', () => resolve(), { once: true }))
  const score = novelSearchScore(keyword)
  const byId = new Map<string, NovelSearchResult>(PUBLIC_CLASSICS.filter(item => score(item) > 0).map(item => [item.bookId, item]))
  const tried = new Set<string>()
  const triedRules = new Set<string>()
  const activeHosts = new Map<string, Promise<number | undefined>>()
  const library = loadReadingSourceLibrary().catch(() => ({ rows: [], checks: new Map<string, ReadingSourceCheck>() }))
    .then(({ rows, checks }) => ({ rows, checks, overrides: new Set(rows.flatMap(row => [row.id, row.signature])) }))
  for (const [host, until] of sourceCooldownUntil) {
    if (until <= Date.now()) sourceCooldownUntil.delete(host)
  }
  const snapshot = (): NovelSearchSnapshot => ({ ...status, items: groupResults(keyword, [...byId.values()]) })
  const update = () => { if (!requestSignal.aborted && onUpdate) onUpdate(snapshot()) }
  const collect = (items: NovelSearchResult[]) => {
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
        aliases: item.aliases?.length ? [...new Set([...(previous.aliases ?? []), ...item.aliases])] : previous.aliases,
        cover: item.cover || previous.cover,
        abstract: item.abstract || previous.abstract,
      })
    }
  }

  const runSource = async (request: () => Promise<NovelSearchResult[]>, host?: string) => {
    if (requestSignal.aborted) return
    let count = 0
    try {
      const items = await request()
      collect(items)
      count = items.length
      if (host && !requestSignal.aborted && count) productiveHosts.add(host)
    } catch (error) {
      if (requestSignal.aborted) return
      status.failed++
      const message = error instanceof Error ? error.message : String(error)
      if (/\bHTTP\s+403\b/i.test(message)) status.forbidden++
      if (host && /\bHTTP\s+(403|429)\b/i.test(message)) sourceCooldownUntil.set(host, Date.now() + COOLDOWN_MS)
      else if (host) sourceCooldownUntil.set(host, Date.now() + FAILURE_COOLDOWN_MS)
    }
    if (requestSignal.aborted) return
    status.searched++
    update()
    return count
  }
  const lookupIreader = (text: string) => sourceCooldownUntil.has('ireader.com.cn')
    ? Promise.resolve([]) : searchIreaderCatalog(text, requestSignal)

  const searchSourcePool = async (sources: ReadingSource[], checks: ReadonlyMap<string, ReadingSourceCheck>) => {
    const queue = sources.map(source => ({
      source,
      host: new URL(source.base).hostname.replace(/^www\./, ''),
      checked: currentReadingCheck(source, checks)?.state,
    })).filter(item => item.checked !== 'failed')
      .sort((a, b) => Number(b.checked === 'available') - Number(a.checked === 'available')
        || Number(productiveHosts.has(b.host)) - Number(productiveHosts.has(a.host))
        || (lastTriedAt.get(a.host) ?? 0) - (lastTriedAt.get(b.host) ?? 0)).values()
    let matches = 0
    let attempts = 0
    const worker = async () => {
      while (!requestSignal.aborted && attempts < MAX_ATTEMPTS_PER_PACK && matches < MATCHING_SITES_PER_PACK) {
        const next = queue.next()
        if (next.done) return
        const { source, host } = next.value
        const id = readingSourceId(source)
        const rules = readingRuleSignature(source)
        if (tried.has(id) || triedRules.has(rules)) continue
        let active = activeHosts.get(host)
        while (active && !requestSignal.aborted) {
          await Promise.race([active, stopped])
          active = activeHosts.get(host)
        }
        if (requestSignal.aborted || attempts >= MAX_ATTEMPTS_PER_PACK || matches >= MATCHING_SITES_PER_PACK) return
        if (tried.has(id) || triedRules.has(rules) || sourceCooldownUntil.has(host)) continue
        tried.add(id)
        triedRules.add(rules)
        lastTriedAt.set(host, Date.now())
        attempts++
        const request = runSource(() => searchReadingSource(source, keyword, requestSignal), host)
        activeHosts.set(host, request)
        try {
          if (await request) matches++
        } finally {
          activeHosts.delete(host)
        }
      }
    }
    await Promise.all(Array.from({ length: SITE_CONCURRENCY_PER_PACK }, worker))
  }

  try {
    if (byId.size) update()
    const primary = Promise.all([
      runSource(() => searchFanqieBooks(keyword, items => { collect(items); update() }, requestSignal)),
      runSource(() => searchFanqieCatalog(keyword, requestSignal, items => { collect(items); update() })),
      runSource(() => search17kCatalog(keyword, requestSignal)),
      runSource(() => searchZonghengCatalog(keyword, requestSignal)),
      runSource(() => searchWereadCatalog(keyword, requestSignal)),
      runSource(() => lookupIreader(keyword), 'ireader.com.cn'),
    ])
    const clues = novelQueryClues(keyword)
    const broaden = clues.length ? Promise.race([
      primary,
      new Promise<void>(resolve => { graceTimer = setTimeout(resolve, FIRST_PASS_GRACE_MS) }),
    ]).then(async () => {
      clearTimeout(graceTimer)
      const hasTitleMatch = () => [...byId.values()].some(item => score(item) >= 4.5)
      if (requestSignal.aborted || hasTitleMatch()) return
      // 两种线索可以同时取回。任一书源先拿到候选，就立即更新搜索结果。
      const lookup = (clue: string) => Promise.all([
        runSource(() => searchFanqieTitleClue(clue, requestSignal)),
        runSource(() => lookupIreader(clue), 'ireader.com.cn'),
      ])
      const [firstClue, secondClue] = clues
      const correction = [...byId.values()].some(item => score(item) > 0) ? Promise.resolve(undefined)
        : suggestNovelTitleCorrection(keyword, requestSignal).catch(() => undefined)
      await Promise.all([
        lookup(firstClue),
        correction.then(corrected => {
          const alternative = corrected && corrected !== firstClue ? corrected : secondClue
          if (alternative && !requestSignal.aborted && !hasTitleMatch()) return lookup(alternative)
        }),
      ])
      if (requestSignal.aborted) return
      const [first] = groupResults(keyword, [...byId.values()])
      if (!first || first.author || first.external || first.readingSource) return
      const verified = await completeFanqieResultCard(first, requestSignal).catch(() => undefined)
      if (verified && verified !== first) {
        collect([verified])
        update()
      }
    }) : undefined
    await Promise.race([
      Promise.all([
        primary,
        broaden,
        library.then(({ rows, checks }) => searchSourcePool(rows.filter(isReadingSourceEnabled).map(row => row.source), checks)),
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
          const { overrides, checks } = await library
          await searchSourcePool(packSources.filter(source => source.enabled !== false &&
            !overrides.has(readingSourceId(source)) && !overrides.has(readingRuleSignature(source))), checks)
        }),
      ]),
      stopped,
    ])
    signal.throwIfAborted()
    return snapshot()
  } finally {
    clearTimeout(timer)
    clearTimeout(graceTimer)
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
