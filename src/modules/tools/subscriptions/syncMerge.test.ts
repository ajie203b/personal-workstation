import { describe, expect, it } from 'vitest'
import { buildSubscriptionsSyncFile, mergeSubscriptionsSync, parseSubscriptionsSyncFile } from './syncMerge'
import type { RssSource } from './types'

function makeSource(id: string, name: string, updatedAt: number): RssSource {
  return {
    id,
    name,
    url: `https://example.org/${id}`,
    enabled: true,
    kind: 'webview',
    singleUrl: true,
    enableJs: true,
    allowInjectJs: false,
    compatStatus: 'full',
    createdAt: 100,
    updatedAt,
  }
}

describe('subscriptions syncMerge', () => {
  it('按 updatedAt 合并源与市场，尊重墓碑删除并合并网格点击热度与固位', () => {
    const local = {
      sources: [makeSource('s1', '本地新版', 300), makeSource('s2', '待删源', 150)],
      markets: [{ id: 'm1', name: '本地市场', url: 'https://m1.example.org', createdAt: 10, updatedAt: 200 }],
      gridOrder: {
        stats: { 'tool:/tools/pdf': { clicks: 5, heat: 4.5, lastAt: 200 } },
        pins: { 'sub:s1': { slot: 0, pinnedAt: 100, expiresAt: 1000 } },
      },
      tombstones: [{ id: 's3', ts: 250 }],
    }
    const remote = buildSubscriptionsSyncFile('kairos', {
      sources: [makeSource('s1', '远端旧版', 200), makeSource('s3', '远端被删', 200), makeSource('s4', '远端新增', 280)],
      markets: [{ id: 'm1', name: '远端新版', url: 'https://m1.example.org/v2', createdAt: 10, updatedAt: 260 }],
      gridOrder: {
        stats: { 'tool:/tools/pdf': { clicks: 8, heat: 7.2, lastAt: 250 } },
        pins: { 'sub:s1': { slot: 2, pinnedAt: 300, expiresAt: 1200 } },
      },
      tombstones: [{ id: 's2', ts: 220 }],
    })

    const parsed = parseSubscriptionsSyncFile(JSON.stringify(remote))
    expect(parsed).not.toBeNull()

    const merged = mergeSubscriptionsSync(local, parsed)
    expect(merged.sources.map((s) => `${s.id}:${s.name}`).sort()).toEqual(['s1:本地新版', 's4:远端新增'])
    expect(merged.markets).toHaveLength(1)
    expect(merged.markets[0].name).toBe('远端新版')
    expect(merged.gridOrder?.stats['tool:/tools/pdf'].clicks).toBe(8)
    expect(merged.gridOrder?.pins['sub:s1'].slot).toBe(2)
  })
})
