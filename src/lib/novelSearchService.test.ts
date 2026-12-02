import { beforeEach, describe, expect, it, vi } from 'vitest'
import { CURATED_READING_SOURCES } from './curatedReadingSources'
import { loadReadingSourceLibrary } from '@/db/readingSources'
import { fetchNovelSearchResult, searchNovelSources } from './novelSearchService'
import { searchFanqieCatalog } from './fanqieCatalogSearch'
import { fetchFanqieBookById, searchFanqieBooks, type FanqieSearchItem } from './fanqieFqweb'
import { fetchReadingBook, search17kCatalog, searchReadingSource } from './readingRules'
import { loadReadingPack, readingRuleSignature, readingSourceId, type ReadingSource } from './readingSources'
import { searchIreaderCatalog, suggestNovelTitleCorrection } from './novelPublicCatalog'

vi.mock('./fanqieFqweb', () => ({
  searchFanqieBooks: vi.fn(), fetchFanqieBookById: vi.fn(), searchFanqieTitleClue: async () => [],
  completeFanqieResultCard: async (item: FanqieSearchItem) => item,
}))
vi.mock('./fanqieCatalogSearch', () => ({ searchFanqieCatalog: vi.fn() }))
vi.mock('./readingRules', () => ({ searchReadingSource: vi.fn(), fetchReadingBook: vi.fn(), search17kCatalog: vi.fn(), searchZonghengCatalog: async () => [] }))
vi.mock('./novelPublicCatalog', async (importOriginal) => ({
  ...await importOriginal<typeof import('./novelPublicCatalog')>(), searchIreaderCatalog: vi.fn(), searchWereadCatalog: async () => [], suggestNovelTitleCorrection: vi.fn(),
}))
vi.mock('./readingSources', async (importOriginal) => ({
  ...await importOriginal<typeof import('./readingSources')>(), loadReadingPack: vi.fn(),
}))
vi.mock('@/db/readingSources', async importOriginal => ({
  ...await importOriginal<typeof import('@/db/readingSources')>(), loadReadingSourceLibrary: vi.fn(),
}))

function source(host: string): ReadingSource {
  return { name: host, base: `https://${host}.test/`, searchUrl: '/?q={{key}}', search: {}, detail: {}, toc: {}, chapter: {}, requestGapMs: 500 }
}

function item(bookId: string, title: string, author: string, site?: ReadingSource): FanqieSearchItem {
  return { bookId, title, author, ...(site && { readingSource: { source: site, bookUrl: site.base + bookId } }) }
}

describe('自动查找小说书源', () => {
  beforeEach(() => {
    vi.resetAllMocks()
    vi.mocked(loadReadingPack).mockResolvedValue({ total: 0, sources: [] })
    vi.mocked(loadReadingSourceLibrary).mockResolvedValue({ rows: [], checks: new Map() })
    vi.mocked(searchFanqieBooks).mockResolvedValue([])
    vi.mocked(searchFanqieCatalog).mockResolvedValue([])
    vi.mocked(search17kCatalog).mockResolvedValue([])
    vi.mocked(searchIreaderCatalog).mockResolvedValue([])
    vi.mocked(suggestNovelTitleCorrection).mockResolvedValue(undefined)
  })

  it('优先查询已验证的导入书源，跳过停用和近期失败的规则，并保留同站独立入口', async () => {
    const first = { ...source('local-first'), name: '普通入口' }
    const second = { ...first, id: first.base + '#mobile', searchUrl: '/mobile?q={{key}}', name: '移动入口' }
    const failed = source('local-failed')
    const disabled = source('local-disabled')
    const disabledCurated = { ...CURATED_READING_SOURCES[0], enabled: false }
    const rows = [first, second, failed, disabled, disabledCurated].map(site => ({
      id: readingSourceId(site), signature: readingRuleSignature(site), source: site, enabled: site !== disabled && site !== disabledCurated,
    }))
    vi.mocked(loadReadingSourceLibrary).mockResolvedValue({ rows, checks: new Map([
      [readingSourceId(second), { id: readingSourceId(second), signature: readingRuleSignature(second), state: 'available', latencyMs: 100, checkedAt: Date.now() }],
      [readingSourceId(failed), { id: readingSourceId(failed), signature: readingRuleSignature(failed), state: 'failed', stage: 'search', kind: 'forbidden', retryable: false, suggestion: '', latencyMs: 100, reason: 'HTTP 403', checkedAt: Date.now() }],
    ]) })
    vi.mocked(loadReadingPack).mockResolvedValue({ total: 2, sources: [first, disabled] })
    vi.mocked(searchReadingSource).mockResolvedValue([])
    await searchNovelSources('重生', new AbortController().signal)
    expect(vi.mocked(searchReadingSource).mock.calls.map(([site]) => site)).toEqual([second, ...CURATED_READING_SOURCES.slice(1), first])
  })

  it('并行查询不同站点，一个返回 403 时仍逐步合并「重生」的结果', async () => {
    const blocked = source('blocked')
    const first = source('first')
    const second = source('second')
    let finishSecond!: (items: FanqieSearchItem[]) => void
    const waiting = new Promise<FanqieSearchItem[]>(resolve => { finishSecond = resolve })
    const builtin = item('101', '重生之路', '作者甲')
    const sameBook = item('a', '重生之路', '作者甲', first)
    const sameTitle = item('b', '重生之路', '作者乙', first)
    const more = Array.from({ length: 30 }, (_, i) => item(`second-${i}`, `重生故事 ${i + 1}`, '作者丙', second))
    vi.mocked(searchFanqieBooks).mockResolvedValue([builtin])
    vi.mocked(loadReadingPack).mockImplementation(async (pack) => {
      const sources = pack.id === '250416' ? [blocked, first] : pack.id === 'xiu2' ? [second, first] : []
      return { total: sources.length, sources }
    })
    vi.mocked(searchReadingSource).mockImplementation(async site => {
      if (site === blocked) throw new Error('书源请求失败（HTTP 403）')
      if (site === first) return [sameBook, sameTitle]
      return waiting
    })
    const updates = vi.fn()
    const result = searchNovelSources('重生', new AbortController().signal, updates)
    await vi.waitFor(() => {
      expect(searchReadingSource).toHaveBeenCalledTimes(3 + CURATED_READING_SOURCES.length)
      expect(updates.mock.calls.at(-1)?.[0]).toMatchObject({ items: [
        { bookId: '101', otherSources: [sameBook] }, { bookId: 'b' },
      ] })
    })
    finishSecond(more)
    const final = await result
    expect(final.items).toHaveLength(32)
    expect(final).toMatchObject({ searched: 9 + CURATED_READING_SOURCES.length, failed: 1, forbidden: 1, failedPacks: 0 })
    expect(searchFanqieBooks).toHaveBeenCalledTimes(1)
    expect(loadReadingPack).toHaveBeenCalledTimes(9)
  })

  it('打开同一本书时在首选书源失败后自动使用备用书源', async () => {
    const site = source('alternate')
    const fallback = item('other', '重生之路', '作者甲', site)
    vi.mocked(fetchFanqieBookById).mockRejectedValue(new Error('HTTP 403'))
    vi.mocked(fetchReadingBook).mockResolvedValue({
      bookId: 'other', title: fallback.title, author: '作者甲', abstract: '', status: '',
      statusKind: 'unknown', chapterCount: 1, tags: [], fetchedAt: 0, fontChanged: false, catalogComplete: true,
      chapters: [{ itemId: 'chapter-1', title: '第一章', index: 1, locked: false, paid: false }],
      readingSource: fallback.readingSource,
    })
    await expect(fetchNovelSearchResult({ ...item('101', '重生之路', '作者甲'), otherSources: [fallback] },
      new AbortController().signal)).resolves.toMatchObject({ bookId: 'other' })
    expect(fetchReadingBook).toHaveBeenCalledWith(fallback, expect.any(AbortSignal), undefined, 1)
  })

  it('优先展示精确书名，来源可信度只用于同等匹配的结果', async () => {
    const indexed = { ...item('101', '目标书名', ''), indexedTitle: true as const }
    const prefix = item('102', '目标书名续篇', '作者甲')
    const authorMatch = item('103', '另一部作品', '目标书名')
    vi.mocked(searchFanqieBooks).mockResolvedValue([authorMatch, prefix])
    vi.mocked(searchFanqieCatalog).mockResolvedValue([indexed])
    const result = await searchNovelSources('目标书名', new AbortController().signal)
    expect(result.items.map(book => book.bookId)).toEqual(['101', '103', '102'])
    expect(result.items[2].partialTitle).toBe(true)
  })

  it('区分成功但没有命中、书源请求失败和书源包加载失败', async () => {
    vi.mocked(searchFanqieBooks).mockRejectedValue(new Error('内置搜索失败'))
    vi.mocked(loadReadingPack).mockImplementation(async pack => {
      if (pack.id === '772') throw new Error('书源包加载失败')
      const sources = pack.id === '250416' ? [source('empty')] : []
      return { total: sources.length, sources }
    })
    vi.mocked(searchReadingSource).mockResolvedValue([])
    await expect(searchNovelSources('重生', new AbortController().signal))
      .resolves.toMatchObject({ items: [], searched: 7, failed: 1, forbidden: 0, failedPacks: 1 })
  })

  it('前四个站点无结果时继续查找，并在下次查询先试有结果的站点', async () => {
    const sites = Array.from({ length: 6 }, (_, i) => source('rotate-' + i))
    vi.mocked(loadReadingPack).mockImplementation(async pack =>
      ({ total: 6, sources: pack.id === '772' ? sites : [] }))
    vi.mocked(searchReadingSource).mockImplementation(async (site, query) =>
      site === sites[5] ? [item('found', query, '作者', site)] : [])
    const signal = new AbortController().signal
    await expect(searchNovelSources('绍宋', signal)).resolves.toMatchObject({ items: [{ bookId: 'found' }] })
    vi.mocked(searchReadingSource).mockClear()
    await searchNovelSources('雪中悍刀行', signal)
    expect(vi.mocked(searchReadingSource).mock.calls[0][0]).toBe(sites[5])
  })

  it('连续换词时暂缓刚超时的站点，同时保持其他书源可查', async () => {
    const slow = source('timeout-site')
    const available = source('working-site')
    vi.mocked(loadReadingPack).mockImplementation(async pack =>
      pack.id === '250416' ? { total: 2, sources: [slow, available] } : { total: 0, sources: [] })
    vi.mocked(searchReadingSource).mockImplementation(async (site, query) => {
      if (site === slow) throw new Error('书源请求超时')
      return [item('101', query + '传', '作者', available)]
    })
    const signal = new AbortController().signal
    await expect(searchNovelSources('武侠', signal)).resolves.toMatchObject({ failed: 1 })
    await expect(searchNovelSources('玄幻', signal)).resolves.toMatchObject({ failed: 0, items: [{ title: '玄幻传' }] })
    expect(vi.mocked(searchReadingSource).mock.calls.filter(([site]) => site === slow)).toHaveLength(1)
  })

  it('不打开索引书名已经失效的记录', async () => {
    vi.mocked(fetchFanqieBookById).mockResolvedValue({
      bookId: '101', title: '未命名的新书', author: '', abstract: '', status: '',
      statusKind: 'unknown', chapterCount: 0, tags: [], chapters: [], fetchedAt: 0, fontChanged: false,
    })
    const result = { ...item('101', '重生之路', ''), indexedTitle: true } as const
    await expect(fetchNovelSearchResult(result, new AbortController().signal)).rejects.toThrow('书名已更新')
  })

  it('从题名线索补查，按初始输入相关性筛选并标记近似结果', async () => {
    const intended = { ...item('ireader:1', '十日终焉', '杀虫队队员'), external: { name: '掌阅', href: 'https://ireader.com.cn/' } }
    vi.mocked(searchIreaderCatalog).mockImplementation(async q => q === '十日终'
      ? [item('2', '十日终极训练手册', '无关作者'), intended]
      : [])
    const result = await searchNovelSources('有本小说叫《十日终烟》', new AbortController().signal)
    expect(result.items).toEqual([{ ...intended, approximate: true }])
    expect(vi.mocked(searchIreaderCatalog).mock.calls.length).toBeLessThanOrEqual(3)
  })

  it('不把掌阅版和可在应用内打开的同名作品混为一个来源', async () => {
    const external = { ...item('ireader:1', '目标书名', '作者'), external: { name: '掌阅', href: 'https://ireader.com.cn/' } }
    vi.mocked(searchIreaderCatalog).mockResolvedValue([external])
    vi.mocked(searchFanqieBooks).mockResolvedValue([item('101', '目标书名', '作者')])
    const result = await searchNovelSources('目标书名', new AbortController().signal)
    expect(result.items.map(i => i.bookId)).toEqual(['101', 'ireader:1'])
  })

  it('把纠错提示用作补查词，并且只展示书目确认过的候选', async () => {
    vi.mocked(suggestNovelTitleCorrection).mockResolvedValue('白夜行')
    const confirmed = { ...item('ireader:1', '白夜行（电影原著）', '东野圭吾'), external: { name: '掌阅', href: 'https://ireader.com.cn/' } }
    vi.mocked(searchIreaderCatalog).mockImplementation(async q => q === '白夜行' ? [confirmed] : [])
    await expect(searchNovelSources('白页行', new AbortController().signal))
      .resolves.toMatchObject({ items: [{ ...confirmed, approximate: true }] })
    vi.mocked(searchIreaderCatalog).mockResolvedValue([])
    await expect(searchNovelSources('白页行', new AbortController().signal)).resolves.toMatchObject({ items: [] })
  })

  it('主书源慢时提前补查，快速书源的候选抵达后立即发布', async () => {
    vi.useFakeTimers()
    try {
      let finishSlow!: () => void
      vi.mocked(searchFanqieBooks).mockImplementation(() => new Promise(resolve => {
        finishSlow = () => resolve([])
      }))
      vi.mocked(suggestNovelTitleCorrection).mockResolvedValue('白夜行')
      const corrected = { ...item('ireader:fast', '白夜行', '东野圭吾'),
        external: { name: '掌阅', href: 'https://ireader.com.cn/' } }
      vi.mocked(searchIreaderCatalog).mockImplementation(async q => q === '白夜行' ? [corrected] : [])
      const updates = vi.fn()
      const search = searchNovelSources('白页行', new AbortController().signal, updates)
      await vi.advanceTimersByTimeAsync(700)
      expect(updates.mock.calls.some(([snapshot]) => snapshot.items.some((row: FanqieSearchItem) => row.bookId === corrected.bookId))).toBe(true)
      finishSlow()
      await expect(search).resolves.toMatchObject({ items: [{ ...corrected, approximate: true }] })
    } finally {
      vi.useRealTimers()
    }
  })
})
