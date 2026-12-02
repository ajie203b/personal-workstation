// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest'
import { fetchReadingBook, fetchReadingChapter, parse17kBookLink, probeReadingSource, search17kCatalog, searchReadingSource, searchZonghengCatalog } from './readingRules'
import { loadReadingPack, parseReadingPack, readingSearchRequest, readingUrl, READING_SOURCE_PACKS } from './readingSources'

const source = {
  bookSourceName: '小说站',
  bookSourceType: 0,
  bookSourceUrl: 'https://books.example.test',
  searchUrl: '/search.html,{"method":"post","body":"keyword={{key}}&page={{page}}"}',
  ruleSearch: { bookList: '.result', name: 'a.0@text', bookUrl: 'a.0@href', author: '.author@text' },
  ruleBookInfo: { name: 'h1@text', tocUrl: '.toc-link@href' },
  ruleToc: { chapterList: '@css:.chapters a', chapterName: 'text', chapterUrl: 'href', nextTocUrl: '.next@href' },
  ruleContent: { content: '#content@html', nextContentUrl: 'text.下一页@href' },
}

afterEach(() => vi.unstubAllGlobals())

it('按书源地址去重，优先保留新版规则，同一站点的独立规则仍可导入', () => {
  const rows = [source, { ...source, bookSourceUrl: 'http://BOOKS.example.test/', bookSourceName: '新版', lastUpdateTime: '2' },
    { ...source, bookSourceUrl: 'https://books.example.test##另一个入口', searchUrl: '/other?q={{key}}', bookSourceName: '第二套' }]
  expect(parseReadingPack(rows)).toMatchObject({ duplicates: 1, skipped: 0, sources: [{ name: '新版' }, { name: '第二套' }] })
})

it('运行声明式 JSONPath 搜索和目录规则，探测只读一页公开正文', async () => {
  const [definition] = parseReadingPack({ ...source,
    searchUrl: '/search?q={{key}}',
    ruleSearch: JSON.stringify({ bookList: '@json:$.data.books[*]', name: '$.title', bookUrl: '$.url', checkKeyWord: '之路' }),
    ruleBookInfo: { name: '$.title' },
    ruleToc: { chapterList: '$.chapters[*]', chapterName: '$.title', chapterUrl: '$.url', isVip: '$.paid' },
    ruleContent: { content: '$.content', nextContentUrl: '$.next' },
  }).sources
  const fetchPage = vi.fn(async (url: string) => {
    const path = new URL(url).pathname
    if (path === '/search') return Response.json({ data: { books: [{ title: '重生之路', url: '/book' }] } })
    if (path === '/book') return Response.json({ title: '重生之路', chapters: [
      { title: '付费', url: '/vip', paid: true }, { title: '公开', url: '/open', paid: false },
    ] })
    if (path === '/open') return Response.json({ content: '公开试读正文', next: '/next' })
    throw new Error('unexpected URL ' + path)
  })
  vi.stubGlobal('fetch', fetchPage)
  await expect(probeReadingSource(definition, new AbortController().signal, async () => {}))
    .resolves.toMatchObject({ state: 'available' })
  expect(fetchPage.mock.calls.map(([url]) => new URL(url).pathname)).toEqual(['/search', '/book', '/open'])
  expect(new URL(fetchPage.mock.calls[0][0]).searchParams.get('q')).toBe('之路')
  fetchPage.mockClear().mockResolvedValue(Response.json({ data: { books: [] } }))
  await expect(probeReadingSource(definition, new AbortController().signal, async () => {}))
    .resolves.toMatchObject({ state: 'inconclusive', stage: 'search' })
})

it('按书源声明的 GBK 编码提交中文查询', () => {
  const [definition] = parseReadingPack([{ ...source, searchUrl: '/?kw={{key}},{"charset":"GBK"}' }]).sources
  expect(readingSearchRequest(definition, '小说&').url).toBe('https://books.example.test/?kw=%D0%A1%CB%B5%26')
})

it('纵横搜索能打开原作目录并读取公开章节', async () => {
  const fetchPage = vi.fn(async (url: string) => {
    const path = new URL(url)
    if (path.hostname === 'search.zongheng.com') return Response.json({ code: 0, data: { datas: { list: [
      { bookId: 2, name: '雪中悍刀行前传', authorName: '其他作者' },
      { bookId: 189169, name: '<font color="RED">雪中悍刀行</font>', authorName: '烽火戏诸侯' },
    ] } } })
    if (path.href === 'https://book.zongheng.com/showchapter/189169.html') return new Response(
      '<ul class="chapter-list"><li><a href="/chapter/189169/1.html">小二上酒</a></li><li class="vip"><a href="/chapter/189169/2.html">订阅章</a></li></ul>')
    if (path.href === 'https://read.zongheng.com/chapter/189169/1.html') return new Response('<div id="Jcontent"><div class="content"><p>公开试读</p></div></div>')
    throw new Error('unexpected URL')
  })
  vi.stubGlobal('fetch', fetchPage)
  const signal = new AbortController().signal
  const [item] = await searchZonghengCatalog('雪中悍刀行', signal)
  expect(item).toMatchObject({ title: '雪中悍刀行', author: '烽火戏诸侯' })
  const book = await fetchReadingBook(item, signal)
  expect(book.chapters.map(c => c.title)).toEqual(['小二上酒'])
  await expect(fetchReadingChapter(item.readingSource!.source, book.chapters[0], new Set(), signal))
    .resolves.toMatchObject({ content: '公开试读' })
})

it('loads all preset URLs and decodes an octet-stream source pack', async () => {
  expect(READING_SOURCE_PACKS).toHaveLength(11)
  expect(READING_SOURCE_PACKS.map(pack => pack.url)).toContain('https://cdn.jsdelivr.net/gh/yeyulingfeng01/yuedu.github.io@1.1/202003.txt')
  const fetchPage = vi.fn(async () => new Response(JSON.stringify([source]), {
    headers: { 'content-type': 'application/octet-stream' },
  }))
  vi.stubGlobal('fetch', fetchPage)
  const pack = READING_SOURCE_PACKS.find(item => item.id === 'xiu2')!
  await expect(loadReadingPack(pack, new AbortController().signal)).resolves.toMatchObject({ total: 1, sources: [{ name: '小说站' }] })
  expect(fetchPage).toHaveBeenCalledWith('https://yuedu.xiu2.xyz/shuyuan', expect.anything())
})

it('converts legacy .txt rules and skips scripts, media and private/cross-origin addresses', () => {
  const legacy = {
    bookSourceName: '旧版书源',
    bookSourceUrl: source.bookSourceUrl,
    ruleSearchUrl: '/search?searchKey=searchKey&page=searchPage',
    ruleSearchList: 'class.result',
    ruleSearchName: 'tag.a.0@text',
    ruleSearchNoteUrl: 'tag.a.0@href',
    ruleChapterList: '.chapters a',
    ruleChapterName: 'text',
    ruleChapterUrl: 'href',
    ruleBookContent: '#content@html',
  }
  const summary = parseReadingPack([
    legacy, legacy, { ...source, bookSourceType: 2 }, { ...source, bookSourceUrl: 'https://127.0.0.1' },
    { ...source, ruleContent: { content: '@js:throw new Error("do not run")' } },
    { ...source, searchUrl: 'https://other.example.test/?q={{key}}' },
  ])
  expect(summary.total).toBe(6)
  expect(summary.sources).toHaveLength(1)
  expect(readingSearchRequest(summary.sources[0], '书&名').url)
    .toBe('https://books.example.test/search?searchKey=%E4%B9%A6%26%E5%90%8D&page=1')
  expect(() => readingUrl('https://router.local')).toThrow()
  expect(() => readingUrl('https://other.example.test', source.bookSourceUrl)).toThrow()
})

it('runs form search, a paginated directory and chapter downloads without following links to another origin or chapter', async () => {
  const pages: Record<string, string> = {
    '/search.html': '<div class="result"><a href="/book/1">测试书</a><span class="author">作者：某某</span></div>',
    '/book/1': '<h1>测试书</h1><a class="toc-link" href="/toc/1">目录</a>',
    '/toc/1': '<div class="chapters"><a href="/chapter/1">第一章</a><a href="https://other.test/2">外站</a></div><a class="next" href="/toc/2">下一页</a>',
    '/toc/2': '<div class="chapters"><a href="/chapter/1">重复</a><a href="/chapter/2">第二章</a></div>',
    '/chapter/1': '<div id="content"><p>第一页正文</p><script>alert(1)</script></div><a href="/chapter/1/page2">下一页</a>',
    '/chapter/1/page2': '<div id="content"><p>第二页正文</p></div><a href="/chapter/2">下一页</a>',
  }
  const fetchPage = vi.fn(async (url: string, _init: RequestInit) => new Response(pages[new URL(url).pathname], { status: 200 }))
  vi.stubGlobal('fetch', fetchPage)
  const [definition] = parseReadingPack([source]).sources
  const [item] = await searchReadingSource(definition, '测试书')
  expect(item).toMatchObject({ title: '测试书', author: '某某' })
  expect(fetchPage.mock.calls[0][1]).toMatchObject({ method: 'POST', body: 'keyword=%E6%B5%8B%E8%AF%95%E4%B9%A6&page=1' })
  const book = await fetchReadingBook(item)
  expect(book.chapters.map(row => row.title)).toEqual(['第一章', '第二章'])
  const catalog = new Set(book.chapters.map(row => row.itemId))
  const permittedAt: number[] = []
  const beforeRequest = async () => { permittedAt.push(fetchPage.mock.calls.length) }
  await expect(fetchReadingChapter(definition, book.chapters[0], catalog, undefined, beforeRequest))
    .resolves.toMatchObject({ content: '第一页正文\n\n第二页正文' })
  expect(permittedAt).toEqual([4, 5])
  expect(fetchPage.mock.calls.map(([url]) => new URL(url).pathname))
    .toEqual(['/search.html', '/book/1', '/toc/1', '/toc/2', '/chapter/1', '/chapter/1/page2'])
})

it('检测时标记未展开的分页目录，正常打开仍读取完整目录', async () => {
  const pages: Record<string, string> = {
    '/book/1': '<h1>测试书</h1><a class="toc-link" href="/toc/1">目录</a>',
    '/toc/1': '<div class="chapters"><a href="/chapter/1">第一章</a></div><a class="next" href="/toc/2">下一页</a>',
    '/toc/2': '<div class="chapters"><a href="/chapter/2">第二章</a></div>',
  }
  vi.stubGlobal('fetch', vi.fn(async (url: string) => new Response(pages[new URL(url).pathname])))
  const [definition] = parseReadingPack([source]).sources
  const item = { bookId: 'book', title: '测试书', readingSource: { source: definition, bookUrl: definition.base + 'book/1' } }

  await expect(fetchReadingBook(item, undefined, async () => {})).resolves.toMatchObject({
    chapterCount: 2, catalogComplete: false, chapters: [{ title: '第一章' }],
  })
  await expect(fetchReadingBook(item)).resolves.toMatchObject({
    chapterCount: 2, catalogComplete: true, chapters: [{ title: '第一章' }, { title: '第二章' }],
  })
})

it('拒绝单引号旧请求配置，不把配置文本拼进搜索 URL', () => {
  const [valid] = parseReadingPack([source]).sources
  const searchUrl = valid.searchUrl + ",{'method':'post','body':'searchkey={{key}}'}"
  expect(() => readingSearchRequest({ ...valid, searchUrl }, '测试')).toThrow()
  expect(parseReadingPack([{ ...valid, searchUrl }]).sources).toEqual([])
})

it('finds a single character anywhere in returned titles and filters unrelated results', async () => {
  const unrelated = Array.from({ length: 120 }, (_, index) =>
    `<div class="result"><a href="/book/${index + 3}">其他小说 ${index}</a></div>`).join('')
  const html = `${unrelated}
    <div class="result"><a href="/book/1">山海有灵</a></div>
    <div class="result"><a href="/book/2">海边故事</a></div>`
  vi.stubGlobal('fetch', vi.fn(async () => new Response(html)))
  const [definition] = parseReadingPack([source]).sources

  const results = await searchReadingSource(definition, '海')

  expect(results.map(({ title }) => title)).toEqual(['海边故事', '山海有灵'])
})

it('通过 17K 公开书库找到匹配题材，并用同站来源打开目录', async () => {
  const basePath = '/all/book/3_0_0_1_1_0_1_0_1.html'
  const topicPath = '/all/book/3_17_166_1_1_0_1_0_1.html'
  const bookRow = (id: string, title: string) => `<table><tr>
    <td class="td2"><a href="${topicPath}">现代重生</a></td>
    <td class="td3"><a href="//www.17k.com/book/${id}.html">${title}</a></td>
    <td class="td6"><a>测试作者</a></td>
  </tr></table>`
  const fetchPage = vi.fn(async (url: string) => {
    const path = new URL(url).pathname
    if (path === basePath) return new Response(bookRow('201', '重生自有路'))
    if (path === topicPath) return new Response(bookRow('202', '多一寸时光'))
    if (path === '/list/202.html') return new Response(`<h1>多一寸时光</h1><dl class="Volume"><dd>
      <a href="/chapter/202/1.html"><span class="ellipsis">公开章节</span></a>
      <a href="/chapter/202/2.html"><span class="ellipsis">付费章节</span><i class="vip"></i></a>
    </dd></dl>`)
    return new Response('', { status: 403 })
  })
  vi.stubGlobal('fetch', fetchPage)
  const signal = new AbortController().signal
  const results = await search17kCatalog('重生', signal)
  expect(results.map(book => book.title)).toEqual(['重生自有路', '多一寸时光'])
  expect(results[1]).toMatchObject({ topics: ['现代重生'], author: '测试作者' })
  const book = await fetchReadingBook(results[1], signal)
  expect(book.bookId).toBe(results[1].bookId)
  expect(book.chapters.map(chapter => chapter.title)).toEqual(['公开章节'])
})

it('把 17K 桌面详情、移动目录和分享文本归到同一书架条目，并读取作者', async () => {
  const canonicalUrl = 'https://www.17k.com/list/471287.html'
  const links = [
    'https://www.17k.com/book/471287.html?from=share',
    'https://h5.17k.com/list/471287.html#目录',
    '分享《斩龙》 https://www.17k.com/book/471287.html，欢迎阅读',
  ]
  const items = links.map(parse17kBookLink)
  expect(items.map(item => item?.readingSource.bookUrl)).toEqual(links.map(() => canonicalUrl))
  expect(new Set(items.map(item => item?.bookId)).size).toBe(1)
  expect(parse17kBookLink('https://www.17k.com.example.org/book/471287.html')).toBeNull()
  expect(parse17kBookLink('https://www.17k.com/all/book/22.html')).toBeNull()
  vi.stubGlobal('fetch', vi.fn(async () => new Response(`<h1>斩龙</h1><div class="Author">作者：<a>失落叶</a></div>
    <dl class="Volume"><dd><a href="/chapter/471287/1.html"><span class="ellipsis">第一章</span></a>
    <a href="/chapter/471287/2.html" class="vip"><span class="ellipsis">付费章</span></a></dd></dl>`)))
  const book = await fetchReadingBook(items[0]!)
  expect(book).toMatchObject({ title: '斩龙', author: '失落叶', bookId: items[0]?.bookId, chapterCount: 1 })
})
