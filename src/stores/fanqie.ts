import { create } from 'zustand'
import type { FanqieBook } from '@/db/db'
import type { FanqieAlternateSource, FanqieBookInfo, FanqieChapterMeta } from '@/lib/fanqie'
import { fetchFanqieBookById, FqwebError, fetchFanqieChapterContent } from '@/lib/fanqieFqweb'
import { AdaptiveHostLimiter } from '@/lib/downloadScheduler'
import { inspectChapterContent, type ChapterContentCheck } from '@/lib/readingContentGuard'
import { classifyReadingSourceError, type ReadingSourceFailure, type ReadingSourceFailureKind } from '@/lib/readingSourceQuality'
import { withReadingTimeout } from '@/lib/readingSourceHttp'
import type { FanqieFileFormat } from '@/lib/fanqieExport'
import type { ReadingSource } from '@/lib/readingSources'
import { isSaveCancelled, openSavedAction } from '@/lib/saveFile'
import {
  getDownloadedItemIds,
  getFanqieChapterRows,
  saveFanqieBook,
  saveFanqieChapters,
  updateFanqieProgress,
  type DownloadedFanqieChapter,
} from '@/db/fanqie'
import { useUi } from './ui'

const BUILTIN_CONCURRENCY = 8
const BUILTIN_REQUEST_GAP_MS = 80
const READING_PRIMARY_WORKERS = 16
const READING_SHARD_WORKERS = 10
const MAX_PARALLEL_SHARDS = 3
const MIN_CHAPTERS_FOR_SHARDING = 16
const RETRY_DELAY_MS = 900
const RATE_LIMIT_RETRY_DELAY_MS = 1_500
const SAVE_BATCH_SIZE = 32
const SAVE_INTERVAL_MS = 1_200
const UI_PATCH_INTERVAL_MS = 120
const MAX_HOST_FAILURE_STREAK = 3
const HOST_FAILURES = new Set<ReadingSourceFailureKind>(['timeout', 'dns', 'tls', 'connection', 'cors', 'server', 'forbidden'])

interface DownloadHost {
  limiter: AdaptiveHostLimiter
  controller: AbortController
  failureStreak: number
  failure?: ReadingSourceFailure
  activeRequests: number
}

interface ChapterContent {
  content: string
  unknownGlyphs: boolean
  sectionHeading?: boolean
}

type AlternateChapter = { data: ChapterContent; failure?: never } | { data?: never; failure?: ReadingSourceFailure }

interface AlternateCatalog {
  ids: ReadonlySet<string>
  byTitle: ReadonlyMap<string, FanqieChapterMeta>
  byOrdinal: ReadonlyMap<string, FanqieChapterMeta>
}

function downloadFailure(error: unknown): ReadingSourceFailure {
  const failure = classifyReadingSourceError(error)
  if (error instanceof FqwebError && error.code === 'RATE_LIMITED') {
    return { ...classifyReadingSourceError('HTTP 429'), reason: failure.reason }
  }
  if (error instanceof FqwebError && error.code === 'UNAVAILABLE' && failure.kind === 'unknown') {
    return { ...classifyReadingSourceError('连接失败'), reason: failure.reason }
  }
  return failure
}

export type FanqiePhase = 'idle' | 'running' | 'paused' | 'done' | 'error'

export interface FanqieJob {
  bookId: string
  title: string
  phase: FanqiePhase
  total: number
  done: number
  failed: number
  skipped: number
  current: string
  error?: string
  unknownGlyphs: number
  attempts?: number
  succeeded?: number
  retried?: number
  fallbacks?: number
  chaptersPerSec?: number
  activeSources?: number
  failureKind?: ReadingSourceFailureKind
  suggestion?: string
  wholeBookFormat?: FanqieFileFormat
  savingFile?: boolean
}

interface FanqieState {
  job: FanqieJob | null
  start: (info: FanqieBookInfo, chapters: FanqieChapterMeta[], wholeBookFormat?: FanqieFileFormat) => Promise<void>
  pause: () => void
  resume: () => Promise<void>
  clear: () => void
}

let activeBook: FanqieBook | null = null
let activeChapters: FanqieChapterMeta[] = []
let activeRun: Promise<void> | null = null
let activeController: AbortController | null = null
let paused = false
let runToken = 0

function sleep(ms: number, signal: AbortSignal): Promise<void> {
  if (ms <= 0 || signal.aborted) return Promise.resolve()
  return new Promise(resolve => {
    const done = () => {
      clearTimeout(timer)
      signal.removeEventListener('abort', done)
      resolve()
    }
    const timer = setTimeout(done, ms)
    signal.addEventListener('abort', done, { once: true })
  })
}

function patchJob(patch: Partial<FanqieJob>) {
  useFanqie.setState((s) => (s.job ? { job: { ...s.job, ...patch } } : s))
}

function chapterTitleKey(title: string) {
  return title.normalize('NFKC').replace(/[^\p{L}\p{N}]/gu, '')
}

function chapterOrdinal(title: string): string | undefined {
  const normalized = title.normalize('NFKC')
  const token = normalized.match(/第\s*([0-9零〇一二两三四五六七八九十百千万]+)\s*[章节回]/)?.[1]
    ?? normalized.match(/^(?:chapter|chap)?\s*(\d{1,6})(?:[.、\s]|$)/i)?.[1]
  if (!token) return undefined
  if (/^\d+$/.test(token)) return String(Number(token))
  const digits: Record<string, number> = { 零: 0, 〇: 0, 一: 1, 二: 2, 两: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9 }
  const units: Record<string, number> = { 十: 10, 百: 100, 千: 1000, 万: 10000 }
  let total = 0
  let current = 0
  for (const character of token) {
    if (character in digits) current = digits[character]
    else if (character === '万') {
      total = (total + current) * 10000
      current = 0
    } else if (character in units) {
      total += (current || 1) * units[character]
      current = 0
    } else return undefined
  }
  const value = total + current
  return value > 0 ? String(value) : undefined
}

function checkChapter(meta: FanqieChapterMeta, data: ChapterContent): ChapterContentCheck {
  if (data.sectionHeading) {
    const heading = data.content.replace(/\s/g, '')
    if (heading === meta.title.replace(/\s/g, '')) return { ok: true, visibleLength: heading.length }
  }
  return inspectChapterContent(data.content, meta.title, {
    minChars: 50,
    expectedWordCount: meta.wordCount,
    allowShortHeading: true,
  })
}

async function saveWholeBook(book: FanqieBook, format: FanqieFileFormat) {
  patchJob({ savingFile: true, current: '' })
  try {
    const saved = new Map((await getFanqieChapterRows(book.id)).map(row => [row.itemId, row]))
    const rows = book.chapters.flatMap(chapter => {
      const row = saved.get(chapter.itemId)
      return row?.content.trim() ? [{ ...row, title: chapter.title, index: chapter.index, volume: chapter.volume }] : []
    })
    if (book.catalogComplete === false) {
      throw new Error(`目录尚不完整（已加载 ${book.chapters.length} / 声明 ${book.chapterCount} 章），不能导出为整本。请刷新目录或切换来源；也可以选择不含格式的下载并导出已有章节。`)
    }
    if (rows.length !== book.chapters.length) {
      const missing = book.chapters.length - rows.length
      throw new Error('还有 ' + missing + ' 章缺失，补齐后可保存整本文件。')
    }
    const { saveFanqieBookFile } = await import('@/lib/fanqieExport')
    const where = await saveFanqieBookFile(book, rows, format)
    patchJob({ phase: 'done', error: undefined })
    useUi.getState().toast('已保存整本 ' + format.toUpperCase() + '（' + rows.length + ' 章）→ ' + where, openSavedAction())
  } catch (error) {
    if (isSaveCancelled(error)) patchJob({ phase: 'done', error: undefined })
    else patchJob({ phase: 'error', error: error instanceof Error ? error.message : '整本文件保存失败' })
  } finally {
    patchJob({ savingFile: false })
  }
}

async function runPool(token: number): Promise<void> {
  const book = activeBook
  if (!book) return
  const wholeBookFormat = useFanqie.getState().job?.wholeBookFormat
  const downloaded = await getDownloadedItemIds(book.id)
  const source = book.readingSource?.source
  const knownAlternates = book.alternates ?? []
  let reading = source || knownAlternates.some(item => item.readingSource)
    ? await import('@/lib/readingRules') : undefined
  if (paused || token !== runToken) return
  const pending = activeChapters.filter((ch) => !downloaded.has(ch.itemId))
  const controller = new AbortController()
  const shardCatalogController = new AbortController()
  controller.signal.addEventListener('abort', () => shardCatalogController.abort(), { once: true })
  activeController = controller

  const startedAt = Date.now()
  let done = wholeBookFormat ? activeChapters.length - pending.length : 0
  let failed = 0
  let skipped = 0
  let unknownGlyphs = 0
  const claimed = new Uint8Array(pending.length)
  let minUnclaimed = 0
  const retries: { meta: FanqieChapterMeta; readyAt: number }[] = []
  let retryCursor = 0
  let fatal = ''
  let lastError = ''
  let lastSkipped = ''
  const hosts = new Map<string, DownloadHost>()
  const catalog = new Set(source ? book.chapters.map(chapter => chapter.itemId) : [])
  const initialStats = book.downloadStats ?? { attempts: 0, succeeded: 0, failed: 0, retried: 0, fallbacks: 0, updatedAt: 0 }
  const lifetime = { ...initialStats }
  let attempts = 0
  let succeeded = 0
  let retried = 0
  let fallbacks = 0
  let lastFailure: ReadingSourceFailureKind | undefined
  let lastSuggestion = ''
  const alternateCatalogs = new Map<string, Promise<AlternateCatalog>>()
  const unavailableCatalogs = new Map<string, ReadingSourceFailure>()

  // 节流 UI 进度推送，避免高速并发下载时每章触发 3 次 React 重绘
  let queuedUiPatch: Partial<FanqieJob> = {}
  let uiTimer: ReturnType<typeof setTimeout> | undefined
  const computeSpeed = () => {
    const secs = Math.max(0.25, (Date.now() - startedAt) / 1000)
    return succeeded > 0 ? Math.round((succeeded / secs) * 10) / 10 : undefined
  }
  const flushUiPatch = () => {
    clearTimeout(uiTimer)
    uiTimer = undefined
    if (!Object.keys(queuedUiPatch).length) return
    const next = queuedUiPatch
    queuedUiPatch = {}
    const activeSources = [...hosts.values()].filter(host => host.activeRequests > 0).length
    if (token === runToken) patchJob({ ...next, chaptersPerSec: computeSpeed(), activeSources })
  }
  const scheduleUiPatch = (patch: Partial<FanqieJob>) => {
    queuedUiPatch = { ...queuedUiPatch, ...patch }
    if (!uiTimer) uiTimer = setTimeout(flushUiPatch, UI_PATCH_INTERVAL_MS)
  }

  // 每个域名独立限流和暂停。失效只取消该域名的请求，其他源继续下载。
  const hostFor = (target?: ReadingSource): DownloadHost => {
    const key = target ? new URL(target.base).hostname : 'fanqie'
    let host = hosts.get(key)
    if (host) return host
    const hostController = new AbortController()
    if (controller.signal.aborted) hostController.abort(controller.signal.reason)
    else controller.signal.addEventListener('abort', () => hostController.abort(controller.signal.reason), { once: true })
    const limiter = target ? AdaptiveHostLimiter.forReadingSource(target.requestGapMs) : new AdaptiveHostLimiter({
        initialConcurrency: BUILTIN_CONCURRENCY,
        minConcurrency: 2,
        maxConcurrency: BUILTIN_CONCURRENCY,
        initialGapMs: BUILTIN_REQUEST_GAP_MS,
        minGapMs: 40,
        maxGapMs: 600,
    })
    host = { limiter, controller: hostController, failureStreak: 0, activeRequests: 0 }
    hosts.set(key, host)
    return host
  }
  const primaryHost = hostFor(source)

  const shouldStop = () => paused || token !== runToken || Boolean(fatal)
  const stopScheduling = (message: string) => {
    fatal = message
    controller.abort()
  }

  const requestChapter = async (target: ReadingSource | undefined, meta: FanqieChapterMeta, ids: ReadonlySet<string>) => {
    const host = hostFor(target)
    const { limiter, controller: { signal } } = host
    await limiter.acquire(signal)
    const t0 = Date.now()
    host.activeRequests++
    try {
      signal.throwIfAborted()
      attempts++
      lifetime.attempts++
      scheduleUiPatch({ attempts })
      const result = target && reading
        ? await reading.fetchReadingChapter(target, meta, ids, signal)
        : await fetchFanqieChapterContent(meta.itemId, signal)
      if (!host.failure) {
        host.failureStreak = 0
        limiter.recordSuccess(Date.now() - t0)
      }
      return result
    } catch (error) {
      if (!signal.aborted) {
        const failure = downloadFailure(error)
        if (failure.kind === 'rateLimit' || failure.kind === 'timeout' || failure.kind === 'server') {
          limiter.recordBackoff(failure.kind)
        }
        const rateLimited = failure.kind === 'rateLimit'
        if (rateLimited || HOST_FAILURES.has(failure.kind)) host.failureStreak++
        const switchOnRateLimit = rateLimited && (!target || host !== primaryHost
          || knownAlternates.some(item => isUsableAlternate(item) && hostFor(item.readingSource?.source) !== host))
        if (switchOnRateLimit || host.failureStreak >= MAX_HOST_FAILURE_STREAK) {
          host.failure = failure
          host.controller.abort(error)
        }
      }
      throw error
    } finally {
      host.activeRequests--
      limiter.release()
    }
  }

  const claimNextPending = (predicate?: (meta: FanqieChapterMeta) => boolean): FanqieChapterMeta | undefined => {
    while (minUnclaimed < pending.length && claimed[minUnclaimed]) minUnclaimed++
    for (let i = minUnclaimed; i < pending.length; i++) {
      if (claimed[i]) continue
      const candidate = pending[i]
      if (!predicate || predicate(candidate)) {
        claimed[i] = 1
        if (i === minUnclaimed) minUnclaimed++
        return candidate
      }
    }
    return undefined
  }

  const loadAlternate = (item: FanqieAlternateSource, signal: AbortSignal) => {
    let request = alternateCatalogs.get(item.bookId)
    if (!request) {
      request = withReadingTimeout(signal, 9_000, async requestSignal => {
        const info = item.readingSource
          ? await reading!.fetchReadingBook(item, requestSignal, undefined, 1)
          : await fetchFanqieBookById(item.bookId, false, requestSignal)
        const ids = new Set<string>()
        const byTitle = new Map<string, FanqieChapterMeta>()
        const byOrdinal = new Map<string, FanqieChapterMeta>()
        for (const chapter of info.chapters) {
          ids.add(chapter.itemId)
          if (chapter.paid || chapter.locked) continue
          const title = chapterTitleKey(chapter.title)
          if (title && !byTitle.has(title)) byTitle.set(title, chapter)
          const ordinal = chapterOrdinal(chapter.title)
          if (ordinal && !byOrdinal.has(ordinal)) byOrdinal.set(ordinal, chapter)
        }
        return { ids, byTitle, byOrdinal }
      })
      alternateCatalogs.set(item.bookId, request)
      void request.catch(error => {
        if (!signal.aborted) unavailableCatalogs.set(item.bookId, downloadFailure(error))
      })
    }
    return request
  }

  let discoveredAlternates: Promise<FanqieAlternateSource[]> | undefined
  const discoverAlternates = () => {
    discoveredAlternates ??= (async () => {
      const { findDynamicAlternatesForBook } = await import('@/lib/novelSearchService')
      const exclude = new Set([book.id, ...knownAlternates.map(item => item.bookId)])
      const discovered = await findDynamicAlternatesForBook(book.title, book.author, exclude, controller.signal)
      if (!reading && discovered.some(item => item.readingSource)) reading = await import('@/lib/readingRules')
      return discovered
    })().catch(() => [])
    return discoveredAlternates
  }

  const isUsableAlternate = (item: FanqieAlternateSource) => item.bookId !== book.id
    && !hostFor(item.readingSource?.source).failure && !unavailableCatalogs.has(item.bookId)

  const fetchAlternate = async (meta: FanqieChapterMeta, allowDiscovery: boolean): Promise<AlternateChapter> => {
    const title = chapterTitleKey(meta.title)
    const ordinal = chapterOrdinal(meta.title)
    const tryPool = async (pool: FanqieAlternateSource[]): Promise<AlternateChapter> => {
      let failure: ReadingSourceFailure | undefined
      // 主源暂停时按章节分散到各备用源，避免所有工作线程排进同一个站点。
      const offset = primaryHost.failure && pool.length ? meta.index % pool.length : 0
      for (let i = 0; i < pool.length && !shouldStop(); i++) {
        const item = pool[(offset + i) % pool.length]
        if (item.bookId === book.id) continue
        const target = item.readingSource?.source
        const host = hostFor(target)
        const name = target?.name ?? '番茄节点'
        const unavailable = host.failure ?? unavailableCatalogs.get(item.bookId)
        if (unavailable) {
          failure ??= { ...unavailable, reason: `${name}：${unavailable.reason}` }
          continue
        }
        try {
          const alt = await loadAlternate(item, controller.signal)
          const match = alt.byTitle.get(title) ?? (ordinal ? alt.byOrdinal.get(ordinal) : undefined)
          if (!match || shouldStop()) continue
          const data = await requestChapter(target, match, alt.ids)
          const check = checkChapter(meta, data)
          if (check.ok) return { data }
          throw new Error(check.reason || '备用书源没有返回完整正文')
        } catch (error) {
          const cause = host.failure ?? downloadFailure(error)
          failure = { ...cause, reason: `${name}：${cause.reason}` }
        }
      }
      return { failure }
    }
    const known = await tryPool(knownAlternates)
    if (known.data || shouldStop()) return known
    if (!discoveredAlternates && (!allowDiscovery || knownAlternates.some(isUsableAlternate))) return known
    const discovered = await tryPool(await discoverAlternates())
    return discovered.data || discovered.failure ? discovered : known
  }

  useFanqie.setState((s) => ({
    job: s.job
      ? {
          ...s.job,
          phase: 'running',
          total: wholeBookFormat ? activeChapters.length : pending.length,
          done,
          failed: 0,
          skipped: 0,
          current: '',
          error: undefined,
          unknownGlyphs: 0,
          attempts: 0,
          succeeded: 0,
          retried: 0,
          fallbacks: 0,
          chaptersPerSec: undefined,
          activeSources: 1,
          failureKind: undefined,
          suggestion: undefined,
        }
      : s.job,
  }))

  const buffered: (DownloadedFanqieChapter & { fromAlternate: boolean })[] = []
  let saveTimer: ReturnType<typeof setTimeout> | undefined
  let writing = Promise.resolve()
  const flush = () => {
    clearTimeout(saveTimer)
    saveTimer = undefined
    const batch = buffered.splice(0)
    if (!batch.length) return writing
    writing = writing.then(async () => {
      try {
        await saveFanqieChapters(book.id, batch)
        done += batch.length
        succeeded += batch.length
        lifetime.succeeded += batch.length
        const alternateCount = batch.filter(chapter => chapter.fromAlternate).length
        fallbacks += alternateCount
        lifetime.fallbacks += alternateCount
        unknownGlyphs += batch.filter(chapter => chapter.unknownGlyphs).length
        if (token === runToken) scheduleUiPatch({ done, succeeded, fallbacks, unknownGlyphs })
      } catch (e) {
        failed += batch.length
        lifetime.failed += batch.length
        lastError = e instanceof Error ? e.message : '写入本地书架失败'
        if (token === runToken) patchJob({ failed, error: lastError })
      }
    })
    return writing
  }

  const storeChapter = async (meta: FanqieChapterMeta, data: ChapterContent, fromAlternate = false) => {
    if (paused || token !== runToken) return
    buffered.push({ meta, content: data.content, unknownGlyphs: data.unknownGlyphs, fromAlternate })
    if (buffered.length >= SAVE_BATCH_SIZE) await flush()
    else saveTimer ??= setTimeout(() => { void flush() }, SAVE_INTERVAL_MS)
  }

  const storePrimaryChapter = async (meta: FanqieChapterMeta, data: ChapterContent) => {
    const check = checkChapter(meta, data)
    if (check.ok) {
      await storeChapter(meta, data)
    } else {
      const discover = ['paywall', 'redirect', 'anticrawl', 'truncated'].includes(check.issue ?? '')
      const alt = await fetchAlternate(meta, discover)
      if (shouldStop()) return
      if (alt.data) return storeChapter(meta, alt.data, true)
      lastSkipped = `《${meta.title}》${check.reason || '的正文为空或不完整'}`
      lifetime.failed++
      scheduleUiPatch({ skipped: ++skipped })
    }
  }

  const failChapter = (meta: FanqieChapterMeta, failure: ReadingSourceFailure, alternate?: AlternateChapter) => {
    const cause = alternate?.failure ?? failure
    lastFailure = cause.kind
    lastSuggestion = cause.suggestion
    lastError = `《${meta.title}》：${failure.reason}`
    if (alternate) lastError += `；${alternate.failure?.reason ?? '没有可匹配的免费备用章节'}`
    failed++
    lifetime.failed++
    scheduleUiPatch({ failed, error: lastError, failureKind: lastFailure, suggestion: lastSuggestion })
  }

  const primaryWorker = async () => {
    while (!shouldStop()) {
      const retry = retries[retryCursor]
      const hasUnclaimed = minUnclaimed < pending.length
      const useRetry = Boolean(retry && (!hasUnclaimed || retry.readyAt <= Date.now()))
      let meta: FanqieChapterMeta | undefined
      if (useRetry) {
        retryCursor++
        meta = retry.meta
        await sleep(retry.readyAt - Date.now(), controller.signal)
        if (shouldStop()) return
      } else {
        meta = claimNextPending()
      }
      if (!meta) return
      if (source && (meta.paid || meta.locked)) {
        lastSkipped = '《' + meta.title + '》需解锁后阅读'
        lifetime.failed++
        scheduleUiPatch({ skipped: ++skipped })
        continue
      }
      scheduleUiPatch({ current: meta.title })
      let failure = primaryHost.failure
      if (!failure) {
        try {
          const data = await requestChapter(source, meta, catalog)
          if (shouldStop()) return
          await storePrimaryChapter(meta, data)
          continue
        } catch (error) {
          if (shouldStop()) return
          failure = primaryHost.failure ?? downloadFailure(error)
        }
      }

      if (!source && failure.kind === 'rateLimit' && !knownAlternates.some(isUsableAlternate)) {
        failChapter(meta, failure)
        stopScheduling('书源请求过多，已暂停下载，稍后可继续')
        return
      }

      const discover = Boolean(primaryHost.failure) || ['paid', 'incomplete', 'forbidden', 'empty'].includes(failure.kind)
      const alternate = knownAlternates.length || discoveredAlternates || discover ? await fetchAlternate(meta, discover) : undefined
      if (shouldStop()) return
      if (alternate?.data) {
        await storeChapter(meta, alternate.data, true)
      } else if (!useRetry && !primaryHost.failure && failure.retryable) {
        retried++
        lifetime.retried++
        scheduleUiPatch({ retried })
        const delay = failure.kind === 'rateLimit' ? RATE_LIMIT_RETRY_DELAY_MS : RETRY_DELAY_MS
        retries.push({ meta, readyAt: Date.now() + delay })
      } else {
        failChapter(meta, failure, alternate)
      }
    }
  }

  // 长篇下载时，由不同域名的免费来源共同分担队列。
  const launchShardAlternates = async () => {
    if (!source || !reading || pending.length < MIN_CHAPTERS_FOR_SHARDING) return
    const primaryHost = new URL(source.base).hostname
    const seenHosts = new Set([primaryHost])
    const shardCandidates = knownAlternates.filter(alt => {
      if (!alt.readingSource || alt.bookId === book.id) return false
      const host = new URL(alt.readingSource.source.base).hostname
      if (seenHosts.has(host)) return false
      seenHosts.add(host)
      return true
    }).slice(0, MAX_PARALLEL_SHARDS)
    if (!shardCandidates.length) return

    await Promise.all(shardCandidates.map(async alt => {
      if (shouldStop() || shardCatalogController.signal.aborted) return
      let altCatalog: AlternateCatalog
      try {
        altCatalog = await loadAlternate(alt, shardCatalogController.signal)
      } catch {
        return
      }
      if (shouldStop() || shardCatalogController.signal.aborted) return
      const matchFor = (meta: FanqieChapterMeta): FanqieChapterMeta | undefined => {
        const direct = altCatalog.byTitle.get(chapterTitleKey(meta.title))
        if (direct) return direct
        const ord = chapterOrdinal(meta.title)
        return ord ? altCatalog.byOrdinal.get(ord) : undefined
      }
      // 抽检目录对齐率 >= 50% 才参与并行分片，防止错版混章
      const sampleCount = Math.min(20, pending.length)
      let matchedSamples = 0
      for (let i = 0; i < sampleCount; i++) {
        const idx = Math.floor((i * pending.length) / sampleCount)
        if (matchFor(pending[idx])) matchedSamples++
      }
      if (matchedSamples < Math.ceil(sampleCount * 0.5)) return

      const altSource = alt.readingSource!.source
      const host = hostFor(altSource)
      let shardStreak = 0
      const shardWorker = async () => {
        while (!shouldStop() && !host.failure && shardStreak < MAX_HOST_FAILURE_STREAK) {
          const meta = claimNextPending(ch => !ch.paid && !ch.locked && Boolean(matchFor(ch)))
          if (!meta) return
          const altMeta = matchFor(meta)
          if (!altMeta) continue
          try {
            scheduleUiPatch({ current: meta.title })
            const data = await requestChapter(altSource, altMeta, altCatalog.ids)
            if (shouldStop()) return
            if (!checkChapter(meta, data).ok) throw new Error('协同源正文不完整')
            shardStreak = 0
            await storeChapter(meta, data, true)
          } catch {
            if (shouldStop()) return
            // 已认领的章节交回主队列，其他来源可以补齐。
            retries.push({ meta, readyAt: Date.now() + 200 })
            shardStreak++
          }
        }
      }
      await Promise.all(Array.from({ length: READING_SHARD_WORKERS }, shardWorker))
    }))
  }

  const workerCount = Math.min(source ? READING_PRIMARY_WORKERS : BUILTIN_CONCURRENCY, pending.length)
  const shardTask = launchShardAlternates()
  await Promise.all(Array.from({ length: workerCount }, primaryWorker))
  // 主队列已全部认领完：仅取消尚未加载完目录的慢协同源，让正在下载中的协同分片自然完成，绝不丢章
  if (minUnclaimed >= pending.length && retryCursor >= retries.length) {
    shardCatalogController.abort()
  }
  await shardTask
  // 若协同源在收尾前有退回重试队列的章节，主源再扫一遍收干净
  if (!shouldStop() && retryCursor < retries.length) {
    await Promise.all(Array.from({ length: Math.min(4, retries.length - retryCursor) }, primaryWorker))
  }

  await flush()
  flushUiPatch()
  controller.abort()
  if (activeController === controller) activeController = null
  const remaining = failed + skipped
  const incomplete = remaining ? `${remaining} 章尚未下载。${lastError || lastSkipped}${lastSuggestion ? ` ${lastSuggestion}` : ''}` : undefined
  const downloadStats = { ...lifetime, updatedAt: Date.now() }
  if (token === runToken) {
    await updateFanqieProgress(book.id, fatal || incomplete, downloadStats).catch(() => undefined)
  }
  if (token !== runToken) return

  if (fatal) {
    runToken++
    useFanqie.setState((s) => ({ job: s.job ? { ...s.job, phase: 'error', error: fatal, failureKind: lastFailure, suggestion: lastSuggestion } : s.job }))
    useUi.getState().toast(fatal)
    return
  }
  if (paused) {
    useFanqie.setState((s) => ({ job: s.job ? { ...s.job, phase: 'paused', current: '' } : s.job }))
    return
  }
  if (incomplete) {
    patchJob({ phase: 'error', current: '', error: incomplete, failureKind: lastFailure, suggestion: lastSuggestion, chaptersPerSec: computeSpeed() })
    useUi.getState().toast(incomplete)
    return
  }
  if (wholeBookFormat) {
    await saveWholeBook(book, wholeBookFormat)
    return
  }

  useFanqie.setState((s) => ({
    job: s.job ? { ...s.job, phase: 'done', current: '', unknownGlyphs, chaptersPerSec: computeSpeed() } : s.job,
  }))
  useUi.getState().toast(
    `《${book.title}》下载完成：${done} 章${unknownGlyphs ? ` · ${unknownGlyphs} 章有未识别字形` : ''}`,
  )
}

export const useFanqie = create<FanqieState>((set, get) => ({
  job: null,

  start: async (info, chapters, wholeBookFormat) => {
    if (get().job?.savingFile) throw new Error('整本文件正在保存')
    const requested = wholeBookFormat ? info.chapters : chapters
    if (wholeBookFormat && !requested.length) throw new Error('书源没有返回章节目录')
    if (wholeBookFormat && info.catalogComplete === false) {
      throw new Error(info.catalogNote || '目录尚不完整，不能下载为整本；请刷新目录或切换来源。')
    }
    paused = true
    activeController?.abort()
    runToken += 2
    const token = runToken
    await activeRun?.catch(() => undefined)
    if (token !== runToken) return
    let book: FanqieBook
    try {
      book = await saveFanqieBook(info)
    } catch (e) {
      if (token === runToken) {
        paused = false
        set({ job: null })
      }
      throw e
    }
    if (token !== runToken) return
    activeBook = book
    activeChapters = requested
    paused = false
    set({
      job: {
        bookId: book.id,
        title: book.title,
        phase: 'running',
        total: requested.length,
        done: 0,
        failed: 0,
        skipped: 0,
        current: '',
        unknownGlyphs: 0,
        attempts: 0,
        succeeded: 0,
        retried: 0,
        fallbacks: 0,
        activeSources: 1,
        wholeBookFormat,
      },
    })
    activeRun = runPool(token).catch((e) => {
      if (token === runToken) {
        paused = false
        runToken++
        const message = e instanceof Error ? e.message : '下载任务启动失败'
        useFanqie.setState((s) => (s.job ? { job: { ...s.job, phase: 'error', error: message } } : s))
      }
      throw e
    })
    await activeRun
  },

  pause: () => {
    if (get().job?.phase !== 'running' || get().job?.savingFile) return
    paused = true
    runToken++
    activeController?.abort()
    set((s) => (s.job ? { job: { ...s.job, phase: 'paused', current: '' } } : s))
  },

  resume: async () => {
    if (!activeBook || !activeChapters.length) return
    if (get().job?.phase === 'running') return
    paused = false
    const token = ++runToken
    set((s) => (s.job ? { job: { ...s.job, phase: 'running', error: undefined } } : s))
    await activeRun?.catch(() => undefined)
    if (paused || token !== runToken) return
    activeRun = runPool(token).catch((e) => {
      if (token === runToken) {
        paused = false
        runToken++
        const message = e instanceof Error ? e.message : '继续下载失败'
        useFanqie.setState((s) => (s.job ? { job: { ...s.job, phase: 'error', error: message } } : s))
      }
      throw e
    })
    await activeRun
  },

  clear: () => {
    if (get().job?.phase === 'running') return
    runToken++
    activeBook = null
    activeChapters = []
    set({ job: null })
  },
}))
