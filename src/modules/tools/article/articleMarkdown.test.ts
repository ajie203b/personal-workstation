// @vitest-environment jsdom
import { describe, expect, it } from 'vitest'
import { sanitizeHtml } from '@/lib/sanitizeHtml'
import { buildArticleMarkdown, formatCapturedAt } from './articleMarkdown'
import { extractArticle } from './articleParse'

const CONTENT_HTML = `
  <h2>小节标题</h2>
  <p>正文第一段，包含<strong>加粗</strong>与<em>强调</em>。</p>
  <p>正文第二段。</p>
  <ul><li>要点一</li><li>要点二</li></ul>
  <table><thead><tr><th>列A</th><th>列B</th></tr></thead><tbody><tr><td>1</td><td>2</td></tr></tbody></table>
`

const CAPTURED_AT = new Date(2026, 9, 22, 15, 30).getTime() // 2026-10-22 15:30

describe('formatCapturedAt', () => {
  it('输出 YYYY-MM-DD HH:mm', () => {
    expect(formatCapturedAt(CAPTURED_AT)).toMatch(/^2026-10-22 \d{2}:\d{2}$/)
  })
})

describe('buildArticleMarkdown', () => {
  it('文首写来源 URL、标题、抓取时间', () => {
    const md = buildArticleMarkdown({
      title: '测试文章',
      byline: '作者甲',
      sourceUrl: 'https://blog.test/posts/1',
      capturedAt: CAPTURED_AT,
      contentHtml: CONTENT_HTML,
    })
    expect(md.startsWith('# 测试文章')).toBe(true)
    expect(md).toContain('> 来源：https://blog.test/posts/1')
    expect(md).toContain('> 作者：作者甲')
    expect(md).toContain('> 抓取时间：2026-10-22')
    // 来源块在正文之前
    expect(md.indexOf('来源：')).toBeLessThan(md.indexOf('正文第一段'))
    expect(md).toContain('---')
  })

  it('turndown + gfm：标题 / 列表 / 表格 / 强调都转出来', () => {
    const md = buildArticleMarkdown({
      title: '测试文章',
      sourceUrl: 'https://blog.test/posts/1',
      capturedAt: CAPTURED_AT,
      contentHtml: CONTENT_HTML,
    })
    expect(md).toContain('## 小节标题')
    expect(md).toContain('**加粗**')
    expect(md).toMatch(/-\s+要点一/)
    expect(md).toContain('| 列A') // GFM 表格
    expect(md).toContain('| ---')
    expect(md).toContain('| 1 | 2 |')
  })

  it('没有来源链接时明说，不留空洞', () => {
    const md = buildArticleMarkdown({
      title: '粘贴的正文',
      capturedAt: CAPTURED_AT,
      contentHtml: '<p>只有一段。</p>',
    })
    expect(md).toContain('> 来源：（粘贴内容，无来源链接）')
    expect(md).toContain('只有一段。')
  })

  it('图片 dataURL 原样保留', () => {
    const md = buildArticleMarkdown({
      title: '带图',
      capturedAt: CAPTURED_AT,
      contentHtml: '<p>看图</p><img src="data:image/png;base64,iVBORw0KGgo=" alt="图">',
    })
    expect(md).toContain('![图](data:image/png;base64,iVBORw0KGgo=)')
  })

  it('抓取微信文章时保留各视频的链接和原位置，跳过普通 iframe', () => {
    const sourceUrl = 'https://mp.weixin.qq.com/s/video-article'
    const player = 'https://mp.weixin.qq.com/mp/readtemplate?t=pages/video_player_tmpl&action=mpvideo&auto=0&vid=wxv_12345'
    const article = extractArticle(`
      <div id="js_content">
        <p>第一节：晶振模块教程</p>
        <iframe class="video_iframe rich_pages" src="about:blank" data-src="${player.replaceAll('&', '&amp;')}"></iframe>
        <p>第二节：电源模块教程</p>
        <iframe src="//v.qq.com/txp/iframe/player.html?vid=sample123"></iframe>
        <p>第三节：视频号内容</p>
        <mp-common-videosnap data-id="export/sample"></mp-common-videosnap>
        <iframe src="https://example.test/widget"></iframe>
      </div>
    `, sourceUrl)
    const md = buildArticleMarkdown({
      ...article,
      sourceUrl,
      capturedAt: CAPTURED_AT,
      contentHtml: sanitizeHtml(article.contentHtml),
    })
    const sectionsAndLinks = md.split('\n').filter(line => /^(第[一二三]节|\[)/.test(line))
    expect(sectionsAndLinks).toEqual([
      '第一节：晶振模块教程',
      `[观看视频](${player}) · [打开微信原文](${sourceUrl})`,
      '第二节：电源模块教程',
      '[观看视频](https://v.qq.com/x/page/sample123.html)',
      '第三节：视频号内容',
      `[到微信原文观看视频](${sourceUrl})`,
    ])
    expect(md).not.toContain('https://example.test/widget')
  })

  it('微信文章只有视频时也能抓取，仅有视频标识时保留播放入口', () => {
    const sourceUrl = 'https://mp.weixin.qq.com/s/video-only'
    const article = extractArticle('<div id="js_content"><mpvideo data-mpvid="wxv_12345"></mpvideo></div>', sourceUrl)
    const md = buildArticleMarkdown({
      ...article,
      sourceUrl,
      capturedAt: CAPTURED_AT,
      contentHtml: sanitizeHtml(article.contentHtml),
    })
    expect(article.hint).toBeUndefined()
    expect(md).toContain('action=mpvideo&auto=0&vid=wxv_12345)')
  })

  it('视频地址不可用时跳回微信原文', () => {
    const sourceUrl = 'https://mp.weixin.qq.com/s/video-fallback'
    const article = extractArticle('<div id="js_content"><video src="blob:https://mp.weixin.qq.com/local"></video></div>', sourceUrl)
    expect(article.contentHtml).toContain(`<a href="${sourceUrl}">到微信原文观看视频</a>`)
  })

  it('去除正文开头与文章标题重复的 H1/H2 并保留代码块语言', () => {
    const md = buildArticleMarkdown({
      title: '重复标题测试',
      capturedAt: CAPTURED_AT,
      contentHtml: '<div id="readability-page-1"><h2>重复标题测试</h2><p>正文内容。</p><pre><code class="language-ts">const a = 1</code></pre></div>',
    })
    expect(md.match(/重复标题测试/g)).toHaveLength(1)
    expect(md).toContain('```ts')
  })
})
