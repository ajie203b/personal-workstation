import { useCallback, useEffect, useLayoutEffect, useRef, useState, type MutableRefObject, type RefObject } from 'react'
import type { Annotation } from '@/db/db'
import type { FlowDoc, FlowSegment } from '../flowDoc'
import type { FlowSelectionInfo } from '../FlowReader'
import { MAX_MATCHES, clearFindMarks, countNormalizedMatches, highlightDomMatches, normalizeQuery, normalizeSearchText, setActiveFindMark } from './docFind'
import { collectTextAnchors } from './textAnchors'
import { segmentFindText } from './FlowSectionView'

/** 流式阅读器页内查找索引、DOM 高亮与当前命中滚入视口 */
export function useFlowFindHighlights(params: {
  flow: FlowDoc
  windowed: boolean
  findQuery: string
  findActive: number
  onFindState?: (state: { total: number; searching: boolean }) => void
  annotations: Annotation[]
  mappedAnnotations: unknown
  lo: number
  hi: number
  loaded: ReadonlyMap<number, FlowSegment>
  segRefs: MutableRefObject<(HTMLElement | null)[]>
  proseRef: MutableRefObject<HTMLDivElement | null>
  scrollRef: RefObject<HTMLDivElement>
  lastFindScrollRef: MutableRefObject<{ query: string; active: number } | null>
  reveal: (idx: number) => void
}) {
  const {
    flow,
    windowed,
    findQuery,
    findActive,
    onFindState,
    annotations,
    mappedAnnotations,
    lo,
    hi,
    loaded,
    segRefs,
    proseRef,
    scrollRef,
    lastFindScrollRef,
    reveal,
  } = params

  const onFindStateRef = useRef(onFindState)
  onFindStateRef.current = onFindState
  const findMatchRootsRef = useRef<number[]>([])
  const [findIndex, setFindIndex] = useState<{ query: string; starts: Map<number, number>; roots: number[] } | null>(null)
  const indexedFind = windowed
  const currentFindIndex = findIndex?.query === findQuery ? findIndex : null
  const searchTexts = useRef(new Map<number, string>())

  useEffect(() => {
    const needle = normalizeQuery(findQuery)
    if (!indexedFind || !needle) return
    let alive = true
    onFindStateRef.current?.({ total: 0, searching: true })
    void (async () => {
      const starts = new Map<number, number>()
      const roots: number[] = []
      let sliceStart = performance.now()
      for (let i = 0; i < flow.segments.length && roots.length < MAX_MATCHES; i++) {
        if (i && (i % 64 === 0 || performance.now() - sliceStart >= 8)) {
          await new Promise<void>((resolve) => setTimeout(resolve, 0))
          sliceStart = performance.now()
        }
        if (!alive) return
        let text = searchTexts.current.get(i)
        if (text === undefined) {
          const entry = flow.segments[i]
          let segment: FlowSegment
          try { segment = entry.load ? await entry.load() : entry } catch { continue }
          if (!alive) return
          text = normalizeSearchText(segmentFindText(flow.unit, segment))
          searchTexts.current.set(i, text)
        }
        const count = countNormalizedMatches(text, needle)
        if (count) starts.set(i, roots.length)
        const limit = Math.min(count, MAX_MATCHES - roots.length)
        for (let hit = 0; hit < limit; hit++) roots.push(i)
      }
      if (!alive) return
      setFindIndex({ query: findQuery, starts, roots })
      onFindStateRef.current?.({ total: roots.length, searching: false })
    })()
    return () => { alive = false }
  }, [indexedFind, findQuery, flow])

  useLayoutEffect(() => {
    const roots = segRefs.current
    if (indexedFind && normalizeQuery(findQuery)) {
      if (currentFindIndex) highlightDomMatches(roots, findQuery, currentFindIndex.starts)
      else clearFindMarks(roots)
      findMatchRootsRef.current = currentFindIndex?.roots ?? []
      return
    }
    const { total, matchRoots } = highlightDomMatches(roots, findQuery)
    findMatchRootsRef.current = matchRoots
    onFindStateRef.current?.({ total, searching: false })
  }, [findQuery, annotations, flow, lo, hi, loaded, indexedFind, currentFindIndex, mappedAnnotations, segRefs])

  useEffect(() => {
    const prose = proseRef.current
    if (!prose) return
    if (!normalizeQuery(findQuery)) {
      lastFindScrollRef.current = null
      setActiveFindMark(prose, -1)
      return
    }
    const segIdx = findMatchRootsRef.current[findActive]
    const prev = lastFindScrollRef.current
    const shouldScroll = !prev || prev.query !== findQuery || prev.active !== findActive
    const segEl = segIdx != null ? segRefs.current[segIdx] : null
    const hit = setActiveFindMark(prose, findActive)
    if (!shouldScroll || segIdx == null) return
    if (!segEl || segEl.hasAttribute('data-flow-loading')) { reveal(segIdx); return }
    const container = scrollRef.current
    if (!hit || !container) return
    lastFindScrollRef.current = { query: findQuery, active: findActive }
    if (!windowed) segEl.style.contentVisibility = 'visible'
    const cRect = container.getBoundingClientRect()
    const hRect = hit.getBoundingClientRect()
    const relTop = hRect.top - cRect.top
    if (relTop < 48 || relTop > container.clientHeight - 64) {
      const top = container.scrollTop + relTop - container.clientHeight * 0.35
      container.scrollTo({ top: Math.max(0, top), behavior: windowed ? 'instant' : 'smooth' })
    }
    if (segEl) {
      const t = window.setTimeout(() => segEl.style.removeProperty('content-visibility'), 2000)
      return () => { window.clearTimeout(t); segEl.style.removeProperty('content-visibility') }
    }
  }, [findQuery, findActive, annotations, flow, scrollRef, lo, hi, loaded, currentFindIndex, reveal, windowed, mappedAnnotations, proseRef, segRefs, lastFindScrollRef])
}

/** EPUB 懒加载图片（IntersectionObserver + MutationObserver + 卸载释放） */
export function useFlowLazyImages(flow: FlowDoc, scrollRef: RefObject<HTMLDivElement>) {
  useEffect(() => {
    const root = scrollRef.current
    const resolve = flow.resolveImage
    if (!root || !resolve) return
    const watched = new Map<HTMLImageElement, { path: string; started: boolean }>()
    const load = async (img: HTMLImageElement) => {
      const state = watched.get(img)
      if (!state || state.started) return
      state.started = true
      const url = await resolve(state.path)
      if (watched.get(img) !== state) return
      if (url) { img.src = url; img.dataset.epubReady = 'true' }
      else img.remove()
    }
    const io = typeof IntersectionObserver === 'undefined' ? null : new IntersectionObserver((entries) => {
      for (const entry of entries) {
        if (!entry.isIntersecting) continue
        io?.unobserve(entry.target)
        void load(entry.target as HTMLImageElement)
      }
    }, { root, rootMargin: '800px 0px' })
    const remove = (img: HTMLImageElement) => {
      const state = watched.get(img)
      if (state?.started) flow.releaseImage?.(state.path)
      io?.unobserve(img)
      watched.delete(img)
    }
    const sync = () => {
      for (const img of watched.keys()) if (!root.contains(img)) remove(img)
      for (const img of root.querySelectorAll<HTMLImageElement>('img[data-epub-src]')) {
        if (watched.has(img) || !img.dataset.epubSrc) continue
        watched.set(img, { path: img.dataset.epubSrc, started: false })
        if (io) io.observe(img)
        else void load(img)
      }
    }
    const changes = new MutationObserver(sync)
    changes.observe(root, { childList: true, subtree: true })
    sync()
    return () => {
      changes.disconnect()
      for (const img of watched.keys()) remove(img)
      io?.disconnect()
    }
  }, [flow, scrollRef])
}

/** 流式阅读器划词检测（桌面 mouseup + 移动端 selectionchange / touchend） */
export function useFlowSelection(params: {
  proseRef: MutableRefObject<HTMLDivElement | null>
  segRefs: MutableRefObject<(HTMLElement | null)[]>
  splitFromSingle?: boolean
  onSelection: (sel: FlowSelectionInfo | null) => void
}) {
  const { proseRef, segRefs, splitFromSingle, onSelection } = params
  const checkSelection = useCallback(() => {
    const sel = window.getSelection()
    if (!sel || sel.isCollapsed) {
      onSelection(null)
      return
    }
    const text = sel.toString().trim()
    if (!text) {
      onSelection(null)
      return
    }
    const range = sel.getRangeAt(0)
    const roots = segRefs.current
    if (!roots.some((root) => root?.contains(range.startContainer)) || !roots.some((root) => root?.contains(range.endContainer))) {
      onSelection(null)
      return
    }
    const textAnchors = collectTextAnchors(range, roots)
    if (!textAnchors.length) { onSelection(null); return }
    const segIdx = textAnchors[0].blockIdx
    const rect = range.getBoundingClientRect()
    const below = rect.top < 90
    onSelection({
      text,
      segIdx,
      textAnchors,
      segmentedFlow: splitFromSingle ? true : undefined,
      popover: {
        left: rect.left + rect.width / 2,
        y: below ? rect.bottom : rect.top,
        below,
      },
    })
  }, [onSelection, segRefs, splitFromSingle])

  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined
    const debounced = () => {
      clearTimeout(timer)
      timer = setTimeout(checkSelection, 250)
    }
    document.addEventListener('selectionchange', debounced)
    const prose = proseRef.current
    prose?.addEventListener('mouseup', checkSelection)
    prose?.addEventListener('touchend', debounced)
    return () => {
      clearTimeout(timer)
      document.removeEventListener('selectionchange', debounced)
      prose?.removeEventListener('mouseup', checkSelection)
      prose?.removeEventListener('touchend', debounced)
    }
  }, [checkSelection, proseRef])
}
