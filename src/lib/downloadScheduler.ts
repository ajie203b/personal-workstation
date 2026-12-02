/**
 * 单站点自适应拥塞控制器（AIMD：加性增、乘性减）。
 *
 * - 正常快速响应时逐步提升并发、压缩发包间隔，充分吃满快站吞吐；
 * - 一旦遇到 429 / 503 / 超时，立刻并发减半并加倍退避间隔，避免触发封 IP；
 * - 每个域名独立实例，多源并行分片下载时互不抢占配额。
 */
export interface AdaptiveLimiterOptions {
  initialConcurrency?: number
  minConcurrency?: number
  maxConcurrency?: number
  initialGapMs?: number
  minGapMs?: number
  maxGapMs?: number
}

function abortableSleep(ms: number, signal?: AbortSignal): Promise<void> {
  if (ms <= 0 || signal?.aborted) return Promise.resolve()
  return new Promise((resolve, reject) => {
    const onAbort = () => {
      clearTimeout(timer)
      reject(signal!.reason ?? new DOMException('已取消', 'AbortError'))
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort)
      resolve()
    }, ms)
    signal?.addEventListener('abort', onAbort, { once: true })
  })
}

export class AdaptiveHostLimiter {
  private concurrency: number
  private readonly minConcurrency: number
  private readonly maxConcurrency: number
  private gapMs: number
  private readonly minGapMs: number
  private readonly maxGapMs: number
  private inFlight = 0
  private waiters: Array<() => void> = []
  private nextSlotAt = 0
  private cooldownUntil = 0
  private successStreak = 0
  private ewmaLatencyMs = 0

  constructor(options: AdaptiveLimiterOptions = {}) {
    this.minConcurrency = Math.max(1, options.minConcurrency ?? 2)
    this.maxConcurrency = Math.max(this.minConcurrency, options.maxConcurrency ?? 16)
    this.concurrency = Math.min(this.maxConcurrency, Math.max(this.minConcurrency, options.initialConcurrency ?? 10))
    this.minGapMs = Math.max(0, options.minGapMs ?? 15)
    this.maxGapMs = Math.max(this.minGapMs, options.maxGapMs ?? 800)
    this.gapMs = Math.min(this.maxGapMs, Math.max(this.minGapMs, options.initialGapMs ?? 40))
  }

  /** 根据书源声明的 requestGapMs 生成合理的 AIMD 初始参数。 */
  static forReadingSource(declaredGapMs?: number): AdaptiveHostLimiter {
    // 大多数书源沿用旧默认值 500ms；只有显式声明 >= 1000ms 的严限站才采用温和起步
    if (declaredGapMs && declaredGapMs >= 1000) {
      return new AdaptiveHostLimiter({
        initialConcurrency: 4,
        minConcurrency: 1,
        maxConcurrency: 8,
        initialGapMs: 140,
        minGapMs: 50,
        maxGapMs: Math.min(2000, declaredGapMs),
      })
    }
    return new AdaptiveHostLimiter({
      initialConcurrency: 10,
      minConcurrency: 2,
      maxConcurrency: 16,
      initialGapMs: 40,
      minGapMs: 15,
      maxGapMs: 800,
    })
  }

  async acquire(signal?: AbortSignal): Promise<void> {
    signal?.throwIfAborted()
    while (this.inFlight >= this.concurrency) {
      await new Promise<void>((resolve, reject) => {
        const onAbort = () => {
          const idx = this.waiters.indexOf(wake)
          if (idx >= 0) this.waiters.splice(idx, 1)
          reject(signal!.reason ?? new DOMException('已取消', 'AbortError'))
        }
        const wake = () => {
          signal?.removeEventListener('abort', onAbort)
          resolve()
        }
        this.waiters.push(wake)
        signal?.addEventListener('abort', onAbort, { once: true })
      })
      signal?.throwIfAborted()
    }
    this.inFlight++
    try {
      let cooldown: number
      do {
        cooldown = this.cooldownUntil
        const now = Date.now()
        const scheduled = Math.max(now, this.nextSlotAt, cooldown)
        this.nextSlotAt = scheduled + this.gapMs
        if (scheduled > now) await abortableSleep(scheduled - now, signal)
        signal?.throwIfAborted()
        // 429 发生前已经排好时间的请求也要重新排队。
      } while (cooldown !== this.cooldownUntil)
    } catch (err) {
      this.release()
      throw err
    }
  }

  release(): void {
    if (this.inFlight > 0) this.inFlight--
    while (this.inFlight < this.concurrency && this.waiters.length > 0) {
      const next = this.waiters.shift()
      next?.()
    }
  }

  recordSuccess(latencyMs: number): void {
    this.ewmaLatencyMs = this.ewmaLatencyMs === 0
      ? latencyMs
      : this.ewmaLatencyMs * 0.7 + latencyMs * 0.3
    this.successStreak++
    if (this.successStreak >= 6 && latencyMs < 2500) {
      this.successStreak = 0
      this.gapMs = Math.max(this.minGapMs, Math.round(this.gapMs * 0.82))
      if (this.concurrency < this.maxConcurrency) {
        this.concurrency++
        while (this.inFlight < this.concurrency && this.waiters.length > 0) {
          this.waiters.shift()?.()
        }
      }
    }
  }

  recordBackoff(kind: 'rateLimit' | 'server' | 'timeout'): void {
    this.successStreak = 0
    this.concurrency = Math.max(this.minConcurrency, Math.floor(this.concurrency / 2))
    const factor = kind === 'rateLimit' ? 2.5 : 1.7
    this.gapMs = Math.min(this.maxGapMs, Math.max(120, Math.round(this.gapMs * factor)))
    if (kind === 'rateLimit') {
      this.cooldownUntil = Math.max(this.cooldownUntil, Date.now() + 800)
    }
  }

  snapshot() {
    return {
      concurrency: this.concurrency,
      gapMs: this.gapMs,
      inFlight: this.inFlight,
      avgLatencyMs: Math.round(this.ewmaLatencyMs),
    }
  }
}
