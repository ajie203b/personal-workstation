import { afterEach, expect, it, vi } from 'vitest'
import { parseFanqieCatalog, searchFanqieCatalog } from './fanqieCatalogSearch'

function entry(path: string, title: string, host = 'fanqienovel.com') {
  const payload = JSON.stringify({ url: `https://${host}${path}`, title })
  return payload.replaceAll('/', '\\u002F')
}

afterEach(() => vi.unstubAllGlobals())

it('从官方书单的 JSON 字符串读取书名，排除其他站点和重复项', () => {
  const title = '重生：我的“新”起点'
  const book = entry('/page/123456789', title)
  expect(parseFanqieCatalog(`<script>window.books=[${book},${book},${entry('/page/999999999', '无关站点', 'other.test')},${entry('/rank/1', '重生榜单')}];</script>`))
    .toEqual([{ bookId: '123456789', title, indexedTitle: true }])
})

it('一页书单返回 403 时仍保留其他页面的「重生」命中', async () => {
  const fetchPage = vi.fn(async (raw: string) => {
    const id = raw.split('-').at(-1)!
    if (id === '11') return new Response('', { status: 403 })
    return new Response(`<script>window.books=[${entry('/page/' + 556000 + id, `重生故事 ${id}`)},${entry('/page/123456789', '其他作品')}];</script>`)
  })
  vi.stubGlobal('fetch', fetchPage)
  const result = await searchFanqieCatalog('重生', new AbortController().signal)
  expect(result.map(book => book.title)).toEqual(['重生故事 0', '重生故事 38', '重生故事 44'])
  expect(fetchPage.mock.calls.filter(([url]) => url.startsWith('https://fanqienovel.com/'))).toHaveLength(4)
})
