import { describe, expect, it } from 'vitest'
import { searchExcerpt } from './searchExcerpt'

describe('文档搜索摘要', () => {
  it('展示 Markdown 链接文字和可读公式，保留命中上下文', () => {
    const text = '# **实验结果**\n见 [说明](https://example.com) 与 $\\frac{1}{2}$'
    expect(searchExcerpt(text, 'md', text.indexOf('实验'), '实验')).toBe('实验结果 见 说明 与 (1)/(2)')
  })
  it('保留 PDF 正文里的符号', () => {
    const text = '费用 $5，样例 [测试](A)。'
    expect(searchExcerpt(text, 'pdf', text.indexOf('样例'), '样例')).toBe(text)
  })
})
