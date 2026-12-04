import { db } from '@/db/db'
import { TOOL_CATALOG } from './toolCatalog'

export const TOOL_VISITS_KEY = 'toolVisits'
export const TOOL_GRID_STATE_KEY = 'toolGridState'
export const PIN_DURATION_MS = 24 * 60 * 60 * 1000
export const HEAT_HALF_LIFE_MS = 14 * 24 * 60 * 60 * 1000

export interface GridItemStat {
  clicks: number
  heat: number
  lastAt: number
}

export interface GridItemPin {
  slot: number
  pinnedAt: number
  expiresAt: number
}

export interface ToolGridState {
  stats: Record<string, GridItemStat>
  pins: Record<string, GridItemPin>
}

export function toolGridId(path: string): string {
  return `tool:${path}`
}

export function subGridId(sourceId: string): string {
  return `sub:${sourceId}`
}

function visitsFrom(saved: unknown): Record<string, number> {
  if (saved == null || typeof saved !== 'object' || Array.isArray(saved)) return {}
  return Object.fromEntries(Object.entries(saved).filter(([, count]) => Number.isSafeInteger(count) && count > 0))
}

export function parseGridState(raw: unknown, legacyVisits?: unknown): ToolGridState {
  const stats: Record<string, GridItemStat> = {}
  const pins: Record<string, GridItemPin> = {}

  if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
    const obj = raw as { stats?: unknown; pins?: unknown }
    if (obj.stats && typeof obj.stats === 'object' && !Array.isArray(obj.stats)) {
      for (const [k, v] of Object.entries(obj.stats as Record<string, unknown>)) {
        if (!v || typeof v !== 'object') continue
        const s = v as Partial<GridItemStat>
        if (typeof s.clicks === 'number' && s.clicks > 0 && Number.isFinite(s.heat ?? 0)) {
          stats[k] = {
            clicks: Math.floor(s.clicks),
            heat: Math.max(0, Number(s.heat ?? s.clicks)),
            lastAt: typeof s.lastAt === 'number' && Number.isFinite(s.lastAt) ? s.lastAt : 0,
          }
        }
      }
    }
    if (obj.pins && typeof obj.pins === 'object' && !Array.isArray(obj.pins)) {
      for (const [k, v] of Object.entries(obj.pins as Record<string, unknown>)) {
        if (!v || typeof v !== 'object') continue
        const p = v as Partial<GridItemPin>
        if (
          typeof p.slot === 'number' && Number.isInteger(p.slot) && p.slot >= 0
          && typeof p.pinnedAt === 'number' && Number.isFinite(p.pinnedAt)
          && typeof p.expiresAt === 'number' && Number.isFinite(p.expiresAt)
        ) {
          pins[k] = { slot: p.slot, pinnedAt: p.pinnedAt, expiresAt: p.expiresAt }
        }
      }
    }
  }

  // 向下兼容旧版 toolVisits 计数
  for (const [path, count] of Object.entries(visitsFrom(legacyVisits))) {
    const id = toolGridId(path)
    if (!stats[id]) {
      stats[id] = { clicks: count, heat: count, lastAt: 0 }
    } else if (count > stats[id].clicks) {
      stats[id] = { ...stats[id], clicks: count, heat: Math.max(stats[id].heat, count) }
    }
  }

  return { stats, pins }
}

/** 计算给定时刻的衰减热度（14 天半衰期；短期内几乎等同点击次数，长期不用的旧项会被高频新项自然顶替） */
export function effectiveHeat(stat: GridItemStat | undefined, now: number): number {
  if (!stat || stat.heat <= 0) return 0
  if (stat.lastAt <= 0 || now <= stat.lastAt) return stat.heat
  const elapsed = now - stat.lastAt
  return stat.heat * Math.pow(0.5, elapsed / HEAT_HALF_LIFE_MS)
}

/** 返回条目当前是否处于 24 小时临时固位期内，以及剩余毫秒数 */
export function activePinRemainingMs(state: ToolGridState, itemId: string, now = Date.now()): number {
  const pin = state.pins[itemId]
  if (!pin || pin.expiresAt <= now) return 0
  return pin.expiresAt - now
}

/**
 * 统一融合网格排序算法：
 * 1. 未过期的 24 小时临时手动固位条目优先锁定目标槽位（同槽冲突时后拖入者优先，其余顺延至最近空槽）；
 * 2. 已过期的固位自动失效，归回自由竞争池；
 * 3. 所有未固位条目按实时衰减点击热度降序（平分按总点击数 → 最近访问 → 原列表稳定顺序）填入剩余空槽。
 */
export function orderGridItems<T extends { gridId: string }>(
  items: T[],
  state: ToolGridState,
  now = Date.now(),
): T[] {
  const n = items.length
  if (n <= 1) return [...items]

  const indexOf = new Map<string, number>()
  const byId = new Map<string, T>()
  items.forEach((item, i) => {
    indexOf.set(item.gridId, i)
    byId.set(item.gridId, item)
  })

  const activePins: Array<{ item: T; slot: number; pinnedAt: number }> = []
  const pinnedIds = new Set<string>()
  for (const [id, pin] of Object.entries(state.pins)) {
    if (pin.expiresAt <= now) continue
    const item = byId.get(id)
    if (!item) continue
    activePins.push({ item, slot: Math.max(0, Math.min(n - 1, pin.slot)), pinnedAt: pin.pinnedAt })
    pinnedIds.add(id)
  }

  // 后拖入者优先抢占目标槽；相同 pinnedAt 按目标槽升序
  activePins.sort((a, b) => b.pinnedAt - a.pinnedAt || a.slot - b.slot)

  const slots: Array<T | undefined> = new Array(n)
  for (const entry of activePins) {
    let target = entry.slot
    if (slots[target] !== undefined) {
      // 找离 target 最近的空槽（优先向后，再向前）
      let placed = -1
      for (let delta = 1; delta < n; delta++) {
        if (target + delta < n && slots[target + delta] === undefined) {
          placed = target + delta
          break
        }
        if (target - delta >= 0 && slots[target - delta] === undefined) {
          placed = target - delta
          break
        }
      }
      if (placed >= 0) target = placed
    }
    slots[target] = entry.item
  }

  const unpinned = items
    .filter((item) => !pinnedIds.has(item.gridId))
    .sort((a, b) => {
      const sa = state.stats[a.gridId]
      const sb = state.stats[b.gridId]
      const ha = effectiveHeat(sa, now)
      const hb = effectiveHeat(sb, now)
      if (Math.abs(hb - ha) > 1e-6) return hb - ha
      const ca = sa?.clicks ?? 0
      const cb = sb?.clicks ?? 0
      if (cb !== ca) return cb - ca
      const la = sa?.lastAt ?? 0
      const lb = sb?.lastAt ?? 0
      if (lb !== la) return lb - la
      return (indexOf.get(a.gridId) ?? 0) - (indexOf.get(b.gridId) ?? 0)
    })

  let cursor = 0
  for (let i = 0; i < n; i++) {
    if (slots[i] === undefined) {
      slots[i] = unpinned[cursor++]
    }
  }

  return slots as T[]
}

/** 保留既有导出函数签名，向下兼容单测与调用方 */
export function orderTools<T extends { to: string }>(tools: T[], saved: unknown): T[] {
  const visits = visitsFrom(saved)
  return [...tools].sort((a, b) => (visits[b.to] ?? 0) - (visits[a.to] ?? 0))
}

export async function recordGridVisit(gridId: string, now = Date.now()): Promise<void> {
  await db.transaction('rw', db.settings, async () => {
    const [gridRow, visitsRow] = await Promise.all([
      db.settings.get(TOOL_GRID_STATE_KEY),
      db.settings.get(TOOL_VISITS_KEY),
    ])
    const state = parseGridState(gridRow?.value, visitsRow?.value)
    const cur = state.stats[gridId]
    const decayed = effectiveHeat(cur, now)
    state.stats[gridId] = {
      clicks: Math.min(Number.MAX_SAFE_INTEGER, (cur?.clicks ?? 0) + 1),
      heat: decayed + 1,
      lastAt: now,
    }
    // 顺手清理已过期固位，保持存储紧凑
    for (const [k, pin] of Object.entries(state.pins)) {
      if (pin.expiresAt <= now) delete state.pins[k]
    }
    await db.settings.put({ key: TOOL_GRID_STATE_KEY, value: state })

    if (gridId.startsWith('tool:')) {
      const path = gridId.slice(5)
      const visits = visitsFrom(visitsRow?.value)
      visits[path] = Math.min(Number.MAX_SAFE_INTEGER, (visits[path] ?? 0) + 1)
      await db.settings.put({ key: TOOL_VISITS_KEY, value: visits })
    }
  })
}

export async function recordToolVisit(path: string): Promise<void> {
  if (!TOOL_CATALOG.some((tool) => tool.to === path)) return
  await recordGridVisit(toolGridId(path))
}

/** 拖拽换位：把指定条目临时固定在目标槽位 24 小时 */
export async function pinGridItemForOneDay(gridId: string, slot: number, now = Date.now()): Promise<void> {
  const safeSlot = Math.max(0, Math.floor(slot))
  await db.transaction('rw', db.settings, async () => {
    const [gridRow, visitsRow] = await Promise.all([
      db.settings.get(TOOL_GRID_STATE_KEY),
      db.settings.get(TOOL_VISITS_KEY),
    ])
    const state = parseGridState(gridRow?.value, visitsRow?.value)
    for (const [k, pin] of Object.entries(state.pins)) {
      if (pin.expiresAt <= now) delete state.pins[k]
    }
    state.pins[gridId] = {
      slot: safeSlot,
      pinnedAt: now,
      expiresAt: now + PIN_DURATION_MS,
    }
    await db.settings.put({ key: TOOL_GRID_STATE_KEY, value: state })
  })
}

/** 手动取消某条目的 24 小时临时固位，立即恢复按频率竞争排序 */
export async function unpinGridItem(gridId: string): Promise<void> {
  await db.transaction('rw', db.settings, async () => {
    const [gridRow, visitsRow] = await Promise.all([
      db.settings.get(TOOL_GRID_STATE_KEY),
      db.settings.get(TOOL_VISITS_KEY),
    ])
    const state = parseGridState(gridRow?.value, visitsRow?.value)
    if (!(gridId in state.pins)) return
    delete state.pins[gridId]
    await db.settings.put({ key: TOOL_GRID_STATE_KEY, value: state })
  })
}
