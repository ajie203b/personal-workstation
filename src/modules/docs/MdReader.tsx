import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, isValidElement, type ReactNode } from 'react'
import { Check, Copy, X, ZoomIn, ZoomOut } from 'lucide-react'
import ReactMarkdown from 'react-markdown'
import { unified, type Plugin } from 'unified'
import remarkParse from 'remark-parse'
import type { Root, RootContent } from 'mdast'
import remarkGfm from 'remark-gfm'
import remarkCjkFriendly from 'remark-cjk-friendly'
import remarkCjkFriendlyGfmStrikethrough from 'remark-cjk-friendly-gfm-strikethrough'
import remarkMath from 'remark-math'
import rehypeRaw from 'rehype-raw'
import rehypeSanitize from 'rehype-sanitize'
import rehypeKatex from 'rehype-katex'
import 'katex/dist/katex.min.css'
import { saveScrollAndProgress } from '@/db/docs'
import type { Annotation, AnnotationTextAnchor, DocSettings } from '@/db/db'
import { handleDocLink, transformDocUrl } from '@/lib/links'
import { usePinch } from '@/lib/usePinch'
import { remarkHighlight } from './mdHighlight'
import { remarkWikiLinks } from './wikiLinks'
import { MermaidBlock, prepareMermaidPrint } from './MermaidBlock'
import { VideoMediaBlock } from './VideoMediaBlock'
import { markdownTableRanges, normalizeMarkdown } from './markdownContent'
import { MarkdownWordCount } from './MarkdownWordCount'
import { markdownSchema, rehypeReaderStyles } from './markdownPlugins'
import { collectTextAnchors, wrapText } from './reader/textAnchors'
import { clearFindMarks, highlightDomMatches, normalizeQuery, setActiveFindMark } from './reader/docFind'
import { firstVisibleReadingBlock, viewportBlock } from './reader/viewportBlock'

export interface MdSelectionInfo {
  text: string
  blockIdx: number
  textAnchors: AnnotationTextAnchor[]
  /** 浮条锚点（容器坐标）：below=true 表示应显示在选区下方（靠近顶部时翻转） */
  popover: { left: number; y: number; below: boolean }
}

interface Props {
  onLink?: (href: string) => void
  onWikiLink?: (target: string) => void
  renderImage?: (src: string | undefined, alt: string | undefined, openLightbox?: (src: string, alt: string) => void) => ReactNode
  hash: string
  md: string
  prepared?: PreparedMarkdown
  settings: DocSettings
  annotations: Annotation[]
  /** 深链定位：b7 / b7#annId */
  jump: { anchor: string; hl?: string; ts: number } | null
  onSelection: (sel: MdSelectionInfo | null) => void
  /** 上报当前进度：当前块号 + 阅读百分比 */
  onProgress: (blockIdx: number, pct: number) => void
  onOutline?: (headings: PreparedMarkdown['headings']) => void
  onRestored: () => void
  scrollRef: React.RefObject<HTMLDivElement>
  /** 初次挂载后的进度恢复 */
  initialTarget: { blockIdx: number; ratio: number } | null
  /** 双指缩放提交后的字号（px） */
  onFontSizeChange?: (px: number) => void
  findQuery?: string
  findActive?: number
  onFindState?: (state: { total: number; searching: boolean }) => void
  onSelectAnnotation?: (sel: { ann: Annotation; popover: { left: number; y: number; below: boolean } } | null) => void
}

const blockParser = unified()
  .use(remarkParse)
  .use(remarkGfm)
  .use(remarkCjkFriendly)
  .use(remarkCjkFriendlyGfmStrikethrough)
  .use(remarkMath)

function headingText(node: RootContent): string {
  if ('value' in node) return String(node.value)
  if ('children' in node) return node.children.map((child) => headingText(child as RootContent)).join('')
  return ''
}

function renderedHeadingText(heading: HTMLElement) {
  if (!heading.querySelector('.katex')) return heading.textContent?.trim() ?? ''
  const copy = heading.cloneNode(true) as HTMLElement
  for (const formula of copy.querySelectorAll('.katex')) {
    formula.replaceWith(formula.querySelector('annotation[encoding="application/x-tex"]')?.textContent
      ?? formula.textContent ?? '')
  }
  return copy.textContent?.trim() ?? ''
}

/** Use the same parsed blocks as the reader, including recovered tables and fenced code. */
export function parseMdBlocks(md: string): { headings: { level: number; text: string; blockIdx: number }[]; total: number } {
  const { headings, total } = prepareMarkdown(md)
  return { headings, total }
}

export interface PreparedMarkdown {
  source: string
  tree: Root
  headings: { level: number; text: string; blockIdx: number }[]
  total: number
}

export function prepareMarkdown(md: string): PreparedMarkdown {
  const source = normalizeMarkdown(md)
  const tree = blockParser.parse(source)
  const headings: { level: number; text: string; blockIdx: number }[] = []
  const blocks = tree.children.filter((node) => node.type !== 'definition' && node.type !== 'footnoteDefinition')
  blocks.forEach((node, blockIdx) => {
    if (node.type === 'heading') headings.push({ level: node.depth, text: headingText(node).trim(), blockIdx })
  })
  return { source, tree, headings, total: blocks.length }
}

/** 按 remark AST 切出顶层块原文（verbatim），并标记 TipTap 无法无损往返的复杂块。 */
export function splitMdBlocks(md: string): { source: string; complex: boolean }[] {
  const blocks = blockParser.parse(md).children
  const tables = markdownTableRanges(md)
  let tableIndex = 0
  const out: { source: string; complex: boolean }[] = []
  const lossy = (node: RootContent): boolean => {
    if (node.type === 'table' || node.type === 'math' || node.type === 'inlineMath' || node.type === 'html' || node.type === 'definition' || node.type === 'footnoteDefinition' || node.type === 'linkReference' || node.type === 'imageReference' || node.type === 'footnoteReference') return true
    // The rich parser deliberately rejects file URLs and serializes their labels as escaped text.
    if (node.type === 'link' && /^file:/i.test(node.url)) return true
    if (node.type === 'image' || (node.type === 'listItem' && 'checked' in node && node.checked != null)) return true
    // The rich editor serializes code using three backticks. Keep longer
    // fences intact when the sample itself contains a closing fence.
    if (node.type === 'code' && (['mermaid', 'kairos-video'].includes((node.lang ?? '').trim().toLowerCase()) || /(?:^|\n) {0,3}`{3,}[ \t]*(?:\n|$)/.test(node.value))) return true
    if ('children' in node) return (node.children as RootContent[]).some(lossy)
    return false
  }
  for (let i = 0; i < blocks.length; i++) {
    const node = blocks[i]
    const pos = node.position
    if (!pos) continue
    while (tables[tableIndex] && tables[tableIndex].end < pos.start.line) tableIndex++
    const table = tables[tableIndex]
    if (table && table.start <= pos.end.line) {
      let end = pos.end.offset
      while (blocks[i + 1]?.position && blocks[i + 1].position!.start.line <= table.end) {
        end = blocks[++i].position?.end.offset
      }
      out.push({ source: md.slice(pos.start.offset ?? 0, end ?? md.length), complex: true })
      continue
    }
    const source = md.slice(pos.start.offset ?? 0, pos.end.offset ?? md.length)
    const alert = node.type === 'blockquote' && /^>[ \t]*\[!(?:NOTE|TIP|IMPORTANT|WARNING|CAUTION)\](?=[ \t]|\r?$)/m.test(source)
    out.push({ source, complex: lossy(node) || alert || /\\\([\s\S]*?\\\)|\\\[[\s\S]*?\\\]/.test(source) })
  }
  return out
}

/** MD 阅读器：块锚点渲染 + 沉浸排版 + 划词高亮 */
export function MdReader({
  hash, md, prepared, settings, annotations, jump, onSelection, onProgress, onOutline, onRestored, scrollRef, initialTarget, onFontSizeChange, onLink, onWikiLink, renderImage, findQuery = '', findActive = 0, onFindState, onSelectAnnotation,
}: Props) {
  const content = useMemo(() => prepared ?? prepareMarkdown(md), [md, prepared])
  const bodyRef = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const root = bodyRef.current
    if (!root) return
    let alive = true
    let printing = false
    const prepare = () => { void prepareMermaidPrint(root) }
    const onKey = (event: KeyboardEvent) => {
      if (!(event.ctrlKey || event.metaKey) || event.shiftKey || event.altKey || event.key.toLowerCase() !== 'p') return
      if (printing) { event.preventDefault(); return }
      const ready = prepareMermaidPrint(root)
      if (!ready) return
      event.preventDefault()
      printing = true
      void ready.then(() => { if (alive) window.print() }).finally(() => { printing = false })
    }
    window.addEventListener('beforeprint', prepare)
    window.addEventListener('keydown', onKey)
    return () => {
      alive = false
      window.removeEventListener('beforeprint', prepare)
      window.removeEventListener('keydown', onKey)
    }
  }, [content])
  const lastScrollTop = useRef(0)
  const lastJumpTs = useRef(0)
  const restoredRef = useRef(false)
  const lastReportedPct = useRef(-1)
  const lastReportedBlock = useRef(-1)
  const lastWriteRef = useRef(0)
  const selectedHeading = useRef<{ index: number; top: number }>()
  const scrollFrame = useRef(0)
  const persistFrame = useRef(false)
  const reportRef = useRef<(persist: boolean) => void>(() => {})
  const scheduleReport = useCallback((persist = false) => {
    persistFrame.current ||= persist
    if (scrollFrame.current) return
    scrollFrame.current = requestAnimationFrame(() => {
      scrollFrame.current = 0
      const persist = persistFrame.current
      persistFrame.current = false
      reportRef.current(persist)
    })
  }, [])

  // 双指缩放 = 改字号（正文重排，比整体放大清晰，也不需要横向拖动）
  const proseRef = useRef<HTMLDivElement | null>(null)
  const [liveFont, setLiveFont] = useState(settings.fontSize)
  const liveFontRef = useRef(settings.fontSize)
  const baseFontRef = useRef(settings.fontSize)
  const typoStateRef = useRef({ widthPct: settings.widthPct, fontSize: liveFont, leading: settings.leading })
  typoStateRef.current = { widthPct: settings.widthPct, fontSize: liveFont, leading: settings.leading }
  const appliedTypoRef = useRef<{ widthPct: number; fontSize: number; leading: number } | null>(null)
  const typoAnchorRef = useRef<{ el: HTMLElement; gap: number; ratio: number; at: number } | null>(null)
  const fontAnchor = useRef<{ el: HTMLElement; gap: number; ratio: number } | null>(null)

  const applyProseTypography = useCallback((el: HTMLElement, s: { widthPct: number; fontSize: number; leading: number }) => {
    el.style.setProperty('--reader-width', `${s.widthPct}%`)
    el.style.fontSize = `${s.fontSize}px`
    el.style.setProperty('--md-leading', String(s.leading))
  }, [])

  const setProseNode = useCallback((el: HTMLDivElement | null) => {
    proseRef.current = el
    if (el && !appliedTypoRef.current) {
      const s = typoStateRef.current
      applyProseTypography(el, s)
      appliedTypoRef.current = { ...s }
    }
  }, [applyProseTypography])

  useEffect(() => {
    liveFontRef.current = settings.fontSize
    setLiveFont(settings.fontSize)
  }, [settings.fontSize])

  const captureFontAnchor = useCallback((): { el: HTMLElement; gap: number; ratio: number } | null => {
    const c = scrollRef.current
    const body = bodyRef.current
    if (!c || !body) return null
    const cr = c.getBoundingClientRect()
    if (cr.height <= 0) return null
    const hit = viewportBlock(c) ?? body.firstElementChild
    if (!(hit instanceof HTMLElement)) return null
    if (!hit) return null
    const r = hit.getBoundingClientRect()
    const gap = r.top - cr.top
    const ratio = gap < 0 && r.height > 0 ? Math.min(1, (cr.top - r.top) / r.height) : 0
    return { el: hit, gap, ratio }
  }, [scrollRef])

  usePinch(scrollRef, {
    onStart: () => { baseFontRef.current = liveFontRef.current; fontAnchor.current = captureFontAnchor() },
    onScale: (ratio) => {
      const px = Math.round(Math.min(32, Math.max(14, baseFontRef.current * ratio)))
      liveFontRef.current = px
      setLiveFont(px)
    },
    onEnd: () => {
      fontAnchor.current = null
      onFontSizeChange?.(liveFontRef.current)
    },
  })

  // 宽度 / 字号 / 行距变化时把当前阅读块钉在原地
  useLayoutEffect(() => {
    const prose = proseRef.current
    if (!prose) return
    const prev = appliedTypoRef.current
    const next = { widthPct: settings.widthPct, fontSize: liveFont, leading: settings.leading }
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
    } else if (c && c.scrollTop > 2) {
      if (typoAnchorRef.current && now - typoAnchorRef.current.at < 280 && typoAnchorRef.current.el.isConnected) {
        anchor = typoAnchorRef.current
      } else {
        anchor = captureFontAnchor()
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
  }, [settings.widthPct, liveFont, settings.leading, applyProseTypography, captureFontAnchor, scrollRef])

  // 顶级块分配锚点 id
  useLayoutEffect(() => {
    const el = bodyRef.current
    if (!el) return
    const headings: PreparedMarkdown['headings'] = []
    Array.from(el.children).forEach((child, i) => {
      if (!(child instanceof HTMLElement)) return
      if (!child.id) child.id = `b${i}`
      child.dataset.readerBlock = String(i)
      const level = /^H([1-6])$/.exec(child.tagName)?.[1]
      const text = level && renderedHeadingText(child)
      if (text) headings.push({ level: Number(level), text, blockIdx: i })
    })
    onOutline?.(headings)
  }, [content, onOutline])

  // 批注 → <mark> 包裹
  useLayoutEffect(() => {
    const el = bodyRef.current
    if (!el) return
    clearFindMarks(el)
    el.querySelectorAll('mark[data-ann]').forEach((m) => {
      const parent = m.parentNode
      if (parent) while (m.firstChild) parent.insertBefore(m.firstChild, m)
      m.remove()
      parent?.normalize()
    })
    for (const ann of annotations) {
      if (ann.blockIdx == null || !ann.text) continue
      const blocks = Array.from(el.children) as HTMLElement[]
      if (ann.textAnchors?.length) {
        for (const anchor of ann.textAnchors) {
          const block = blocks[anchor.blockIdx]
          if (block) wrapText(block, anchor.text, ann.id, ann.color, anchor)
        }
      } else {
        if (!wrapText(blocks.slice(ann.blockIdx), ann.text, ann.id, ann.color)) wrapText(blocks, ann.text, ann.id, ann.color)
      }
    }
  }, [annotations, md])

  const onFindStateRef = useRef(onFindState)
  onFindStateRef.current = onFindState
  const lastFindScrollRef = useRef<{ query: string; active: number } | null>(null)

  useLayoutEffect(() => {
    const el = bodyRef.current
    if (!el) return
    const roots = Array.from(el.children) as HTMLElement[]
    const { total } = highlightDomMatches(roots, findQuery)
    onFindStateRef.current?.({ total, searching: false })
  }, [findQuery, annotations, md])

  useEffect(() => {
    const el = bodyRef.current
    if (!el) return
    if (!normalizeQuery(findQuery)) {
      lastFindScrollRef.current = null
      setActiveFindMark(el, -1)
      return
    }
    const hit = setActiveFindMark(el, findActive)
    const prev = lastFindScrollRef.current
    if (prev && prev.query === findQuery && prev.active === findActive) return
    lastFindScrollRef.current = { query: findQuery, active: findActive }
    const container = scrollRef.current
    if (!hit || !container) return
    const cRect = container.getBoundingClientRect()
    const hRect = hit.getBoundingClientRect()
    const relTop = hRect.top - cRect.top
    if (relTop < 48 || relTop > container.clientHeight - 64) {
      const top = container.scrollTop + relTop - container.clientHeight * 0.35
      container.scrollTo({ top: Math.max(0, top), behavior: 'smooth' })
    }
  }, [findQuery, findActive, annotations, md, scrollRef])

  // 首次挂载：恢复深度阅读进度（保存以视口上 1/3 为阅读点，恢复用同一基准）
  // layout effect：定位要在绘制之前，避免先闪一下顶部再瞬移到上次阅读处
  useLayoutEffect(() => {
    if (restoredRef.current || !initialTarget) return
    const container = scrollRef.current
    const block = bodyRef.current?.children.item(initialTarget.blockIdx)
    if (container && block instanceof HTMLElement) {
      const offset = Math.max(0, block.offsetTop + initialTarget.ratio * block.offsetHeight - container.clientHeight * 0.3)
      container.scrollTop = offset
      restoredRef.current = true
      onRestored()
      scheduleReport()
    }
  }, [initialTarget, scrollRef, onRestored, scheduleReport])

  // 目录 / 批注精确定位与闪烁
  useEffect(() => {
    if (!jump || jump.ts === lastJumpTs.current) return
    lastJumpTs.current = jump.ts
    selectedHeading.current = undefined
    const container = scrollRef.current
    if (!container) return
    if (jump.hl) {
      const safeHl = typeof CSS !== 'undefined' && typeof CSS.escape === 'function' ? CSS.escape(jump.hl) : jump.hl.replace(/"/g, '\\"')
      const marks = Array.from(bodyRef.current?.querySelectorAll<HTMLElement>(`[data-ann="${safeHl}"]`) ?? [])
      const firstMark = marks[0]
      if (firstMark) {
        const top = container.scrollTop + (firstMark.getBoundingClientRect().top - container.getBoundingClientRect().top) - container.clientHeight * 0.28
        container.scrollTo({ top: Math.max(0, top), behavior: 'smooth' })
        marks.forEach((m) => m.classList.add('ann-flash'))
        const t = setTimeout(() => marks.forEach((m) => m.classList.remove('ann-flash')), 2000)
        return () => clearTimeout(t)
      }
    }
    const m = jump.anchor.match(/^b(\d+)/)
    if (!m) return
    const index = Number(m[1])
    const block = bodyRef.current?.children.item(index)
    if (!(block instanceof HTMLElement)) return
    if (block.matches('h1,h2,h3,h4,h5,h6')) {
      const top = container.scrollTop + block.getBoundingClientRect().top - container.getBoundingClientRect().top
      container.scrollTo({ top: Math.max(0, top), behavior: 'instant' })
      selectedHeading.current = { index, top: container.scrollTop }
      scheduleReport(true)
    } else container.scrollTo({ top: Math.max(0, block.offsetTop - 60), behavior: 'smooth' })
  }, [jump, annotations, scrollRef, scheduleReport])

  // 滚动：双坐标保存 + 进度上报
  const reportScroll = useCallback((persist: boolean) => {
    const container = scrollRef.current
    const body = bodyRef.current
    if (!container || !body) return
    const top = container.scrollTop
    const maxScroll = container.scrollHeight - container.clientHeight
    const pct = maxScroll > 0 ? Math.min(1, top / maxScroll) : 0

    // 当前块 = 视口上 1/3 处所在块
    const probe = top + container.clientHeight * 0.3
    let lo = 0
    let hi = body.children.length
    while (lo < hi) {
      const mid = (lo + hi) >>> 1
      if ((body.children[mid] as HTMLElement).offsetTop <= probe) lo = mid + 1
      else hi = mid
    }
    const current = Math.max(0, lo - 1)
    const bounds = container.getBoundingClientRect()
    let visible = firstVisibleReadingBlock(body, bounds.top, bounds.top + container.clientHeight)?.node
    while (visible && visible.parentElement !== body) visible = visible.parentElement ?? undefined
    const visibleIndex = visible instanceof HTMLElement ? Number(visible.dataset.readerBlock) : current
    const selected = selectedHeading.current
    const selectedBounds = selected && body.children.item(selected.index)?.getBoundingClientRect()
    if (selected && (Math.abs(top - selected.top) > 1 || !selectedBounds
      || selectedBounds.bottom <= bounds.top || selectedBounds.top >= bounds.top + container.clientHeight)) {
      selectedHeading.current = undefined
    }
    const readingBlock = selectedHeading.current?.index ?? visibleIndex
    const intPct = Math.round(pct * 100)
    if (intPct !== lastReportedPct.current || readingBlock !== lastReportedBlock.current) {
      lastReportedPct.current = intPct
      lastReportedBlock.current = readingBlock
      onProgress(readingBlock, intPct / 100)
    }
    if (!persist) return

    // 防快速翻页污染：单次位移 > 3000px 视为跳转，只更新 lastScroll
    // 写库节流至 500ms/次（阅读位置精度足够，避免每个滚动事件都开事务）
    const delta = Math.abs(top - lastScrollTop.current)
    lastScrollTop.current = top
    const now = Date.now()
    if (now - lastWriteRef.current < 500) return
    lastWriteRef.current = now
    if (delta < 3000) {
      const block = body.children[current] as HTMLElement | undefined
      const ratio = block && block.offsetHeight > 0
        ? Math.min(1, Math.max(0, (top + container.clientHeight * 0.3 - block.offsetTop) / block.offsetHeight))
        : 0
      void saveScrollAndProgress(hash, top, { kind: 'md', blockIdx: current, ratio }, pct)
    } else {
      void saveScrollAndProgress(hash, top, null, pct)
    }
  }, [hash, onProgress, scrollRef])
  reportRef.current = reportScroll
  const onScroll = useCallback(() => scheduleReport(true), [scheduleReport])
  useLayoutEffect(() => {
    scheduleReport()
  }, [content, scheduleReport, settings.fontSize, settings.leading, settings.widthPct])
  useEffect(() => {
    const body = bodyRef.current
    const container = scrollRef.current
    if (!body || !container) return
    const refresh = () => scheduleReport()
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(refresh)
    observer?.observe(body)
    observer?.observe(container)
    body.addEventListener('load', refresh, true)
    body.addEventListener('error', refresh, true)
    return () => {
      observer?.disconnect()
      body.removeEventListener('load', refresh, true)
      body.removeEventListener('error', refresh, true)
      cancelAnimationFrame(scrollFrame.current)
      scrollFrame.current = 0
      persistFrame.current = false
    }
  }, [scheduleReport, scrollRef])

  // 划词检测（mouseup 与移动端 selectionchange/touchend 共用）
  const checkSelection = useCallback(() => {
    const sel = window.getSelection()
    const container = scrollRef.current
    if (!sel || sel.isCollapsed || !container) {
      onSelection(null)
      return
    }
    const text = sel.toString().trim()
    if (!text) {
      onSelection(null)
      return
    }
    const range = sel.getRangeAt(0)
    const body = bodyRef.current
    if (!body?.contains(range.startContainer) || !body.contains(range.endContainer)) {
      onSelection(null)
      return
    }
    const textAnchors = collectTextAnchors(range, Array.from(body.children) as HTMLElement[])
    if (!textAnchors.length) { onSelection(null); return }
    const blockIdx = textAnchors[0].blockIdx
    const rect = range.getBoundingClientRect()
    // 视口坐标（浮条为 fixed 定位，不受滚动容器裁剪）
    const topAbs = rect.top
    const bottomAbs = rect.bottom
    const below = topAbs < 90
    onSelection({
      text,
      blockIdx,
      textAnchors,
      popover: {
        left: rect.left + rect.width / 2,
        y: below ? bottomAbs : topAbs,
        below,
      },
    })
  }, [onSelection, scrollRef])

  const onMouseUp = useCallback(() => checkSelection(), [checkSelection])

  // 移动端：长按选择后无 mouseup，用 selectionchange / touchend 触发
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined
    const debounced = () => {
      clearTimeout(timer)
      timer = setTimeout(checkSelection, 250)
    }
    document.addEventListener('selectionchange', debounced)
    document.addEventListener('touchend', debounced)
    return () => {
      clearTimeout(timer)
      document.removeEventListener('selectionchange', debounced)
      document.removeEventListener('touchend', debounced)
    }
  }, [checkSelection])

  return (
    <div className={`h-full min-h-0 flex flex-col theme-${settings.theme}`}>
    <div
      ref={scrollRef}
      onScroll={onScroll}
      style={{ touchAction: 'pan-x pan-y' }}
      className="flex-1 min-h-0 overflow-y-auto overscroll-contain"
    >
      <div
        ref={setProseNode}
        // 宽度完全交给滑块与居中版心：100% 占满可用画布并留出对称呼吸边距，窄栏居中且不裁切
        className="reader-prose mx-auto py-8 md:py-12 min-w-0"
      >
        <div
          ref={bodyRef}
          className="md-body"
          data-long-markdown={content.total >= 250 || undefined}
          onMouseUp={onMouseUp}
          onClick={(e) => {
            if (!onSelectAnnotation || window.getSelection()?.isCollapsed === false) return
            const target = e.target as Element
            if (target.closest('a[href]')) return
            const mark = target.closest('mark[data-ann]') as HTMLElement | null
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
          }}
        >
          <MarkdownContent source={content.source} prepared={content} onLink={onLink} onWikiLink={onWikiLink} renderImage={renderImage} />
        </div>
      </div>
    </div>
    <MarkdownWordCount markdown={md} />
    </div>
  )
}

function CodeBlockPre({ children }: { children?: ReactNode }) {
  const [copied, setCopied] = useState(false)
  const child = Array.isArray(children) ? children.find(isValidElement) : children
  if (isValidElement(child)) {
    const props = child.props as { className?: string; children?: ReactNode }
    const cls = typeof props.className === 'string' ? props.className : ''
    const text = (Array.isArray(props.children) ? props.children.join('') : String(props.children ?? '')).replace(/\n+$/, '')
    if (/(?:^|\s)language-mermaid(?:\s|$)/.test(cls)) {
      return <MermaidBlock chart={text} />
    }
    if (/(?:^|\s)language-kairos-video(?:\s|$)/.test(cls)) {
      return <VideoMediaBlock config={text} />
    }
    const langMatch = cls.match(/language-([a-zA-Z0-9_+#-]+)/)
    const lang = langMatch?.[1] ?? ''
    const copyCode = () => {
      void navigator.clipboard.writeText(text).then(() => {
        setCopied(true)
        window.setTimeout(() => setCopied(false), 1500)
      }).catch(() => undefined)
    }
    return (
      <div className="relative group my-3">
        <div className="absolute right-2 top-2 z-10 flex items-center gap-1 opacity-0 group-hover:opacity-100 focus-within:opacity-100 transition-opacity print:hidden">
          {lang && (
            <span className="px-1.5 py-0.5 rounded bg-surface/85 border border-outline/70 text-xs font-mono text-on-surface-2 uppercase">
              {lang}
            </span>
          )}
          <button
            type="button"
            aria-label="复制代码"
            onClick={copyCode}
            className="inline-flex items-center gap-1 h-6 px-2 rounded bg-surface/90 border border-outline/80 text-xs font-medium text-on-surface-2 hover:text-on-surface hover:bg-surface-2 cursor-pointer"
          >
            {copied ? <Check size={12} className="text-ok" /> : <Copy size={16} />}
            {copied ? '已复制' : '复制'}
          </button>
        </div>
        <pre>{children}</pre>
      </div>
    )
  }
  return <pre>{children}</pre>
}

/** Keep parsing and DOM stable while typography, selection and toolbar state change. */
export const MarkdownContent = memo(function MarkdownContent({ source, prepared, onLink, onWikiLink, renderImage }: Pick<Props, 'prepared' | 'onLink' | 'onWikiLink' | 'renderImage'> & { source: string }) {
  const content = useMemo(() => prepared ?? prepareMarkdown(source), [prepared, source])
  // Remark transforms mutate nodes. Keep the outline's tree reusable across renders.
  const reuseTree = useMemo<Plugin>(() => function () {
    this.parser = () => structuredClone(content.tree)
  }, [content.tree])
  const [lightbox, setLightbox] = useState<{ src: string; alt: string; scale: number } | null>(null)

  useEffect(() => {
    if (!lightbox) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setLightbox(null)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [lightbox])

  return (
    <>
      <ReactMarkdown
        remarkPlugins={[reuseTree, remarkHighlight, remarkWikiLinks]}
        rehypePlugins={[rehypeRaw, [rehypeSanitize, markdownSchema], rehypeReaderStyles, [rehypeKatex, { trust: false, strict: false, maxSize: 20, maxExpand: 1000 }]]}
        urlTransform={transformDocUrl}
        components={{
          pre: ({ children }) => <CodeBlockPre>{children}</CodeBlockPre>,
          table: ({ node: _node, children, ...rest }) => (
            <div className="md-table-scroll" tabIndex={0} role="region" aria-label="表格，可横向滚动"><table {...rest}>{children}</table></div>
          ),
          // 链接统一接管：否则 #锚点/相对路径会改掉 hash 路由，直接跳回今日页
          a: ({ href, children, ...rest }) => {
            // remarkHighlight 把 ==color|文字== 变成 hl:color 链接，这里画回高亮（严格白名单颜色防类名注入）
            if (href?.startsWith('hl:')) {
              const raw = href.slice(3).trim()
              const color = /^(yellow|green|blue|red)$/.test(raw) ? raw : 'yellow'
              return <mark className={`hl-${color}`}>{children}</mark>
            }
            if (href?.startsWith('wiki:')) {
              let target = href.slice(5)
              try { target = decodeURIComponent(target) } catch { /* keep raw */ }
              return (
                <a
                  href={`#wiki-${encodeURIComponent(target)}`}
                  data-wiki-target={target}
                  onClick={(e) => {
                    e.preventDefault()
                    onWikiLink?.(target)
                  }}
                  className="inline-flex items-baseline gap-0.5 px-1 -mx-0.5 rounded-xs text-primary bg-primary-soft/55 hover:bg-primary-soft border-b border-dashed border-primary/50 no-underline transition-colors cursor-pointer"
                  {...rest}
                >
                  {children}
                </a>
              )
            }
            return (
              <a href={href} rel="noreferrer noopener" onClick={(e) => { if (onLink && href) { e.preventDefault(); onLink(href) } else handleDocLink(e, href) }} {...rest}>
                {children}
              </a>
            )
          },
          img: ({ src, alt, ...rest }) => renderImage ? renderImage(src, alt, (resolved, label) => {
            if (resolved) setLightbox({ src: resolved, alt: label, scale: 1 })
          }) : (
            <img
              src={src}
              alt={alt ?? ''}
              loading="lazy"
              onClick={() => { if (src) setLightbox({ src, alt: alt ?? '', scale: 1 }) }}
              className="rounded-sm border border-outline/50 cursor-zoom-in"
              {...rest}
            />
          ),
        }}
      >
        {content.source}
      </ReactMarkdown>

      {lightbox && (
        <ImageLightbox
          src={lightbox.src}
          alt={lightbox.alt}
          scale={lightbox.scale}
          onScaleChange={(next) => setLightbox((prev) => prev ? { ...prev, scale: next } : null)}
          onClose={() => setLightbox(null)}
        />
      )}
    </>
  )
})

export function ImageLightbox({
  src,
  alt,
  scale,
  onScaleChange,
  onClose,
}: {
  src: string
  alt: string
  scale: number
  onScaleChange: (scale: number) => void
  onClose: () => void
}) {
  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="图片预览"
      onClick={onClose}
      className="fixed inset-0 z-50 flex flex-col items-center justify-center bg-black/80 backdrop-blur-sm p-4 print:hidden"
    >
      <div className="flex items-center gap-2 mb-3" onClick={(e) => e.stopPropagation()}>
        <button
          type="button"
          aria-label="缩小图片"
          onClick={() => onScaleChange(Math.max(0.5, Number((scale - 0.25).toFixed(2))))}
          className="grid place-items-center size-9 rounded-full bg-white/15 text-white hover:bg-white/25 cursor-pointer"
        >
          <ZoomOut size={16} />
        </button>
        <span className="text-xs text-white/90 tabular-nums min-w-[44px] text-center">
          {Math.round(scale * 100)}%
        </span>
        <button
          type="button"
          aria-label="放大图片"
          onClick={() => onScaleChange(Math.min(3, Number((scale + 0.25).toFixed(2))))}
          className="grid place-items-center size-9 rounded-full bg-white/15 text-white hover:bg-white/25 cursor-pointer"
        >
          <ZoomIn size={16} />
        </button>
        <button
          type="button"
          aria-label="关闭图片预览"
          onClick={onClose}
          className="grid place-items-center size-9 rounded-full bg-white/15 text-white hover:bg-white/25 cursor-pointer"
        >
          <X size={16} />
        </button>
      </div>
      <div className="max-w-[92vw] max-h-[82vh] overflow-auto rounded-md" onClick={(e) => e.stopPropagation()}>
        <img
          src={src}
          alt={alt}
          style={{ transform: `scale(${scale})`, transformOrigin: 'center center' }}
          className="max-w-full max-h-[80vh] object-contain transition-transform duration-[var(--dur-1)]"
        />
      </div>
      {alt && <p className="mt-2 text-xs text-white/80 max-w-xl truncate">{alt}</p>}
    </div>
  )
}
