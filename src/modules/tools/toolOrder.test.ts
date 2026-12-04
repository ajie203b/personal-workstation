import { describe, expect, it } from 'vitest'
import {
  HEAT_HALF_LIFE_MS,
  PIN_DURATION_MS,
  orderGridItems,
  orderTools,
  parseGridState,
  type ToolGridState,
} from './toolOrder'

describe('toolOrder', () => {
  it('按使用频次排序，同频次保持目录顺序，忽略旧手动数据', () => {
    const tools = [{ to: 'a' }, { to: 'b' }, { to: 'new' }]
    expect(orderTools(tools, { b: 3, removed: 99, new: 'invalid' })).toEqual([{ to: 'b' }, { to: 'a' }, { to: 'new' }])
    expect(orderTools(tools, ['b', 'a'])).toEqual(tools)
    expect(orderTools(tools, null)).toEqual(tools)
  })

  it('拖拽移动后 24 小时内固定在目标槽位，到期后自动恢复按频率竞争排序', () => {
    const t0 = 1_700_000_000_000
    const items = [
      { gridId: 'tool:a' },
      { gridId: 'tool:b' },
      { gridId: 'sub:c' },
      { gridId: 'sub:d' },
    ]
    const state: ToolGridState = {
      stats: {
        'tool:a': { clicks: 20, heat: 20, lastAt: t0 },
        'tool:b': { clicks: 10, heat: 10, lastAt: t0 },
        'sub:c': { clicks: 1, heat: 1, lastAt: t0 },
      },
      pins: {
        // 把低频项 sub:c 拖到第 0 格，固位 24 小时
        'sub:c': { slot: 0, pinnedAt: t0, expiresAt: t0 + PIN_DURATION_MS },
      },
    }

    // 12 小时内：sub:c 稳占第 0 格，其余按频率填满后续空位
    const duringPin = orderGridItems(items, state, t0 + 12 * 3600 * 1000)
    expect(duringPin.map((x) => x.gridId)).toEqual(['sub:c', 'tool:a', 'tool:b', 'sub:d'])

    // 超过 24 小时：固位过期，sub:c 回到频率排位，被高频的 tool:a / tool:b 顶替
    const afterPin = orderGridItems(items, state, t0 + PIN_DURATION_MS + 1)
    expect(afterPin.map((x) => x.gridId)).toEqual(['tool:a', 'tool:b', 'sub:c', 'sub:d'])
  })

  it('长期不用的旧高频项热度衰减后会被近期高频项自然替换', () => {
    const t0 = 1_700_000_000_000
    const items = [{ gridId: 'old' }, { gridId: 'fresh' }]
    const state: ToolGridState = {
      stats: {
        // 42 天前点过 20 次（经过 3 个半衰期，有效热度 ≈ 2.5）
        old: { clicks: 20, heat: 20, lastAt: t0 - 3 * HEAT_HALF_LIFE_MS },
        // 今天刚点过 6 次（有效热度 = 6）
        fresh: { clicks: 6, heat: 6, lastAt: t0 },
      },
      pins: {},
    }
    const ordered = orderGridItems(items, state, t0)
    expect(ordered.map((x) => x.gridId)).toEqual(['fresh', 'old'])
  })

  it('兼容迁移旧版 toolVisits 计数', () => {
    const parsed = parseGridState(null, { '/tools/pdf': 9 })
    expect(parsed.stats['tool:/tools/pdf']?.clicks).toBe(9)
  })
})
