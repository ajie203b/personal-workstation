import { afterEach, expect, it, vi } from 'vitest'
import { taskInputFromText } from './createTaskFromText'

afterEach(() => vi.useRealTimers())

it('从多行通知识别活动时间和提交截止日期，保留全文', () => {
  vi.useFakeTimers()
  vi.setSystemTime(new Date(2026, 11, 3, 9))
  const text = '研讨会报名通知\n本周五下午 14:00 开始\n提交截止 12 月 10 日'
  expect(taskInputFromText(text, { tier: 'today' })).toMatchObject({
    title: '研讨会报名通知',
    notes: text,
    due: '2026-12-10',
    startAt: new Date(2026, 11, 4, 14).getTime(),
  })
})
