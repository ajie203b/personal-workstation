import type { Tombstone } from '@/db/db'
import type { RssMarket, RssSource } from './types'
import type { ToolGridState } from '../toolOrder'

export const SUBSCRIPTIONS_SYNC_FILE = 'rss-sources-sync.json'
export const SUBSCRIPTIONS_SYNC_KIND = 'kairos-rss-sources'
export const SUBSCRIPTIONS_SYNC_VERSION = 1

export interface SubscriptionsSyncFile {
  app: string
  kind: typeof SUBSCRIPTIONS_SYNC_KIND
  version: number
  exportedAt: string
  sources: RssSource[]
  markets: RssMarket[]
  gridOrder?: ToolGridState
  tombstones: Tombstone[]
}

export interface SubscriptionsLocalState {
  sources: RssSource[]
  markets: RssMarket[]
  gridOrder?: ToolGridState
  tombstones: Tombstone[]
}

export interface SubscriptionsMergeResult {
  sources: RssSource[]
  markets: RssMarket[]
  gridOrder?: ToolGridState
  tombstones: Tombstone[]
}

function mergeTombstones(...lists: Tombstone[][]): Tombstone[] {
  const map = new Map<string, Tombstone>()
  for (const list of lists) {
    for (const t of list) {
      if (!t || typeof t.id !== 'string' || typeof t.ts !== 'number') continue
      const cur = map.get(t.id)
      if (!cur || t.ts > cur.ts) map.set(t.id, t)
    }
  }
  return [...map.values()]
}

function mergeByUpdatedAt<T extends { id: string; updatedAt: number }>(
  local: T[],
  remote: T[],
  tombMap: Map<string, number>,
): T[] {
  const map = new Map<string, T>()
  for (const item of [...local, ...remote]) {
    if (!item || typeof item.id !== 'string') continue
    const delTs = tombMap.get(item.id)
    if (delTs !== undefined && delTs >= (item.updatedAt ?? 0)) continue
    const cur = map.get(item.id)
    if (!cur || (item.updatedAt ?? 0) > (cur.updatedAt ?? 0)) {
      map.set(item.id, item)
    }
  }
  return [...map.values()]
}

function mergeGridOrder(local?: ToolGridState, remote?: ToolGridState): ToolGridState | undefined {
  if (!local && !remote) return undefined
  if (!local) return remote
  if (!remote) return local

  const stats: ToolGridState['stats'] = { ...local.stats }
  for (const [key, r] of Object.entries(remote.stats ?? {})) {
    const l = stats[key]
    if (!l) {
      stats[key] = r
    } else {
      stats[key] = {
        clicks: Math.max(l.clicks, r.clicks),
        heat: l.lastAt >= r.lastAt ? Math.max(l.heat, r.heat) : Math.max(r.heat, l.heat),
        lastAt: Math.max(l.lastAt, r.lastAt),
      }
    }
  }

  const pins: ToolGridState['pins'] = { ...local.pins }
  for (const [key, r] of Object.entries(remote.pins ?? {})) {
    const l = pins[key]
    if (!l || r.pinnedAt > l.pinnedAt) {
      pins[key] = r
    }
  }

  return { stats, pins }
}

/** 仅同步订阅源配置与网格偏好，严禁包含任何 Cookie、LocalStorage 或缓存正文 */
export function mergeSubscriptionsSync(
  local: SubscriptionsLocalState,
  remote: SubscriptionsSyncFile | null,
): SubscriptionsMergeResult {
  if (!remote) {
    const tombMap = new Map(local.tombstones.map((t) => [t.id, t.ts]))
    return {
      sources: mergeByUpdatedAt(local.sources, [], tombMap),
      markets: mergeByUpdatedAt(local.markets, [], tombMap),
      gridOrder: local.gridOrder,
      tombstones: [],
    }
  }

  const allTombs = mergeTombstones(local.tombstones, remote.tombstones ?? [])
  const tombMap = new Map(allTombs.map((t) => [t.id, t.ts]))

  const sources = mergeByUpdatedAt(local.sources, remote.sources ?? [], tombMap)
  const markets = mergeByUpdatedAt(local.markets, remote.markets ?? [], tombMap)
  const gridOrder = mergeGridOrder(local.gridOrder, remote.gridOrder)

  const relevantIds = new Set<string>([
    ...local.sources.map((s) => s.id),
    ...(remote.sources ?? []).map((s) => s.id),
    ...local.markets.map((m) => m.id),
    ...(remote.markets ?? []).map((m) => m.id),
    ...(remote.tombstones ?? []).map((t) => t.id),
  ])
  const tombstones = allTombs.filter((t) => relevantIds.has(t.id))

  return { sources, markets, gridOrder, tombstones }
}

export function buildSubscriptionsSyncFile(
  app: string,
  state: SubscriptionsMergeResult,
): SubscriptionsSyncFile {
  return {
    app,
    kind: SUBSCRIPTIONS_SYNC_KIND,
    version: SUBSCRIPTIONS_SYNC_VERSION,
    exportedAt: new Date().toISOString(),
    sources: state.sources,
    markets: state.markets,
    gridOrder: state.gridOrder,
    tombstones: state.tombstones,
  }
}

export function parseSubscriptionsSyncFile(rawText: string): SubscriptionsSyncFile | null {
  try {
    const data = JSON.parse(rawText) as Partial<SubscriptionsSyncFile>
    if (!data || data.kind !== SUBSCRIPTIONS_SYNC_KIND || !Array.isArray(data.sources)) return null
    return {
      app: typeof data.app === 'string' ? data.app : 'kairos',
      kind: SUBSCRIPTIONS_SYNC_KIND,
      version: typeof data.version === 'number' ? data.version : 1,
      exportedAt: typeof data.exportedAt === 'string' ? data.exportedAt : new Date().toISOString(),
      sources: data.sources,
      markets: Array.isArray(data.markets) ? data.markets : [],
      gridOrder: data.gridOrder,
      tombstones: Array.isArray(data.tombstones) ? data.tombstones : [],
    }
  } catch {
    return null
  }
}
