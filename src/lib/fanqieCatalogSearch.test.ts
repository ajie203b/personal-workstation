import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { parseFanqieCatalog } from './fanqieCatalogSearch'

function entry(path: string, title: string, host = 'fanqienovel.com') {
  const payload = JSON.stringify({ url: `https://${host}${path}`, title })
  return payload.replaceAll('/', '\\u002F')
}

afterEach(() => vi.unstubAllGlobals())
beforeEach(() => vi.resetModules())

it('从官方书单的 JSON 字符串读取书名，排除其他站点和重复项', () => {
  const title = '重生：我的“新”起点'
  const book = entry('/page/123456789', title)
  expect(parseFanqieCatalog(`<script>window.books=[${book},${book},${entry('/page/999999999', '无关站点', 'other.test')},${entry('/rank/1', '重生榜单')}];</script>`))
    .toEqual([{ bookId: '123456789', title, indexedTitle: true }])
})

it('一页书单返回 403 时仍保留其他页面的「重生」命中', async () => {
  const fetchPage = vi.fn(async (raw: string) => {
    if (raw.includes('/category_list/')) return Response.json({ code: 0, data: [] })
    const id = raw.split('-').at(-1)!
    if (id === '11') return new Response('', { status: 403 })
    return new Response(`<script>window.books=[${entry('/page/' + 556000 + id, `重生故事 ${id}`)},${entry('/page/123456789', '其他作品')}];</script>`)
  })
  vi.stubGlobal('fetch', fetchPage)
  const { searchFanqieCatalog } = await import('./fanqieCatalogSearch')
  const result = await searchFanqieCatalog('重生', new AbortController().signal)
  expect(result.map(book => book.title)).toEqual(['重生故事 0', '重生故事 38', '重生故事 44'])
  expect(fetchPage.mock.calls.filter(([url]) => url.startsWith('https://fanqienovel.com/sitemap-page-'))).toHaveLength(4)
})

it('搜索「明朝」时使用官网分类，标题没有「明朝」的分类作品也能出现', async () => {
  const fetchPage = vi.fn(async (raw: string) => {
    const url = new URL(raw)
    if (url.pathname === '/api/author/book/category_list/v0/') {
      return Response.json({ code: 0, data: [{ category_id: 126, name: '明朝' }] })
    }
    if (url.pathname === '/api/library/book_list') {
      expect(url.searchParams.get('category_id')).toBe('126')
      expect(url.searchParams.get('word_count')).toBe('-1')
      return Response.json({ code: 0, data: { book_list: [
        { book_id: '7694087107047869465', book_name: '九江，李景隆九江！', author: '作者甲' },
        { book_id: '7477576232578599998', book_name: '哈哈哈，', author: '作者乙' },
        { book_id: '7481129591495478296', book_name: '明朝那些事历史小说版', author: '一招中兴' },
        { book_id: '9999999999999999999', book_name: '：失效作品' },
      ] } })
    }
    const bookId = url.pathname.split('/').at(-1)
    const title = bookId === '7694087107047869465' ? '我叫九江，李景隆那个九江！'
      : bookId === '7477576232578599998' ? '哈哈哈，大明' : undefined
    if (title) {
      return new Response(`<script>window.__INITIAL_STATE__ = ${JSON.stringify({ page: { bookId, bookName: title } })};</script>`)
    }
    return new Response('', { status: 403 })
  })
  vi.stubGlobal('fetch', fetchPage)
  const { searchFanqieCatalog: search } = await import('./fanqieCatalogSearch')
  const result = await search('明朝', new AbortController().signal)
  expect(result.map(({ bookId, title, topics }) => ({ bookId, title, topics }))).toEqual([
    { bookId: '7481129591495478296', title: '明朝那些事历史小说版', topics: ['明朝'] },
    { bookId: '7694087107047869465', title: '我叫九江，李景隆那个九江！', topics: ['明朝'] },
    { bookId: '7477576232578599998', title: '哈哈哈，大明', topics: ['明朝'] },
  ])
  await expect(search('明朝那些事', new AbortController().signal)).rejects.toThrow('HTTP 403')
  expect(fetchPage.mock.calls.filter(([url]) => url.includes('/library/book_list'))).toHaveLength(1)
})
