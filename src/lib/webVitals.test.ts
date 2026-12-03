// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from 'vitest'
import { clearWebVitals, loadWebVitalsSnapshot, recordWebVital } from './webVitals'

describe('webVitals 本地性能观测', () => {
  beforeEach(() => {
    clearWebVitals()
  })

  it('记录 INP / LCP / CLS 并追踪最差 INP 与路由', () => {
    recordWebVital({ name: 'INP', value: 84.4, rating: 'good', route: '/today', at: 1000 })
    recordWebVital({ name: 'INP', value: 236.8, rating: 'needs-improvement', route: '/docs/abc', at: 2000 })
    recordWebVital({ name: 'INP', value: 64.2, rating: 'good', route: '/tasks', at: 3000 })
    recordWebVital({ name: 'CLS', value: 0.01234, rating: 'good', route: '/today', at: 4000 })

    const snap = loadWebVitalsSnapshot()
    expect(snap.latest.INP).toMatchObject({ value: 64, rating: 'good', route: '/tasks' })
    expect(snap.worstInp).toMatchObject({ value: 237, rating: 'needs-improvement', route: '/docs/abc' })
    expect(snap.latest.CLS).toMatchObject({ value: 0.012, rating: 'good' })
    expect(snap.recent).toHaveLength(4)
  })

  it('recent 列表上限 30 条且 clearWebVitals 清空', () => {
    for (let i = 0; i < 40; i++) {
      recordWebVital({ name: 'INP', value: 50 + i, rating: 'good', route: '/today', at: i })
    }
    expect(loadWebVitalsSnapshot().recent).toHaveLength(30)
    clearWebVitals()
    expect(loadWebVitalsSnapshot().recent).toHaveLength(0)
    expect(loadWebVitalsSnapshot().worstInp).toBeUndefined()
  })
})
