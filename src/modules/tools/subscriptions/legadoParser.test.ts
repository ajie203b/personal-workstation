import { describe, expect, it } from 'vitest'
import {
  exportLegadoJson,
  parseLegadoImportLink,
  parseLegadoRequestSpec,
  parseSafeHeaders,
  parseSortUrls,
  parseSubscriptionInput,
  restoreImportedRules,
} from './legadoParser'
import type { RssSource } from './types'

describe('legadoParser', () => {
  it('导入书源时保留发现、目录和章节规则，也识别嵌套的订阅规则', () => {
    const [book, feed] = parseSubscriptionInput(JSON.stringify([{
      bookSourceUrl: 'https://books.example.org', exploreUrl: '推荐::/new',
      ruleExplore: { bookList: '.book', name: 'a@text', bookUrl: 'a@href' },
      ruleToc: { chapterList: '.chapter', chapterName: 'text', chapterUrl: 'href' },
      ruleContent: { content: '#chapter@html' },
    }, {
      sourceUrl: 'https://posts.example.org', singleUrl: true,
      rules: { articles: '.post', title: 'a@text', link: 'a@href' },
    }])).candidates
    expect(book.source).toMatchObject({ kind: 'rule', sortUrl: '推荐::/new', rules: {
      articles: '.book', link: 'a@href', content: '#chapter@html', toc: { articles: '.chapter', link: 'href' },
    } })
    expect(feed.source).toMatchObject({ kind: 'rule', rules: { articles: '.post' } })
    const stored = { ...book.source, kind: 'webview' as const, rules: undefined, sortUrl: undefined,
      id: 'old-book', createdAt: 1, updatedAt: 2, enabled: false, name: '自定义名称' }
    const upgraded = restoreImportedRules(stored)
    expect(upgraded).toMatchObject({ id: 'old-book', kind: 'rule', name: '自定义名称', enabled: false, rules: book.source.rules })
    const exported = parseSubscriptionInput(exportLegadoJson([upgraded]))
    expect(exported.candidates[0].source.rules).toEqual(book.source.rules)
  })
  it('解析 Legado 订阅源 JSON 数组并标注脚本风险与兼容级别', () => {
    const json = JSON.stringify([
      {
        sourceName: '优设',
        sourceUrl: 'https://www.uisdc.com/',
        sourceGroup: '设计',
        sourceIcon: 'https://www.uisdc.com/favicon.ico',
        singleUrl: true,
        header: JSON.stringify({ 'User-Agent': 'CustomUA/1.0', Cookie: 'secret=1' }),
        injectJs: 'document.cookie; console.log(1)',
      },
      {
        sourceName: '魔法规则源',
        sourceUrl: 'https://example.org/news',
        singleUrl: false,
        ruleArticles: '@js:java.ajax("https://example.org")',
        ruleTitle: 'h2@text',
      },
    ])

    const res = parseSubscriptionInput(json)
    expect(res.error).toBeUndefined()
    expect(res.candidates).toHaveLength(2)

    const [uisdc, rhino] = res.candidates
    expect(uisdc.source.kind).toBe('webview')
    expect(uisdc.source.allowInjectJs).toBe(false)
    expect(uisdc.hasScript).toBe(true)
    expect(uisdc.scriptWarnings.some((w) => w.includes('Cookie'))).toBe(true)
    expect(uisdc.source.customUa).toBe('CustomUA/1.0')
    expect(parseSafeHeaders(uisdc.source.headerJson)).toEqual({ 'User-Agent': 'CustomUA/1.0' })

    expect(rhino.source.kind).toBe('rule')
    expect(rhino.source.compatStatus).toBe('unsupported-script')
    expect(rhino.source.compatNotes?.length).toBeGreaterThan(0)
  })

  it('识别嵌套源包及带有列表规则的 singleUrl 源，从分类取得可用地址', () => {
    const res = parseSubscriptionInput(JSON.stringify({ data: { rssSources: [{
      sourceName: '图集', sourceUrl: '图集标识', singleUrl: true,
      sortUrl: '精选::https://images.example.org/list', ruleArticles: '.card',
    }] } }))
    expect(res.candidates[0]?.source).toMatchObject({
      name: '图集', kind: 'rule', url: 'https://images.example.org/list',
    })
    expect(parseSubscriptionInput(JSON.stringify({ sourceName: 'Feed', sourceUrl: 'https://example.org/news', singleUrl: false })).candidates[0].source.kind).toBe('rss')
  })

  it('支持分类对象数组并保留相对路径和分页', () => {
    const raw = JSON.stringify([{ title: '推荐', url: '/hot/{{page}}' }])
    expect(parseSortUrls(raw, 'https://site.example.org/')).toEqual([
      { name: '推荐', rawUrl: '/hot/{{page}}', url: 'https://site.example.org/hot/1' },
    ])
  })

  it('支持纯网址快速创建轻应用或 RSS 源，并拒绝非 http 协议', () => {
    const web = parseSubscriptionInput('https://jandan.net/')
    expect(web.candidates).toHaveLength(1)
    expect(web.candidates[0].source.kind).toBe('webview')

    const rss = parseSubscriptionInput('https://example.org/feed.xml')
    expect(rss.candidates[0].source.kind).toBe('rss')

    const bad = parseSubscriptionInput('javascript:alert(1)')
    expect(bad.candidates).toHaveLength(0)
    expect(bad.error).toBeTruthy()
  })

  it('正确解析 legado:// 与 yuedu:// 一键导入链接', () => {
    expect(parseLegadoImportLink('legado://import/rssSource?src=https%3A%2F%2Fexample.org%2Frss.json'))
      .toBe('https://example.org/rss.json')
    expect(parseLegadoImportLink('yuedu://import/rssSource?src=http://example.org/a.json'))
      .toBe('http://example.org/a.json')
    expect(parseLegadoImportLink('legado://import/rssSource?src=file:///etc/passwd')).toBeNull()
  })

  it('解析 sortUrl 分类并支持导出 Legado JSON', () => {
    const cats = parseSortUrls('首页::/\n热榜::/hot&&资讯::https://news.example.org/', 'https://example.org')
    expect(cats.map(({ name, url }) => ({ name, url }))).toEqual([
      { name: '首页', url: 'https://example.org/' },
      { name: '热榜', url: 'https://example.org/hot' },
      { name: '资讯', url: 'https://news.example.org/' },
    ])

    const source: RssSource = {
      id: 'rss_1',
      name: '测试源',
      url: 'https://example.org/',
      enabled: true,
      kind: 'webview',
      singleUrl: true,
      enableJs: true,
      allowInjectJs: false,
      compatStatus: 'full',
      createdAt: 1,
      updatedAt: 2,
    }
    const exported = JSON.parse(exportLegadoJson([source])) as Array<{ sourceName: string; sourceUrl: string }>
    expect(exported[0].sourceName).toBe('测试源')
    expect(exported[0].sourceUrl).toBe('https://example.org/')
  })

  it('兼容 Legado 书源 JSON、API 包装结构、URL 逗号配置后缀以及分页模板展开', () => {
    const wrapped = JSON.stringify({
      data: [
        {
          bookSourceName: '一程书源示例',
          bookSourceUrl: 'https://book.example.org/,{"headers":{"User-Agent":"Test"}}',
          bookSourceGroup: '小说',
        },
      ],
    })
    const res = parseSubscriptionInput(wrapped)
    expect(res.error).toBeUndefined()
    expect(res.candidates).toHaveLength(1)
    expect(res.candidates[0].source.name).toBe('一程书源示例')
    expect(res.candidates[0].source.url).toBe('https://book.example.org/')
    expect(res.candidates[0].source.kind).toBe('webview')

    const paged = parseSortUrls('最新::/list/{{page}}.html\n推荐::/hot<,/p/{{page}}>,{"method":"POST","body":"p={{page}}"}', 'https://v.example.org')
    expect(paged.map(({ name, url }) => ({ name, url }))).toEqual([
      { name: '最新', url: 'https://v.example.org/list/1.html' },
      { name: '推荐', url: 'https://v.example.org/hot' },
    ])
    const page2Spec = parseLegadoRequestSpec(paged[1].rawUrl, 'https://v.example.org', 2)
    expect(page2Spec).toEqual({
      url: 'https://v.example.org/hot/p/2',
      method: 'POST',
      body: 'p=2',
      headers: undefined,
    })
  })
})
