import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type RefObject } from 'react'
import type { DocSettings } from '@/db/db'
import type { FlowDoc } from '../flowDoc'

export function offsetIndex(offsets: readonly number[], y: number): number {
  let low = 0
  let high = offsets.length - 1
  while (low < high) {
    const mid = Math.ceil((low + high) / 2)
    if (offsets[mid] <= y) low = mid
    else high = mid - 1
  }
  return Math.max(0, Math.min(low, offsets.length - 2))
}

// Keep the browser's physical scroll range within its layout limits.
export const MAX_FLOW_TRACK = 8_000_000

export function flowTrackOrigin(total: number, y: number, current: number) {
  const maxOrigin = Math.max(0, total - MAX_FLOW_TRACK)
  const safeOrigin = Math.min(current, maxOrigin)
  const local = y - safeOrigin
  if ((local < MAX_FLOW_TRACK / 8 && safeOrigin > 0) ||
      (local > MAX_FLOW_TRACK * 7 / 8 && safeOrigin < maxOrigin)) {
    return Math.min(maxOrigin, Math.max(0, Math.round(y - MAX_FLOW_TRACK / 2)))
  }
  return safeOrigin
}

interface FlowRange { lo: number; hi: number; origin: number }
interface FlowAnchor { index: number; local: number; y: number }

function boundsAt(offsets: readonly number[], y: number, height: number) {
  return {
    lo: Math.max(0, offsetIndex(offsets, y) - 1),
    hi: Math.min(offsets.length - 1, offsetIndex(offsets, y + height) + 3),
  }
}

export function useFlowWindow(flow: FlowDoc, settings: DocSettings, scrollRef: RefObject<HTMLDivElement>) {
  const enabled = flow.segments.length > 8
  const track = useRef<HTMLDivElement>(null)
  const group = useRef<HTMLDivElement>(null)
  const [width, setWidth] = useState(0)
  const [range, setRange] = useState<FlowRange>({ lo: 0, hi: Math.min(4, flow.segments.length), origin: 0 })
  const committed = useRef<{ range: FlowRange; offsets: readonly number[]; layoutKey: string }>()
  const nextRange = useRef(range)
  const pending = useRef<FlowAnchor>()
  const lastAnchor = useRef<FlowAnchor>()
  const { fontSize, leading, widthPct } = settings
  const layoutKey = [width, fontSize, leading, widthPct].join('/')
  const [measurement, setMeasurement] = useState<{ key: string; heights: ReadonlyMap<number, number> }>()
  const measurementRef = useRef(measurement)
  const domHeights = useRef(new Map<number, number>())
  const domHeightsKey = useRef(layoutKey)
  const measures = measurement?.key === layoutKey ? measurement.heights : undefined
  const offsets = useMemo(() => {
    if (!enabled) return []
    const result = [0]
    const perLine = Math.max(8, (width || 600) / (fontSize * (flow.format === 'txt' ? 0.9 : 0.8)))
    flow.segments.forEach((seg, i) => {
      const chars = seg.charCount ?? (seg.text.length || 1700)
      const lines = seg.lineCount ?? Math.ceil(chars / 70)
      const spacing = i && !seg.continuation ? 84 : 0
      const estimate = (Math.max(lines, chars / perLine) + lines * 0.35) * fontSize * leading + spacing
      result.push(result[i] + (measures?.get(i) ?? Math.max(96, Math.ceil(estimate))))
    })
    return result
  }, [enabled, flow, width, fontSize, leading, measures])
  const total = offsets.at(-1) ?? 0
  // A responsive layout can put the existing window millions of pixels beyond
  // its old rail. Recenter in the same commit as those new estimates.
  const view = useMemo(() => {
    const origin = flowTrackOrigin(total, offsets[range.lo] ?? 0, range.origin)
    return origin === range.origin ? range : { ...range, origin }
  }, [offsets, range, total])

  const base = useCallback(() => {
    const el = track.current
    const container = scrollRef.current
    if (!el || !container) return 0
    return el.getBoundingClientRect().top - container.getBoundingClientRect().top + container.scrollTop
  }, [scrollRef])

  const readPosition = useCallback((probe = 0): FlowAnchor | undefined => {
    const container = scrollRef.current
    const rendered = committed.current
    if (!container || !rendered || !group.current) return
    const point = container.getBoundingClientRect().top + probe
    const y = container.scrollTop - base() + rendered.range.origin + probe
    // The mounted rows already have their real heights, even before ResizeObserver runs.
    for (const row of group.current.children) {
      const rect = row.getBoundingClientRect()
      if (!(row instanceof HTMLElement) || rect.height <= 0 || point < rect.top || point >= rect.bottom) continue
      const index = Number(row.dataset.flowRow)
      const local = point - rect.top
      return { index, local, y: rendered.offsets[index] + local }
    }
    return { index: -1, local: 0, y }
  }, [base, scrollRef])

  const requestRange = useCallback((next: FlowRange, anchor: FlowAnchor) => {
    const previous = nextRange.current
    if (previous.lo === next.lo && previous.hi === next.hi && previous.origin === next.origin) return false
    pending.current = anchor
    nextRange.current = next
    setRange(next)
    return true
  }, [])

  const refreshRange = useCallback(() => {
    const container = scrollRef.current
    const rendered = committed.current
    const anchor = readPosition()
    if (!enabled || !container || !rendered || !anchor || pending.current) return
    if (anchor.index >= 0) lastAnchor.current = anchor
    const { offsets: current, range: view } = rendered
    const origin = flowTrackOrigin(current.at(-1) ?? 0, anchor.y, view.origin)
    const bounds = boundsAt(current, anchor.y, container.clientHeight)
    if (anchor.index >= 0) {
      bounds.lo = Math.min(bounds.lo, Math.max(0, anchor.index - 1))
      bounds.hi = Math.max(bounds.hi, Math.min(flow.segments.length, anchor.index + 2))
      // Before a large row is measured, its physical pixel can lie beyond its estimate.
      if (anchor.y >= current[anchor.index + 1]) {
        bounds.lo = Math.max(0, anchor.index - 1)
        bounds.hi = Math.min(flow.segments.length, anchor.index + 3)
      }
    }
    requestRange({ ...bounds, origin }, anchor)
  }, [enabled, flow.segments.length, readPosition, requestRange, scrollRef])

  useLayoutEffect(() => {
    const container = scrollRef.current
    const before = committed.current
    committed.current = { range: view, offsets, layoutKey }
    nextRange.current = view
    if (!enabled || !container) return
    const anchor = pending.current ?? (before && before.layoutKey !== layoutKey ? lastAnchor.current : undefined)
    pending.current = undefined
    if (anchor) {
      if (anchor.index >= 0) lastAnchor.current = anchor
      const row = anchor.index < 0 ? null : group.current?.querySelector<HTMLElement>('[data-flow-row="' + anchor.index + '"]')
      if (row) {
        container.scrollTop += row.getBoundingClientRect().top - container.getBoundingClientRect().top + anchor.local
      } else {
        container.scrollTop = Math.max(0, base() + anchor.y - view.origin)
      }
    } else if (before && (before.offsets !== offsets || before.range.origin !== view.origin) && container.scrollTop > 0) {
      // Moving the whole group shifts every mounted row by the same amount.
      const delta = offsets[view.lo] - before.offsets[before.range.lo] - view.origin + before.range.origin
      if (delta) container.scrollTop += delta
    }
    const frame = requestAnimationFrame(refreshRange)
    return () => cancelAnimationFrame(frame)
  }, [base, enabled, layoutKey, offsets, view, refreshRange, scrollRef])

  useEffect(() => {
    const container = scrollRef.current
    const el = track.current
    if (!enabled || !container || !el) return
    let frame = 0
    const schedule = () => {
      if (!frame) frame = requestAnimationFrame(() => { frame = 0; refreshRange() })
    }
    const observeWidth = () => {
      setWidth(el.clientWidth)
      schedule()
    }
    container.addEventListener('scroll', schedule, { passive: true })
    const observer = typeof ResizeObserver === 'undefined' ? undefined : new ResizeObserver(observeWidth)
    observer?.observe(container)
    observer?.observe(el)
    observeWidth()
    return () => { container.removeEventListener('scroll', schedule); observer?.disconnect(); cancelAnimationFrame(frame) }
  }, [enabled, refreshRange, scrollRef])

  useLayoutEffect(() => {
    if (!enabled || !group.current) return
    if (domHeightsKey.current !== layoutKey) {
      domHeights.current.clear()
      domHeightsKey.current = layoutKey
    } else {
      for (const idx of domHeights.current.keys()) {
        if (idx < range.lo || idx >= range.hi) domHeights.current.delete(idx)
      }
    }
    const rows = Array.from(group.current.children) as HTMLElement[]
    const measure = () => {
      const old = measurementRef.current
      const before = old?.key === layoutKey ? old.heights : undefined
      const anchorIndex = lastAnchor.current?.index ?? -1
      let aboveDelta = 0
      let heights: Map<number, number> | undefined
      for (const row of rows) {
        const index = Number(row.dataset.flowRow)
        const height = Math.ceil(row.getBoundingClientRect().height)
        if (height <= 0) continue
        const prevDom = domHeights.current.get(index)
        if (prevDom !== undefined && prevDom !== height && index < anchorIndex) {
          aboveDelta += height - prevDom
        }
        domHeights.current.set(index, height)
        if (row.firstElementChild?.hasAttribute('data-flow-loading')) continue
        if (before?.get(index) === height) continue
        heights ??= new Map(before)
        heights.set(index, height)
      }
      if (aboveDelta && scrollRef.current && scrollRef.current.scrollTop > 0) {
        scrollRef.current.scrollTop = Math.max(0, scrollRef.current.scrollTop + aboveDelta)
      }
      if (!heights) return
      const next = { key: layoutKey, heights }
      measurementRef.current = next
      setMeasurement(next)
    }
    measure()
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(measure)
    rows.forEach((row) => observer?.observe(row))
    return () => observer?.disconnect()
  }, [enabled, layoutKey, range, scrollRef])

  const reveal = useCallback((index: number) => {
    const container = scrollRef.current
    const rendered = committed.current
    if (!enabled || !container || !rendered || rendered.offsets[index + 1] === undefined) return
    const y = rendered.offsets[index]
    const origin = flowTrackOrigin(rendered.offsets.at(-1) ?? 0, y, rendered.range.origin)
    const row = group.current?.querySelector<HTMLElement>('[data-flow-row="' + index + '"]')
    if (row && origin === rendered.range.origin) {
      container.scrollTop += row.getBoundingClientRect().top - container.getBoundingClientRect().top
      return
    }
    const bounds = boundsAt(rendered.offsets, y, container.clientHeight)
    if (!requestRange({ ...bounds, origin }, { index, local: 0, y })) {
      container.scrollTop = Math.max(0, base() + y - origin)
    }
  }, [base, enabled, requestRange, scrollRef])

  const indexAt = useCallback((probe: number) => {
    const position = readPosition(probe)
    if (!position) return 0
    return position.index >= 0 ? position.index : offsetIndex(committed.current?.offsets ?? [], position.y)
  }, [readPosition])

  return {
    enabled, track, group, offsets, reveal, indexAt, base,
    origin: view.origin, groupTop: (offsets[view.lo] ?? 0) - view.origin,
    trackHeight: Math.max(0, Math.min(MAX_FLOW_TRACK, total - view.origin)),
    lo: enabled ? range.lo : 0, hi: enabled ? range.hi : flow.segments.length,
  }
}
