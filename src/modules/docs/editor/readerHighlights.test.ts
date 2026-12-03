import { describe, expect, it } from 'vitest'
import { Schema } from '@tiptap/pm/model'
import type { Annotation } from '@/db/db'
import { resolveHighlightRanges } from './readerHighlights'

const schema = new Schema({
  nodes: {
    doc: { content: 'paragraph+' },
    paragraph: { content: 'text*' },
    text: {},
  },
})

function makeDoc(paragraphs: string[]) {
  return schema.node('doc', null, paragraphs.map(p => schema.node('paragraph', null, p ? [schema.text(p)] : [])))
}

function ann(partial: Partial<Annotation> & { id: string; text: string }): Annotation {
  return {
    docHash: 'h1',
    color: 'yellow',
    createdAt: 1,
    ...partial,
  }
}

describe('resolveHighlightRanges（编辑模式阅读高亮与旧批注消歧）', () => {
  it('旧批注带 blockIdx 时，即使正文多段重复出现同一词语，也能精准定位到目标段落', () => {
    const doc = makeDoc([
      '第一段包含核心概念。',
      '第二段也包含核心概念，并且被高亮。',
      '第三段再次出现核心概念。',
    ])
    const ranges = resolveHighlightRanges(doc, [
      ann({ id: 'old-1', text: '核心概念', blockIdx: 1, color: 'green' }),
    ])
    expect(ranges).toHaveLength(1)
    expect(doc.textBetween(ranges[0].from, ranges[0].to)).toBe('核心概念')
    // 验证落在第 2 段范围内（第 1 段 nodeSize = 10 + 2 = 12）
    expect(ranges[0].from).toBeGreaterThan(doc.child(0).nodeSize)
    expect(ranges[0].to).toBeLessThan(doc.child(0).nodeSize + doc.child(1).nodeSize)
  })

  it('新批注偏移在编辑后轻微漂移时，可在原块内重新匹配', () => {
    const doc = makeDoc(['新增前缀之后，这里是重点句子。'])
    const ranges = resolveHighlightRanges(doc, [
      ann({
        id: 'new-1',
        text: '重点句子',
        textAnchors: [{ blockIdx: 0, start: 3, end: 7, text: '重点句子' }],
      }),
    ])
    expect(ranges).toHaveLength(1)
    expect(doc.textBetween(ranges[0].from, ranges[0].to)).toBe('重点句子')
  })

  it('无 blockIdx 且原文在全文重复出现时：单条不盲标错位，多条与出现次数匹配时按序分配', () => {
    const doc = makeDoc(['重复词在第一段', '重复词在第二段'])
    expect(resolveHighlightRanges(doc, [ann({ id: 'a1', text: '重复词' })])).toHaveLength(0)

    const both = resolveHighlightRanges(doc, [
      ann({ id: 'a1', text: '重复词', createdAt: 10 }),
      ann({ id: 'a2', text: '重复词', createdAt: 20, color: 'blue' }),
    ])
    expect(both).toHaveLength(2)
    expect(both[0].from).not.toBe(both[1].from)
  })
})
