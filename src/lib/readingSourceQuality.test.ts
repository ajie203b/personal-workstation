// @vitest-environment jsdom
import { describe, expect, it } from 'vitest'
import { CURATED_READING_SOURCES } from './curatedReadingSources'
import { probeReadingSource } from './readingRules'
import {
  classifyReadingSourceError, readingSourceQuality, shouldAutoDisableReadingSource,
  withReadingSourceRetry, type ReadingProbeResult,
} from './readingSourceQuality'

const available = (latencyMs = 700, loadedChapterCount = 100): ReadingProbeResult => ({
  state: 'available', latencyMs, loadedChapterCount, chapterCount: 100, resultCount: 4, contentLength: 2500,
})

describe('书源质量算法', () => {
  it('分类超时、限流、域名、跨域和规则失效，并只重试可恢复错误', async () => {
    expect(classifyReadingSourceError(new Error('书源请求超时'))).toMatchObject({ kind: 'timeout', retryable: true })
    expect(classifyReadingSourceError(new Error('HTTP 429'))).toMatchObject({ kind: 'rateLimit', retryable: true })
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

  it('优先完整目录、快速响应和有效正文，失败次数降低分数', () => {
    const fast = readingSourceQuality({ ...available(700), consecutiveFailures: 0 })
    const slow = readingSourceQuality({ ...available(9000), consecutiveFailures: 0 })
    const partial = readingSourceQuality({ ...available(500, 10), chapterCount: 100, consecutiveFailures: 0 })
    expect(fast.score).toBeGreaterThan(slow.score)
    expect(fast.complete).toBe(true)
    expect(partial.complete).toBe(false)
    expect(fast.score).toBeGreaterThan(partial.score)
    expect(readingSourceQuality({ ...available(), successes: 8, failures: 2 }).score)
      .toBeGreaterThan(readingSourceQuality({ ...available(), successes: 2, failures: 8 }).score)
    expect(readingSourceQuality({ ...available(), state: 'failed', stage: 'toc', kind: 'parse', retryable: false,
      suggestion: '', reason: '规则失效', consecutiveFailures: 3 }).score).toBeLessThan(20)
  })

  it('永久错误三次自动停用，临时错误需要五次，成功立即恢复', () => {
    const failed: ReadingProbeResult = { state: 'failed', stage: 'search', kind: 'notFound', retryable: false,
      suggestion: '', reason: 'HTTP 404', latencyMs: 100 }
    expect(shouldAutoDisableReadingSource(failed, 2)).toBe(false)
    expect(shouldAutoDisableReadingSource(failed, 3)).toBe(true)
    const timeout = { ...failed, kind: 'timeout' as const, retryable: true }
    expect(shouldAutoDisableReadingSource(timeout, 4)).toBe(false)
    expect(shouldAutoDisableReadingSource(timeout, 5)).toBe(true)
    expect(shouldAutoDisableReadingSource(available(), 5)).toBe(false)
  })
})

it('内置精选规则可解析并按站点去重', () => {
  expect(CURATED_READING_SOURCES.length).toBeGreaterThanOrEqual(2)
  expect(new Set(CURATED_READING_SOURCES.map(source => new URL(source.base).hostname)).size)
    .toBe(CURATED_READING_SOURCES.length)
  expect(CURATED_READING_SOURCES.every(source => source.curated && source.enabled && source.search.bookList)).toBe(true)
})

it.runIf(process.env.LIVE_READING_SOURCES === '1')('真实网络探测内置精选候选', async () => {
  for (const source of CURATED_READING_SOURCES) {
    const result = await probeReadingSource(source, new AbortController().signal, async () => {
      await new Promise(resolve => setTimeout(resolve, source.requestGapMs))
    })
    console.info('LIVE_SOURCE', JSON.stringify({ name: source.name, ...result }))
    expect(result, source.name).toMatchObject({ state: 'available' })
    if (result.state !== 'available') continue
    expect(result.latencyMs, source.name).toBeLessThan(8_000)
    expect(result.contentLength, source.name).toBeGreaterThanOrEqual(20)
    expect(result.loadedChapterCount, source.name).toBeGreaterThanOrEqual(result.chapterCount ?? 0)
  }
  expect(CURATED_READING_SOURCES.length).toBeGreaterThan(0)
}, 120_000)
