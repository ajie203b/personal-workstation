// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest'
import { fetchReadingBook, fetchReadingChapter, probeReadingSource, searchReadingSource } from './readingRules'
import { loadReadingPack, parseReadingPack, readingSearchRequest, readingUrl, READING_SOURCE_PACKS } from './readingSources'

const longBody = (label: string) => `${label}：` + '这是一段完整且连贯的免费小说正文内容，描写了主角在异世界的冒险经历与细致心理活动。'.repeat(8)

const source = {
  bookSourceName: '小说站',
  bookSourceType: 0,
  bookSourceUrl: 'https://books.example.test',
  searchUrl: '/search.html,{"method":"post","body":"keyword={{key}}&page={{page}}"}',
  ruleSearch: { bookList: '.result', name: 'a.0@text', bookUrl: 'a.0@href', author: '.author@text' },
  ruleBookInfo: { name: 'h1@text', tocUrl: '.toc-link@href' },
  ruleToc: { chapterList: '@css:.chapters a', chapterName: 'text', chapterUrl: 'href', nextTocUrl: '.next@href' },
  ruleContent: { content: '#content@html##广告插播##', nextContentUrl: 'text.下一页.0@href' },
}

afterEach(() => vi.unstubAllGlobals())

it('按书源地址去重，优先保留新版规则，并自动拦截商业付费站', () => {
  const rows = [
    source,
    { ...source, bookSourceUrl: 'http://BOOKS.example.test/', bookSourceName: '新版', lastUpdateTime: '2' },
    { ...source, bookSourceUrl: 'https://books.example.test##另一个入口', searchUrl: '/other?q={{key}}', bookSourceName: '第二套' },
    { ...source, bookSourceUrl: 'https://book.zongheng.com/', bookSourceName: '纵横中文网' },
  ]
  expect(parseReadingPack(rows)).toMatchObject({
    duplicates: 1,
    blockedPaid: 1,
    sources: [{ name: '新版' }, { name: '第二套' }],
  })
})

it('支持 Legado v2 声明式规则：!排除、多类名 class、text.含索引、切片、[a:b]、+前缀、%%交错、##正则清洗、JSONPath $.. 与安全 headers/JSON POST', async () => {
  const v2Source = {
    bookSourceName: '综合免费站',
    bookSourceType: 0,
    bookSourceUrl: 'https://www.free-novel.test/',
    header: '{"Referer":"https://www.free-novel.test/"}',
    searchUrl: '/api/search,{"method":"POST","body":"{\\"q\\":\\"{{key}}\\",\\"p\\":{{page}}}","headers":{"X-Requested-With":"XMLHttpRequest"}}',
    ruleSearch: {
      bookList: '+class.grid table-wrap@tag.tr!0',
      name: 'td.0@a@text##\\s*\\[完结\\]##',
      bookUrl: 'td.0@a@href',
      author: 'td.1@text',
    },
    ruleBookInfo: { name: 'h1@text', tocUrl: 'text.完整目录.0@href' },
    ruleToc: {
      chapterList: 'class.list-main box@dd!0:1',
      chapterName: 'a@text',
      chapterUrl: 'a@href',
    },
    ruleContent: {
      content: 'class.content-box@p[0:1]@text##请记住本站域名##',
      nextContentUrl: 'class.pager@text.下一页.0@href',
    },
  }
  const [definition] = parseReadingPack([v2Source]).sources
  expect(definition).toBeTruthy()
  const req = readingSearchRequest(definition, '重生')
  expect(req.body).toBe('{"q":"重生","p":1}')
  expect(req.headers?.['content-type']).toBe('application/json')
  expect(req.headers?.['x-requested-with']).toBe('XMLHttpRequest')

  const pages: Record<string, string> = {
    '/api/search': `<table class="grid table-wrap">
      <tr><th>表头</th><th>作者</th></tr>
      <tr><td><a href="https://m.free-novel.test/book/1">重生之路 [完结]</a></td><td>测试作者</td></tr>
    </table>`,
    '/book/1': '<h1>重生之路</h1><a href="/toc/1">查看完整目录</a>',
    '/toc/1': `<dl class="list-main box">
      <dd><a href="/ch/999">最新：第999章</a></dd>
      <dd><a href="/ch/998">最新：第998章</a></dd>
      <dd><a href="/ch/1">第1章 开始</a></dd>
      <dd><a href="/ch/2">第2章 发展</a></dd>
    </dl>`,
    '/ch/1': `<div class="content-box"><p>${longBody('第一页')}请记住本站域名</p><p>第二段内容。</p><p>底部广告忽略</p></div>
      <div class="pager"><a href="/ch/1_2">下一页 →</a></div>`,
    '/ch/1_2': `<div class="content-box"><p>${longBody('第二页')}</p></div><div class="pager"><a href="/ch/2">下一章</a></div>`,
  }
  vi.stubGlobal('fetch', vi.fn(async (url: string) => new Response(pages[new URL(url).pathname] ?? '', { status: 200 })))

  const items = await searchReadingSource(definition, '重生')
  expect(items).toHaveLength(1)
  expect(items[0]).toMatchObject({ title: '重生之路', author: '测试作者' })
  // 允许同站子域 m.free-novel.test 跳转
  expect(items[0].readingSource?.bookUrl).toBe('https://m.free-novel.test/book/1')

  const book = await fetchReadingBook(items[0])
  expect(book.chapters.map(c => c.title)).toEqual(['第1章 开始', '第2章 发展'])

  const ch1 = await fetchReadingChapter(definition, book.chapters[0], new Set(book.chapters.map(c => c.itemId)))
  expect(ch1.content).toContain('第一页')
  expect(ch1.content).toContain('第二页')
  expect(ch1.content).not.toContain('请记住本站域名')
  expect(ch1.content).not.toContain('底部广告忽略')
})

it('支持杰奇 CMS 精确搜索 302 直接跳转到书籍详情页', async () => {
  const [definition] = parseReadingPack([source]).sources
  vi.stubGlobal('fetch', vi.fn(async () => {
    const res = new Response('<h1>精确书名</h1><a class="toc-link" href="/toc/9">目录</a>', { status: 200 })
    Object.defineProperty(res, 'url', { value: 'https://books.example.test/book/9' })
    return res
  }))
  const items = await searchReadingSource(definition, '精确书名')
  expect(items).toHaveLength(1)
  expect(items[0]).toMatchObject({ title: '精确书名' })
  expect(items[0].readingSource?.bookUrl).toBe('https://books.example.test/book/9')
})

it('三点免费全本探测：同时抽检首/中/尾章且验证完整分页，精准拦截尾章付费站', async () => {
  const [definition] = parseReadingPack({
    ...source,
    searchUrl: '/search?q={{key}}',
    ruleSearch: JSON.stringify({ bookList: '@json:$..books[*]', name: '$.title', bookUrl: '$.url', checkKeyWord: '之路' }),
    ruleBookInfo: { name: '$.title' },
    ruleToc: { chapterList: '$.chapters[*]', chapterName: '$.title', chapterUrl: '$.url', isVip: '$.paid' },
    ruleContent: { content: '$.content', nextContentUrl: '$.next' },
  }).sources

  let latePaywalled = false
  const fetchPage = vi.fn(async (url: string) => {
    const path = new URL(url).pathname
    if (path === '/search') return Response.json({ data: { books: [{ title: '重生之路', url: '/book' }] } })
    if (path === '/book') {
      return Response.json({
        title: '重生之路',
        chapters: Array.from({ length: 12 }, (_, i) => ({
          title: `第${i + 1}章 免费`, url: `/ch/${i + 1}`, paid: false,
        })),
      })
    }
    if (path === '/ch/2') return Response.json({ content: longBody('首段第1页'), next: '/ch/2_p2' })
    if (path === '/ch/2_p2') return Response.json({ content: longBody('首段第2页') })
    if (path === '/ch/7') return Response.json({ content: longBody('中段章节') })
    if (path === '/ch/10' || path === '/ch/11' || path === '/ch/12') {
      return Response.json({
        content: latePaywalled ? '本章为VIP章节，请订阅本章后阅读完整内容' : longBody('尾段免费完整章'),
      })
    }
    return Response.json({ content: longBody(path) })
  })
  vi.stubGlobal('fetch', fetchPage)

  const okProbe = await probeReadingSource(definition, new AbortController().signal, async () => {})
  expect(okProbe).toMatchObject({ state: 'available', tailVerified: true, sampledChapters: 3 })
  // 确认分页第 2 页也被拉取了
  expect(fetchPage.mock.calls.map(([u]) => new URL(u).pathname)).toContain('/ch/2_p2')

  latePaywalled = true
  const paidProbe = await probeReadingSource(definition, new AbortController().signal, async () => {})
  expect(paidProbe).toMatchObject({ state: 'failed', stage: 'chapter', kind: 'paid' })
})

it('按书源声明的 GBK 编码提交中文查询', () => {
  const [definition] = parseReadingPack([{ ...source, searchUrl: '/?kw={{key}},{"charset":"GBK"}' }]).sources
  expect(readingSearchRequest(definition, '小说&').url).toBe('https://books.example.test/?kw=%D0%A1%CB%B5%26')
})

it('loads preset subscription URLs and decodes an octet-stream source pack', async () => {
  expect(READING_SOURCE_PACKS.length).toBeGreaterThanOrEqual(4)
  const fetchPage = vi.fn(async () => new Response(JSON.stringify([source]), {
    headers: { 'content-type': 'application/octet-stream' },
  }))
  vi.stubGlobal('fetch', fetchPage)
  const pack = READING_SOURCE_PACKS.find(item => item.id === 'xiu2')!
  await expect(loadReadingPack(pack, new AbortController().signal)).resolves.toMatchObject({ total: 1, sources: [{ name: '小说站' }] })
  expect(fetchPage).toHaveBeenCalledWith('https://yuedu.xiu2.xyz/shuyuan', expect.anything())
})

it('converts legacy rules and skips scripts, media and private/unrelated-origin addresses', () => {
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

it('runs form search, paginated directory and paginated chapter downloads with regex cleanup', async () => {
  const pages: Record<string, string> = {
    '/search.html': '<div class="result"><a href="/book/1">测试书</a><span class="author">作者：某某</span></div>',
    '/book/1': '<h1>测试书</h1><a class="toc-link" href="/toc/1">目录</a>',
    '/toc/1': '<div class="chapters"><a href="/chapter/1">第一章</a><a href="https://other.test/2">外站</a></div><a class="next" href="/toc/2">下一页</a>',
    '/toc/2': '<div class="chapters"><a href="/chapter/1">重复</a><a href="/chapter/2">第二章</a></div>',
    '/chapter/1': '<div id="content"><p>第一页正文广告插播</p><script>alert(1)</script></div><a href="/chapter/1/page2">下一页</a>',
    '/chapter/1/page2': '<div id="content"><p>第二页正文</p></div><a href="/chapter/2">下一页</a>',
  }
  const fetchPage = vi.fn(async (url: string) => new Response(pages[new URL(url).pathname], { status: 200 }))
  vi.stubGlobal('fetch', fetchPage)
  const [definition] = parseReadingPack([source]).sources
  const [item] = await searchReadingSource(definition, '测试书')
  expect(item).toMatchObject({ title: '测试书', author: '某某' })
  const book = await fetchReadingBook(item)
  expect(book.chapters.map(row => row.title)).toEqual(['第一章', '第二章'])
  const catalog = new Set(book.chapters.map(row => row.itemId))
  await expect(fetchReadingChapter(definition, book.chapters[0], catalog))
    .resolves.toMatchObject({ content: '第一页正文\n\n第二页正文' })
})

it('兼容 Legado 单引号请求配置、静态 @js:url 解包与 .!-1 排除语法，同时拒绝畸形双配置串', () => {
  const [valid] = parseReadingPack([source]).sources
  const brokenDouble = valid.searchUrl + ",{'method':'post','body':'searchkey={{key}}'}"
  expect(() => readingSearchRequest({ ...valid, searchUrl: brokenDouble }, '测试')).toThrow()
  expect(parseReadingPack([{ ...valid, searchUrl: brokenDouble }]).sources).toEqual([])

  const [singleQuoted] = parseReadingPack([{
    ...source,
    header: "{'Referer':'https://books.example.test/'}",
    searchUrl: "@js:url=\"/modules/article/search.php,{'method':'post','charset':'gbk','body':'searchkey={{key}}'}\" ",
    ruleContent: { content: '#content@p.!-1@text' },
  }]).sources
  expect(singleQuoted).toBeTruthy()
  const req = readingSearchRequest(singleQuoted, '测试')
  expect(req.url).toBe('https://books.example.test/modules/article/search.php')
  expect(req.body).toContain('searchkey=%B2%E2%CA%D4')
  expect(req.headers?.referer).toBe('https://books.example.test/')
})

it('支持链式 tag.a@text.下一页@href 自身匹配，并安全剥离纯文本展示字段尾部排版 @js:', async () => {
  const [definition] = parseReadingPack([{
    ...source,
    bookSourceComment: '2026-12 更新说明：纯免费 HTML 站点',
    ruleToc: { chapterList: '#list a', chapterName: 'text@js:kbTocName(result)', chapterUrl: 'href' },
    ruleContent: { content: '#content@html@js:qsContent(result)', nextContentUrl: 'class.prenext@tag.a@text.下一页@href' },
  }]).sources
  expect(definition).toBeTruthy()
  expect(definition.comment).toContain('2026-12')
  expect(definition.chapter.content).toBe('#content@html')
  expect(definition.toc.chapterName).toBe('text')

  // URL 字段含 @js: 仍严格拒绝
  expect(parseReadingPack([{
    ...source,
    ruleSearch: { ...source.ruleSearch, bookUrl: 'a@href@js:evil()' },
  }]).sources).toEqual([])

  const pages: Record<string, string> = {
    '/ch/1': '<div id="content"><p>第一页内容</p></div><div class="prenext"><a href="/ch/0">上一页</a><a href="/ch/1_2">下一页</a></div>',
    '/ch/1_2': '<div id="content"><p>第二页内容</p></div><div class="prenext"><a href="/ch/1">上一页</a><a href="/ch/2">下一章</a></div>',
  }
  vi.stubGlobal('fetch', vi.fn(async (url: string) => new Response(pages[new URL(url).pathname] ?? '', { status: 200 })))
  const res = await fetchReadingChapter(
    definition,
    { itemId: 'https://books.example.test/ch/1', title: '第1章', index: 1, locked: false, paid: false },
    new Set(['https://books.example.test/ch/1', 'https://books.example.test/ch/2']),
  )
  expect(res.content).toBe('第一页内容\n\n第二页内容')
})
