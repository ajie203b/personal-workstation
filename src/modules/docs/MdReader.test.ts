// @vitest-environment jsdom
import { act, createElement, createRef } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Annotation } from '@/db/db'
import { MdReader, parseMdBlocks } from './MdReader'

let root: Root
let container: HTMLDivElement

beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
})

afterEach(() => {
  act(() => root.unmount())
  container.remove()
})

function renderAnnotation(text: string, md = '第一段用于复现的高亮文字\n\n第二段用于跨段高亮检查') {
  const annotation: Annotation = {
    id: 'selected-excerpt',
    docHash: 'markdown-document',
    blockIdx: 0,
    text,
    color: 'yellow',
    createdAt: 1,
  }
  act(() => root.render(createElement(MdReader, {
    hash: 'markdown-document',
    md,
    settings: { theme: 'day', fontSize: 17, leading: 1.85, widthPct: 72 },
    annotations: [annotation],
    jump: null,
    onSelection: vi.fn(),
    onProgress: vi.fn(),
    onRestored: vi.fn(),
    scrollRef: createRef<HTMLDivElement>(),
    initialTarget: null,
  })))
}

describe('Markdown reading highlights', () => {
  it('renders TeX delimiters and entity-escaped math without corrupting code', () => {
    renderAnnotation('', String.raw`答案：\(1&lt;a\\le 2\)。集合 $A=\\{x\\mid x^2-3x+2\\le0\\}$。

\[\frac{a}{b}\]

代码：\`\(x&lt;2\)\``.replaceAll('\\`', '`'))
    expect(container.querySelectorAll('.katex')).toHaveLength(3)
    expect(container.querySelector('.katex-error')).toBeNull()
    expect(container.querySelector('mfrac')).not.toBeNull()
    expect(container.querySelector('code')?.textContent).toBe(String.raw`\(x&lt;2\)`)
  })
  it('assigns TOC entries to actual rendered blocks after table recovery and adjacent headings', () => {
    const md = '# 标题\n正文\n\n|\n配置项\n|\n填什么\n|\n| --- | --- |\n|\n模型\n| 值 |\n\n## 后续'
    expect(parseMdBlocks(md)).toEqual({
      headings: [{ level: 1, text: '标题', blockIdx: 0 }, { level: 2, text: '后续', blockIdx: 3 }],
      total: 4,
    })
  })

  it('uses the rendered block index for a heading after an HTML block that expands into siblings', () => {
    const onOutline = vi.fn()
    const props = {
      hash: 'markdown-outline',
      md: '<div>第一块</div>\n<div>第二块</div>\n\n## 后续\n\n正文\n\n## 公式 $x^2$',
      settings: { theme: 'day', fontSize: 17, leading: 1.85, widthPct: 72 } as const,
      annotations: [], jump: null, onSelection: vi.fn(), onProgress: vi.fn(),
      onRestored: vi.fn(), onOutline, scrollRef: createRef<HTMLDivElement>(), initialTarget: null,
    }
    act(() => root.render(createElement(MdReader, props)))
    expect(container.querySelector('.md-body > h2')?.id).toBe('b2')
    expect(onOutline).toHaveBeenLastCalledWith([
      { text: '后续', level: 2, blockIdx: 2 },
      { text: '公式 x^2', level: 2, blockIdx: 4 },
    ])
  })
  it('renders HTML bold, safe text colors, shading and Markdown math', () => {
    renderAnnotation('', '**普通加粗** <b>HTML加粗</b> <span style="color:#c00000;background-color:#fff2cc">彩色底纹</span>\n\n公式 $x^2$\n\n$$\n\\frac{a}{b}\n$$')
    expect(container.querySelector('strong')?.textContent).toBe('普通加粗')
    expect(container.querySelector('b')?.textContent).toBe('HTML加粗')
    const color = Array.from(container.querySelectorAll('span')).find((el) => el.textContent === '彩色底纹')
    expect(color?.style.color).toBe('rgb(192, 0, 0)')
    expect(color?.style.backgroundColor).toBe('rgb(255, 242, 204)')
    expect(container.querySelectorAll('.katex')).toHaveLength(2)
    expect(container.querySelector('mfrac')).not.toBeNull()
  })

  it('renders a repaired table and keeps code literals and existing highlights', () => {
    renderAnnotation('', '|\n配置项\n|\n填什么\n|\n| --- | --- |\n|\n模型名\n| **示例** |\n\n==yellow|高亮== 与 `**原样**`')
    expect(container.querySelector('table th')?.textContent).toBe('配置项')
    expect(container.querySelector('table strong')?.textContent).toBe('示例')
    expect(container.querySelector('mark.hl-yellow')?.textContent).toBe('高亮')
    expect(container.querySelector('code')?.textContent).toBe('**原样**')
  })

  it('rejects scripts, event handlers, unsafe styles and links in embedded HTML', () => {
    renderAnnotation('', '<b onclick="alert(1)">安全加粗</b><script>alert(1)</script><img src="x" onerror="alert(1)"><a href="javascript:alert(1)">链接</a><span style="position:fixed;background-image:url(https://evil.test/x);color:red">文字</span>')
    expect(container.querySelector('script')).toBeNull()
    expect(container.innerHTML).not.toMatch(/onclick|onerror|javascript:|background-image|position:\s*fixed/)
    expect(container.querySelector('b')?.textContent).toBe('安全加粗')
  })

  it('renders a saved selection inside one paragraph', () => {
    renderAnnotation('第一段用于复现的高亮')

    expect(container.querySelector('mark[data-ann="selected-excerpt"]')?.textContent)
      .toBe('第一段用于复现的高亮')
  })

  it('renders all of a saved selection that crosses paragraph boundaries', () => {
    // Reproduced with a real mouse drag from the first paragraph into the second.
    // Browser Selection.toString() inserts two newlines between the paragraphs.
    renderAnnotation('第一段用于复现的高亮文字\n\n第二段用于跨段高亮检')

    const highlighted = Array.from(container.querySelectorAll('mark[data-ann="selected-excerpt"]'))
      .map((mark) => mark.textContent).join('')
    expect(highlighted).toBe('第一段用于复现的高亮文字第二段用于跨段高亮检')
    // Highlighting must preserve the Markdown block structure.
    expect(container.querySelectorAll('.md-body > p')).toHaveLength(2)
  })

  it('strips rigid pixel widths from embedded HTML blocks while keeping colors and syncing --reader-width', () => {
    renderAnnotation('', '<div style="width: 720px; background-color: #f4f1ea"><table width="680" style="width: 680px"><tr><td width="300" style="width: 300px">自适应单元格</td></tr></table></div>')
    const prose = container.querySelector<HTMLElement>('.reader-prose')!
    expect(prose.style.getPropertyValue('--reader-width')).toBe('72%')
    const rawDiv = container.querySelector<HTMLElement>('.md-body div')!
    expect(rawDiv.style.width).toBe('')
    expect(rawDiv.style.backgroundColor).toBe('rgb(244, 241, 234)')
    const table = container.querySelector<HTMLTableElement>('.md-body table')!
    expect(table.getAttribute('width')).toBeNull()
    expect(table.style.width).toBe('')
    expect(table.querySelector('td')?.style.width).toBe('')
  })

  it('renders CJK bold, italic and strikethrough adjacent to fullwidth and ASCII punctuation without leaking raw markers', () => {
    const md = [
      '**采样（sampling）**决定在图像的哪些位置记录光，**量化（quantization）**决定记录值能取哪些等级。',
      '**信噪比（signal-to-noise ratio, SNR）**描述有效信号相对噪声有多强。专门考虑字与底能否区分时，还会看到**对比噪声比（contrast-to-noise ratio, CNR）**。',
      '普通**“引号”**后面，**《管理规定》**条款，**注意：**必须，**C++**语言，**采样(sampling)**决定，*斜体（italic）*说明，~~旧版（v1）~~已弃用，以及 foo_bar_baz。',
    ].join('\n\n')
    renderAnnotation('', md)
    const strongs = Array.from(container.querySelectorAll('.md-body strong')).map((el) => el.textContent)
    expect(strongs).toEqual([
      '采样（sampling）',
      '量化（quantization）',
      '信噪比（signal-to-noise ratio, SNR）',
      '对比噪声比（contrast-to-noise ratio, CNR）',
      '“引号”',
      '《管理规定》',
      '注意：',
      'C++',
      '采样(sampling)',
    ])
    expect(container.querySelector('.md-body strong strong')).toBeNull()
    expect(container.querySelector('.md-body em')?.textContent).toBe('斜体（italic）')
    expect(container.querySelector('.md-body del')?.textContent).toBe('旧版（v1）')
    expect(container.querySelector('.md-body')?.textContent).not.toContain('**')
    expect(container.querySelector('.md-body')?.textContent).toContain('foo_bar_baz')
  })
})
