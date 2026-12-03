import { describe, expect, it } from 'vitest'
import { extractOcrEntities, splitOcrEntitySegments } from './ocrEntities'

describe('ocrEntities（OCR 实况文本日期/电话/邮箱/网址抽取）', () => {
  it('准确识别校园通知里的日期时间、手机号、座机、邮箱和网址，不误把小数或版本号当日期', () => {
    const notice = [
      '关于提交实验报告的通知（v2.5）',
      '请于本周五下午 14:00 参加答辩，材料截止 12月10日 18:00。',
      '联系人张老师：13800138000 / 025-84315000，邮箱 lab@njust.edu.cn',
      '提交入口：https://course.example.edu.cn/submit/2026-12-10',
    ].join('\n')

    const entities = extractOcrEntities(notice)
    expect(entities.filter((e) => e.kind === 'date').map((e) => e.text)).toEqual([
      '本周五下午 14:00',
      '12月10日 18:00',
    ])
    expect(entities.filter((e) => e.kind === 'phone').map((e) => e.text)).toEqual([
      '13800138000',
      '025-84315000',
    ])
    expect(entities.filter((e) => e.kind === 'email').map((e) => e.text)).toEqual(['lab@njust.edu.cn'])
    expect(entities.filter((e) => e.kind === 'url').map((e) => e.text)).toEqual([
      'https://course.example.edu.cn/submit/2026-12-10',
    ])
  })

  it('splitOcrEntitySegments 无损切分原文本且不重叠', () => {
    const sample = '明天上午 9:30 开会，拨打 400-800-1234 确认'
    const segments = splitOcrEntitySegments(sample)
    expect(segments.map((s) => s.text).join('')).toBe(sample)
    expect(segments.some((s) => s.kind === 'date')).toBe(true)
    expect(segments.some((s) => s.kind === 'phone')).toBe(true)
  })
})
