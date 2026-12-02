// @vitest-environment jsdom
import { describe, expect, it } from 'vitest'
import { CURATED_READING_SOURCES } from './curatedReadingSources'
import { isBlockedPaidReadingSource } from './readingContentGuard'
import { probeReadingSource } from './readingRules'
import {
  classifyReadingSourceError, readingSourceQuality, shouldAutoDisableReadingSource,
  withReadingSourceRetry, type ReadingProbeResult,
} from './readingSourceQuality'

const available = (latencyMs = 700, loadedChapterCount = 100): ReadingProbeResult => ({
  state: 'available', latencyMs, loadedChapterCount, chapterCount: 100, resultCount: 4, contentLength: 2500, tailVerified: true,
})

describe('书源质量算法', () => {
  it('分类超时、限流、付费/试读、域名、跨域和规则失效，并只重试可恢复错误', async () => {
    expect(classifyReadingSourceError(new Error('书源请求超时'))).toMatchObject({ kind: 'timeout', retryable: true })
    expect(classifyReadingSourceError(new Error('HTTP 429'))).toMatchObject({ kind: 'rateLimit', retryable: true })
    expect(classifyReadingSourceError(new Error('正文为付费解锁或试读提示'))).toMatchObject({ kind: 'paid', retryable: false })
    expect(classifyReadingSourceError(new Error('书源域名解析失败'))).toMatchObject({ kind: 'dns', retryable: false })
    expect(classifyReadingSourceError(new Error('书源网页无法直连'))).toMatchObject({ kind: 'cors', retryable: false })
    expect(classifyReadingSourceError(new Error('HTTP 404'))).toMatchObject({ kind: 'notFound', retryable: false })
    let calls = 0
    await expect(withReadingSourceRetry(async () => { calls++; throw new Error('HTTP 404') }, { retries: 2 }))
      .rejects.toThrow('HTTP 404')
    expect(calls).toBe(1)
    calls = 0
    await expect(withReadingSourceRetry(async () => { calls++; throw new Error('书源请求超时') }, { retries: 1, baseDelayMs: 1 }))
      .rejects.toThrow('超时')
    expect(calls).toBe(2)
  })

  it('优先完整目录、快速响应和有效正文，失败或付费源得分极低', () => {
    const fast = readingSourceQuality({ ...available(700), consecutiveFailures: 0 })
    const slow = readingSourceQuality({ ...available(12000), consecutiveFailures: 0 })
    const partial = readingSourceQuality({ ...available(500, 10), chapterCount: 100, consecutiveFailures: 0 })
    const paid = readingSourceQuality({
      state: 'failed', stage: 'chapter', kind: 'paid', retryable: false,
      suggestion: '', reason: '付费墙', latencyMs: 200, consecutiveFailures: 1,
    })
    expect(fast.score).toBeGreaterThan(slow.score)
    expect(fast.complete).toBe(true)
    expect(partial.complete).toBe(false)
    expect(fast.score).toBeGreaterThan(partial.score)
    expect(paid.score).toBe(0)
    expect(readingSourceQuality({ ...available(), successes: 8, failures: 2 }).score)
      .toBeGreaterThan(readingSourceQuality({ ...available(), successes: 2, failures: 8 }).score)
  })

  it('付费/试读立即停用，永久错误两次停用，临时错误四次停用，成功不自动停用', () => {
    const paid: ReadingProbeResult = {
      state: 'failed', stage: 'chapter', kind: 'paid', retryable: false,
      suggestion: '', reason: '付费墙', latencyMs: 100,
    }
    expect(shouldAutoDisableReadingSource(paid, 1)).toBe(true)
    const failed: ReadingProbeResult = {
      state: 'failed', stage: 'search', kind: 'notFound', retryable: false,
      suggestion: '', reason: 'HTTP 404', latencyMs: 100,
    }
    expect(shouldAutoDisableReadingSource(failed, 1)).toBe(false)
    expect(shouldAutoDisableReadingSource(failed, 2)).toBe(true)
    const timeout = { ...failed, kind: 'timeout' as const, retryable: true }
    expect(shouldAutoDisableReadingSource(timeout, 3)).toBe(false)
    expect(shouldAutoDisableReadingSource(timeout, 4)).toBe(true)
    expect(shouldAutoDisableReadingSource(available(), 5)).toBe(false)
  })
})

it('内置黄金精选规则全部为免费源、可解析且按站点去重', () => {
  expect(CURATED_READING_SOURCES.length).toBeGreaterThanOrEqual(5)
  expect(new Set(CURATED_READING_SOURCES.map(source => new URL(source.base).hostname.replace(/^www\./, ''))).size)
    .toBe(CURATED_READING_SOURCES.length)
  expect(CURATED_READING_SOURCES.every(source =>
    source.curated && source.enabled && source.search.bookList && !isBlockedPaidReadingSource(source.base, source.name, source.group),
  )).toBe(true)
})

it.runIf(process.env.LIVE_READING_SOURCES === '1')('真实网络探测内置黄金精选', async () => {
  for (const source of CURATED_READING_SOURCES.slice(0, 10)) {
    const result = await probeReadingSource(source, new AbortController().signal, async () => {
      await new Promise(resolve => setTimeout(resolve, source.requestGapMs))
    })
    console.info('LIVE_SOURCE', JSON.stringify({ name: source.name, ...result }))
    expect(result, source.name).toMatchObject({ state: 'available', tailVerified: true })
  }
}, 180_000)
