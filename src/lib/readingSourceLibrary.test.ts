// @vitest-environment jsdom
import 'fake-indexeddb/auto'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { db } from '@/db/db'
import { currentReadingCheck, loadReadingSourceLibrary, saveReadingSources } from '@/db/readingSources'
import { checkReadingSources, importReadingDirectory, parseReadingDirectory } from './readingSourceLibrary'
import { parseReadingPack } from './readingSources'

const rule = {
  bookSourceName: '测试小说站', bookSourceUrl: 'https://books.example.test',
  searchUrl: '/search?q={{key}}', ruleSearch: { bookList: '$.books[*]', name: '$.name', bookUrl: '$.url' },
  ruleToc: { chapterList: '$.chapters[*]', chapterName: '$.name', chapterUrl: '$.url' },
  ruleContent: { content: '$.content' },
}

beforeEach(async () => {
  await db.readingSources.clear()
  await db.readingSourceChecks.clear()
  await db.readingDirectory.clear()
})
afterEach(() => vi.unstubAllGlobals())

it('只从源仓库链接取数字书源 ID 和分页', () => {
  expect(parseReadingDirectory(`<a href="/yuedu/shuyuan/content/id/18.html">小说站</a>
    <a href="/yuedu/shuyuan/content/id/18.html">重复链接</a>
    <a href="https://unrelated.test/yuedu/shuyuan/content/id/21.html">外站</a>
    <a href="?page=2">2</a><a href="?page=60">60</a>`, 1))
    .toEqual({ ids: ['18'], lastPage: 60 })
})

it('遇到临时错误可从当前条目继续，跨页合并新版和重复书源', async () => {
  let failed = true
  const fetchPage = vi.fn(async (url: string) => {
    const path = new URL(url)
    if (path.pathname.endsWith('index.html')) return path.search ? new Response(`<a href="/yuedu/shuyuan/content/id/19.html">更新</a>
        <a href="/yuedu/shuyuan/content/id/20.html">旧格式</a>`)
      : new Response('<a href="/yuedu/shuyuan/content/id/18.html">旧版</a><a href="?page=2">2</a>')
    if (path.pathname.endsWith('/18.json')) return Response.json(rule)
    if (path.pathname.endsWith('/19.json')) return failed ? new Response('', { status: 429 })
      : Response.json({ ...rule, bookSourceName: '更新的书源', lastUpdateTime: 2 })
    return new Response('{"broken":', { headers: { 'content-type': 'application/json' } })
  })
  vi.stubGlobal('fetch', fetchPage)
  const signal = new AbortController().signal
  const progress = vi.fn()
  await expect(importReadingDirectory(signal, progress)).resolves.toMatchObject({
    reviewed: 3, skipped: 1, saved: 1, failed: 1, pending: [],
    failureSamples: [{ id: '19', kind: 'rateLimit' }],
  })
  expect(await db.readingSources.count()).toBe(1)
  failed = false
  fetchPage.mockClear()
  await expect(importReadingDirectory(signal, progress)).resolves.toMatchObject({ reviewed: 3, skipped: 1, saved: 1, duplicates: 1, failed: 0, pending: [] })
  expect(fetchPage.mock.calls.map(([url]) => new URL(url).pathname)).toContain('/yuedu/shuyuan/json/id/19.json')
  expect(await db.readingSources.toArray()).toMatchObject([{ source: { name: '更新的书源' } }])
})

it('兼容同规则的别名，保留启用设置，缓存探测并在规则更新后失效', async () => {
  const [source] = parseReadingPack(rule).sources
  const [alias] = parseReadingPack({ ...rule, bookSourceUrl: rule.bookSourceUrl + '##别名' }).sources
  const [newer] = parseReadingPack({ ...rule, searchUrl: '/new?q={{key}}', lastUpdateTime: 2 }).sources
  const [disabled] = parseReadingPack({ ...rule, bookSourceUrl: 'https://disabled.example.test', enabled: false }).sources
  await saveReadingSources([source, disabled])
  await expect(saveReadingSources([alias])).resolves.toEqual({ saved: 0, duplicates: 1 })
  const fetchPage = vi.fn(async () => new Response('', { status: 403 }))
  vi.stubGlobal('fetch', fetchPage)
  const signal = new AbortController().signal
  const progress = vi.fn()
  await checkReadingSources(signal, false, progress)
  expect(progress).toHaveBeenLastCalledWith(1, 1, 0)
  await checkReadingSources(signal, false, progress)
  expect(fetchPage).toHaveBeenCalledTimes(1)
  const { checks } = await loadReadingSourceLibrary()
  expect(currentReadingCheck(source, checks)).toMatchObject({ state: 'failed', stage: 'search' })
  expect(currentReadingCheck(source, checks, Date.now() + 61 * 60_000)).toBeUndefined()
  expect(currentReadingCheck(newer, checks)).toBeUndefined()
  await db.readingSources.update(source.id!, { enabled: false })
  await saveReadingSources([newer])
  expect(await db.readingSources.get(source.id!)).toMatchObject({ enabled: false, source: { searchUrl: '/new?q={{key}}' } })
})
