import { beforeEach, describe, expect, it, vi } from 'vitest'
import { fetchNovelSearchResult, searchNovelSources } from './novelSearchService'
import { searchFanqieCatalog } from './fanqieCatalogSearch'
import { fetchFanqieBookById, searchFanqieBooks, type FanqieSearchItem } from './fanqieFqweb'
import { fetchReadingBook, search17kCatalog, searchReadingSource } from './readingRules'
import { loadReadingPack, type ReadingSource } from './readingSources'

vi.mock('./fanqieFqweb', () => ({ searchFanqieBooks: vi.fn(), fetchFanqieBookById: vi.fn() }))
vi.mock('./fanqieCatalogSearch', () => ({ searchFanqieCatalog: vi.fn() }))
vi.mock('./readingRules', () => ({ searchReadingSource: vi.fn(), fetchReadingBook: vi.fn(), search17kCatalog: vi.fn() }))
vi.mock('./readingSources', async (importOriginal) => ({
  ...await importOriginal<typeof import('./readingSources')>(), loadReadingPack: vi.fn(),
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
    vi.mocked(searchFanqieBooks).mockResolvedValue([])
    vi.mocked(searchFanqieCatalog).mockResolvedValue([])
    vi.mocked(search17kCatalog).mockResolvedValue([])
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
      expect(searchReadingSource).toHaveBeenCalledTimes(3)
      expect(updates.mock.calls.at(-1)?.[0]).toMatchObject({ items: [
        { bookId: '101', otherSources: [sameBook] }, { bookId: 'b' },
      ] })
    })
    finishSecond(more)
    const final = await result
    expect(final.items).toHaveLength(32)
    expect(final).toMatchObject({ searched: 6, failed: 1, forbidden: 1, failedPacks: 0 })
    expect(searchFanqieBooks).toHaveBeenCalledTimes(1)
    expect(loadReadingPack).toHaveBeenCalledTimes(8)
  })

  it('打开同一本书时在首选书源失败后自动使用备用书源', async () => {
    const site = source('alternate')
    const fallback = item('other', '重生之路', '作者甲', site)
    vi.mocked(fetchFanqieBookById).mockRejectedValue(new Error('HTTP 403'))
    vi.mocked(fetchReadingBook).mockResolvedValue({
      bookId: 'other', title: fallback.title, author: '作者甲', abstract: '', status: '',
      statusKind: 'unknown', chapterCount: 0, tags: [], chapters: [], fetchedAt: 0, fontChanged: false,
      readingSource: fallback.readingSource,
    })
    await expect(fetchNovelSearchResult({ ...item('101', '重生之路', '作者甲'), otherSources: [fallback] },
      new AbortController().signal)).resolves.toMatchObject({ bookId: 'other' })
    expect(fetchReadingBook).toHaveBeenCalledWith(fallback, expect.any(AbortSignal))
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
      .resolves.toMatchObject({ items: [], searched: 4, failed: 1, forbidden: 0, failedPacks: 1 })
  })

  it('不打开索引书名已经失效的记录', async () => {
    vi.mocked(fetchFanqieBookById).mockResolvedValue({
      bookId: '101', title: '未命名的新书', author: '', abstract: '', status: '',
      statusKind: 'unknown', chapterCount: 0, tags: [], chapters: [], fetchedAt: 0, fontChanged: false,
    })
    const result = { ...item('101', '重生之路', ''), indexedTitle: true } as const
    await expect(fetchNovelSearchResult(result, new AbortController().signal)).rejects.toThrow('书名已更新')
  })
})
