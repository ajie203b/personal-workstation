import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  buildFqwebUrl,
  dedupeQueryParams,
  FqwebError,
  parseBingRss,
  parseFqwebCatalog,
  parseFqwebContent,
  parseFqwebSearch,
} from './fanqieFqweb'

const { platform, tauriFetch, androidGet } = vi.hoisted(() => ({
  platform: { android: false, windows: false },
  tauriFetch: vi.fn(),
  androidGet: vi.fn(),
}))
vi.mock('./native', () => ({ isNative: () => platform.android, isTauri: () => platform.windows }))
vi.mock('@tauri-apps/plugin-http', () => ({ fetch: tauriFetch }))
vi.mock('@capacitor/core', () => ({ CapacitorHttp: { get: androidGet } }))

const bookInfo = {
  book_id: '7276384138653862966',
  book_name: '我不是戏神',
  author: '三九音域',
  abstract: '简介 &amp; 更多',
  creation_status: 0,
  word_number: 4003607,
  serial_count: 2,
  thumb_url: 'https://example.com/cover.jpg',
  last_chapter_title: '第2章 继续',
  last_chapter_update_time: 1_700_000_000,
  tags: '都市高武,穿越',
  category: '都市高武',
}

const catalog = {
  data: {
    code: '0',
    data: {
      book_info: bookInfo,
      item_data_list: [
        { item_id: '111', title: '第1章 开端', volume_name: '第一卷', chapter_word_number: 2000 },
        { item_id: '222', title: '第2章 继续', volume_name: '第一卷', chapter_word_number: 2100 },
      ],
    },
  },
}

describe('parseFqwebCatalog', () => {
  it('maps book info and chapters', () => {
    const book = parseFqwebCatalog(catalog)
    expect(book.bookId).toBe('7276384138653862966')
    expect(book.title).toBe('我不是戏神')
    expect(book.author).toBe('三九音域')
    expect(book.status).toBe('已完结')
    expect(book.statusKind).toBe('done')
    expect(book.wordCount).toBe(4003607)
    expect(book.chapterCount).toBe(2)
    expect(book.tags).toEqual(['都市高武', '穿越'])
    expect(book.updatedAt).toBe(1_700_000_000_000)
    expect(book.chapters).toHaveLength(2)
    expect(book.chapters[1]).toMatchObject({
      itemId: '222',
      title: '第2章 继续',
      volume: '第一卷',
      index: 2,
      wordCount: 2100,
      locked: false,
    })
  })

  it('falls back to catalog_data when item_data_list is empty', () => {
    const book = parseFqwebCatalog({
      data: {
        code: '0',
        data: { book_info: bookInfo, catalog_data: [{ item_id: '1', title: '一' }] },
      },
    })
    expect(book.chapters).toHaveLength(1)
  })

  it('throws on an error payload', () => {
    expect(() => parseFqwebCatalog({ data: { code: '500', data: {}, message: 'bad' } })).toThrow(FqwebError)
    expect(() => parseFqwebCatalog({ data: 'stack trace' })).toThrow(FqwebError)
  })
})

describe('parseFqwebContent', () => {
  it('cleans plain text and returns the book id', () => {
    const data = parseFqwebContent({
      data: {
        code: '0',
        data: {
          title: '第11章 审判',
          content: '\u3000\u3000第一段\n\n\n\u3000\u3000第二段',
          novel_data: { book_id: '7276384138653862966' },
        },
      },
    })
    expect(data.title).toBe('第11章 审判')
    expect(data.content).toBe('第一段\n\n第二段')
    expect(data.bookId).toBe('7276384138653862966')
    expect(data.unknownGlyphs).toBe(false)
  })

  it('handles HTML content from published books', () => {
    const data = parseFqwebContent({
      data: {
        code: '0',
        data: { title: '第1章', content: '<p>第一段</p><p>第二段&amp;符号</p>' },
      },
    })
    expect(data.content).toBe('第一段\n\n第二段&符号')
  })

  it('rejects empty content', () => {
    expect(() => parseFqwebContent({ data: { code: '0', data: { content: '   ' } } })).toThrow(FqwebError)
  })

  it.each(['上部 出延津记', '下部 回延津记'])('keeps the title of an empty division page (%s)', title => {
    expect(parseFqwebContent({ data: { code: 0, data: { title, content: '本章节内容为空，请翻页' } } }))
      .toMatchObject({ title, content: title, sectionHeading: true })
  })

  it('rejects the empty-content marker on an ordinary chapter', () => {
    expect(() => parseFqwebContent({
      data: { code: 0, data: { title: '第十章', content: '本章节内容为空，请翻页' } },
    })).toThrow(FqwebError)
  })
})

describe('parseFqwebSearch', () => {
  it('extracts books from search_tabs/book_data', () => {
    const items = parseFqwebSearch({
      data: {
        code: '0',
        data: {
          search_tabs: [
            {
              data: [
                {
                  book_data: [
                    {
                      book_id: '111',
                      book_name: '测试书',
                      author: '作者',
                      creation_status: 1,
                      serial_count: 88,
                      word_number: 123456,
                      thumb_url: 'https://example.com/c.jpg',
                    },
                  ],
                },
              ],
            },
          ],
        },
      },
    })
    expect(items).toHaveLength(1)
    expect(items[0]).toMatchObject({
      bookId: '111',
      title: '测试书',
      author: '作者',
      status: '连载中',
      chapterCount: 88,
      wordCount: 123456,
    })
  })

  it('returns empty for an error string', () => {
    expect(parseFqwebSearch({ data: 'NullPointerException' })).toEqual([])
  })
})

describe('parseBingRss', () => {
  it('extracts unique fanqienovel page ids and strips site suffixes', () => {
    const xml = `<rss><channel>
      <item><title>我不是戏神_番茄小说官网</title><link>https://fanqienovel.com/page/7276384138653862966</link><description>《我不是戏神》</description></item>
      <item><title>重复</title><link>https://fanqienovel.com/page/7276384138653862966</link></item>
      <item><title>无关结果</title><link>https://example.com/book</link></item>
    </channel></rss>`
    const hits = parseBingRss(xml)
    expect(hits).toEqual([{ bookId: '7276384138653862966', title: '我不是戏神' }])
  })

  it('finds the page id in the description', () => {
    const xml = `<rss><channel><item>
      <title>测试</title>
      <link>https://example.com/redirect</link>
      <description>原文 https://fanqienovel.com/page/1234567890123456789 阅读</description>
    </item></channel></rss>`
    expect(parseBingRss(xml)).toEqual([{ bookId: '1234567890123456789', title: '测试' }])
  })
})

describe('Fanqie requests', () => {
  beforeEach(() => {
    vi.resetModules()
    vi.resetAllMocks()
    platform.android = false
    platform.windows = false
  })
  afterEach(() => vi.unstubAllGlobals())

  it('uses native HTTP in Windows and ranks partial matches across both sources', async () => {
    platform.windows = true
    const webFetch = vi.fn(() => { throw new Error('Unexpected browser request') })
    vi.stubGlobal('fetch', webFetch)
    tauriFetch.mockImplementation(async (input: string) => {
      const url = new URL(input)
      if (url.hostname === 'cn.bing.com') {
        return new Response(`<rss><channel>
          <item><title>通神者：一斩苍穹</title><link>https://fanqienovel.com/page/123456</link></item>
          <item><title>重复</title><link>https://fanqienovel.com/page/234567</link></item>
          <item><title>再见通神者</title><link>https://fanqienovel.com/page/456789</link></item>
        </channel></rss>`)
      }
      expect(url.searchParams.get('query')).toBe('通神者')
      return Response.json({ data: { code: '0', data: { list: [
        { book_id: '345678', book_name: '同类书' },
        { book_id: '234567', book_name: '通神者', author: '作者' },
        { book_id: '456789', book_name: '另一个名字' },
      ] } } })
    })
    const { searchFanqieBooks } = await import('./fanqieFqweb')
    const hits = await searchFanqieBooks('《通神者》')
    expect(hits.map(({ bookId, title }) => [bookId, title])).toEqual([
      ['234567', '通神者'], ['123456', '通神者：一斩苍穹'], ['456789', '再见通神者'],
    ])
    expect(hits[0].author).toBe('作者')
    expect(tauriFetch).toHaveBeenCalledTimes(2)
    expect(webFetch).not.toHaveBeenCalled()
  })

  it('continues looking up other keywords after a valid empty result in the browser', async () => {
    const fetch = vi.fn(async (input: string) => {
      const url = new URL(input)
      if (url.hostname === '127.0.0.1') throw new Error('No local proxy')
      const list = url.searchParams.get('query') === '戏神' ? [bookInfo] : []
      return Response.json({ data: { code: '0', data: { list } } })
    })
    vi.stubGlobal('fetch', fetch)
    const { searchFanqieBooks } = await import('./fanqieFqweb')
    await expect(searchFanqieBooks('生僻词')).resolves.toEqual([])
    await expect(searchFanqieBooks('戏神')).resolves.toMatchObject([{ title: '我不是戏神' }])
  })

  it('finds new books from the secondary index for a short title missed by both existing sources', async () => {
    platform.windows = true
    let releaseBookSource!: (res: Response) => void
    const pendingBookSource = new Promise<Response>((resolve) => { releaseBookSource = resolve })
    tauriFetch.mockImplementation(async (input: string) => {
      const url = new URL(input)
      if (url.hostname === 'cn.bing.com') return new Response('<rss><channel /></rss>')
      if (url.hostname === 'www.so.com') {
        expect(url.searchParams.get('q')).toBe('site:fanqienovel.com 通神')
        return new Response(`<h3><a data-mdurl="https://fanqienovel.com/page/7187268490762390540"><em>通神</em>完整版在线免费阅读_番茄小说官网</a></h3>
          <h3><a data-mdurl="https://fanqienovel.com/page/7136985579417242658">通神界域完整版在线免费阅读_番茄小说官网</a></h3>
          <h3><a data-mdurl="https://other.test/page/123456">通神</a></h3>`)
      }
      return pendingBookSource
    })
    const { searchFanqieBooks } = await import('./fanqieFqweb')
    const onResults = vi.fn()
    const result = searchFanqieBooks('通神', onResults)
    const expected = [
      { bookId: '7187268490762390540', title: '通神' },
      { bookId: '7136985579417242658', title: '通神界域' },
    ]
    try {
      await vi.waitFor(() => expect(onResults).toHaveBeenCalledWith(expected))
    } finally {
      releaseBookSource(Response.json({ data: { code: '0', data: { list: [] } } }))
    }
    await expect(result).resolves.toEqual(expected)
  })

  it('finds partial titles in official topic cards for a short search', async () => {
    platform.windows = true
    tauriFetch.mockImplementation(async (input: string) => {
      const url = new URL(input)
      if (url.hostname === 'cn.bing.com') return new Response('<rss><channel /></rss>')
      if (url.hostname === 'www.so.com') {
        return new Response(`
          <a data-mdurl="https://fanqienovel.com/keyword/7340373716616054836"><em>明朝</em>那些事儿插图版-番茄小说</a>
          <a data-mdurl="https://fanqienovel.com/keyword/3781756">明朝历法危机-番茄小说</a>
          <a data-mdurl="https://fanqienovel.com/keyword/1566995047">明朝好看的小说-番茄小说</a>`)
      }
      if (url.hostname === 'fanqienovel.com') {
        const [bookId, title] = url.pathname.endsWith('/7340373716616054836')
          ? ['7353686014830857278', '明朝三百年那些事儿']
          : url.pathname.endsWith('/3781756') ? ['7022340867990555685', '明朝闲王'] : ['123456', '无关作品']
        return new Response(`<title>明朝相关小说-番茄小说</title><div class="book-detail card">
          <a class="book-title" href="/page/${bookId}"><h3>${title}</h3></a></div>`)
      }
      return Response.json({ data: { code: '0', data: { list: [] } } })
    })
    const { searchFanqieBooks } = await import('./fanqieFqweb')
    await expect(searchFanqieBooks('明朝')).resolves.toMatchObject([
      { title: '明朝三百年那些事儿' }, { title: '明朝闲王' },
    ])
  })

  it('finds the canonical book by its verified former title even if primary sources fail', async () => {
    platform.windows = true
    tauriFetch.mockImplementation(async (input: string) => {
      const url = new URL(input)
      if (url.hostname === 'cn.bing.com' && url.searchParams.get('q')?.includes('/page')) {
        return new Response(`<rss><channel><item><title>她上岸提分手我转身成领导秘书完整版在线免费阅读</title>
          <link>https://fanqienovel.com/page/7648553540318661656</link></item></channel></rss>`)
      }
      return new Response('', { status: 503 })
    })
    const { searchFanqieBooks } = await import('./fanqieFqweb')
    const onResults = vi.fn()
    const expected = {
      bookId: '7501902210347830334', title: '公考逆袭：从面试开始一路攀登', author: '元明小阳',
      aliases: ['她上岸提分手，我转身成领导秘书'],
    }
    const result = await searchFanqieBooks('她上岸提分手 我转身成领导秘书', onResults)
    expect(onResults.mock.calls[0]?.[0]).toMatchObject([expected])
    expect(result[0]).toMatchObject(expected)
  })

  it('looks up an author’s book cards when the book index has no author match', async () => {
    platform.windows = true
    tauriFetch.mockImplementation(async (input: string) => {
      const url = new URL(input)
      if (url.hostname === 'cn.bing.com') {
        const author = url.searchParams.get('q')?.includes('/author-page')
        return new Response(`<rss><channel>${author ? `<item>
          <title>三九音域_代表作我不是戏神_番茄小说官网</title>
          <link>https://fanqienovel.com/author-page/104957777655</link>
        </item>` : ''}</channel></rss>`)
      }
      if (url.hostname === 'www.so.com') return new Response('<html></html>')
      if (url.pathname === '/author-page/104957777655') {
        return new Response('<h2 class="title"><a href="/page/7276384138653862966">戏</a></h2><a href="/page/123456">其他链接</a>')
      }
      return Response.json({ data: { code: '0', data: { list: [] } } })
    })
    const { searchFanqieBooks } = await import('./fanqieFqweb')
    await expect(searchFanqieBooks('三九音域')).resolves.toEqual([
      { bookId: '7276384138653862966', title: '我不是戏神', author: '三九音域' },
    ])
  })

  it('recovers an exact book hit from the topic index and fills its card from the official book page', async () => {
    const bookId = '7276384138653862966'
    vi.stubGlobal('fetch', vi.fn(async (input: string) => {
      const incoming = new URL(input)
      const url = new URL(incoming.searchParams.get('url') ?? incoming.href)
      if (url.hostname === 'cn.bing.com') {
        const topics = url.searchParams.get('q')?.includes('/keyword')
        return new Response(`<rss><channel>${topics ? `<item><title>我不是戏神完整版在线免费阅读</title>
          <link>https://fanqienovel.com/page/${bookId}</link></item>` : ''}</channel></rss>`)
      }
      if (url.pathname === '/page/' + bookId) {
        return new Response(`<script>window.__INITIAL_STATE__=${JSON.stringify({ page: {
          bookId, bookName: '我不是戏神', authorName: '三九音域', chapterTotal: 1928, thumbUrl: 'https://example.test/cover.jpg',
        } })}</script>`)
      }
      return Response.json({ data: { code: '0', data: { list: [] } } })
    }))
    const { searchFanqieBooks } = await import('./fanqieFqweb')
    await expect(searchFanqieBooks('《 我不是戏神 》')).resolves.toMatchObject([
      { bookId, title: '我不是戏神', author: '三九音域', chapterCount: 1928, cover: 'https://example.test/cover.jpg' },
    ])
  })

  it('finds books by author and book keywords when only the topic index shows the author page', async () => {
    vi.stubGlobal('fetch', vi.fn(async (input: string) => {
      const incoming = new URL(input)
      const url = new URL(incoming.searchParams.get('url') ?? incoming.href)
      if (url.hostname === 'cn.bing.com') {
        const author = url.searchParams.get('q') === 'site:fanqienovel.com/keyword 三九音域'
        return new Response(`<rss><channel>${author ? `<item><title>番茄小说网签约作者三九音域-番茄小说旗下原创文学平台</title>
          <link>https://fanqienovel.com/author-page/104957777655</link></item>` : ''}</channel></rss>`)
      }
      if (url.pathname === '/author-page/104957777655') {
        return new Response('<h2><a href="/page/7276384138653862966">我不是戏神</a></h2><h2><a href="/page/123456">别的书</a></h2>')
      }
      return Response.json({ data: { code: '0', data: { list: [] } } })
    }))
    const { searchFanqieBooks } = await import('./fanqieFqweb')
    await expect(searchFanqieBooks('三九音域 戏神')).resolves.toEqual([
      { bookId: '7276384138653862966', title: '我不是戏神', author: '三九音域' },
    ])
  })

  it('does not present an author topic as a book alias', async () => {
    platform.windows = true
    tauriFetch.mockImplementation(async (input: string) => {
      const url = new URL(input)
      if (url.hostname === 'cn.bing.com') {
        const topic = url.searchParams.get('q')?.includes('/keyword')
        return new Response(`<rss><channel>${topic ? `<item><title>三九音域的全部作品-番茄小说</title>
          <link>https://fanqienovel.com/keyword/9974187</link></item>` : ''}</channel></rss>`)
      }
      if (url.pathname === '/keyword/9974187') {
        return new Response('<title>三九音域的全部作品-番茄小说</title><div class="book-detail"><a class="book-title" href="/page/7276384138653862966"><h3>我不是戏神</h3></a><div class="author">三九音域 / 著</div></div>')
      }
      return Response.json({ data: { code: '0', data: { list: [] } } })
    })
    const { searchFanqieBooks } = await import('./fanqieFqweb')
    const hits = await searchFanqieBooks('三九音域')
    expect(hits[0]).toMatchObject({ title: '我不是戏神', author: '三九音域' })
    expect(hits[0].aliases).toBeUndefined()
  })

  it.each([
    ['来自远古星星的危机', '远古星星', '生化战场之末日来袭',
      '来自远古星星的危机，原名生化战场之末日来袭，手稿写于多年前。'],
    ['种田：农门寡嫂有系统', '农门寡嫂', '带着商城穿越后，我靠种田成了首富',
      '又名:带着商城穿越后，我靠种田成了首富。简介正文。'],
  ])('用已打开的官方目录识别《%s》的片段和已声明别名', async (title, part, alias, abstract) => {
    platform.windows = true
    const bookId = '7123456789012345678'
    tauriFetch.mockImplementation(async (input: string) => {
      const url = new URL(input)
      if (url.pathname === '/catalog') return Response.json({ data: { code: '0', data: {
        book_info: { book_id: bookId, book_name: title, author: '原作者', abstract },
        item_data_list: [{ item_id: '7234567890123456789', title: '第一章' }],
      } } })
      if (url.hostname === 'cn.bing.com') return new Response('<rss><channel /></rss>')
      if (url.hostname === 'www.so.com') return new Response('<html></html>')
      return Response.json({ data: { code: '0', data: { list: [] } } })
    })
    const { fetchFanqieBookById, searchFanqieBooks } = await import('./fanqieFqweb')
    await fetchFanqieBookById(bookId)
    for (const query of [part, alias]) {
      const progress = vi.fn()
      const expected = [{ bookId, title, author: '原作者', aliases: [alias] }]
      await expect(searchFanqieBooks(query, progress)).resolves.toMatchObject(expected)
      expect(progress.mock.calls[0]?.[0]).toMatchObject(expected)
    }
  })

  it('resolves a different app title through the official topic and keeps the alias when results share a book ID', async () => {
    platform.windows = true
    const bookId = '7223376026305301556'
    const topicId = '7344197651094702089'
    tauriFetch.mockImplementation(async (input: string) => {
      const url = new URL(input)
      if (url.hostname === 'cn.bing.com') {
        const query = url.searchParams.get('q') ?? ''
        if (!query.includes('/keyword')) return new Response('<rss><channel /></rss>')
        expect(query).toBe('site:fanqienovel.com/keyword 开局一只猴 一个挂')
        return new Response(`<rss><channel><item><title>御兽:开局一只猴，一个挂-番茄小说</title>
          <link>https://fanqienovel.com/keyword/${topicId}</link></item></channel></rss>`)
      }
      if (url.hostname === 'www.so.com') return new Response('<html></html>')
      if (url.pathname === `/keyword/${topicId}`) {
        return new Response(`<title>御兽:开局一只猴，一个挂-番茄小说</title>
          <a href="/page/111111">另一本书</a>
          <div class="book-detail card"><h2>作品详情</h2><div class="book-info">
          <a href="https://fanqienovel.com/page/${bookId}" class="book-title"><h3>御兽：我有一个简化系统</h3></a>
          <div class="author">甜蜜蜜的橙子<!-- --> </div></div></div>`)
      }
      return Response.json({ data: { code: '0', data: { list: [
        { book_id: bookId, book_name: '御兽：我有一个简化系统', author: '甜蜜蜜的橙子' },
      ] } } })
    })
    const { searchFanqieBooks } = await import('./fanqieFqweb')
    await expect(searchFanqieBooks('御兽：开局一只猴，一个挂')).resolves.toMatchObject([
      { bookId, title: '御兽：我有一个简化系统', author: '甜蜜蜜的橙子', aliases: ['御兽:开局一只猴，一个挂'] },
    ])
  })

  it('does not mistake a topic’s unrelated recommendations for the book', async () => {
    platform.windows = true
    tauriFetch.mockResolvedValue(new Response('<title>热门书单-番茄小说</title><a href="/page/7223376026305301556">推荐作品</a>'))
    const { fetchFanqieBookByRef } = await import('./fanqieFqweb')
    await expect(fetchFanqieBookByRef({ kind: 'topic', id: '7344197651094702089' })).rejects.toMatchObject({ code: 'NOT_FOUND' })
    expect(tauriFetch).toHaveBeenCalledTimes(1)
  })

  it('falls back after invalid chapter data and reuses the working node on Android', async () => {
    platform.android = true
    androidGet.mockImplementation(async ({ url }: { url: string }) => ({
      status: 200,
      data: new URL(url).hostname === 'fq-book.nat.netsite.cc'
        ? { data: 'upstream exception' }
        : { data: { code: '0', data: { content: '正文内容' } } },
    }))
    const { fetchFanqieChapterContent } = await import('./fanqieFqweb')
    await expect(fetchFanqieChapterContent('111')).resolves.toMatchObject({ content: '正文内容' })
    await expect(fetchFanqieChapterContent('222')).resolves.toMatchObject({ content: '正文内容' })
    expect(androidGet.mock.calls.map(([request]) => new URL(request.url).hostname)).toEqual([
      'fq-book.nat.netsite.cc', 'fq-book.netsite.cc', 'fq-book.netsite.cc',
    ])
    expect(androidGet.mock.calls[0][0]).toMatchObject({ connectTimeout: 5000, readTimeout: 12000 })
  })

  it('stops chapter requests at a rate limit', async () => {
    platform.android = true
    androidGet.mockResolvedValue({ status: 429 })
    const { fetchFanqieChapterContent } = await import('./fanqieFqweb')
    await expect(fetchFanqieChapterContent('111')).rejects.toMatchObject({ code: 'RATE_LIMITED' })
    expect(androidGet).toHaveBeenCalledTimes(1)
  })

  it('stops chapter requests when the source wraps a rate limit in HTTP 200', async () => {
    platform.android = true
    androidGet.mockResolvedValue({ status: 200, data: { data: { code: '429', message: 'Too many requests' } } })
    const { fetchFanqieChapterContent } = await import('./fanqieFqweb')
    await expect(fetchFanqieChapterContent('111')).rejects.toMatchObject({ code: 'RATE_LIMITED' })
    expect(androidGet).toHaveBeenCalledTimes(1)
  })

  it('deduplicates nt= query parameter across base URLs and redirects', () => {
    expect(dedupeQueryParams('https://example.com/catalog?book_id=1&nt=2026-01-01&nt=2026-11-16')).toBe(
      'https://example.com/catalog?book_id=1&nt=2026-11-16',
    )
    const built = buildFqwebUrl('https://node.example.com/proxy?nt=2026-01-01&token=abc', '/catalog', { book_id: '7276384138653862966' })
    const parsed = new URL(built)
    expect(parsed.pathname).toBe('/proxy/catalog')
    expect(parsed.searchParams.get('token')).toBe('abc')
    expect(parsed.searchParams.get('book_id')).toBe('7276384138653862966')
    expect(parsed.searchParams.getAll('nt')).toHaveLength(1)
  })

  it('falls back to official book page parser when FQWeb nodes fail', async () => {
    platform.windows = true
    const bookState = {
      page: {
        bookId: '7276384138653862966',
        bookName: '官网回退书',
        authorName: '测试作者',
        abstract: '官网简介',
        creationStatus: 0,
        chapterListWithVolume: [[
          { itemId: '101', title: '第1章 回退', isChapterLock: false, volume_name: '第一卷' },
        ]],
      },
    }
    tauriFetch.mockImplementation(async (input: string) => {
      const url = new URL(input)
      if (url.hostname === 'fanqienovel.com' && url.pathname === '/page/7276384138653862966') {
        return new Response(`<html><script>window.__INITIAL_STATE__=${JSON.stringify(bookState)};</script></html>`)
      }
      throw new Error('FQWeb node down')
    })
    const { fetchFanqieBookById } = await import('./fanqieFqweb')
    const book = await fetchFanqieBookById('7276384138653862966')
    expect(book.title).toBe('官网回退书')
    expect(book.chapters).toHaveLength(1)
    expect(book.chapters[0].title).toBe('第1章 回退')
  })

  it('opens one shared catalog from the official page while the preferred node is stalled', async () => {
    platform.windows = true
    const bookId = '7276384138653862966'
    const state = { page: { bookId, bookName: '备用目录', chapterListWithVolume: [[{ itemId: '101', title: '第1章' }]] } }
    let primarySignal: AbortSignal | null | undefined
    tauriFetch.mockImplementation(async (input: string, options?: RequestInit) => {
      if (new URL(input).hostname === 'fanqienovel.com') {
        return new Response(`<script>window.__INITIAL_STATE__=${JSON.stringify(state)};</script>`)
      }
      primarySignal = options?.signal
      return new Promise((_, reject) => {
        options?.signal?.addEventListener('abort', () => reject(options.signal?.reason), { once: true })
      })
    })
    const { fetchFanqieBookById } = await import('./fanqieFqweb')
    const [first, second] = await Promise.all([fetchFanqieBookById(bookId), fetchFanqieBookById(bookId)])
    expect(first.title).toBe('备用目录')
    expect(second).toBe(first)
    expect(await fetchFanqieBookById(bookId)).toBe(first)
    expect(primarySignal?.aborted).toBe(true)
    expect(tauriFetch).toHaveBeenCalledTimes(2)
  }, 3500)

  it('falls back to official chapter parser when FQWeb chapter nodes fail and rejects truncated previews', async () => {
    platform.windows = true
    tauriFetch.mockImplementation(async (input: string) => {
      const url = new URL(input)
      if (url.hostname === 'fanqienovel.com' && url.pathname === '/api/reader/full' && url.searchParams.get('itemId') === '555') {
        return Response.json({
          data: {
            chapterData: {
              itemId: '555',
              title: '第5章',
              content: '<p>官网接口正文内容，足够长不会被判定为空。</p>',
              bookId: '7276384138653862966',
              isChapterLock: false,
            },
          },
        })
      }
      if (url.hostname === 'fanqienovel.com' && url.pathname === '/reader/666') {
        return new Response(
          `<html><script>window.__INITIAL_STATE__=${JSON.stringify({
            reader: {
              chapterData: {
                itemId: '666',
                title: '第6章',
                content: '<p>只有试读</p>',
                chapterWordNumber: 2000,
                isChapterLock: true,
              },
            },
          })};</script></html>`,
        )
      }
      throw new Error('FQWeb down')
    })
    const { fetchFanqieChapterContent } = await import('./fanqieFqweb')
    const okChapter = await fetchFanqieChapterContent('555')
    expect(okChapter.content).toContain('官网接口正文内容')

    await expect(fetchFanqieChapterContent('666')).rejects.toMatchObject({ code: 'EMPTY' })
  })

  it('ignores node settings left by an older installation', async () => {
    platform.windows = true
    vi.stubGlobal('localStorage', {
      getItem: (key: string) => key === 'kairos:fqweb-node-url' ? 'https://custom.fq.test/api' : null,
    })
    tauriFetch.mockImplementation(async (input: string) => new URL(input).pathname === '/search'
      ? Response.json({ data: { code: '0', data: { list: [bookInfo] } } })
      : new Response('<rss><channel /></rss>'))
    const { searchFanqieBooks } = await import('./fanqieFqweb')
    await expect(searchFanqieBooks('戏神')).resolves.toMatchObject([{ title: '我不是戏神' }])
    expect(tauriFetch.mock.calls.map(([url]) => new URL(url).hostname)).not.toContain('custom.fq.test')
  })
})
