// @vitest-environment jsdom
import { describe, expect, it } from 'vitest'
import { prepareHtmlReader } from './htmlArticle'

describe('HTML reading view', () => {
  it('prepares a sanitized outline and keeps the article offline', () => {
    const { article: flow, preferOriginal } = prepareHtmlReader('<header>导航</header><article><h2>第一节</h2><p>这是正文。</p>'
      + '<h3 id="details">细节</h3><p>这里是正文细节。</p>'
      + '<img src="https://example.test/pixel" onerror="test()"><script>test()</script></article>')
    expect(flow?.toc?.map(({ title, level, anchor }) => [title, level, anchor])).toEqual([
      ['第一节', 1, 'el:html-heading-0'], ['细节', 2, 'el:details'],
    ])
    expect(flow?.text).toContain('这是正文')
    expect(preferOriginal).toBe(false)
    expect(flow?.segments[0].html).not.toMatch(/导航|https:|onerror|<script/)
  })

  it('gives a heading its own outline target when a preceding element shares its id', () => {
    const { article } = prepareHtmlReader('<article><p id="details">引言。</p><h2 id="details">细节</h2><p>正文。</p></article>')
    const section = document.createElement('div')
    section.innerHTML = article!.segments[0].html
    const anchor = article!.toc![0].anchor.slice(3)
    expect(section.querySelector('#' + anchor)?.tagName).toBe('H2')
    expect(section.querySelector('p')?.id).toBe('details')
  })

  it('leaves a script-only document available through its original view', () => {
    expect(prepareHtmlReader('<canvas id="chart"></canvas><script>initialize()</script>')).toEqual({
      article: null, preferOriginal: true,
    })
  })

  it('prefers the original view for an offline tool while keeping its instructions readable', () => {
    const { article, preferOriginal } = prepareHtmlReader('<main><h1>计算器</h1><p>输入数值即可换算。</p>'
      + '<input type="number" id="amount"><button>换算</button></main><script>initCalculator()</script>')
    expect(preferOriginal).toBe(true)
    expect(article?.text).toContain('输入数值即可换算')
    expect(article?.segments[0].html).not.toContain('<button')
  })

  it('keeps static main content with JSON metadata in reading mode', () => {
    const { article, preferOriginal } = prepareHtmlReader('<main><h1>帮助</h1><p>阅读正文。</p><button>分享</button>'
      + '</main><script type="application/ld+json">{"name":"帮助"}</script>')
    expect(preferOriginal).toBe(false)
    expect(article?.text).toContain('阅读正文')
  })
})
