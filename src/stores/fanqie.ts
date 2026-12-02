import { create } from 'zustand'
import type { FanqieBook } from '@/db/db'
import type { FanqieBookInfo, FanqieChapterMeta } from '@/lib/fanqie'
import { fetchFanqieBookById, FqwebError, fetchFanqieChapterContent } from '@/lib/fanqieFqweb'
import { inspectChapterContent } from '@/lib/readingContentGuard'
import { classifyReadingSourceError, type ReadingSourceFailureKind } from '@/lib/readingSourceQuality'
import { withReadingTimeout } from '@/lib/readingSourceHttp'
import type { FanqieFileFormat } from '@/lib/fanqieExport'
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

const BUILTIN_CONCURRENCY = 6
const READING_SOURCE_CONCURRENCY = 4
const BUILTIN_REQUEST_GAP_MS = 125
const RETRY_DELAY_MS = 1_000
const SAVE_BATCH_SIZE = 8
const SAVE_INTERVAL_MS = 750
/** 正文接口连续失败这么多次就熔断换源或停止，避免死磕付费/失效源 */
const MAX_FAILURE_STREAK = 3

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
let activeInfo: FanqieBookInfo | null = null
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
  let reading = source || activeInfo?.alternates?.some(item => item.readingSource)
    ? await import('@/lib/readingRules') : undefined
  if (paused || token !== runToken) return
  const pending = activeChapters.filter((ch) => !downloaded.has(ch.itemId))
  const controller = new AbortController()
  const scheduler = new AbortController()
  controller.signal.addEventListener('abort', () => scheduler.abort(), { once: true })
  activeController = controller
  let done = wholeBookFormat ? activeChapters.length - pending.length : 0
  let failed = 0
  let skipped = 0
  let unknownGlyphs = 0
  let failureStreak = 0
  let cursor = 0
  const retries: { meta: FanqieChapterMeta; readyAt: number }[] = []
  let retryCursor = 0
  let fatal = ''
  let lastError = ''
  let lastSkipped = ''
  let nextRequestSlot = Promise.resolve()
  const catalog = new Set(source ? book.chapters.map(chapter => chapter.itemId) : [])
  const initialStats = book.downloadStats ?? { attempts: 0, succeeded: 0, failed: 0, retried: 0, fallbacks: 0, updatedAt: 0 }
  const lifetime = { ...initialStats }
  let attempts = 0
  let succeeded = 0
  let retried = 0
  let fallbacks = 0
  let primaryUnavailable = false
  let lastFailure: ReadingSourceFailureKind | undefined
  let lastSuggestion = ''
  const alternateCatalogs = new Map<string, Promise<FanqieBookInfo>>()
  const chapterTitle = (title: string) => title.normalize('NFKC').replace(/[^\p{L}\p{N}]/gu, '')
  const chapterOrdinal = (title: string) => {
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
  const loadAlternate = (item: NonNullable<FanqieBookInfo['alternates']>[number]) => {
    let request = alternateCatalogs.get(item.bookId)
    if (!request) {
      request = withReadingTimeout(controller.signal, 10_000, async requestSignal => {
        await beforeRequestForAlternate()
        if (item.readingSource) {
          return reading!.fetchReadingBook({ ...item, bookId: item.bookId }, requestSignal, undefined, 1)
        }
        return fetchFanqieBookById(item.bookId, false, requestSignal)
      })
      alternateCatalogs.set(item.bookId, request)
      void request.catch(() => {
        // 临时网络错误不能污染整轮下载的目录缓存，后续章节仍可重新加载备用源。
        if (alternateCatalogs.get(item.bookId) === request) alternateCatalogs.delete(item.bookId)
      })
    }
    return request
  }
  async function beforeRequestForAlternate() { await waitForRequestSlot() }

  const shouldStop = () => paused || token !== runToken || Boolean(fatal)
  const stopScheduling = (message: string) => {
    fatal = message
    scheduler.abort()
  }
  // 所有工作线程共用请求间隔。慢请求可以并行，快请求也不会集中发出。
  const waitForRequestSlot = async () => {
    const slot = nextRequestSlot.then(() => !shouldStop())
    nextRequestSlot = slot.then(ready => ready ? sleep(source?.requestGapMs ?? BUILTIN_REQUEST_GAP_MS, scheduler.signal) : undefined)
    if (!(await slot) || shouldStop()) throw new DOMException('下载已暂停', 'AbortError')
  }

  let dynamicAlternatesLoaded = false
  let dynamicAlternates: NonNullable<FanqieBookInfo['alternates']> = [...(activeInfo?.alternates ?? [])]
  const ensureAlternates = async () => {
    if (dynamicAlternates.length || dynamicAlternatesLoaded) return dynamicAlternates
    dynamicAlternatesLoaded = true
    try {
      const { findDynamicAlternatesForBook } = await import('@/lib/novelSearchService')
      const exclude = new Set([book.id, ...dynamicAlternates.map(item => item.bookId)])
      const discovered = await findDynamicAlternatesForBook(book.title, book.author, exclude, controller.signal)
      if (discovered.length) {
        dynamicAlternates = [...dynamicAlternates, ...discovered]
        if (!reading && discovered.some(item => item.readingSource)) {
          reading = await import('@/lib/readingRules')
        }
      }
    } catch { /* ignore dynamic alternate lookup errors */ }
    return dynamicAlternates
  }

  const fetchAlternate = async (meta: FanqieChapterMeta): Promise<{ content: string; unknownGlyphs: boolean; sourceName: string }> => {
    const pool = await ensureAlternates()
    let alternateError = ''
    for (const item of pool) {
      if (shouldStop() || item.bookId === book.id) continue
      try {
        const info = await loadAlternate(item)
        const ordinal = chapterOrdinal(meta.title)
        const match = info.chapters.find(chapter => chapterTitle(chapter.title) === chapterTitle(meta.title))
          ?? (ordinal ? info.chapters.find(chapter => chapterOrdinal(chapter.title) === ordinal) : undefined)
        if (!match || match.paid || match.locked) continue
        await waitForRequestSlot()
        if (shouldStop()) throw new DOMException('下载已暂停', 'AbortError')
        attempts++
        lifetime.attempts++
        patchJob({ attempts })
        const data = item.readingSource
          ? await reading!.fetchReadingChapter(item.readingSource.source, match, new Set(info.chapters.map(chapter => chapter.itemId)),
            controller.signal, waitForRequestSlot)
          : await fetchFanqieChapterContent(match.itemId, controller.signal)
        const quality = inspectChapterContent(data.content, meta.title, {
          minChars: 50,
          expectedWordCount: meta.wordCount,
          allowShortHeading: true,
        })
        if (!quality.ok) {
          throw new Error(quality.reason || '备用书源没有返回完整正文')
        }
        return { ...data, sourceName: item.readingSource?.source.name ?? '番茄节点' }
      } catch (error) {
        if (shouldStop()) throw error
        if (error instanceof FqwebError && error.code === 'RATE_LIMITED') throw error
        const failure = classifyReadingSourceError(error)
        alternateError = `${item.readingSource?.source.name ?? '番茄节点'}：${failure.reason}；${failure.suggestion}`
      }
    }
    throw new Error(alternateError || '没有可匹配同名章节的免费备用来源')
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
          failureKind: undefined,
          suggestion: undefined,
        }
      : s.job,
  }))

  const buffered: DownloadedFanqieChapter[] = []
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
        unknownGlyphs += batch.filter(chapter => chapter.unknownGlyphs).length
        if (token === runToken) patchJob({ done, unknownGlyphs })
      } catch (e) {
        failed += batch.length
        lifetime.failed += batch.length
        lastError = e instanceof Error ? e.message : '写入本地书架失败'
        if (token === runToken) patchJob({ failed, error: lastError })
      }
    })
    return writing
  }

  const storeChapter = async (meta: FanqieChapterMeta, data: { content: string; unknownGlyphs: boolean }, fromAlternate = false) => {
    if (paused || token !== runToken) return
    const sectionHeading = 'sectionHeading' in data && Boolean(data.sectionHeading)
      && data.content.replace(/\s/g, '') === meta.title.replace(/\s/g, '')
    const check = sectionHeading
      ? { ok: true, visibleLength: data.content.replace(/\s/g, '').length }
      : inspectChapterContent(data.content, meta.title, {
          minChars: 50,
          expectedWordCount: meta.wordCount,
          allowShortHeading: true,
        })
    if (!check.ok) {
      // 付费/导流/防盗/残章在未尝试备用源前可触发换源补救；若无备用源则计为跳过并提示原因
      if (!fromAlternate && (dynamicAlternates.length > 0 || !dynamicAlternatesLoaded)
        && check.issue && ['paywall', 'redirect', 'anticrawl', 'truncated'].includes(check.issue)) {
        try {
          const alt = await fetchAlternate(meta)
          await storeChapter(meta, alt, true)
          if (check.issue === 'paywall' || check.issue === 'redirect') primaryUnavailable = true
          return
        } catch { /* fall through to skip */ }
      }
      lastSkipped = `《${meta.title}》${check.reason || '的正文为空或不完整'}`
      patchJob({ skipped: ++skipped })
      return
    }
    failureStreak = 0
    succeeded++
    lifetime.succeeded++
    if (fromAlternate) {
      fallbacks++
      lifetime.fallbacks++
    }
    patchJob({ succeeded, fallbacks })
    buffered.push({ meta, content: data.content, unknownGlyphs: data.unknownGlyphs })
    if (buffered.length >= SAVE_BATCH_SIZE) await flush()
    else saveTimer ??= setTimeout(() => { void flush() }, SAVE_INTERVAL_MS)
  }

  const worker = async () => {
    while (!shouldStop()) {
      // 退避等待期间继续处理新章节，重试到期后按入队顺序补回。
      const retry = retries[retryCursor]
      const useRetry = retry && (cursor >= pending.length || retry.readyAt <= Date.now())
      const meta = useRetry ? retry.meta : pending[cursor]
      if (!meta) return
      if (useRetry) {
        retryCursor++
        await sleep(retry.readyAt - Date.now(), scheduler.signal)
        if (shouldStop()) return
      } else {
        cursor++
      }
      if (source && (meta.paid || meta.locked)) {
        lastSkipped = '《' + meta.title + '》需解锁后阅读'
        patchJob({ skipped: ++skipped })
        continue
      }
      if (primaryUnavailable) {
        try {
          const data = await fetchAlternate(meta)
          await storeChapter(meta, data, true)
        } catch (error) {
          if (shouldStop()) return
          const failure = classifyReadingSourceError(error)
          lastFailure = failure.kind
          lastSuggestion = failure.suggestion
          lastError = '《' + meta.title + '》：' + failure.reason
          failed++
          lifetime.failed++
          patchJob({ failed, error: lastError, failureKind: failure.kind, suggestion: failure.suggestion })
          if ((error instanceof FqwebError && error.code === 'RATE_LIMITED') || ++failureStreak >= MAX_FAILURE_STREAK) {
            stopScheduling((error instanceof FqwebError && error.code === 'RATE_LIMITED'
              ? '书源请求过多，已暂停下载' : '主来源和备用来源均连续失败') + '；' + failure.suggestion)
          }
        }
        continue
      }

      let firstRequest = true
      const beforeRequest = async () => {
        await waitForRequestSlot()
        if (!firstRequest) return
        firstRequest = false
        patchJob({ current: meta.title })
      }
      try {
        attempts++
        lifetime.attempts++
        patchJob({ attempts })
        if (!source) await beforeRequest()
        const data = source && reading
          ? await reading.fetchReadingChapter(source, meta, catalog, controller.signal, beforeRequest)
          : await fetchFanqieChapterContent(meta.itemId, controller.signal)
        if (paused || token !== runToken) return
        await storeChapter(meta, data)
      } catch (error) {
        if (shouldStop()) return
        if (error instanceof FqwebError && error.code === 'RATE_LIMITED') {
          stopScheduling('书源请求过多，已暂停下载，稍后可继续')
          return
        }
        const failure = classifyReadingSourceError(error)
        lastFailure = failure.kind
        lastSuggestion = failure.suggestion
        if (failure.retryable || ['paid', 'empty', 'incomplete', 'forbidden', 'parse'].includes(failure.kind)) {
          failureStreak++
        }
        if (failureStreak >= MAX_FAILURE_STREAK) {
          const pool = await ensureAlternates()
          if (pool.length) {
            try {
              const data = await fetchAlternate(meta)
              await storeChapter(meta, data, true)
              primaryUnavailable = true
              continue
            } catch (fallbackError) {
              if (shouldStop()) return
              if (fallbackError instanceof FqwebError && fallbackError.code === 'RATE_LIMITED') {
                stopScheduling('备用书源也触发限流，已暂停下载')
                return
              }
              const fallback = classifyReadingSourceError(fallbackError)
              lastError = `《${meta.title}》：主来源${failure.reason}；备用来源${fallback.reason}`
              lastSuggestion = fallback.suggestion
              lastFailure = fallback.kind
            }
          }
          stopScheduling(`正文来源连续失败，已停止；${lastSuggestion || failure.suggestion}`)
          return
        }
        if (!useRetry && failure.retryable) {
          retried++
          lifetime.retried++
          patchJob({ retried })
          retries.push({ meta, readyAt: Date.now() + RETRY_DELAY_MS })
          continue
        }
        const alternates = dynamicAlternates.length ? dynamicAlternates : (['paid', 'incomplete', 'forbidden', 'empty'].includes(failure.kind) ? await ensureAlternates() : [])
        if (alternates.length) {
          try {
            const data = await fetchAlternate(meta)
            await storeChapter(meta, data, true)
            if (['dns', 'tls', 'forbidden', 'parse', 'unsupported', 'paid'].includes(failure.kind)) primaryUnavailable = true
            continue
          } catch (fallbackError) {
            if (shouldStop()) return
            const fallback = classifyReadingSourceError(fallbackError)
            lastError = `《${meta.title}》：主来源${failure.reason}；备用来源${fallback.reason}`
            lastFailure = fallback.kind
            lastSuggestion = fallback.suggestion
            failed++
            lifetime.failed++
            patchJob({ failed, error: lastError, failureKind: lastFailure, suggestion: lastSuggestion })
            continue
          }
        }
        lastError = '《' + meta.title + '》：' + failure.reason
        failed++
        lifetime.failed++
        patchJob({ failed, error: lastError, failureKind: failure.kind, suggestion: failure.suggestion })
      }
    }
  }

  const concurrency = source ? READING_SOURCE_CONCURRENCY : BUILTIN_CONCURRENCY
  await Promise.all(Array.from({ length: Math.min(concurrency, pending.length) }, () => worker()))
  await flush()
  scheduler.abort()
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
  if (wholeBookFormat) {
    await saveWholeBook(book, wholeBookFormat)
    return
  }
  if (incomplete) {
    patchJob({ phase: 'error', current: '', error: incomplete, failureKind: lastFailure, suggestion: lastSuggestion })
    useUi.getState().toast(incomplete)
    return
  }

  useFanqie.setState((s) => ({
    job: s.job ? { ...s.job, phase: 'done', current: '', unknownGlyphs } : s.job,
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
    activeInfo = info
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
    activeInfo = null
    activeChapters = []
    set({ job: null })
  },
}))

