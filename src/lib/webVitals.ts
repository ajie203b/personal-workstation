export type VitalName = 'INP' | 'LCP' | 'CLS'
export type VitalRating = 'good' | 'needs-improvement' | 'poor'

export interface VitalRecord {
  name: VitalName
  value: number
  rating: VitalRating
  route: string
  at: number
}

export interface WebVitalsSnapshot {
  /** 按指标保留最新一次与最差一次 */
  latest: Partial<Record<VitalName, VitalRecord>>
  worstInp?: VitalRecord
  recent: VitalRecord[]
}

const STORAGE_KEY = 'kairos.webVitals.v1'
const MAX_RECENT = 30
let initialized = false

function readHashRoute(): string {
  if (typeof window === 'undefined') return '/'
  const raw = window.location.hash.replace(/^#/, '')
  return (raw.split('?')[0] || '/').slice(0, 64)
}

export function loadWebVitalsSnapshot(): WebVitalsSnapshot {
  try {
    const raw = localStorage.getItem(STORAGE_KEY)
    if (!raw) return { latest: {}, recent: [] }
    const parsed = JSON.parse(raw) as Partial<WebVitalsSnapshot>
    return {
      latest: parsed.latest && typeof parsed.latest === 'object' ? parsed.latest : {},
      worstInp: parsed.worstInp,
      recent: Array.isArray(parsed.recent) ? parsed.recent.slice(-MAX_RECENT) : [],
    }
  } catch {
    return { latest: {}, recent: [] }
  }
}

function saveSnapshot(snap: WebVitalsSnapshot) {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(snap))
  } catch {
    /* 存储受限时静默忽略 */
  }
}

export function recordWebVital(sample: Omit<VitalRecord, 'at' | 'route'> & { route?: string; at?: number }): WebVitalsSnapshot {
  const entry: VitalRecord = {
    name: sample.name,
    value: sample.name === 'CLS' ? Math.round(sample.value * 1000) / 1000 : Math.round(sample.value),
    rating: sample.rating,
    route: sample.route ?? readHashRoute(),
    at: sample.at ?? Date.now(),
  }
  const snap = loadWebVitalsSnapshot()
  snap.latest[entry.name] = entry
  if (entry.name === 'INP' && (!snap.worstInp || entry.value >= snap.worstInp.value)) {
    snap.worstInp = entry
  }
  snap.recent = [...snap.recent.slice(-(MAX_RECENT - 1)), entry]
  saveSnapshot(snap)
  if (typeof window !== 'undefined') {
    ;(window as unknown as { __kairosVitals?: WebVitalsSnapshot }).__kairosVitals = snap
  }
  return snap
}

export function clearWebVitals(): void {
  try {
    localStorage.removeItem(STORAGE_KEY)
  } catch {
    /* ignore */
  }
  if (typeof window !== 'undefined') {
    ;(window as unknown as { __kairosVitals?: WebVitalsSnapshot }).__kairosVitals = { latest: {}, recent: [] }
  }
}

/**
 * 在主线程空闲后动态加载 web-vitals，零首屏开销采集真实设备 INP / LCP / CLS。
 * 采集结果仅保存在本机 localStorage（不上报任何外部服务器），便于在「设置」或真机控制台核查 INP ≤ 200ms。
 */
export function initWebVitals(): void {
  if (initialized || typeof window === 'undefined') return
  initialized = true
  const start = () => {
    void import('web-vitals')
      .then(({ onINP, onLCP, onCLS }) => {
        onINP((m) => recordWebVital({ name: 'INP', value: m.value, rating: m.rating }), { reportAllChanges: true })
        onLCP((m) => recordWebVital({ name: 'LCP', value: m.value, rating: m.rating }))
        onCLS((m) => recordWebVital({ name: 'CLS', value: m.value, rating: m.rating }))
      })
      .catch(() => {
        /* 非浏览器或不支持 PerformanceObserver 时忽略 */
      })
  }
  if (typeof window.requestIdleCallback === 'function') {
    window.requestIdleCallback(start, { timeout: 3000 })
  } else {
    window.setTimeout(start, 1200)
  }
}
