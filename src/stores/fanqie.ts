import { create } from 'zustand'
import type { FanqieBook } from '@/db/db'
import type { FanqieBookInfo, FanqieChapterMeta } from '@/lib/fanqie'
import { FqwebError, fetchFanqieChapterContent } from '@/lib/fanqieFqweb'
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
/** 正文接口连续失败这么多次就停，避免对公共节点死循环重试 */
const MAX_FAILURE_STREAK = 4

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

async function saveWholeBook(book: FanqieBook, format: FanqieFileFormat) {
  patchJob({ savingFile: true, current: '' })
  try {
    const saved = new Map((await getFanqieChapterRows(book.id)).map(row => [row.itemId, row]))
    const rows = book.chapters.flatMap(chapter => {
      const row = saved.get(chapter.itemId)
      return row?.content.trim() ? [{ ...row, title: chapter.title, index: chapter.index, volume: chapter.volume }] : []
    })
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
  const reading = source ? await import('@/lib/readingRules') : undefined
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
        lastError = e instanceof Error ? e.message : '写入本地书架失败'
        if (token === runToken) patchJob({ failed, error: lastError })
      }
    })
    return writing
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

      let firstRequest = true
      const beforeRequest = async () => {
        await waitForRequestSlot()
        if (!firstRequest) return
        firstRequest = false
        patchJob({ current: meta.title })
      }
      try {
        if (!source) await beforeRequest()
        const data = source && reading
          ? await reading.fetchReadingChapter(source, meta, catalog, controller.signal, beforeRequest)
          : await fetchFanqieChapterContent(meta.itemId, controller.signal)
        if (paused || token !== runToken) return
        failureStreak = 0
        const visible = data.content.replace(/\s/g, '').length
        const sectionHeading = 'sectionHeading' in data && data.sectionHeading
          && data.content.replace(/\s/g, '') === meta.title.replace(/\s/g, '')
        // 目录里给了字数就核对一下，防止试读片段被当作完整正文入库。
        if ((!sectionHeading && visible < (source ? 1 : 30)) || (meta.wordCount && meta.wordCount > 100 && visible < meta.wordCount * 0.45)) {
          lastSkipped = '《' + meta.title + '》的正文为空或不完整'
          patchJob({ skipped: ++skipped })
          continue
        }
        buffered.push({ meta, content: data.content, unknownGlyphs: data.unknownGlyphs })
        if (buffered.length >= SAVE_BATCH_SIZE) await flush()
        else saveTimer ??= setTimeout(() => { void flush() }, SAVE_INTERVAL_MS)
      } catch (error) {
        if (shouldStop()) return
        if (error instanceof FqwebError && error.code === 'RATE_LIMITED') {
          stopScheduling('书源请求过多，已暂停下载，稍后可继续')
          return
        }
        if (++failureStreak >= MAX_FAILURE_STREAK) {
          stopScheduling('正文接口连续失败，已停止；稍后重试即可续传')
          return
        }
        if (!useRetry) {
          retries.push({ meta, readyAt: Date.now() + RETRY_DELAY_MS })
          continue
        }
        lastError = '《' + meta.title + '》：' + (error instanceof Error ? error.message : '章节下载失败')
        patchJob({ failed: ++failed, error: lastError })
      }
    }
  }

  const concurrency = source ? READING_SOURCE_CONCURRENCY : BUILTIN_CONCURRENCY
  await Promise.all(Array.from({ length: Math.min(concurrency, pending.length) }, () => worker()))
  await flush()
  scheduler.abort()
  if (activeController === controller) activeController = null
  const remaining = failed + skipped
  const incomplete = remaining ? `${remaining} 章尚未下载。${lastError || lastSkipped}` : undefined
  if (token === runToken) {
    await updateFanqieProgress(book.id, fatal || incomplete).catch(() => undefined)
  }
  if (token !== runToken) return

  if (fatal) {
    runToken++
    useFanqie.setState((s) => ({ job: s.job ? { ...s.job, phase: 'error', error: fatal } : s.job }))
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
    patchJob({ phase: 'error', current: '', error: incomplete })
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

