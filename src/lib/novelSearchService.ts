import { currentReadingCheck, isReadingSourceEnabled, latestReadingCheck, loadReadingSourceLibrary, type ReadingSourceCheck } from '@/db/readingSources'
import { CURATED_READING_SOURCES } from './curatedReadingSources'
import { checkFqwebHealth, fetchFanqieBookById, searchFanqieBooks, type FanqieSearchItem } from './fanqieFqweb'
import { compactNovelSearchText, normalizeNovelSearchQuery, novelSearchScore, rankNovelSearchItems } from './novelSearch'
import { guessNovelTitlesFromPlatforms, type NovelTitleGuess } from './novelPublicCatalog'
import { inspectCatalogQuality, isBlockedPaidReadingSource } from './readingContentGuard'
import { fetchReadingBook, searchReadingSource, verifyBookTailChapter } from './readingRules'
import { readingRuleSignature, readingSourceId } from './readingSources'
import { classifyReadingSourceError, readingSourceQuality } from './readingSourceQuality'
import { withReadingTimeout } from './readingSourceHttp'
import type { FanqieBookInfo } from './fanqie'

export interface NovelSearchResult extends FanqieSearchItem {
  otherSources?: NovelSearchResult[]
  external?: { name: string; href: string }
  approximate?: true
  partialTitle?: true
  guessedFrom?: string
  sourceQuality?: number
  sourceLatencyMs?: number
}

export interface NovelSearchSnapshot {
  items: NovelSearchResult[]
  searched: number
  failed: number
  forbidden: number
  failedPacks: number
  timedOut: boolean
  failures: Record<string, number>
  /** 用户输入模糊时，从原平台猜测出的标准书名建议（仅作搜索建议，不提供外链跳转）。 */
  suggestedTitles?: NovelTitleGuess[]
  /** 番茄 FQWeb 完整节点是否健康；为 false 时已自动隐藏番茄结果，避免试读锁章。 */
  fqwebHealthy?: boolean
}

const SEARCH_BUDGET_MS = 22_000
const PER_SOURCE_TIMEOUT_MS = 5_500
const GUESS_TRIGGER_MS = 1_200
const WAVE1_CONCURRENCY = 8
const WAVE1_LIMIT = 12
const WAVE2_LIMIT = 24
const TARGET_MATCHING_SOURCES = 6
const COOLDOWN_MS = 5 * 60_000
const FAILURE_COOLDOWN_MS = 90_000

const sourceCooldownUntil = new Map<string, number>()
const productiveHosts = new Set<string>()
const lastTriedAt = new Map<string, number>()

function sourcePriority(item: NovelSearchResult) {
  if (item.readingSource) return 1 - Math.max(0, Math.min(100, item.sourceQuality ?? 50)) / 1000
  return 0.96
}

function buildEffectiveScorer(query: string, guessedTitles: readonly string[]) {
  const scorers = [novelSearchScore(query), ...guessedTitles.map(title => novelSearchScore(title))]
  return (item: Pick<NovelSearchResult, 'title' | 'author' | 'aliases' | 'topics'>) => {
    let best = scorers[0](item)
    for (let i = 1; i < scorers.length; i++) {
      const s = scorers[i](item)
      // 猜测书名精确命中保留较高相关度，但不压过原始词精确命中
      if (s > 0) best = Math.max(best, Math.min(4.4, s))
    }
    return best
  }
}

function groupResults(
  query: string,
  items: NovelSearchResult[],
  guessedTitles: readonly string[] = [],
): NovelSearchResult[] {
  // 硬门禁：彻底过滤任何「去原站」外链卡片和未核验索引条目
  const downloadable = items.filter(item => !item.external && !item.indexedTitle)
  const score = buildEffectiveScorer(query, guessedTitles)
  const ordered = downloadable
    .map(item => ({ item, score: score(item) }))
    .filter(entry => entry.score > 0)
    .sort((a, b) => b.score - a.score || sourcePriority(a.item) - sourcePriority(b.item))
    .map(entry => entry.item)

  const groups = new Map<string, NovelSearchResult>()
  const unknownAuthor = (author?: string) => !author || /^(?:佚名|未知|不详|未知作者)$/.test(compactNovelSearchText(author))
  for (const item of ordered) {
    const title = compactNovelSearchText(item.title)
    const author = compactNovelSearchText(item.author ?? '')
    const sameTitle = [...groups.values()].filter(group => compactNovelSearchText(group.title) === title)
    const group = sameTitle.find(candidate => author && compactNovelSearchText(candidate.author ?? '') === author)
      ?? sameTitle.find(candidate => unknownAuthor(item.author) || unknownAuthor(candidate.author))
    if (!group) {
      groups.set(author && !unknownAuthor(item.author) ? `${title}\n${author}` : item.bookId, { ...item })
      continue
    }
    group.cover ||= item.cover
    group.abstract ||= item.abstract
    group.author ||= item.author
    group.otherSources ??= []
    if (!group.otherSources.some(source => source.bookId === item.bookId)) group.otherSources.push(item)
    group.otherSources.sort((a, b) => sourcePriority(a) - sourcePriority(b))
  }
  const directScore = novelSearchScore(query)
  let approximateCount = 0
  return [...groups.values()].flatMap(item => {
    const direct = directScore(item)
    if (direct === 3 || direct === 4) return [{ ...item, partialTitle: true as const }]
    if (direct >= 1) return [item]
    if (score(item) >= 1) return [{ ...item, approximate: true as const }]
    return ++approximateCount <= 8 ? [{ ...item, approximate: true as const }] : []
  })
}

async function loadActiveFreeSourcePool() {
  const { rows, checks } = await loadReadingSourceLibrary()
    .catch(() => ({ rows: [], checks: new Map<string, ReadingSourceCheck>() }))
  const overrides = new Set(rows.flatMap(row => [row.id, row.signature]))
  const curated = CURATED_READING_SOURCES.filter(source => {
    const id = readingSourceId(source)
    const signature = readingRuleSignature(source)
    return !overrides.has(id) && !overrides.has(signature)
  })
  const all = [
    ...rows.filter(isReadingSourceEnabled).map(row => row.source),
    ...curated,
  ].filter(source => !isBlockedPaidReadingSource(source.base, source.name, source.group))

  const ranked = all.map(source => {
    const host = new URL(source.base).hostname.replace(/^www\./, '')
    const current = currentReadingCheck(source, checks)
    const latest = latestReadingCheck(source, checks)
    const quality = readingSourceQuality(latest, source.curated)
    return { source, host, checked: current?.state, quality }
  }).filter(entry => entry.checked !== 'failed')
    .sort((a, b) =>
      Number(b.checked === 'available') - Number(a.checked === 'available')
      || Number(Boolean(b.source.curated)) - Number(Boolean(a.source.curated))
      || b.quality.score - a.quality.score
      || Number(productiveHosts.has(b.host)) - Number(productiveHosts.has(a.host))
      || (a.quality.latencyMs ?? Infinity) - (b.quality.latencyMs ?? Infinity)
      || (lastTriedAt.get(a.host) ?? 0) - (lastTriedAt.get(b.host) ?? 0))

  return { ranked, checks }
}

export async function searchNovelSources(
  query: string,
  signal: AbortSignal,
  onUpdate?: (snapshot: NovelSearchSnapshot) => void,
): Promise<NovelSearchSnapshot> {
  signal.throwIfAborted()
  const keyword = normalizeNovelSearchQuery(query)
  const status = {
    searched: 0,
    failed: 0,
    forbidden: 0,
    failedPacks: 0,
    timedOut: false,
    failures: {} as Record<string, number>,
    suggestedTitles: [] as NovelTitleGuess[],
    fqwebHealthy: undefined as boolean | undefined,
  }
  if (!compactNovelSearchText(keyword)) return { ...status, items: [] }

  const controller = new AbortController()
  const cancel = () => controller.abort(signal.reason)
  signal.addEventListener('abort', cancel, { once: true })
  const timer = setTimeout(() => {
    status.timedOut = true
    controller.abort()
  }, SEARCH_BUDGET_MS)
  let guessTimer: ReturnType<typeof setTimeout> | undefined
  const requestSignal = controller.signal
  const stopped = new Promise<void>(resolve => requestSignal.addEventListener('abort', () => resolve(), { once: true }))

  const byId = new Map<string, NovelSearchResult>()
  const activeHosts = new Map<string, Promise<number | undefined>>()
  const guessedTerms: string[] = []
  const directScore = novelSearchScore(keyword)

  for (const [host, until] of sourceCooldownUntil) {
    if (until <= Date.now()) sourceCooldownUntil.delete(host)
  }

  const snapshot = (): NovelSearchSnapshot => ({
    searched: status.searched,
    failed: status.failed,
    forbidden: status.forbidden,
    failedPacks: status.failedPacks,
    timedOut: status.timedOut,
    failures: { ...status.failures },
    suggestedTitles: status.suggestedTitles.length ? [...status.suggestedTitles] : undefined,
    fqwebHealthy: status.fqwebHealthy,
    items: groupResults(keyword, [...byId.values()], guessedTerms),
  })
  const update = () => { if (!requestSignal.aborted && onUpdate) onUpdate(snapshot()) }

  const collect = (items: NovelSearchResult[], guessedFrom?: string) => {
    if (requestSignal.aborted) return
    for (const raw of items) {
      if (raw.external || raw.indexedTitle) continue
      const item: NovelSearchResult = guessedFrom ? { ...raw, guessedFrom } : raw
      const previous = byId.get(item.bookId)
      if (!previous) {
        byId.set(item.bookId, item)
        continue
      }
      const preferTitle = directScore(item) > directScore(previous)
      byId.set(item.bookId, {
        ...previous,
        ...item,
        title: preferTitle ? item.title : previous.title,
        author: item.author || previous.author,
        aliases: item.aliases?.length ? [...new Set([...(previous.aliases ?? []), ...item.aliases])] : previous.aliases,
        cover: item.cover || previous.cover,
        abstract: item.abstract || previous.abstract,
        sourceQuality: Math.max(previous.sourceQuality ?? 0, item.sourceQuality ?? 0) || item.sourceQuality,
      })
    }
  }

  const runSource = async (request: () => Promise<NovelSearchResult[]>, host?: string, guessedFrom?: string) => {
    if (requestSignal.aborted) return 0
    let count = 0
    try {
      const items = await request()
      collect(items, guessedFrom)
      count = items.filter(i => !i.external && !i.indexedTitle).length
      if (host && !requestSignal.aborted && count) productiveHosts.add(host)
    } catch (error) {
      if (requestSignal.aborted) return 0
      status.failed++
      const failure = classifyReadingSourceError(error)
      status.failures[failure.kind] = (status.failures[failure.kind] ?? 0) + 1
      if (/\bHTTP\s+403\b/i.test(failure.reason)) status.forbidden++
      if (host && /\bHTTP\s+(403|429)\b/i.test(failure.reason)) sourceCooldownUntil.set(host, Date.now() + COOLDOWN_MS)
      else if (host) sourceCooldownUntil.set(host, Date.now() + (failure.kind === 'timeout' ? 2 * COOLDOWN_MS : FAILURE_COOLDOWN_MS))
    }
    if (requestSignal.aborted) return 0
    status.searched++
    update()
    return count
  }

  const queryPool = async (
    term: string,
    pool: Awaited<ReturnType<typeof loadActiveFreeSourcePool>>['ranked'],
    limit: number,
    concurrency: number,
    guessedFrom?: string,
  ) => {
    const tried = new Set<string>()
    const triedRules = new Set<string>()
    // 先跳过处于冷却中的站点再切片，避免前几个站点冷却导致整波实际只试 1-2 个源
    const activePool = pool.filter(entry => !sourceCooldownUntil.has(entry.host))
    const queue = activePool.slice(0, limit).values()
    let matches = 0
    const worker = async () => {
      while (!requestSignal.aborted && matches < TARGET_MATCHING_SOURCES) {
        const next = queue.next()
        if (next.done) return
        const { source, host, quality } = next.value
        const id = readingSourceId(source)
        const rules = readingRuleSignature(source)
        if (tried.has(id) || triedRules.has(rules)) continue
        let active = activeHosts.get(host)
        while (active && !requestSignal.aborted) {
          await Promise.race([active, stopped])
          active = activeHosts.get(host)
        }
        if (requestSignal.aborted || matches >= TARGET_MATCHING_SOURCES) return
        if (tried.has(id) || triedRules.has(rules) || sourceCooldownUntil.has(host)) continue
        tried.add(id)
        triedRules.add(rules)
        lastTriedAt.set(host, Date.now())
        const request = runSource(
          () => withReadingTimeout(requestSignal, PER_SOURCE_TIMEOUT_MS, s =>
            searchReadingSource(source, term, s).then(items =>
              items.map(item => ({ ...item, sourceQuality: quality.score, sourceLatencyMs: quality.latencyMs })))),
          host,
          guessedFrom,
        )
        activeHosts.set(host, request)
        try {
          if (await request) matches++
        } finally {
          activeHosts.delete(host)
        }
      }
    }
    await Promise.all(Array.from({ length: Math.min(concurrency, pool.length) }, worker))
  }

  try {
    const { ranked: pool } = await loadActiveFreeSourcePool()
    signal.throwIfAborted()

    // 1) 番茄通道：先做健康门禁；只有 FQWeb 完整节点健康时才参与搜索，异常直接静默隐藏。
    const fanqieTask = checkFqwebHealth(requestSignal).then(async healthy => {
      status.fqwebHealthy = healthy
      if (!healthy || requestSignal.aborted) return
      await runSource(() => searchFanqieBooks(keyword, items => { collect(items); update() }, requestSignal))
    }).catch(() => {
      status.fqwebHealthy = false
    })

    // 2) 第一波：极速并发查 Top 12 已验活免费黄金源
    const wave1 = queryPool(keyword, pool, WAVE1_LIMIT, WAVE1_CONCURRENCY)

    // 3) 模糊输入猜测：当第一波未精确命中（或超时未命中）时，用原平台猜测用户可能想找的标准书名，
    //    给出建议芯片，并用最可能的标准书名在免费源池里自动二次检索可免费下载的版本！
    const fuzzyGuessTask = Promise.race([
      Promise.all([wave1, fanqieTask]),
      new Promise<void>(resolve => { guessTimer = setTimeout(resolve, GUESS_TRIGGER_MS) }),
    ]).then(async () => {
      clearTimeout(guessTimer)
      const hasExactHit = () => [...byId.values()].some(item => directScore(item) >= 4.5)
      if (requestSignal.aborted || hasExactHit()) return
      const guesses = await guessNovelTitlesFromPlatforms(keyword, requestSignal).catch(() => [])
      if (requestSignal.aborted || !guesses.length) return
      status.suggestedTitles = guesses
      update()
      const bestGuess = guesses.find(g => compactNovelSearchText(g.title) !== compactNovelSearchText(keyword))
      if (!bestGuess || hasExactHit()) return
      guessedTerms.push(bestGuess.title)
      await Promise.all([
        queryPool(bestGuess.title, pool, Math.min(8, pool.length), 6, bestGuess.title),
        status.fqwebHealthy
          ? runSource(() => searchFanqieBooks(bestGuess.title, items => { collect(items, bestGuess.title); update() }, requestSignal), undefined, bestGuess.title)
          : Promise.resolve(0),
      ])
    })

    // 4) 第二波：若第一波精准命中偏少，扩展到第 13–24 名可用免费源
    const wave2 = wave1.then(async () => {
      if (requestSignal.aborted || pool.length <= WAVE1_LIMIT) return
      const strongCount = [...byId.values()].filter(item => directScore(item) >= 4).length
      if (strongCount >= 3) return
      await queryPool(keyword, pool.slice(WAVE1_LIMIT), WAVE2_LIMIT - WAVE1_LIMIT, 6)
    })

    await Promise.race([
      Promise.all([fanqieTask, wave1, wave2, fuzzyGuessTask]),
      stopped,
    ])
    signal.throwIfAborted()
    return snapshot()
  } finally {
    clearTimeout(timer)
    clearTimeout(guessTimer)
    signal.removeEventListener('abort', cancel)
  }
}

interface VerifiedBookCandidate {
  book: FanqieBookInfo
  tailLatencyMs: number
  paginated: boolean
}

async function openAndVerifyCandidate(
  item: NovelSearchResult,
  signal: AbortSignal,
): Promise<VerifiedBookCandidate> {
  const startedAt = Date.now()
  const detail = await withReadingTimeout(signal, 10_000, requestSignal => item.readingSource
    ? fetchReadingBook(item, requestSignal, undefined, 1)
    : fetchFanqieBookById(item.bookId, false, requestSignal))
  if (detail.bookId !== item.bookId) throw new Error('书源返回了其他书籍，已跳过')
  const catalogCheck = inspectCatalogQuality(detail)
  if (!catalogCheck.ok) {
    throw new Error(catalogCheck.reason || '目录含付费章节或不完整')
  }
  let tailLatencyMs = Date.now() - startedAt
  let paginated = false
  if (detail.readingSource) {
    const tail = await withReadingTimeout(signal, 7_000, requestSignal =>
      verifyBookTailChapter(detail, requestSignal))
    if (!tail.ok) {
      throw new Error(tail.reason || '尾章校验未通过（疑似付费或内容不全）')
    }
    tailLatencyMs = tail.latencyMs ?? tailLatencyMs
    paginated = Boolean(tail.paginated)
  }
  return { book: detail, tailLatencyMs, paginated }
}

function preferVerifiedCandidate(a: VerifiedBookCandidate, b: VerifiedBookCandidate): VerifiedBookCandidate {
  const maxChapters = Math.max(a.book.chapters.length, b.book.chapters.length)
  // 章数差距 > 5% 时优先保留目录更全的版本
  if (maxChapters > 0 && Math.abs(a.book.chapters.length - b.book.chapters.length) / maxChapters > 0.05) {
    return a.book.chapters.length >= b.book.chapters.length ? a : b
  }
  // 章数相近时优先选单页无分页且尾章响应更快的源，显著加快后续整本下载速度
  if (a.paginated !== b.paginated) return a.paginated ? b : a
  return a.tailLatencyMs <= b.tailLatencyMs ? a : b
}

/**
 * 打开搜索结果：采用 Hedged 并发竞速 + 目录/尾章免费完整度验真。
 * 任何含付费解锁、仅试读或目录/尾章残缺的来源会被自动淘汰并透明切换下一个免费完整源。
 */
export async function fetchNovelSearchResult(result: NovelSearchResult, signal: AbortSignal): Promise<FanqieBookInfo> {
  const candidates = [result, ...(result.otherSources ?? [])]
    .filter(item => !item.external && (item.readingSource || /^\d+$/.test(item.bookId)))
    .sort((a, b) => (b.sourceQuality ?? 50) - (a.sourceQuality ?? 50))
    .slice(0, 6)
  if (!candidates.length) throw new Error('该条目没有可免费下载的书源，请尝试其他结果')

  const failures: { name: string; reason: string }[] = []
  const deadline = Date.now() + 30_000
  const attachAlternates = (chosen: FanqieBookInfo): FanqieBookInfo => ({
    ...chosen,
    alternates: candidates.flatMap(source => source.bookId === chosen.bookId ? [] : [{
      bookId: source.bookId, title: source.title, author: source.author, readingSource: source.readingSource,
    }]),
  })

  // 前 2 个候选并发竞速：首源验真通过后给另一候选最多 1.5s 补交窗口，择优返回章节更全的免费版本
  let index = 0
  if (candidates.length >= 2) {
    const [first, second] = candidates
    const raceCtrl = new AbortController()
    const onAbort = () => raceCtrl.abort(signal.reason)
    signal.addEventListener('abort', onAbort, { once: true })
    let hedgeTimer: ReturnType<typeof setTimeout> | undefined
    let graceTimer: ReturnType<typeof setTimeout> | undefined
    let startSecond!: () => void
    const secondPromise = new Promise<VerifiedBookCandidate>((resolve, reject) => {
      startSecond = () => {
        clearTimeout(hedgeTimer)
        startSecond = () => {}
        if (raceCtrl.signal.aborted) { reject(new Error('已取消')); return }
        void openAndVerifyCandidate(second, raceCtrl.signal).then(resolve, reject)
      }
      hedgeTimer = setTimeout(() => startSecond(), 350)
    })
    const firstPromise = openAndVerifyCandidate(first, raceCtrl.signal).catch(err => {
      if (!raceCtrl.signal.aborted) startSecond()
      throw err
    })
    try {
      const winner = await Promise.any([firstPromise, secondPromise])
      const otherPromise = winner.book.bookId === first.bookId ? secondPromise : firstPromise
      const other = await Promise.race([
        otherPromise.catch(() => undefined),
        new Promise<undefined>(resolve => { graceTimer = setTimeout(() => resolve(undefined), 1_500) }),
      ])
      const chosen = other ? preferVerifiedCandidate(winner, other) : winner
      raceCtrl.abort()
      return attachAlternates(chosen.book)
    } catch (agg) {
      signal.throwIfAborted()
      const errs = agg instanceof AggregateError ? agg.errors : [agg]
      errs.forEach((err, i) => {
        const cand = i === 0 ? first : second
        failures.push({ name: cand.readingSource?.source.name ?? '番茄节点', reason: classifyReadingSourceError(err).reason })
      })
      index = 2
    } finally {
      clearTimeout(hedgeTimer)
      clearTimeout(graceTimer)
      signal.removeEventListener('abort', onAbort)
      raceCtrl.abort()
    }
  }

  for (; index < candidates.length; index++) {
    signal.throwIfAborted()
    const remaining = deadline - Date.now()
    if (remaining <= 0) {
      failures.push({ name: '书源校验', reason: '多个来源打开并验真的总耗时已超时' })
      break
    }
    const item = candidates[index]
    try {
      const verified = await withReadingTimeout(signal, Math.min(remaining, 14_000), s =>
        openAndVerifyCandidate(item, s))
      return attachAlternates(verified.book)
    } catch (error) {
      signal.throwIfAborted()
      failures.push({ name: item.readingSource?.source.name ?? '番茄节点', reason: classifyReadingSourceError(error).reason })
    }
  }

  const firstReason = failures[0]?.reason || '所有来源均未通过免费完整校验'
  throw new Error(`《${result.title}》暂无可免费全本下载的来源：已核验 ${candidates.length} 个来源并自动过滤付费/试读或内容不全源（首因：${firstReason}）。`)
}

/** 下载过程中若当前来源与预设备用源均失效，动态在已验活免费源池中按书名+作者寻找同书备用源。 */
export async function findDynamicAlternatesForBook(
  title: string,
  author: string | undefined,
  excludeBookIds: ReadonlySet<string>,
  signal: AbortSignal,
): Promise<NonNullable<FanqieBookInfo['alternates']>> {
  const { ranked: pool } = await loadActiveFreeSourcePool()
  const titleKey = compactNovelSearchText(title)
  const authorKey = compactNovelSearchText(author ?? '')
  const found: NonNullable<FanqieBookInfo['alternates']> = []
  const seen = new Set(excludeBookIds)
  const candidates = pool.slice(0, 10)
  await Promise.allSettled(candidates.map(async ({ source }) => {
    if (signal.aborted || found.length >= 4) return
    try {
      const hits = await withReadingTimeout(signal, 5_000, s => searchReadingSource(source, title, s))
      const matched = hits.find(h => {
        if (seen.has(h.bookId)) return false
        if (compactNovelSearchText(h.title) !== titleKey) return false
        const hAuthor = compactNovelSearchText(h.author ?? '')
        return !authorKey || !hAuthor || hAuthor === authorKey
      })
      if (matched) {
        seen.add(matched.bookId)
        found.push({
          bookId: matched.bookId,
          title: matched.title,
          author: matched.author,
          readingSource: matched.readingSource,
        })
      }
    } catch { /* ignore individual dynamic lookup failure */ }
  }))
  return found
}

export { rankNovelSearchItems }
