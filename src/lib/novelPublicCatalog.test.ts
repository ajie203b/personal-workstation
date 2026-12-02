// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest'
import { parseIreaderSearch, parseNovelTitleCorrection, PUBLIC_CLASSICS, searchWereadCatalog } from './novelPublicCatalog'
import { normalizeNovelSearchQuery, novelSearchScore, rankNovelSearchItems } from './novelSearch'

afterEach(() => vi.unstubAllGlobals())

it('从微信读书搜索作者作品，只显示可打开的原站书目链接', async () => {
  const bookInfo = { bookId: '41940621', title: '灵境行者', author: '卖报小郎君', readerLink: 'https://weread.qq.com/web/reader/27532860727ff68d2756e18' }
  vi.stubGlobal('fetch', vi.fn(async () => Response.json({ books: [
    { bookInfo }, { bookInfo: { ...bookInfo, readerLink: 'https://other.test/web/reader/123' } },
  ] })))
  await expect(searchWereadCatalog('卖报小郎君', new AbortController().signal)).resolves.toMatchObject([
    { title: '灵境行者', author: '卖报小郎君', external: { name: '微信读书', href: bookInfo.readerLink } },
  ])
})

it('能把自然语言里的书名提出来，同时保留带作者的普通查询', () => {
  expect(normalizeNovelSearchQuery('我想找一本小说叫《红搂梦》，印象里是古典名著')).toBe('红搂梦')
  expect(normalizeNovelSearchQuery('曹雪芹 红楼梦')).toBe('曹雪芹 红楼梦')
  expect(normalizeNovelSearchQuery('有没有一本叫十日终烟的书？')).toBe('十日终烟')
  expect(normalizeNovelSearchQuery('想找一本《西游记》的小说')).toBe('西游记')
})

it('允许错一个字、相邻颠倒和少数漏字，并将这些匹配排在精确书名后', () => {
  const target = { title: '我在精神病院学斩神' }
  expect(novelSearchScore('我在精神病院斩神')(target)).toBeGreaterThan(0)
  expect(novelSearchScore('红梦楼')({ title: '红楼梦' })).toBeGreaterThan(0)
  expect(novelSearchScore('白页行')({ title: '白夜行（电影原著）' })).toBeGreaterThan(0)
  expect(novelSearchScore('白页行')({ title: '从军行' })).toBe(0)
  expect(novelSearchScore('三体')({ title: '四体' })).toBe(0)
  expect(novelSearchScore('hong lou meng')({ title: '红楼梦' })).toBeGreaterThan(0)
  expect(novelSearchScore('白夜xing')({ title: '白夜行（电影原著）' })).toBeGreaterThan(0)
  expect(novelSearchScore('史铁生 我与坛')({ title: '我与地坛', author: '史铁生' })).toBeGreaterThan(0)
  const ordered = rankNovelSearchItems('红搂梦', [...PUBLIC_CLASSICS, { title: '红搂梦' }])
  expect(ordered.map(i => i.title)).toEqual(['红搂梦', '红楼梦'])
  expect(rankNovelSearchItems('石头记', [...PUBLIC_CLASSICS])[0]?.title).toBe('红楼梦')
})

it('只使用掌阅同域图书结果的书名、作者和正式链接', () => {
  const html = `<form id="search_form"></form>
    <div class="bookMess fr"><a href="index.php?ca=bookdetail.index&amp;bid=12516422"><h3>三国演义</h3></a>
    <p class="author">作者：罗贯中<var>其他信息</var></p></div>
    <div class="bookMess fr"><a href="https://elsewhere.test/index.php?ca=bookdetail.index&amp;bid=12345678"><h3>三国演义</h3></a></div>
    <div class="bookMess fr"><a href="javascript:void(0)"><h3>另一本</h3></a></div>`
  expect(parseIreaderSearch(html)).toEqual([{
    title: '三国演义', author: '罗贯中', bookId: 'ireader:12516422',
    external: { name: '掌阅', href: 'https://ireader.com.cn/index.php?ca=bookdetail.index&bid=12516422' },
  }])
})

it('只从书目相关站点提取足够相近的纠错提示', () => {
  const html = `<h3 class="res-title"><a data-mdurl="https://elsewhere.test/abc">白雪行</a></h3>
    <h3 class="res-title"><a href="https://baike.so.com/doc/1.html">长篇小说排行榜</a></h3>
    <h3 class="res-title"><a href="https://baike.so.com/doc/2.html">白夜行(日本东野圭吾著长篇小说)_360百科</a></h3>`
  expect(parseNovelTitleCorrection(html, '白页行')).toBe('白夜行')
})
