import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { FanqieBookInfo, FanqieChapterMeta } from '@/lib/fanqie'
import { FqwebError, fetchFanqieBookById, fetchFanqieChapterContent } from '@/lib/fanqieFqweb'
import { fetchReadingChapter } from '@/lib/readingRules'
import { SaveCancelledError } from '@/lib/saveFile'
import { useFanqie } from './fanqie'

const { saved, platform, saveBatches, saveBookFile } = vi.hoisted(() => ({
  saved: new Set<string>(), platform: { name: 'windows' }, saveBatches: [] as number[], saveBookFile: vi.fn(),
}))
vi.mock('@/lib/native', () => ({ isNative: () => platform.name === 'android', isTauri: () => platform.name === 'windows' }))
vi.mock('@/lib/fanqieFqweb', async (importOriginal) => ({
  ...await importOriginal<typeof import('@/lib/fanqieFqweb')>(),
  fetchFanqieBookById: vi.fn(),
  fetchFanqieChapterContent: vi.fn(),
}))
vi.mock('@/lib/readingRules', () => ({ fetchReadingChapter: vi.fn(), fetchReadingBook: vi.fn() }))
vi.mock('@/lib/fanqieExport', () => ({ saveFanqieBookFile: saveBookFile }))
vi.mock('@/db/fanqie', () => ({
  getDownloadedItemIds: async () => new Set(saved),
  getFanqieChapterRows: async (bookId: string) => Array.from(saved, (itemId, index) => ({
    id: bookId + ':' + itemId, bookId, itemId, index: index + 1, title: '已存章节', content: chapterContent.content, savedAt: 0,
  })),
  saveFanqieBook: async (book: FanqieBookInfo) => ({ ...book, id: book.bookId }),
  saveFanqieChapters: async (_bookId: string, chapters: { meta: FanqieChapterMeta }[]) => {
    saveBatches.push(chapters.length)
    for (const { meta } of chapters) saved.add(meta.itemId)
  },
  updateFanqieProgress: async () => undefined,
}))
vi.mock('./ui', () => ({ useUi: { getState: () => ({ toast: vi.fn() }) } }))

const fetchChapter = vi.mocked(fetchFanqieChapterContent)
const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))
const chapterContent = { title: '测试章节', content: '这是用于测试章节下载的文本。'.repeat(6), unknownGlyphs: false }

function bookWithChapters(count: number): FanqieBookInfo {
  return {
    bookId: '101', title: '测试书', author: '作者', abstract: '', status: '连载中', statusKind: 'serial',
    chapterCount: count, tags: [], fetchedAt: 0, fontChanged: false,
    chapters: Array.from({ length: count }, (_, index) => ({
      itemId: String(index + 1), title: `第 ${index + 1} 章`, index: index + 1, locked: false, paid: false,
    })),
  }
}

beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(0)
  fetchChapter.mockReset()
  vi.mocked(fetchFanqieBookById).mockReset()
  saveBookFile.mockReset().mockResolvedValue('下载目录')
  vi.mocked(fetchReadingChapter).mockReset()
  saved.clear()
  saveBatches.length = 0
  platform.name = 'windows'
  useFanqie.getState().clear()
})

afterEach(() => {
  vi.useRealTimers()
})

it.each([
  { name: 'windows', latency: 40, expectedPeak: 1 },
  { name: 'windows', latency: 800, expectedPeak: 8 },
  { name: 'android', latency: 800, expectedPeak: 8 },
  { name: 'web', latency: 800, expectedPeak: 8 },
])('$name downloads 24 chapters quickly with AIMD concurrency (latency=$latency ms)', async ({ name, latency, expectedPeak }) => {
  platform.name = name
  let inFlight = 0
  let peak = 0
  const starts: number[] = []
  fetchChapter.mockImplementation(async () => {
    starts.push(Date.now())
    peak = Math.max(peak, ++inFlight)
    await wait(latency)
    inFlight--
    return chapterContent
  })
  const book = bookWithChapters(24)
  const finishedAt = useFanqie.getState().start(book, book.chapters).then(() => Date.now())
  await vi.runAllTimersAsync()

  expect(await finishedAt).toBeLessThanOrEqual(3200)
  expect(peak).toBe(expectedPeak)
  expect(saved).toEqual(new Set(book.chapters.map(({ itemId }) => itemId)))
  expect(saveBatches.length).toBeLessThan(24)
  expect(useFanqie.getState().job).toMatchObject({ phase: 'done', done: 24 })
})

it('keeps downloading other chapters while failed chapters wait to retry', async () => {
  const started = new Map<string, number[]>()
  fetchChapter.mockImplementation(async itemId => {
    const starts = started.get(itemId) ?? []
    starts.push(Date.now())
    started.set(itemId, starts)
    if (starts.length === 1 && (itemId === '1' || itemId === '2')) {
      await wait(20)
      throw new Error('测试网络波动')
    }
    await wait(400)
    return chapterContent
  })
  const book = bookWithChapters(12)
  const finishedAt = useFanqie.getState().start(book, book.chapters).then(() => Date.now())
  await vi.runAllTimersAsync()
  const duration = await finishedAt
  expect(duration).toBeLessThanOrEqual(2000)
  expect(started.get('1')?.[1]).toBeGreaterThanOrEqual(900)
  expect(saved.size).toBe(12)
})

it('uses high-throughput AIMD workers for reading sources and supports multi-source parallel sharding', async () => {
  const { fetchReadingBook } = await import('@/lib/readingRules')
  const usedHosts = new Set<string>()
  vi.mocked(fetchReadingBook).mockImplementation(async item => ({
    ...bookWithChapters(20),
    bookId: item.bookId,
    chapters: Array.from({ length: 20 }, (_, i) => ({
      itemId: `alt-${i + 1}`, title: `第 ${i + 1} 章`, index: i + 1, locked: false, paid: false,
    })),
    readingSource: item.readingSource,
  }))
  vi.mocked(fetchReadingChapter).mockImplementation(async (src) => {
    usedHosts.add(new URL(src.base).hostname)
    await wait(250)
    return chapterContent
  })
  const primarySrc = {
    name: '主源', base: 'https://primary.example/', searchUrl: '/search?q={{key}}',
    search: {}, detail: {}, toc: {}, chapter: {}, requestGapMs: 500,
  }
  const shardSrc = {
    name: '协同源', base: 'https://shard.example/', searchUrl: '/search?q={{key}}',
    search: {}, detail: {}, toc: {}, chapter: {}, requestGapMs: 500,
  }
  const book = {
    ...bookWithChapters(20),
    readingSource: { bookUrl: 'https://primary.example/book', source: primarySrc },
    alternates: [{ bookId: 'alt-book', title: '测试书', author: '作者', readingSource: { bookUrl: 'https://shard.example/book', source: shardSrc } }],
  }
  const run = useFanqie.getState().start(book, book.chapters)
  await vi.runAllTimersAsync()
  await run

  expect(saved.size).toBe(20)
  expect(usedHosts.has('primary.example')).toBe(true)
  expect(usedHosts.has('shard.example')).toBe(true)
  expect(useFanqie.getState().job).toMatchObject({ phase: 'done', done: 20 })
})

it('永久章节错误不重复请求，保留明确失败原因并允许续传', async () => {
  fetchChapter.mockRejectedValue(new Error('书源请求失败（HTTP 404）'))
  const book = bookWithChapters(1)
  const run = useFanqie.getState().start(book, book.chapters)
  await vi.runAllTimersAsync()
  await run

  expect(fetchChapter).toHaveBeenCalledTimes(1)
  expect(useFanqie.getState().job).toMatchObject({ phase: 'error', failed: 1, retried: 0, failureKind: 'notFound' })
})

it('备用目录可用中文章节号匹配阿拉伯数字章节并继续下载', async () => {
  const book = { ...bookWithChapters(1), alternates: [{ bookId: '102', title: '测试书', author: '作者' }] }
  vi.mocked(fetchFanqieBookById).mockResolvedValue({
    ...bookWithChapters(1), bookId: '102',
    chapters: [{ itemId: 'alt-1', title: '第一章 开始', index: 1, locked: false, paid: false }],
  })
  fetchChapter.mockImplementation(async itemId => {
    if (itemId === '1') throw new Error('书源请求失败（HTTP 404）')
    return chapterContent
  })
  const run = useFanqie.getState().start(book, book.chapters)
  await vi.runAllTimersAsync()
  await run

  expect(fetchChapter).toHaveBeenCalledWith('alt-1', expect.any(AbortSignal))
  expect(useFanqie.getState().job).toMatchObject({ phase: 'done', done: 1, failed: 0, fallbacks: 1 })
})

it('cancels queued requests when the source returns a rate limit', async () => {
  fetchChapter.mockImplementation(async () => {
    await wait(60)
    throw new FqwebError('RATE_LIMITED', '测试限流')
  })
  const book = bookWithChapters(6)
  const run = useFanqie.getState().start(book, book.chapters)
  await vi.runAllTimersAsync()
  await run

  expect(fetchChapter).toHaveBeenCalledTimes(1)
  expect(useFanqie.getState().job).toMatchObject({ phase: 'error' })
})

it('resumes rate-limited downloads without requesting the chapters already saved', async () => {
  fetchChapter.mockResolvedValueOnce(chapterContent).mockRejectedValueOnce(new FqwebError('RATE_LIMITED', '测试限流'))
  const book = bookWithChapters(6)
  const run = useFanqie.getState().start(book, book.chapters)
  await vi.runAllTimersAsync()
  await run
  expect(saved).toEqual(new Set(['1']))

  fetchChapter.mockClear().mockResolvedValue(chapterContent)
  const resumed = useFanqie.getState().resume()
  await vi.runAllTimersAsync()
  await resumed
  expect(fetchChapter.mock.calls.map(([itemId]) => itemId)).toEqual(['2', '3', '4', '5', '6'])
  expect(useFanqie.getState().job).toMatchObject({ phase: 'done', done: 5 })
})

it('flushes completed chapters on pause and aborts the in-flight request', async () => {
  fetchChapter.mockResolvedValueOnce(chapterContent).mockImplementation((_id, signal) => new Promise((_, reject) => {
    signal?.addEventListener('abort', () => reject(signal.reason), { once: true })
  }))
  const book = bookWithChapters(3)
  const run = useFanqie.getState().start(book, book.chapters)
  await vi.advanceTimersByTimeAsync(110)
  useFanqie.getState().pause()
  await vi.runAllTimersAsync()
  await run

  expect(fetchChapter).toHaveBeenCalledTimes(2)
  expect(fetchChapter.mock.calls[1][1]?.aborted).toBe(true)
  expect(saved).toEqual(new Set(['1']))
  expect(useFanqie.getState().job?.phase).toBe('paused')
})

it('downloads missing chapters and saves one whole-book file using the current catalog order', async () => {
  saved.add('3')
  saved.add('archived')
  fetchChapter.mockResolvedValue(chapterContent)
  const book = bookWithChapters(3)
  const task = useFanqie.getState().start(book, book.chapters.slice(1, 2), 'txt')
  await vi.runAllTimersAsync()
  await task

  expect(fetchChapter.mock.calls.map(([itemId]) => itemId)).toEqual(['1', '2'])
  expect(saveBookFile).toHaveBeenCalledTimes(1)
  expect(saveBookFile).toHaveBeenCalledWith(expect.objectContaining({ id: '101' }), [
    expect.objectContaining({ itemId: '1', index: 1, title: '第 1 章' }),
    expect.objectContaining({ itemId: '2', index: 2, title: '第 2 章' }),
    expect.objectContaining({ itemId: '3', index: 3, title: '第 3 章' }),
  ], 'txt')
  expect(useFanqie.getState().job).toMatchObject({ phase: 'done', done: 3, total: 3 })
})

it('waits to create the whole-book file until all chapters are present, even across a retry', async () => {
  fetchChapter.mockImplementation(async itemId => {
    if (itemId === '2') throw new Error('章节暂不可读')
    return chapterContent
  })
  const book = bookWithChapters(3)
  const task = useFanqie.getState().start(book, book.chapters, 'epub')
  await vi.runAllTimersAsync()
  await task
  expect(saveBookFile).not.toHaveBeenCalled()
  expect(useFanqie.getState().job).toMatchObject({ phase: 'error', error: expect.stringContaining('1 章') })

  fetchChapter.mockClear().mockResolvedValue(chapterContent)
  const resume = useFanqie.getState().resume()
  await vi.runAllTimersAsync()
  await resume
  expect(fetchChapter.mock.calls.map(([itemId]) => itemId)).toEqual(['2'])
  expect(saveBookFile).toHaveBeenCalledWith(expect.anything(), expect.any(Array), 'epub')
})

it('adds a short division page when resuming and reports the ordinary chapter still missing', async () => {
  saved.add('1')
  const book = bookWithChapters(3)
  book.chapters[1].title = '下部 回延津记'
  fetchChapter.mockImplementation(async itemId => itemId === '2'
    ? { title: '下部 回延津记', content: '下部 回延津记', sectionHeading: true, unknownGlyphs: false }
    : { title: '第 3 章', content: '试读片段', unknownGlyphs: false })

  const run = useFanqie.getState().start(book, book.chapters)
  await vi.runAllTimersAsync()
  await run

  expect(saved).toEqual(new Set(['1', '2']))
  expect(useFanqie.getState().job).toMatchObject({
    phase: 'error', done: 1, total: 2, skipped: 1, error: expect.stringContaining('第 3 章'),
  })
})

it('leaves an already cached book available when the user cancels the save dialog', async () => {
  saved.add('1')
  saveBookFile.mockRejectedValueOnce(new SaveCancelledError())
  const book = bookWithChapters(1)
  const task = useFanqie.getState().start(book, book.chapters, 'epub')
  await vi.runAllTimersAsync()
  await task
  expect(fetchChapter).not.toHaveBeenCalled()
  expect(saved.has('1')).toBe(true)
  expect(useFanqie.getState().job).toMatchObject({ phase: 'done', done: 1 })
})
