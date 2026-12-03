import { db } from '@/db/db'

/**
 * 坚果云 WebDAV 30 分钟请求配额保护：
 * 坚果云免费版每 30 分钟限制 600 次请求（且同账号跨设备共享配额）。
 * - 批量附件同步（priority='bulk'）在达到 360 次软上限时暂停，把剩余额度留给核心元数据与其他设备；
 * - 核心同步 / 单次按需读取（priority='core'）在达到 520 次硬上限或服务端 429 冷却期内熔断，避免触发封禁。
 */
export const WEBDAV_QUOTA_KEY = 'webdavRequestWindow'
export const JIANGUOYUN_WINDOW_MS = 30 * 60 * 1000
export const JIANGUOYUN_BULK_SOFT_LIMIT = 360
export const JIANGUOYUN_CORE_HARD_LIMIT = 520
const RATE_LIMIT_COOLDOWN_MS = 15 * 60 * 1000

export type WebdavRequestPriority = 'core' | 'bulk'

export interface WebdavQuotaState {
  timestamps: number[]
  cooldownUntil?: number
}

let cachedState: WebdavQuotaState | null = null
let persistTimer: ReturnType<typeof setTimeout> | undefined

export function isJianguoyunUrl(url: string): boolean {
  try {
    const host = new URL(url).hostname.toLowerCase()
    return host === 'dav.jianguoyun.com' || host.endsWith('.jianguoyun.com')
  } catch {
    return false
  }
}

function prune(state: WebdavQuotaState, now: number): WebdavQuotaState {
  const cutoff = now - JIANGUOYUN_WINDOW_MS
  const timestamps = state.timestamps.filter((t) => Number.isFinite(t) && t > cutoff && t <= now + 60_000)
  const cooldownUntil = state.cooldownUntil && state.cooldownUntil > now ? state.cooldownUntil : undefined
  return { timestamps, cooldownUntil }
}

async function loadState(now: number): Promise<WebdavQuotaState> {
  if (!cachedState) {
    try {
      const row = await db.settings.get(WEBDAV_QUOTA_KEY)
      const val = row?.value as Partial<WebdavQuotaState> | undefined
      cachedState = {
        timestamps: Array.isArray(val?.timestamps) ? val.timestamps.filter((n): n is number => typeof n === 'number') : [],
        cooldownUntil: typeof val?.cooldownUntil === 'number' ? val.cooldownUntil : undefined,
      }
    } catch {
      cachedState = { timestamps: [] }
    }
  }
  cachedState = prune(cachedState, now)
  return cachedState
}

function schedulePersist(state: WebdavQuotaState): void {
  if (persistTimer) return
  persistTimer = setTimeout(() => {
    persistTimer = undefined
    void db.settings.put({ key: WEBDAV_QUOTA_KEY, value: state }).catch(() => undefined)
  }, 500)
}

export async function consumeWebdavQuota(
  url: string,
  priority: WebdavRequestPriority = 'core',
  now = Date.now(),
): Promise<void> {
  if (!isJianguoyunUrl(url)) return
  const state = await loadState(now)
  if (state.cooldownUntil && state.cooldownUntil > now) {
    const waitMin = Math.max(1, Math.ceil((state.cooldownUntil - now) / 60_000))
    throw new Error(`坚果云限流保护中，请约 ${waitMin} 分钟后再试`)
  }
  const limit = priority === 'bulk' ? JIANGUOYUN_BULK_SOFT_LIMIT : JIANGUOYUN_CORE_HARD_LIMIT
  if (state.timestamps.length >= limit) {
    const oldest = state.timestamps[0] ?? now
    const waitMin = Math.max(1, Math.ceil((oldest + JIANGUOYUN_WINDOW_MS - now) / 60_000))
    throw new Error(
      priority === 'bulk'
        ? `最近 30 分钟同步请求已达 ${state.timestamps.length} 次（为同账号预留配额，已暂停批量附件传输，约 ${waitMin} 分钟后恢复）`
        : `坚果云最近 30 分钟请求已接近上限（${state.timestamps.length}/600），约 ${waitMin} 分钟后自动恢复`,
    )
  }
  state.timestamps.push(now)
  cachedState = state
  schedulePersist(state)
}

export async function markWebdavRateLimited(url: string, now = Date.now()): Promise<void> {
  if (!isJianguoyunUrl(url)) return
  const state = await loadState(now)
  state.cooldownUntil = now + RATE_LIMIT_COOLDOWN_MS
  cachedState = state
  await db.settings.put({ key: WEBDAV_QUOTA_KEY, value: state }).catch(() => undefined)
}

export async function inspectWebdavQuota(url: string, now = Date.now()): Promise<{
  enforced: boolean
  used: number
  softLimit: number
  hardLimit: number
  cooldownUntil?: number
}> {
  if (!isJianguoyunUrl(url)) {
    return { enforced: false, used: 0, softLimit: JIANGUOYUN_BULK_SOFT_LIMIT, hardLimit: JIANGUOYUN_CORE_HARD_LIMIT }
  }
  const state = await loadState(now)
  return {
    enforced: true,
    used: state.timestamps.length,
    softLimit: JIANGUOYUN_BULK_SOFT_LIMIT,
    hardLimit: JIANGUOYUN_CORE_HARD_LIMIT,
    cooldownUntil: state.cooldownUntil,
  }
}

/** 仅供测试重置内存缓存 */
export function resetWebdavQuotaCacheForTest(): void {
  cachedState = null
  if (persistTimer) {
    clearTimeout(persistTimer)
    persistTimer = undefined
  }
}
