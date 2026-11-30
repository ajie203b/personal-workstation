// @vitest-environment jsdom
import { renderToStaticMarkup } from 'react-dom/server'
import { StaticRouter } from 'react-router'
import { expect, it } from 'vitest'
import { buildDailyDigest } from './dailyDigest'
import { DailyDigestPreview } from './DailyDigestPreview'

it('日报展示可读摘录和原文链接，任务和批注中的标记保留为文字', () => {
  const digest = buildDailyDigest({
    day: '2026-11-30',
    doneTasks: [{ id: 't', title: '校对 [附录]', tags: ['研究'], status: 'done', tier: 'today', priority: 2, createdAt: 1, updatedAt: 1 }],
    pendingTasks: [],
    focusSessions: [],
    docs: [{ id: 'd', hash: 'h', title: '实验笔记', kind: 'md', size: 20, addedAt: 1 }],
    annotations: [
      { id: 'a', docHash: 'h', blockIdx: 3, text: '原文中的 <em> 标记', comment: '待复核', color: 'yellow', createdAt: 1 },
      { id: 'b', docHash: 'missing', text: '另一条摘录', color: 'blue', createdAt: 1 },
    ],
  })
  const html = renderToStaticMarkup(<StaticRouter location="/today"><DailyDigestPreview digest={digest} /></StaticRouter>)
  const article = new DOMParser().parseFromString(html, 'text/html').querySelector('article')!
  expect(article.querySelector('pre, em')).toBeNull()
  expect(article.textContent).toContain('校对 [附录]')
  expect(article.querySelector('blockquote')?.textContent).toBe('原文中的 <em> 标记')
  expect(article.textContent).toContain('另一条摘录')
  expect(article.textContent).not.toContain('/docs/')
  expect(article.querySelectorAll('a')).toHaveLength(1)
  expect(article.querySelector('a')?.getAttribute('href')).toBe('/docs/d?p=b3&hl=a')
})
