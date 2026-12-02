export type ReadingSourceStage = 'search' | 'toc' | 'chapter'

export type ReadingSourceFailureKind =
  | 'timeout'
  | 'dns'
  | 'tls'
  | 'connection'
  | 'cors'
  | 'forbidden'
  | 'rateLimit'
  | 'notFound'
  | 'server'
  | 'parse'
  | 'empty'
  | 'incomplete'
  | 'paid'
  | 'unsupported'
  | 'unknown'

export interface ReadingSourceFailure {
  kind: ReadingSourceFailureKind
  reason: string
  retryable: boolean
  suggestion: string
}

export interface ReadingProbeMetrics {
  latencyMs: number
  searchLatencyMs?: number
  tocLatencyMs?: number
  chapterLatencyMs?: number
  resultCount?: number
  chapterCount?: number
  loadedChapterCount?: number
  contentLength?: number
  sampledChapters?: number
  tailVerified?: boolean
}

export type ReadingProbeResult =
  | ({ state: 'available' } & ReadingProbeMetrics)
  | ({
      state: 'inconclusive' | 'failed'
      stage: ReadingSourceStage
      kind: ReadingSourceFailureKind
      retryable: boolean
      suggestion: string
      latencyMs: number
      reason: string
    } & Partial<ReadingProbeMetrics>)

export interface ReadingSourceQuality {
  score: number
  state: 'available' | 'inconclusive' | 'failed' | 'unchecked'
  latencyMs?: number
  chapterCount?: number
  complete?: boolean
  consecutiveFailures: number
}

const FAILURE_LABELS: Record<ReadingSourceFailureKind, string> = {
  timeout: '请求超时',
  dns: '域名解析失败',
  tls: '安全连接失败',
  connection: '连接中断',
  cors: '网页跨域受限',
  forbidden: '站点拒绝访问',
  rateLimit: '请求过于频繁',
  notFound: '资源已失效',
  server: '站点服务异常',
  parse: '规则未匹配',
  empty: '内容为空',
  incomplete: '内容不完整',
  paid: '需付费/试读',
  unsupported: '规则不兼容',
  unknown: '未知错误',
}

export const readingSourceFailureLabel = (kind: ReadingSourceFailureKind) => FAILURE_LABELS[kind]

export function classifyReadingSourceError(error: unknown): ReadingSourceFailure {
  const reason = (error instanceof Error ? error.message : String(error || '未知错误')).replace(/\s+/g, ' ').trim().slice(0, 300)
  const text = reason.toLowerCase()
  const status = Number(/\bhttp\s+(\d{3})\b/i.exec(reason)?.[1] ?? 0)
  const make = (kind: ReadingSourceFailureKind, retryable: boolean, suggestion: string): ReadingSourceFailure => ({
    kind, retryable, suggestion, reason: reason || FAILURE_LABELS[kind],
  })
  if (status === 401 || status === 403) return make('forbidden', false, '站点可能有访问验证；已自动跳过或换用其他免费源。')
  if (status === 404 || status === 410) return make('notFound', false, '该书目或规则地址已失效，请更新书源或切换备用源。')
  if (status === 408) return make('timeout', true, '网络较慢，可自动重试；仍失败时切换其他书源。')
  if (status === 429) return make('rateLimit', true, '已触发站点限流，请降低并发并稍后再试。')
  if (status === 423 || status === 451) return make('forbidden', false, '站点限制当前内容访问，请换用可公开阅读的来源。')
  if (status >= 500) return make('server', true, '站点服务暂时异常，可自动重试或切换备用源。')
  if (/付费|vip|解锁|试读|原站跳转|转码提示|商业/.test(text)) {
    return make('paid', false, '该来源含付费章节、仅试读或需跳转原站，已自动过滤。')
  }
  if (/书源网页无法直连|cors|cross-origin|跨域/.test(text)) {
    return make('cors', false, '网页版受跨域限制，请使用桌面版或安卓版，或启动本机跨域代理。')
  }
  if (/unknownhost|无法解析|域名解析|dns|name or service not known|enotfound/.test(text)) {
    return make('dns', false, '域名可能已失效或当前 DNS 异常，请更新书源或更换网络。')
  }
  if (/certificate|cert_|ssl|tls|handshake|安全连接/.test(text)) {
    return make('tls', false, '站点证书或 TLS 配置异常，请更新书源。')
  }
  if (/timeout|timed out|超时/.test(text)) return make('timeout', true, '可自动重试；多次超时后应降低优先级并切换备用源。')
  if (/目录页数|章节分页过多|不支持|不兼容|缺少书源|扩展请求/.test(text)) {
    return make('unsupported', false, '当前规则超出兼容范围，请更新规则或换用其他书源。')
  }
  if (/没有返回可识别|无法解析|不是有效 json|解析|选择器|规则/.test(text)) {
    return make('parse', false, '网页结构或规则可能已变化，请更新书源或切换备用源。')
  }
  if (/不完整|缺失|截断|过短|防盗|未完待续/.test(text)) {
    return make('incomplete', false, '该来源内容不完整或存在防盗占位，已自动切换备用源。')
  }
  if (/正文为空|没有返回正文|章节为空|内容为空/.test(text)) {
    return make('empty', false, '该来源返回空内容，可切换其他免费源。')
  }
  if (/failed to fetch|networkerror|network request failed|load failed|连接|中断|econn|socket|response/.test(text)) {
    return make('connection', true, '请检查网络后重试；若仅该书源失败，可更新或停用它。')
  }
  return make('unknown', true, '可重试一次；仍失败时请查看原因并切换备用源。')
}

function abortableDelay(ms: number, signal?: AbortSignal): Promise<void> {
  signal?.throwIfAborted()
  if (ms <= 0) return Promise.resolve()
  return new Promise((resolve, reject) => {
    const cancel = () => {
      clearTimeout(timer)
      reject(signal!.reason ?? new DOMException('已取消', 'AbortError'))
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', cancel)
      resolve()
    }, ms)
    signal?.addEventListener('abort', cancel, { once: true })
  })
}

export async function withReadingSourceRetry<T>(
  run: (attempt: number) => Promise<T>,
  options: {
    signal?: AbortSignal
    retries?: number
    baseDelayMs?: number
    onRetry?: (failure: ReadingSourceFailure, nextAttempt: number, delayMs: number) => void
  } = {},
): Promise<T> {
  const retries = Math.max(0, Math.min(3, Math.floor(options.retries ?? 1)))
  let attempt = 0
  while (true) {
    options.signal?.throwIfAborted()
    try {
      return await run(attempt)
    } catch (error) {
      options.signal?.throwIfAborted()
      const failure = classifyReadingSourceError(error)
      if (attempt >= retries || !failure.retryable) throw error
      const delay = Math.min(4_000, (options.baseDelayMs ?? 450) * 2 ** attempt)
      options.onRetry?.(failure, attempt + 2, delay)
      await abortableDelay(delay, options.signal)
      attempt++
    }
  }
}

export function readingSourceQuality(
  check?: ReadingProbeResult & { checkedAt?: number; consecutiveFailures?: number; successes?: number; failures?: number },
  curated = false,
): ReadingSourceQuality {
  const consecutiveFailures = check?.consecutiveFailures ?? 0
  if (!check) return { score: curated ? 68 : 30, state: 'unchecked', consecutiveFailures }
  if (check.state === 'failed') {
    if (check.kind === 'paid') {
      return { score: 0, state: check.state, latencyMs: check.latencyMs, consecutiveFailures }
    }
    const permanent = ['dns', 'tls', 'notFound', 'parse', 'unsupported', 'incomplete'].includes(check.kind)
    return {
      score: Math.max(0, (permanent ? 10 : 22) - consecutiveFailures * 5),
      state: check.state,
      latencyMs: check.latencyMs,
      consecutiveFailures,
    }
  }
  if (check.state === 'inconclusive') {
    return { score: Math.max(8, 28 - consecutiveFailures * 3), state: check.state, latencyMs: check.latencyMs, consecutiveFailures }
  }
  const latency = Math.max(0, check.latencyMs ?? 0)
  const speed = latency <= 1500 ? 25 : latency <= 3000 ? 22 : latency <= 6000 ? 17 : latency <= 10_000 ? 11 : latency <= 16_000 ? 5 : 0
  const loaded = check.loadedChapterCount ?? check.chapterCount ?? 0
  const declared = check.chapterCount ?? loaded
  const complete = declared > 0 && loaded >= declared
  const ratio = declared > 0 ? loaded / declared : 0
  const completeness = complete ? 20 : ratio >= 0.85 ? 12 : loaded > 0 ? 4 : 0
  const length = check.contentLength ?? 0
  const content = length >= 1200 ? 15 : length >= 500 ? 12 : length >= 120 ? 8 : 0
  const tailBonus = check.tailVerified ? 5 : 0
  const results = Math.min(5, check.resultCount ?? 0)
  const checks = (check.successes ?? 0) + (check.failures ?? 0)
  const stability = checks ? Math.round(10 * (check.successes ?? 0) / checks) : 5
  return {
    score: Math.min(100, Math.round(20 + speed + completeness + content + tailBonus + results + stability + (curated ? 5 : 0))),
    state: check.state,
    latencyMs: latency,
    chapterCount: declared,
    complete,
    consecutiveFailures: 0,
  }
}

export function shouldAutoDisableReadingSource(result: ReadingProbeResult, consecutiveFailures: number): boolean {
  if (result.state === 'available') return false
  // 检测到付费墙/原站跳转立即自动停用，零容忍
  if (result.state === 'failed' && result.kind === 'paid') return true
  if (result.state === 'failed' && ['dns', 'tls', 'notFound', 'parse', 'unsupported', 'incomplete'].includes(result.kind)) {
    return consecutiveFailures >= 2
  }
  return consecutiveFailures >= 4
}

export function formatReadingLatency(ms?: number): string {
  if (ms === undefined || !Number.isFinite(ms)) return ''
  return ms < 1000 ? `${Math.round(ms)}ms` : `${(ms / 1000).toFixed(1)}s`
}
