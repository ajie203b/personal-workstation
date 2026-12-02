import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { flushSync } from 'react-dom'
import { ChevronLeft, ChevronRight, X } from 'lucide-react'
import { cn } from '@/lib/cn'
import type { Annotation, AnnotationTextAnchor, DocSettings } from '@/db/db'
import type { FlowDoc, FlowSegment } from './flowDoc'
import { saveScrollAndProgress } from '@/db/docs'
import { handleDocLink } from '@/lib/links'
import { usePinch } from '@/lib/usePinch'
import { collectTextAnchors, wrapText } from './reader/textAnchors'
import { MAX_MATCHES, clearFindMarks, countNormalizedMatches, domFindText, highlightDomMatches, normalizeQuery, normalizeSearchText, setActiveFindMark } from './reader/docFind'
import { offsetIndex, useFlowWindow } from './reader/useFlowWindow'
import { firstVisibleReadingBlock, viewportBlock } from './reader/viewportBlock'
import { locateLegacyFlowAnnotations } from './reader/legacyFlowAnchors'
import { resolveOutlineTargets, type OutlineTarget } from './reader/flowOutline'

export interface FlowSelectionInfo {
  text: string
  segIdx: number
  textAnchors: AnnotationTextAnchor[]
  segmentedFlow?: true
  /** 浮条锚点（视口坐标）：below=true 表示应显示在选区下方 */
  popover: { left: number; y: number; below: boolean }
}

export interface FlowJumpTarget {
  segIdx: number
  ratio: number
  segmentedFlow?: true
}

interface Props {
  hash: string
  flow: FlowDoc
  settings: DocSettings
  annotations: Annotation[]
  jump: { anchor: string; hl?: string; ts: number } | null
  onSelection: (sel: FlowSelectionInfo | null) => void
  onProgress: (segIdx: number, pct: number) => void
  onRestored: () => void
  onLoaded: (segCount: number) => void
  scrollRef: React.RefObject<HTMLDivElement>
  initialTarget: FlowJumpTarget | null
  /** 双指缩放提交后的字号（px） */
  onFontSizeChange?: (px: number) => void
  onActiveAnchor?: (anchor: string) => void
  findQuery?: string
  findActive?: number
  onFindState?: (state: { total: number; searching: boolean }) => void
  onSelectAnnotation?: (sel: { ann: Annotation; popover: { left: number; y: number; below: boolean } } | null) => void
  onLink?: (href: string) => void
}

function startsWithTitleHeading(html: string, title: string): boolean {
  if (!title) return false
  let body = html.trimStart()
  // 跳过封面 / 卷扉页外层的 <div class="cover"> 等包装标签后再检视首标题
  for (let i = 0; i < 4; i++) {
    body = body.replace(/^(?:<a\b[^>]*>\s*<\/a>\s*)+/i, '')
    const wrap = /^<(?:div|section|header)\b[^>]*>\s*/i.exec(body)
    if (!wrap) break
    body = body.slice(wrap[0].length)
  }
  const m = /^<h([1-3])\b[^>]*>([\s\S]*?)<\/h\1>/i.exec(body)
  if (!m) return false
  const plain = m[2].replace(/<[^>]+>/g, '').replace(/\s+/g, ' ')
    .replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'").replace(/&nbsp;/g, ' ')
    .trim()
  return plain === title.replace(/\s+/g, ' ').trim()
}

function showsTitle(unit: FlowDoc['unit'], segment: FlowSegment, html: string) {
  return unit !== 'doc' && segment.title && !startsWithTitleHeading(html, segment.title)
}

const ignorePrintSection = () => {}

function segmentFindText(unit: FlowDoc['unit'], segment: FlowSegment): string {
  if (segment.searchText) return segment.searchText()
  const html = segment.html
  const title = showsTitle(unit, segment, html) ? segment.title + '\n' : ''
  if (segment.searchBodyText !== undefined) return title + segment.searchBodyText
  const template = document.createElement('template')
  template.innerHTML = html
  const root = template.ownerDocument.createElement('div')
  root.append(template.content)
  return title + domFindText(root)
}

const FlowSection = memo(function FlowSection({ segment, index, unit, windowed, loading, register }: {
  segment: FlowSegment
  index: number
  unit: FlowDoc['unit']
  windowed: boolean
  loading: boolean
  register: (index: number, el: HTMLElement | null) => void
}) {
  const ref = useCallback((el: HTMLElement | null) => register(index, el), [index, register])
  const html = loading ? '' : segment.html
  return (
    <section
      ref={ref}
      data-seg={index}
      data-flow-loading={loading || undefined}
      data-flow-start-fragment={segment.startFragment}
      className={cn('flow-doc flow-seg', unit === 'slide' && 'flow-slide-card',
        index > 0 && !segment.continuation && 'pt-8 border-t border-outline/60',
        !windowed && index > 0 && (segment.continuation ? 'flow-seg-continuation' : 'mt-10'))}
    >
      {showsTitle(unit, segment, html) && <h2 className="flow-seg-title">{segment.title}</h2>}
      {loading ? <p role="status" className="text-on-surface-2 text-sm">正在加载正文…</p> :
        <div className="flow-body" dangerouslySetInnerHTML={{ __html: html }} />}
    </section>
  )
})

function progressTarget(offsets: readonly number[], ratio: number): FlowJumpTarget {
  const y = offsets[offsets.length - 1] * Math.min(1, Math.max(0, ratio))
  const segIdx = offsetIndex(offsets, y)
  return { segIdx, ratio: (y - offsets[segIdx]) / Math.max(1, offsets[segIdx + 1] - offsets[segIdx]) }
}

/**
 * 流式阅读器（v1.3）：EPUB / DOCX / PPTX / TXT 统一滚动阅读。
 * 复用沉浸排版设置与批注体系（v1.3.1：划词高亮按章节/片定位，文本 mark 包裹）。
 */
const flowKeys = new WeakMap<FlowDoc, number>()
let nextFlowKey = 0

export function FlowReader(props: Props) {
  let key = flowKeys.get(props.flow)
  if (key === undefined) {
    key = ++nextFlowKey
    flowKeys.set(props.flow, key)
  }
  return <FlowReaderSession key={props.hash + ':' + key} {...props} />
}

function FlowReaderSession({ hash, flow, settings, annotations, jump, onSelection, onProgress, onRestored, onLoaded, scrollRef, initialTarget, onFontSizeChange, onActiveAnchor, findQuery = '', findActive = 0, onFindState, onSelectAnnotation, onLink }: Props) {
  const lastWriteRef = useRef(0)
  const latestPosition = useRef<{
    hash: string; top: number; segIdx: number; ratio: number; segmentedFlow?: true; pct: number
  } | null>(null)
  const savePosition = useCallback(() => {
    const position = latestPosition.current
    if (!position) return
    latestPosition.current = null
    lastWriteRef.current = Date.now()
    const { hash: docHash, top, segIdx, ratio, segmentedFlow, pct } = position
    void saveScrollAndProgress(docHash, top, { kind: 'flow', segIdx, ratio, segmentedFlow }, pct).catch(() => {})
  }, [])
  useEffect(() => {
    window.addEventListener('pagehide', savePosition)
    return () => { window.removeEventListener('pagehide', savePosition); savePosition() }
  }, [hash, savePosition])
  const lastJumpTs = useRef(0)
  const lastReportedPct = useRef(-1)
  const lastReportedSegment = useRef(-1)
  const segRefs = useRef<(HTMLElement | null)[]>([])
  const register = useCallback((idx: number, el: HTMLElement | null) => { segRefs.current[idx] = el }, [])
  const { enabled: windowed, track, group, groupTop, trackHeight, origin, offsets, base, reveal, indexAt, lo, hi } = useFlowWindow(flow, settings, scrollRef)
  const [loaded, setLoaded] = useState<ReadonlyMap<number, FlowSegment>>(() => new Map())
  const loadedRef = useRef(loaded)
  loadedRef.current = loaded
  useEffect(() => {
    let alive = true
    setLoaded((current) => new Map([...current].filter(([idx]) => idx >= lo && idx < hi)))
    for (let i = lo; i < hi; i++) {
      const load = flow.segments[i].load
      if (!load || loadedRef.current.has(i)) continue
      void load().catch((): FlowSegment => ({ html: '<p>无法读取这一节。</p>', text: '' })).then((segment) => {
        if (alive) setLoaded((current) => new Map(current).set(i, segment))
      })
    }
    return () => { alive = false }
  }, [flow, lo, hi])
  const [flashSeg, setFlashSeg] = useState<number | null>(null)
  const [activeSlide, setActiveSlide] = useState(0)
  /** 正文图片点开看大图（Word 扫描件、截图缩略图都靠它看清） */
  const [preview, setPreview] = useState<{ src: string; alt: string } | null>(null)
  const [printSegments, setPrintSegments] = useState<FlowSegment[] | null>(null)
  useEffect(() => {
    if (!windowed) return
    let alive = true
    let preparing = false
    let kept: string[] = []
    const lazy = flow.segments.some((segment) => segment.load)
    const release = () => { kept.forEach((path) => flow.releaseImage?.(path)); kept = [] }
    const before = () => { if (!lazy) flushSync(() => setPrintSegments(flow.segments)) }
    const after = () => { setPrintSegments(null); release() }
    const keyboard = (event: KeyboardEvent) => {
      if (!lazy || !(event.ctrlKey || event.metaKey) || event.shiftKey || event.altKey || event.key.toLowerCase() !== 'p') return
      event.preventDefault()
      if (preparing) return
      preparing = true
      void (async () => {
        const segments: FlowSegment[] = []
        for (const entry of flow.segments) {
          if (!alive) return
          const segment = entry.load ? await entry.load() : entry
          if (!flow.resolveImage || !segment.html.includes('data-epub-src')) { segments.push(segment); continue }
          const tpl = document.createElement('template')
          tpl.innerHTML = segment.html
          for (const image of tpl.content.querySelectorAll<HTMLImageElement>('img[data-epub-src]')) {
            if (!alive) return
            const path = image.dataset.epubSrc!
            kept.push(path)
            const url = await flow.resolveImage(path)
            if (url) image.src = url
            image.removeAttribute('data-epub-src')
            image.loading = 'eager'
          }
          segments.push({ ...segment, html: tpl.innerHTML })
        }
        if (!alive) return
        flushSync(() => setPrintSegments(segments))
        window.print()
      })().catch(() => { if (alive) after() }).finally(() => { preparing = false })
    }
    window.addEventListener('beforeprint', before)
    window.addEventListener('afterprint', after)
    window.addEventListener('keydown', keyboard)
    return () => {
      alive = false
      release()
      window.removeEventListener('beforeprint', before)
      window.removeEventListener('afterprint', after)
      window.removeEventListener('keydown', keyboard)
    }
  }, [flow, windowed])
  const legacyAnnotations = useMemo(() => flow.splitFromSingle
    ? annotations.filter((ann) => !ann.segmentedFlow && ann.blockIdx === 0 && ann.text)
    : [], [flow, annotations])
  const [legacyLocations, setLegacyLocations] = useState<{
    source: Annotation[]; anchors: Map<string, AnnotationTextAnchor[]>
  }>()
  const mappedAnnotations = legacyLocations?.source === legacyAnnotations ? legacyLocations.anchors : undefined
  useEffect(() => {
    if (!legacyAnnotations.length) return
    let alive = true
    void locateLegacyFlowAnnotations(flow, legacyAnnotations, () => alive).then((anchors) => {
      if (alive) setLegacyLocations({ source: legacyAnnotations, anchors })
    })
    return () => { alive = false }
  }, [flow, legacyAnnotations])

  // 双指缩放 = 改字号：手势中只写 CSS 变量，不触发 React 重渲染；松手才落库
  const proseRef = useRef<HTMLDivElement | null>(null)
  const settingsRef = useRef(settings)
  settingsRef.current = settings
  const appliedTypoRef = useRef<{ widthPct: number; fontSize: number; leading: number } | null>(null)
  const typoAnchorRef = useRef<{ el: HTMLElement; gap: number; ratio: number; at: number } | null>(null)
  const liveFontRef = useRef(settings.fontSize)
  const baseFontRef = useRef(settings.fontSize)
  const fontAnchor = useRef<{ el: HTMLElement; gap: number; ratio: number } | null>(null)
  const pinchTarget = useRef<HTMLElement | null>(null)
  /** 手势帧合并：touchmove 每秒上百次，直接每次写变量会逐帧强制重排；rAF 里一帧只写一次 */
  const pinchRaf = useRef(0)

  const applyProseTypography = useCallback((el: HTMLElement, s: Pick<DocSettings, 'widthPct' | 'fontSize' | 'leading'>) => {
    el.style.setProperty('--reader-width', `${s.widthPct}%`)
    el.style.setProperty('--flow-font-size', `${s.fontSize}px`)
    el.style.setProperty('--flow-leading', String(s.leading))
    el.style.setProperty('--word-font-scale', String(s.fontSize / 16))
    el.style.setProperty('--word-leading', String(s.leading))
  }, [])

  const setProseNode = useCallback((el: HTMLDivElement | null) => {
    proseRef.current = el
    if (el && !appliedTypoRef.current) {
      const s = settingsRef.current
      applyProseTypography(el, s)
      appliedTypoRef.current = { widthPct: s.widthPct, fontSize: s.fontSize, leading: s.leading }
    }
  }, [applyProseTypography])

  const findViewportBlock = useCallback((container: HTMLElement): { el: HTMLElement; gap: number; ratio: number } | null => {
    const cr = container.getBoundingClientRect()
    if (cr.height <= 0) return null
    const el = viewportBlock(container)
    if (!el) return null
    const r = el.getBoundingClientRect()
    const gap = r.top - cr.top
    return { el, gap, ratio: gap < 0 ? Math.min(1, -gap / Math.max(1, r.height)) : 0 }
  }, [])

  useEffect(() => {
    liveFontRef.current = settings.fontSize
    // 松手落库后全局变量已经等于新字号，撤掉可见章节上的临时覆盖
    const target = pinchTarget.current
    if (!target) return
    target.style.removeProperty('--flow-font-size')
    target.style.removeProperty('--word-font-scale')
    pinchTarget.current = null
  }, [settings.fontSize])

  usePinch(scrollRef, {
    onStart: () => {
      if (pinchRaf.current) {
        cancelAnimationFrame(pinchRaf.current)
        pinchRaf.current = 0
      }
      if (pinchTarget.current) {
        pinchTarget.current.style.removeProperty('--flow-font-size')
        pinchTarget.current.style.removeProperty('--word-font-scale')
        pinchTarget.current = null
      }
      baseFontRef.current = liveFontRef.current
      const c = scrollRef.current
      const segs = segRefs.current.filter(Boolean) as HTMLElement[]
      if (!c) return
      // 手势中字号连跳会让内容高度不停变化，浏览器的滚动锚定会跟我们
      // 松手后的位置校正各调一次 scrollTop，互相打架；手势期间先关掉
      c.style.overflowAnchor = 'none'
      const cr = c.getBoundingClientRect()
      const hitSeg = segs.find((el) => el.getBoundingClientRect().bottom > cr.top + 8) ?? segs[0]
      fontAnchor.current = findViewportBlock(c)
      pinchTarget.current = hitSeg ?? null
    },
    onScale: (ratio) => {
      const px = Math.round(Math.min(32, Math.max(14, baseFontRef.current * ratio)))
      liveFontRef.current = px
      if (pinchRaf.current) return
      // 手势中只给当前可见章节改字号：其它章节保持旧值，不在每一帧整篇重排。
      // 松手后 settings 更新，全局变量一次性落到所有章节。
      pinchRaf.current = requestAnimationFrame(() => {
        pinchRaf.current = 0
        const target = pinchTarget.current ?? proseRef.current
        if (!target) return
        target.style.setProperty('--flow-font-size', `${liveFontRef.current}px`)
        target.style.setProperty('--word-font-scale', String(liveFontRef.current / 16))
      })
    },
    onEnd: () => {
      if (pinchRaf.current) {
        cancelAnimationFrame(pinchRaf.current)
        pinchRaf.current = 0
      }
      if (scrollRef.current) scrollRef.current.style.overflowAnchor = windowed ? 'none' : ''
      if (liveFontRef.current !== settings.fontSize) {
        onFontSizeChange?.(liveFontRef.current)
      } else {
        fontAnchor.current = null
        if (pinchTarget.current) {
          pinchTarget.current.style.removeProperty('--flow-font-size')
          pinchTarget.current.style.removeProperty('--word-font-scale')
          pinchTarget.current = null
        }
      }
    },
  })

  // 宽度 / 字号 / 行距变化时：先在旧排版下抓取视口顶部段落锚点，写入新 CSS 变量后在同一帧恢复滚动偏移，
  // 杜绝长文档（如已读 36%）拖动宽度滑块或调字号时正文中途跳飞。
  useLayoutEffect(() => {
    const prose = proseRef.current
    if (!prose) return
    const prev = appliedTypoRef.current
    const next = { widthPct: settings.widthPct, fontSize: settings.fontSize, leading: settings.leading }
    if (!prev || (prev.widthPct === next.widthPct && prev.fontSize === next.fontSize && prev.leading === next.leading)) {
      applyProseTypography(prose, next)
      appliedTypoRef.current = next
      return
    }

    const c = scrollRef.current
    const now = performance.now()
    let anchor: { el: HTMLElement; gap: number; ratio: number } | null = null
    if (fontAnchor.current?.el.isConnected) {
      anchor = fontAnchor.current
      fontAnchor.current = null
    } else if (c && c.scrollTop > 2) {
      if (typoAnchorRef.current && now - typoAnchorRef.current.at < 280 && typoAnchorRef.current.el.isConnected) {
        anchor = typoAnchorRef.current
      } else {
        anchor = findViewportBlock(c)
      }
    }

    applyProseTypography(prose, next)
    appliedTypoRef.current = next

    if (anchor && c && anchor.el.isConnected) {
      const cr = c.getBoundingClientRect()
      const nr = anchor.el.getBoundingClientRect()
      if (cr.height > 0 && nr.height > 0) {
        const desiredTop = anchor.gap >= 0 ? anchor.gap : -anchor.ratio * nr.height
        const delta = (nr.top - cr.top) - desiredTop
        if (Math.abs(delta) > 0.5) c.scrollTop = Math.max(0, c.scrollTop + delta)
        typoAnchorRef.current = { ...anchor, at: now }
      }
    }
  }, [settings.widthPct, settings.fontSize, settings.leading, applyProseTypography, findViewportBlock, scrollRef])

  useEffect(() => { onLoaded(flow.segments.length) }, [flow.segments.length, onLoaded])

  // 组件卸载时撤掉挂起的手势帧，避免在已卸载的节点上写样式
  useEffect(() => () => { if (pinchRaf.current) cancelAnimationFrame(pinchRaf.current) }, [])

  useEffect(() => {
    if (!preview) return
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setPreview(null) }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [preview])

  const lastActiveAnchor = useRef('')
  const { outline, outlineBySegment } = useMemo(() => {
    const outline = flow.toc?.map((item) => ({
      ...item, segIdx: item.segIdx ?? Number(/^f(\d+)/.exec(item.anchor)?.[1] ?? 0),
    })).sort((a, b) => a.segIdx - b.segIdx) ?? []
    const outlineBySegment = new Map<number, typeof outline>()
    for (const item of outline) {
      const items = outlineBySegment.get(item.segIdx)
      if (items) items.push(item)
      else outlineBySegment.set(item.segIdx, [item])
    }
    return { outline, outlineBySegment }
  }, [flow])
  const outlineTargets = useRef(new WeakMap<HTMLElement, OutlineTarget[]>())
  const lastAnchorBySegment = useRef(new Map<number, string>())
  const directoryJump = useRef<OutlineTarget & { index: number; top: number }>()
  const targetsFor = useCallback((index: number) => {
    const root = segRefs.current[index]
    const items = outlineBySegment.get(index)
    if (!root || !items || root.hasAttribute('data-flow-loading')) return undefined
    let targets = outlineTargets.current.get(root)
    if (!targets) {
      targets = resolveOutlineTargets(root, items)
      outlineTargets.current.set(root, targets)
      lastAnchorBySegment.current.set(index, targets.at(-1)?.anchor ?? '')
    }
    return targets
  }, [outlineBySegment])
  useLayoutEffect(() => {
    outlineTargets.current = new WeakMap()
  }, [lo, hi, loaded])

  // 进度上报：滚动位置 → 当前 segment + 总进度
  const report = useCallback((persist = true) => {
    const container = scrollRef.current
    if (!container) return
    const top = container.scrollTop
    const viewH = container.clientHeight
    const totalH = container.scrollHeight - viewH
    const logicalTop = windowed ? top + origin : top
    const logicalHeight = windowed ? totalH + (offsets.at(-1) ?? 0) - trackHeight : totalH
    const pct = logicalHeight > 0 ? Math.min(1, Math.max(0, logicalTop / logicalHeight)) : 0
    const sectionOffset = flow.unit === 'slide' ? 56 : flow.unit === 'chapter' || flow.format === 'txt' ? 16 : viewH * 0.35
    const trackTop = windowed ? base() : 0
    let idx = 0
    if (windowed) {
      idx = indexAt(sectionOffset)
    } else {
      for (let i = 0; i < segRefs.current.length; i++) {
        const el = segRefs.current[i]
        if (el && el.offsetTop <= top + sectionOffset) idx = i
      }
    }
    if (flow.unit !== 'doc' && logicalHeight > 0 && logicalTop >= logicalHeight - 1) idx = flow.segments.length - 1
    const positionIndex = windowed ? indexAt(1) : idx
    const cr = container.getBoundingClientRect()
    const readingBottom = cr.top + viewH
    let readingIndex = idx
    let readingTop = cr.top
    let awaitingContent = false
    if (flow.unit === 'chapter' || outline.length) {
      for (let i = lo; i < hi; i++) {
        const root = segRefs.current[i]
        if (!root) continue
        const bounds = root.getBoundingClientRect()
        if (bounds.bottom <= cr.top || bounds.top >= readingBottom) continue
        if (root.hasAttribute('data-flow-loading')) {
          awaitingContent = true
          break
        }
        const block = firstVisibleReadingBlock(root, cr.top, readingBottom)
        if (!block) continue
        readingIndex = i
        readingTop = Math.max(cr.top, block.rect.top)
        break
      }
    }
    const selected = directoryJump.current
    const selectedBounds = selected?.node.getBoundingClientRect()
    if (selected && (!selected.node.isConnected || Math.abs(top - selected.top) > 1 || !selectedBounds
      || selectedBounds.bottom < cr.top || selectedBounds.top >= readingBottom)) {
      directoryJump.current = undefined
    }
    if (flow.unit === 'chapter' || flow.format === 'txt') idx = readingIndex
    if (directoryJump.current) idx = directoryJump.current.index
    const positionElement = segRefs.current[positionIndex]
    const segTop = positionElement && windowed
      ? positionElement.getBoundingClientRect().top - container.getBoundingClientRect().top + top
      : windowed ? trackTop + offsets[positionIndex] - origin : positionElement?.offsetTop ?? 0
    const segHeight = positionElement?.offsetHeight || (windowed ? offsets[positionIndex + 1] - offsets[positionIndex] : 1)
    const ratio = Math.min(1, Math.max(0, (top - segTop) / segHeight))
    const intPct = Math.round(pct * 100)
    if (intPct !== lastReportedPct.current || idx !== lastReportedSegment.current) {
      lastReportedPct.current = intPct
      lastReportedSegment.current = idx
      onProgress(idx, intPct / 100)
      if (flow.unit === 'slide') setActiveSlide(idx)
    }
    if ((!awaitingContent || directoryJump.current) && outline.length && onActiveAnchor) {
      let low = 0
      let high = outline.length
      while (low < high) {
        const mid = (low + high) >>> 1
        if (outline[mid].segIdx < readingIndex) low = mid + 1
        else high = mid
      }
      let active = ''
      for (let i = low - 1; i >= 0 && !active;) {
        const item = outline[i]
        targetsFor(item.segIdx)
        active = lastAnchorBySegment.current.get(item.segIdx) ?? item.anchor
        if (!active) i -= outlineBySegment.get(item.segIdx)?.length ?? 1
      }
      const headings = targetsFor(readingIndex) ?? []
      let left = 0
      let right = headings.length
      while (left < right) {
        const mid = (left + right) >>> 1
        if (headings[mid].node.getBoundingClientRect().top <= readingTop + 1) left = mid + 1
        else right = mid
      }
      if (left > 0) active = headings[left - 1].anchor
      else if (!active) active = headings[0]?.anchor ?? ''
      if (directoryJump.current) active = directoryJump.current.anchor
      if (active !== lastActiveAnchor.current) {
        lastActiveAnchor.current = active
        onActiveAnchor(active)
      }
    }
    if (persist) {
      latestPosition.current = { hash, top: logicalTop, segIdx: positionIndex, ratio, segmentedFlow: flow.splitFromSingle ? true : undefined, pct }
      if (Date.now() - lastWriteRef.current > 1200) savePosition()
    }
  }, [hash, flow, outline, outlineBySegment, targetsFor, onActiveAnchor, onProgress, scrollRef, windowed, offsets, base, origin, trackHeight, indexAt, lo, hi, savePosition])

  const reportRef = useRef(report)
  reportRef.current = report
  const reportFrame = useRef(0)
  const reportWithPosition = useRef(false)
  const scheduleReport = useCallback((persist = false) => {
    reportWithPosition.current ||= persist
    if (reportFrame.current) return
    reportFrame.current = requestAnimationFrame(() => {
      reportFrame.current = 0
      const persist = reportWithPosition.current
      reportWithPosition.current = false
      reportRef.current(persist)
    })
  }, [])

  useLayoutEffect(() => {
    scheduleReport()
  }, [scheduleReport, offsets, lo, hi, loaded, settings.fontSize, settings.leading, settings.widthPct])

  useEffect(() => {
    const container = scrollRef.current
    if (!container) return
    let idle = 0
    const onScroll = () => {
      scheduleReport(true)
      window.clearTimeout(idle)
      idle = window.setTimeout(savePosition, 350)
    }
    container.addEventListener('scroll', onScroll, { passive: true })
    return () => {
      container.removeEventListener('scroll', onScroll)
      cancelAnimationFrame(reportFrame.current)
      reportFrame.current = 0
      reportWithPosition.current = false
      window.clearTimeout(idle)
    }
  }, [scrollRef, savePosition, scheduleReport])

  useEffect(() => {
    const container = scrollRef.current
    if (!container) return
    const refresh = () => scheduleReport()
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(refresh)
    observer?.observe(container)
    if (proseRef.current) observer?.observe(proseRef.current)
    for (let i = lo; i < hi; i++) {
      const section = segRefs.current[i]
      if (section) observer?.observe(section)
    }
    container.addEventListener('load', refresh, true)
    container.addEventListener('error', refresh, true)
    return () => {
      observer?.disconnect()
      container.removeEventListener('load', refresh, true)
      container.removeEventListener('error', refresh, true)
    }
  }, [lo, hi, scheduleReport, scrollRef])

  // 批注逐片回放，跨章节也保留精确选区；旧批注按起点及摘录兼容定位。
  useLayoutEffect(() => {
    const roots = segRefs.current
    clearFindMarks(roots)
    // 先清掉旧 mark
    for (const root of roots) {
      if (!root) continue
      root.querySelectorAll('mark[data-ann]').forEach((m) => {
        const parent = m.parentNode
        if (parent) while (m.firstChild) parent.insertBefore(m.firstChild, m)
        m.remove()
        parent?.normalize()
      })
    }
    for (const ann of annotations) {
      if (ann.blockIdx == null || !ann.text) continue
      const anchors = mappedAnnotations?.get(ann.id) ?? ann.textAnchors
      if (anchors?.length) {
        for (const anchor of anchors) {
          const root = roots[anchor.blockIdx]
          if (root) wrapText(root, anchor.text, ann.id, ann.color, anchor)
        }
      } else {
        if (windowed && !roots[ann.blockIdx]) continue
        const sections = roots.filter((root): root is HTMLElement => !!root)
        const bodies = roots.map((root) => root?.querySelector<HTMLElement>('.flow-body') ?? null)
        const fromBodies = bodies.slice(ann.blockIdx).filter((root): root is HTMLElement => !!root)
        // 旧摘录优先匹配正文，避免同名的合成章节标题抢走正文高亮。
        if (wrapText(fromBodies, ann.text, ann.id, ann.color)) continue
        const fromSections = roots.slice(ann.blockIdx).filter((root): root is HTMLElement => !!root)
        if (wrapText(fromSections, ann.text, ann.id, ann.color)) continue
        if (wrapText(bodies.filter((root): root is HTMLElement => !!root), ann.text, ann.id, ann.color)) continue
        wrapText(sections, ann.text, ann.id, ann.color)
      }
    }
  }, [annotations, flow, lo, hi, loaded, mappedAnnotations, windowed])

  const onFindStateRef = useRef(onFindState)
  onFindStateRef.current = onFindState
  const findMatchRootsRef = useRef<number[]>([])
  const lastFindScrollRef = useRef<{ query: string; active: number } | null>(null)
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
  }, [findQuery, annotations, flow, lo, hi, loaded, indexedFind, currentFindIndex, mappedAnnotations])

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
  }, [findQuery, findActive, annotations, flow, scrollRef, lo, hi, loaded, currentFindIndex, reveal, windowed, mappedAnnotations])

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

  // 章节闪烁不再重建整棵 DOM，只给目标节点加/摘类，避免打断已加载的图片
  useEffect(() => {
    if (flashSeg == null) return
    const el = segRefs.current[flashSeg]
    if (!el) return
    el.classList.add('ann-flash', 'rounded-[10px]')
    const t = window.setTimeout(() => el.classList.remove('ann-flash', 'rounded-[10px]'), 1600)
    return () => {
      window.clearTimeout(t)
      el.classList.remove('ann-flash', 'rounded-[10px]')
    }
  }, [flashSeg, lo, hi])

  // 恢复进度：优先深度进度
  // layout effect 让定位发生在绘制这一帧之前（否则先闪一下顶部再瞬移）；
  // 进度是从库里异步读的、可能比正文晚到，所以没拿到目标前不能把自己标成已完成
  const didInit = useRef(false)
  // 同一位置切换到另一篇文档时，组件会复用；恢复标记必须跟着新 flow 重置
  useLayoutEffect(() => {
    didInit.current = false
    lastReportedPct.current = -1
    lastReportedSegment.current = -1
    lastJumpTs.current = 0
    lastFindScrollRef.current = null
    fontAnchor.current = null
    typoAnchorRef.current = null
    pinchTarget.current = null
  }, [flow])
  useLayoutEffect(() => {
    if (didInit.current) return
    const container = scrollRef.current
    if (!container || !initialTarget) return
    const target = flow.splitFromSingle && !initialTarget.segmentedFlow && initialTarget.segIdx === 0 && initialTarget.ratio > 0
      ? windowed ? progressTarget(offsets, initialTarget.ratio) : null
      : initialTarget
    if (!target) {
      container.scrollTop = Math.max(0, container.scrollHeight - container.clientHeight) * initialTarget.ratio
      didInit.current = true
      onRestored()
      scheduleReport()
      return
    }
    const el = segRefs.current[target.segIdx]
    if (!el || el.hasAttribute('data-flow-loading')) { reveal(target.segIdx); return }
    // 远处章节在 content-visibility 下只有占位高度，先强制渲染再读 offset，定位才准；
    // 渲染树稳定后恢复 auto，别让这一章永远保持全渲染
    el.style.contentVisibility = 'visible'
    const start = windowed ? container.scrollTop + el.getBoundingClientRect().top - container.getBoundingClientRect().top : el.offsetTop
    container.scrollTop = start + el.offsetHeight * target.ratio
    const t = window.setTimeout(() => el.style.removeProperty('content-visibility'), 2000)
    didInit.current = true
    onRestored()
    scheduleReport()
    return () => { window.clearTimeout(t); el.style.removeProperty('content-visibility') }
  }, [initialTarget, onRestored, scrollRef, flow, windowed, offsets, reveal, lo, hi, loaded, scheduleReport])

  // 跳转锚点 f{n}[@ratio] / el:{id} / 批注精确定位闪烁
  useEffect(() => {
    if (!jump || jump.ts === lastJumpTs.current) return
    const container = scrollRef.current
    if (!container) return
    if (jump.hl && !mappedAnnotations && legacyAnnotations.some((ann) => ann.id === jump.hl)) return
    const m = jump.anchor.match(/^f(\d+)(?:@(\d*\.?\d+))?(~2)?$/)
    const oldRatio = m?.[1] === '0' && m[2] != null && !m[3] && flow.splitFromSingle ? Number(m[2]) : null
    const target = oldRatio != null && windowed ? progressTarget(offsets, oldRatio) : null
    const item = outline.find((item) => item.anchor === jump.anchor)
    const annIndex = jump.hl ? mappedAnnotations?.get(jump.hl)?.[0]?.blockIdx : undefined
    const idx = annIndex ?? target?.segIdx ?? (m ? Number(m[1]) : item?.segIdx)
    if (idx !== undefined && idx < flow.segments.length) {
      const el = segRefs.current[idx]
      if (!el || el.hasAttribute('data-flow-loading')) { reveal(idx); return }
    }
    lastJumpTs.current = jump.ts
    directoryJump.current = undefined

    // 若携带具体批注 ID（如从侧栏点批注卡片跳转），直接滚到对应的 <mark> 节点，
    // 解决单段长文档（Word / TXT）原先只滚到 f0 顶部导致完全偏离批注位置的问题。
    if (jump.hl) {
      const safeHl = typeof CSS !== 'undefined' && typeof CSS.escape === 'function' ? CSS.escape(jump.hl) : jump.hl.replace(/"/g, '\\"')
      const marks = Array.from(proseRef.current?.querySelectorAll<HTMLElement>(`mark[data-ann="${safeHl}"]`) ?? [])
      const firstMark = marks[0]
      if (firstMark) {
        const seg = firstMark.closest<HTMLElement>('[data-seg]')
        if (seg) seg.style.contentVisibility = 'visible'
        const top = container.scrollTop + (firstMark.getBoundingClientRect().top - container.getBoundingClientRect().top) - container.clientHeight * 0.28
        container.scrollTo({ top: Math.max(0, top), behavior: windowed ? 'instant' : 'smooth' })
        marks.forEach((m) => m.classList.add('ann-flash'))
        const t1 = window.setTimeout(() => marks.forEach((m) => m.classList.remove('ann-flash')), 2000)
        const t2 = seg ? window.setTimeout(() => seg.style.removeProperty('content-visibility'), 2000) : 0
        return () => { window.clearTimeout(t1); if (t2) window.clearTimeout(t2) }
      }
    }

    if (jump.anchor.startsWith('el:')) {
      const target = item ? targetsFor(item.segIdx)?.find(({ anchor }) => anchor === item.anchor)?.node
        : Array.from(proseRef.current?.querySelectorAll<HTMLElement>('[id]') ?? [])
          .find((node) => node.id === jump.anchor.slice(3))
      if (!target) return
      const seg = target.closest<HTMLElement>('[data-seg]')
      if (seg) seg.style.contentVisibility = 'visible'
      const top = container.scrollTop + target.getBoundingClientRect().top - container.getBoundingClientRect().top
      container.scrollTo({ top: Math.max(0, top), behavior: 'instant' })
      if (item) directoryJump.current = { anchor: item.anchor, node: target, index: item.segIdx, top: container.scrollTop }
      scheduleReport(true)
      target.classList.add('ann-flash', 'rounded-[8px]')
      const t1 = window.setTimeout(() => target.classList.remove('ann-flash', 'rounded-[8px]'), 1600)
      const t2 = seg ? window.setTimeout(() => seg.style.removeProperty('content-visibility'), 2000) : 0
      return () => {
        window.clearTimeout(t1)
        target.classList.remove('ann-flash', 'rounded-[8px]')
        if (t2) window.clearTimeout(t2)
        seg?.style.removeProperty('content-visibility')
      }
    }
    if (!m || idx === undefined) return
    if (oldRatio != null && !windowed) {
      container.scrollTo({ top: Math.max(0, container.scrollHeight - container.clientHeight) * oldRatio, behavior: 'smooth' })
      return
    }
    const ratio = target?.ratio ?? (m[2] != null ? Number(m[2]) : null)
    const el = segRefs.current[idx]
    if (el) {
      el.style.contentVisibility = 'visible'
      // 平滑滚过未排版的章节会改变目标偏移量。目录跳转直接对齐目标元素。
      if (windowed) {
        const sectionTop = container.scrollTop + el.getBoundingClientRect().top - container.getBoundingClientRect().top
        if (ratio == null) reveal(idx)
        else container.scrollTop = Math.max(0, sectionTop + ratio * el.offsetHeight)
        if (indexAt(1) === idx) {
          reportRef.current()
          savePosition()
        }
      }
      else if ((flow.unit === 'chapter' || flow.format === 'txt') && ratio == null) el.scrollIntoView({ block: 'start', behavior: 'instant' })
      else {
        const targetTop = ratio != null && Number.isFinite(ratio)
          ? el.offsetTop + el.offsetHeight * ratio
          : el.offsetTop - 8
        container.scrollTo({ top: Math.max(0, targetTop), behavior: 'smooth' })
      }
      if (ratio == null && (item || !outline.length)) {
        directoryJump.current = { anchor: jump.anchor, node: el, index: idx, top: container.scrollTop }
      }
      if (ratio == null) scheduleReport()
      if (ratio == null) setFlashSeg(idx)
      const t1 = setTimeout(() => setFlashSeg(null), 1600)
      const t2 = setTimeout(() => el.style.removeProperty('content-visibility'), 2000)
      return () => { clearTimeout(t1); clearTimeout(t2); el.style.removeProperty('content-visibility') }
    }
  }, [jump, flow, outline, targetsFor, scrollRef, windowed, offsets, reveal, indexAt, savePosition, lo, hi, loaded, mappedAnnotations, legacyAnnotations, scheduleReport])

  // 划词检测（mouse + 移动端 selectionchange/touchend）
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
      segmentedFlow: flow.splitFromSingle ? true : undefined,
      popover: {
        left: rect.left + rect.width / 2,
        y: below ? rect.bottom : rect.top,
        below,
      },
    })
  }, [onSelection, flow.splitFromSingle])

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
  }, [checkSelection])

  const themeCls = `theme-${settings.theme}`
  const turnSlide = (delta: number) => {
    const index = Math.min(flow.segments.length - 1, Math.max(0, activeSlide + delta))
    if (index === activeSlide) return
    if (index === 0 && scrollRef.current) scrollRef.current.scrollTop = 0
    else if (windowed) reveal(index)
    else segRefs.current[index]?.scrollIntoView({ block: 'start', behavior: 'instant' })
    setActiveSlide(index)
  }

  // 字号/行距/主题变化只改外层 CSS 变量；这棵章节树保持引用不变，React 不会重建整篇 DOM
  const segmentEls = useMemo(() => flow.segments.slice(lo, hi).map((entry, visibleIndex) => {
    const i = lo + visibleIndex
    const segment = loaded.get(i) ?? entry
    const section = <FlowSection key={i} unit={flow.unit} segment={segment} index={i} windowed={windowed}
      loading={Boolean(entry.load && !loaded.has(i))} register={register} />
    if (!windowed) return section
    const height = entry.load && !loaded.has(i) ? offsets[i + 1] - offsets[i] : undefined
    return <div key={i} data-flow-row={i} className={cn('flow-window-row', i > 0 && (entry.continuation ? 'flow-window-continuation' : 'flow-window-divider'))} style={{ height }}>{section}</div>
  }), [flow, lo, hi, loaded, offsets, register, windowed])

  return (
    <>
    {/* ref 必须挂在这个根节点上：滚动监听、进度上报、位置恢复、目录跳转全走 scrollRef，
        漏挂时这些路径会静默空转（容器是真的能滚，只是没人听见它的 scroll 事件） */}
    <div
      ref={scrollRef}
      tabIndex={flow.unit === 'slide' ? 0 : undefined}
      aria-label={flow.unit === 'slide' ? '幻灯片正文' : undefined}
      onKeyDown={(event) => {
        if (flow.unit !== 'slide' || event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) return
        if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return
        if ((event.target as Element).closest('a,input,textarea,select,[contenteditable]')) return
        event.preventDefault()
        turnSlide(event.key === 'ArrowRight' ? 1 : -1)
      }}
      data-segmented-flow={flow.splitFromSingle || undefined}
      // EPUB/DOCX 正文里的链接同样不能改掉 SPA 地址（详见 lib/links）；
      // 图片点开看大图 —— Word 里的图经常是整页扫描件，靠缩略图看不清
      onClick={(e) => {
        const target = e.target as Element
        const img = target.closest?.('img')
        if (img) {
          // 还没按需加载的 EPUB 图片只有一个透明占位，别拿它开大图
          if (img.hasAttribute('data-epub-src') && !img.dataset.epubReady) return
          const src = img.getAttribute('src')
          if (src) {
            e.preventDefault()
            setPreview({ src, alt: img.getAttribute('alt') ?? '' })
            return
          }
        }
        const a = target.closest?.('a[href]')
        if (a) {
          const href = a.getAttribute('href')
          if (onLink && href && !href.startsWith('#')) { e.preventDefault(); onLink(href) }
          else handleDocLink(e, href)
          return
        }
        if (onSelectAnnotation && window.getSelection()?.isCollapsed !== false) {
          const mark = target.closest?.('mark[data-ann]') as HTMLElement | null
          if (mark?.dataset.ann) {
            const ann = annotations.find((item) => item.id === mark.dataset.ann)
            if (ann) {
              const rect = mark.getBoundingClientRect()
              const below = rect.top < 110
              onSelectAnnotation({
                ann,
                popover: { left: rect.left + rect.width / 2, y: below ? rect.bottom : rect.top, below },
              })
              return
            }
          }
          onSelectAnnotation(null)
        }
      }}
      style={{ touchAction: 'pan-x pan-y', overflowAnchor: windowed ? 'none' : undefined }}
      className={cn('h-full overflow-y-auto overscroll-contain', themeCls)}
    >
      {flow.unit === 'slide' && <nav aria-label="幻灯片翻页" className="sticky top-0 z-10 flex items-center justify-center gap-4 border-b border-outline bg-surface px-3 py-1 print:hidden">
        <button type="button" className="chrome-button rounded-lg p-2 disabled:opacity-30" disabled={activeSlide <= 0} aria-label="上一片" onClick={() => turnSlide(-1)}><ChevronLeft size={16} /></button>
        <span className="min-w-14 text-center text-xs tabular-nums" aria-live="polite">{activeSlide + 1} / {flow.segments.length}</span>
        <button type="button" className="chrome-button rounded-lg p-2 disabled:opacity-30" disabled={activeSlide >= flow.segments.length - 1} aria-label="下一片" onClick={() => turnSlide(1)}><ChevronRight size={16} /></button>
      </nav>}
      <div
        ref={setProseNode}
        className="reader-prose mx-auto py-8 md:py-12"
      >
        {flow.styles && <style>{flow.styles}</style>}
        {printSegments && <div className="flow-print-body" aria-hidden="true">
          {printSegments.map((segment, index) => <FlowSection key={index} segment={segment} index={index}
            unit={flow.unit} windowed={false} loading={false} register={ignorePrintSection} />)}
        </div>}
        {windowed ? <div ref={track} className="flow-window" style={{ height: trackHeight }}>
          <div ref={group} className="flow-window-group" style={{ top: groupTop }}>{segmentEls}</div>
        </div> : segmentEls}
        <div className="h-24" />
      </div>
    </div>

    {preview && (
      <div
        role="dialog"
        aria-label="查看大图"
        onClick={() => setPreview(null)}
        className="fixed inset-0 z-[70] bg-black/88 flex items-center justify-center p-3 md:p-8"
        style={{ animation: 'overlay-fade var(--dur-1) var(--ease-standard)' }}
      >
        <img
          src={preview.src}
          alt={preview.alt}
          className="max-w-full max-h-full object-contain rounded-[10px] border border-white/15"
        />
        <button
          type="button"
          aria-label="关闭大图"
          onClick={() => setPreview(null)}
          className="absolute top-[calc(env(safe-area-inset-top)+12px)] right-3 grid place-items-center w-10 h-10 rounded-full bg-white/12 text-white hover:bg-white/20 transition-colors cursor-pointer"
        >
          <X size={19} />
        </button>
      </div>
    )}
    </>
  )
}
