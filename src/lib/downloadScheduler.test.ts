import { describe, expect, it } from 'vitest'
import { AdaptiveHostLimiter } from './downloadScheduler'

describe('AdaptiveHostLimiter (AIMD)', () => {
  it('连续快速成功时逐步提高并发并压缩发包间隔', () => {
    const limiter = AdaptiveHostLimiter.forReadingSource(500)
    const initial = limiter.snapshot()
    expect(initial.concurrency).toBe(10)
    expect(initial.gapMs).toBe(40)
    for (let i = 0; i < 12; i++) limiter.recordSuccess(180)
    const ramped = limiter.snapshot()
    expect(ramped.concurrency).toBeGreaterThan(initial.concurrency)
    expect(ramped.gapMs).toBeLessThan(initial.gapMs)
  })

  it('遇到 429 限流或超时立即乘性降并发并加大退避间隔', () => {
    const limiter = AdaptiveHostLimiter.forReadingSource(500)
    limiter.recordBackoff('rateLimit')
    const backed = limiter.snapshot()
    expect(backed.concurrency).toBe(5)
    expect(backed.gapMs).toBeGreaterThanOrEqual(120)

    limiter.recordBackoff('timeout')
    expect(limiter.snapshot().concurrency).toBe(2)
  })

  it('显式高限流源（>=1000ms）以更温和的并发起步', () => {
    const gentle = AdaptiveHostLimiter.forReadingSource(1500)
    expect(gentle.snapshot().concurrency).toBe(4)
    expect(gentle.snapshot().gapMs).toBe(140)
  })
})
