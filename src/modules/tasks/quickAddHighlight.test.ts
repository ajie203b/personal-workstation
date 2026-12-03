import { describe, expect, it } from 'vitest'
import { segmentQuickAddTokens } from './quickAddHighlight'

describe('segmentQuickAddTokens', () => {
  it('空字符串返回空数组', () => {
    expect(segmentQuickAddTokens('')).toEqual([])
  })

  it('无语义 token 时原样返回 plain 片段', () => {
    expect(segmentQuickAddTokens('买牛奶和鸡蛋')).toEqual([
      { text: '买牛奶和鸡蛋', kind: 'plain' },
    ])
  })

  it('准确识别日期、时间、优先级与标签且严格保留原文拼接一致', () => {
    const raw = '明天14:00 交报告 P1 #工作'
    const segs = segmentQuickAddTokens(raw)
    expect(segs.map((s) => s.text).join('')).toBe(raw)
    expect(segs).toEqual([
      { text: '明天', kind: 'date', priority: undefined },
      { text: '14:00', kind: 'time', priority: undefined },
      { text: ' 交报告 ', kind: 'plain' },
      { text: 'P1', kind: 'priority', priority: 1 },
      { text: ' ', kind: 'plain' },
      { text: '#工作', kind: 'tag', priority: undefined },
    ])
  })

  it('支持重复规则、多钟点与预计时长且不误伤英文单词中的 p2p', () => {
    const raw = '每周一三五 晚8点 写p2p文档 30分钟 #开发'
    const segs = segmentQuickAddTokens(raw)
    expect(segs.map((s) => s.text).join('')).toBe(raw)
    expect(segs.find((s) => s.text === '每周一三五')?.kind).toBe('repeat')
    expect(segs.find((s) => s.text === '晚8点')?.kind).toBe('time')
    expect(segs.find((s) => s.text === '30分钟')?.kind).toBe('duration')
    expect(segs.find((s) => s.text === '#开发')?.kind).toBe('tag')
    expect(segs.some((s) => s.kind === 'priority')).toBe(false)
  })
})
