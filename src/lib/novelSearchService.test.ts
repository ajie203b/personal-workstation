import { beforeEach, describe, expect, it, vi } from 'vitest'
import { loadReadingSourceLibrary } from '@/db/readingSources'
import { fetchNovelSearchResult, searchNovelSources } from './novelSearchService'
import { checkFqwebHealth, fetchFanqieBookById, searchFanqieBooks, type FanqieSearchItem } from './fanqieFqweb'
import { guessNovelTitlesFromPlatforms } from './novelPublicCatalog'
import { fetchReadingBook, searchReadingSource, verifyBookTailChapter } from './readingRules'
import { readingRuleSignature, readingSourceId, type ReadingSource } from './readingSources'

vi.mock('./curatedReadingSources', () => ({ CURATED_READING_SOURCES: [] }))
vi.mock('./fanqieFqweb', () => ({
  checkFqwebHealth: vi.fn(),
  searchFanqieBooks: vi.fn(),
  fetchFanqieBookById: vi.fn(),
}))
vi.mock('./readingRules', () => ({
  searchReadingSource: vi.fn(),
  fetchReadingBook: vi.fn(),
  verifyBookTailChapter: vi.fn(),
}))
vi.mock('./novelPublicCatalog', async (importOriginal) => ({
  ...await importOriginal<typeof import('./novelPublicCatalog')>(),
  guessNovelTitlesFromPlatforms: vi.fn(),
}))
vi.mock('@/db/readingSources', async importOriginal => ({
  ...await importOriginal<typeof import('@/db/readingSources')>(),
  loadReadingSourceLibrary: vi.fn(),
}))

function source(host: string): ReadingSource {
  return { name: host, base: `https://${host}.test/`, searchUrl: '/?q={{key}}', search: {}, detail: {}, toc: {}, chapter: {}, requestGapMs: 500 }
}

function item(bookId: string, title: string, author: string, site?: ReadingSource): FanqieSearchItem {
  return { bookId, title, author, ...(site && { readingSource: { source: site, bookUrl: site.base + bookId } }) }
}

describe('免费全本小说检索与验真调度', () => {
  beforeEach(() => {
    vi.resetAllMocks()
    vi.mocked(loadReadingSourceLibrary).mockResolvedValue({ rows: [], checks: new Map() })
    vi.mocked(checkFqwebHealth).mockResolvedValue(false)
    vi.mocked(searchFanqieBooks).mockResolvedValue([])
    vi.mocked(guessNovelTitlesFromPlatforms).mockResolvedValue([])
    vi.mocked(verifyBookTailChapter).mockResolvedValue({ ok: true, contentLength: 2000 })
  })

  it('优先查询已验证的免费书源，跳过停用、付费和近期失败的规则，且绝不输出去原站卡片', async () => {
    const first = { ...source('local-first'), name: '普通入口' }
    const second = { ...first, id: first.base + '#mobile', searchUrl: '/mobile?q={{key}}', name: '移动入口' }
    const failed = source('local-failed')
    const disabled = source('local-disabled')
    const paid = { ...source('book.zongheng.com'), name: '纵横中文网', base: 'https://book.zongheng.com/' }
    const rows = [first, second, failed, disabled, paid].map(site => ({
      id: readingSourceId(site),
      signature: readingRuleSignature(site),
      source: site,
      enabled: site !== disabled,
    }))
    vi.mocked(loadReadingSourceLibrary).mockResolvedValue({
      rows,
      checks: new Map([
        [readingSourceId(second), { id: readingSourceId(second), signature: readingRuleSignature(second), state: 'available', latencyMs: 100, checkedAt: Date.now() }],
        [readingSourceId(failed), { id: readingSourceId(failed), signature: readingRuleSignature(failed), state: 'failed', stage: 'search', kind: 'forbidden', retryable: false, suggestion: '', latencyMs: 100, reason: 'HTTP 403', checkedAt: Date.now() }],
      ]),
    })
    vi.mocked(searchReadingSource).mockResolvedValue([])
    const snapshot = await searchNovelSources('重生', new AbortController().signal)
    expect(vi.mocked(searchReadingSource).mock.calls.map(([site]) => site)).toEqual([second, first])
    expect(snapshot.items.every(it => !it.external)).toBe(true)
    expect(snapshot.fqwebHealthy).toBe(false)
    expect(searchFanqieBooks).not.toHaveBeenCalled()
  })

  it('番茄 FQWeb 节点健康时参与搜索，异常时自动静默隐藏', async () => {
    vi.mocked(checkFqwebHealth).mockResolvedValue(true)
    vi.mocked(searchFanqieBooks).mockResolvedValue([item('101', '我不是戏神', '三九音域')])
    const healthySnap = await searchNovelSources('我不是戏神', new AbortController().signal)
    expect(healthySnap.fqwebHealthy).toBe(true)
    expect(healthySnap.items).toMatchObject([{ bookId: '101', title: '我不是戏神' }])

    vi.mocked(checkFqwebHealth).mockResolvedValue(false)
    vi.mocked(searchFanqieBooks).mockClear()
    const downSnap = await searchNovelSources('我不是戏神', new AbortController().signal)
    expect(downSnap.fqwebHealthy).toBe(false)
    expect(searchFanqieBooks).not.toHaveBeenCalled()
    expect(downSnap.items).toEqual([])
  })

  it('输入模糊时借原平台猜测标准书名，给出建议并用免费源自动二次检索（绝不展示去原站）', async () => {
    const freeSite = source('free-good')
    vi.mocked(loadReadingSourceLibrary).mockResolvedValue({
      rows: [{ id: readingSourceId(freeSite), signature: readingRuleSignature(freeSite), source: freeSite, enabled: true }],
      checks: new Map([[readingSourceId(freeSite), { id: readingSourceId(freeSite), signature: readingRuleSignature(freeSite), state: 'available', latencyMs: 200, checkedAt: Date.now() }]]),
    })
    vi.mocked(guessNovelTitlesFromPlatforms).mockResolvedValue([
      { title: '十日终焉', author: '杀虫队队员', sourceName: '微信读书' },
    ])
    vi.mocked(searchReadingSource).mockImplementation(async (_src, term) =>
      term === '十日终焉' ? [item('free-1', '十日终焉', '杀虫队队员', freeSite)] : [])

    const result = await searchNovelSources('十日终烟', new AbortController().signal)
    expect(result.suggestedTitles).toEqual([{ title: '十日终焉', author: '杀虫队队员', sourceName: '微信读书' }])
    expect(result.items).toHaveLength(1)
    expect(result.items[0]).toMatchObject({ bookId: 'free-1', title: '十日终焉', guessedFrom: '十日终焉' })
    expect(result.items[0].external).toBeUndefined()
  })

  it('打开书目时自动淘汰尾章付费/残缺来源，并无缝切换至通过验真的免费备用源', async () => {
    const paidSite = source('paid-tail')
    const freeSite = source('clean-free')
    const bad = item('bad-1', '诡秘之主', '爱潜水的乌贼', paidSite)
    const good = item('good-1', '诡秘之主', '爱潜水的乌贼', freeSite)
    vi.mocked(fetchReadingBook).mockImplementation(async target => ({
      bookId: target.bookId,
      title: target.title,
      author: '爱潜水的乌贼',
      abstract: '',
      status: '',
      statusKind: 'unknown',
      chapterCount: 10,
      tags: [],
      fetchedAt: 0,
      fontChanged: false,
      catalogComplete: true,
      chapters: Array.from({ length: 10 }, (_, i) => ({
        itemId: `${target.bookId}-ch-${i + 1}`, title: `第${i + 1}章`, index: i + 1, locked: false, paid: false,
      })),
      readingSource: target.readingSource,
    }))
    vi.mocked(verifyBookTailChapter).mockImplementation(async book =>
      book.bookId === 'bad-1'
        ? { ok: false, reason: '尾章检测到付费墙或试读提示' }
        : { ok: true, contentLength: 2800 })

    const opened = await fetchNovelSearchResult({ ...bad, sourceQuality: 90, otherSources: [{ ...good, sourceQuality: 85 }] }, new AbortController().signal)
    expect(opened.bookId).toBe('good-1')
    expect(fetchFanqieBookById).not.toHaveBeenCalled()
  })
})
