import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { X } from 'lucide-react'
import { cn } from '@/lib/cn'
import type { Annotation, AnnotationTextAnchor, DocSettings } from '@/db/db'
import type { FlowDoc } from './flowDoc'
import { saveScrollAndProgress } from '@/db/docs'
import { handleDocLink } from '@/lib/links'
import { usePinch } from '@/lib/usePinch'
import { collectTextAnchors, wrapText } from './reader/textAnchors'
import { clearFindMarks, highlightDomMatches, normalizeQuery, setActiveFindMark } from './reader/docFind'

export interface FlowSelectionInfo {
  text: string
  segIdx: number
  textAnchors: AnnotationTextAnchor[]
  /** 浮条锚点（视口坐标）：below=true 表示应显示在选区下方 */
  popover: { left: number; y: number; below: boolean }
}

export interface FlowJumpTarget {
  segIdx: number
  ratio: number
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
}

function startsWithTitleHeading(html: string, title: string): boolean {
  if (!title) return false
  let body = html.trimStart()
  // 跳过封面 / 卷扉页外层的 <div class="cover"> 等包装标签后再检视首标题
  for (let i = 0; i < 4; i++) {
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

/**
 * 流式阅读器（v1.3）：EPUB / DOCX / PPTX / TXT 统一滚动阅读。
 * 复用沉浸排版设置与批注体系（v1.3.1：划词高亮按章节/片定位，文本 mark 包裹）。
 */
export function FlowReader({ hash, flow, settings, annotations, jump, onSelection, onProgress, onRestored, onLoaded, scrollRef, initialTarget, onFontSizeChange, onActiveAnchor, findQuery = '', findActive = 0, onFindState, onSelectAnnotation }: Props) {
  const restoredRef = useRef(false)
  const lastWriteRef = useRef(0)
  const lastJumpTs = useRef(0)
  const lastReportedPct = useRef(-1)
  const lastReportedSegment = useRef(-1)
  const segRefs = useRef<(HTMLElement | null)[]>([])
  const [flashSeg, setFlashSeg] = useState<number | null>(null)
  /** 正文图片点开看大图（Word 扫描件、截图缩略图都靠它看清） */
  const [preview, setPreview] = useState<{ src: string; alt: string } | null>(null)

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
    const root = proseRef.current ?? container
    const candidates = root.querySelectorAll<HTMLElement>('.word-content .docx article > *, .flow-body > *, section[data-seg]')
    for (const el of candidates) {
      const r = el.getBoundingClientRect()
      if (r.height > 0 && r.bottom > cr.top + 8 && r.top < cr.bottom) {
        const gap = r.top - cr.top
        const ratio = gap < 0 ? Math.min(1, (cr.top - r.top) / r.height) : 0
        return { el, gap, ratio }
      }
    }
    return null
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
      if (scrollRef.current) scrollRef.current.style.overflowAnchor = ''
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

  // 进度上报：滚动位置 → 当前 segment + 总进度
  const report = useCallback(() => {
    const container = scrollRef.current
    if (!container) return
    const top = container.scrollTop
    const viewH = container.clientHeight
    const totalH = container.scrollHeight - viewH
    const pct = totalH > 0 ? Math.min(1, Math.max(0, top / totalH)) : 0
    // EPUB 扉页很短。长视口下用比例线会在扉页刚对齐顶部时提前亮起下一章。
    const sectionOffset = flow.unit === 'chapter' ? 16 : viewH * 0.35
    let idx = 0
    for (let i = 0; i < segRefs.current.length; i++) {
      const el = segRefs.current[i]
      if (el && el.offsetTop <= top + sectionOffset) idx = i
    }
    if (flow.unit === 'chapter' && totalH > 0 && top >= totalH - 1) idx = flow.segments.length - 1
    const el = segRefs.current[idx]
    const ratio = el && el.offsetHeight > 0
      ? Math.min(1, Math.max(0, (top - el.offsetTop) / el.offsetHeight))
      : 0
    const intPct = Math.round(pct * 100)
    if (intPct !== lastReportedPct.current || idx !== lastReportedSegment.current) {
      lastReportedPct.current = intPct
      lastReportedSegment.current = idx
      onProgress(idx, intPct / 100)
    }
    if (flow.toc?.length && onActiveAnchor && proseRef.current) {
      const cr = container.getBoundingClientRect()
      let active = flow.toc[0].anchor
      for (const item of flow.toc) {
        if (!item.anchor.startsWith('el:')) continue
        const target = proseRef.current.querySelector<HTMLElement>('#' + CSS.escape(item.anchor.slice(3)))
        if (target && target.getBoundingClientRect().top <= cr.top + viewH * 0.35) active = item.anchor
      }
      if (active !== lastActiveAnchor.current) {
        lastActiveAnchor.current = active
        onActiveAnchor(active)
      }
    }
    const now = Date.now()
    if (now - lastWriteRef.current > 1200) {
      lastWriteRef.current = now
      void saveScrollAndProgress(hash, top, { kind: 'flow', segIdx: idx, ratio }, pct)
    }
  }, [hash, flow.unit, flow.segments.length, flow.toc, onActiveAnchor, onProgress, scrollRef])

  useEffect(() => {
    const container = scrollRef.current
    if (!container) return
    container.addEventListener('scroll', report, { passive: true })
    return () => container.removeEventListener('scroll', report)
  }, [report, scrollRef])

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
      if (ann.textAnchors?.length) {
        for (const anchor of ann.textAnchors) {
          const root = roots[anchor.blockIdx]
          if (root) wrapText(root, anchor.text, ann.id, ann.color, anchor)
        }
      } else {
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
  }, [annotations, flow])

  const onFindStateRef = useRef(onFindState)
  onFindStateRef.current = onFindState
  const findMatchRootsRef = useRef<number[]>([])
  const lastFindScrollRef = useRef<{ query: string; active: number } | null>(null)

  useLayoutEffect(() => {
    const roots = segRefs.current
    const { total, matchRoots } = highlightDomMatches(roots, findQuery)
    findMatchRootsRef.current = matchRoots
    onFindStateRef.current?.({ total, searching: false })
  }, [findQuery, annotations, flow])

  useEffect(() => {
    const prose = proseRef.current
    if (!prose) return
    if (!normalizeQuery(findQuery)) {
      lastFindScrollRef.current = null
      setActiveFindMark(prose, -1)
      return
    }
    const segIdx = findMatchRootsRef.current[findActive]
    const segEl = segIdx != null ? segRefs.current[segIdx] : null
    if (segEl) segEl.style.contentVisibility = 'visible'
    const hit = setActiveFindMark(prose, findActive)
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
    if (segEl) {
      const t = window.setTimeout(() => segEl.style.removeProperty('content-visibility'), 2000)
      return () => window.clearTimeout(t)
    }
  }, [findQuery, findActive, annotations, flow, scrollRef])

  // EPUB 图片按需加载：只解压进入视口附近的图片，打开大书不再等全部资源
  useEffect(() => {
    const root = scrollRef.current
    const resolve = flow.resolveImage
    if (!root || !resolve) return
    let alive = true
    const load = async (img: HTMLImageElement) => {
      const path = img.dataset.epubSrc
      if (!path) return
      img.removeAttribute('data-epub-src')
      const url = await resolve(path)
      if (!alive) return
      if (url) img.src = url
      else img.remove()
    }
    const imgs = [...root.querySelectorAll<HTMLImageElement>('img[data-epub-src]')]
    if (!imgs.length) return
    if (!('IntersectionObserver' in window)) {
      for (const img of imgs) void load(img)
      return
    }
    const io = new IntersectionObserver((entries) => {
      for (const entry of entries) {
        if (!entry.isIntersecting) continue
        io.unobserve(entry.target)
        void load(entry.target as HTMLImageElement)
      }
    }, { root, rootMargin: '800px 0px' })
    for (const img of imgs) io.observe(img)
    return () => {
      alive = false
      io.disconnect()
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
  }, [flashSeg])

  // 恢复进度：优先深度进度
  // layout effect 让定位发生在绘制这一帧之前（否则先闪一下顶部再瞬移）；
  // 进度是从库里异步读的、可能比正文晚到，所以没拿到目标前不能把自己标成已完成
  const didInit = useRef(false)
  // 同一位置切换到另一篇文档时，组件会复用；恢复标记必须跟着新 flow 重置
  useLayoutEffect(() => {
    restoredRef.current = false
    didInit.current = false
    lastReportedPct.current = -1
    lastReportedSegment.current = -1
    fontAnchor.current = null
    typoAnchorRef.current = null
    pinchTarget.current = null
  }, [flow])
  useLayoutEffect(() => {
    if (didInit.current) return
    const container = scrollRef.current
    if (!container || !initialTarget) return
    const el = segRefs.current[initialTarget.segIdx]
    if (!el) return
    // 远处章节在 content-visibility 下只有占位高度，先强制渲染再读 offset，定位才准；
    // 渲染树稳定后恢复 auto，别让这一章永远保持全渲染
    el.style.contentVisibility = 'visible'
    container.scrollTop = el.offsetTop + el.offsetHeight * initialTarget.ratio
    const t = window.setTimeout(() => el.style.removeProperty('content-visibility'), 2000)
    restoredRef.current = true
    didInit.current = true
    onRestored()
    return () => window.clearTimeout(t)
  }, [initialTarget, onRestored, scrollRef])

  // 跳转锚点 f{n}[@ratio] / el:{id} / 批注精确定位闪烁
  useEffect(() => {
    if (!jump || jump.ts === lastJumpTs.current) return
    lastJumpTs.current = jump.ts
    const container = scrollRef.current
    if (!container) return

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
        container.scrollTo({ top: Math.max(0, top), behavior: 'smooth' })
        marks.forEach((m) => m.classList.add('ann-flash'))
        const t1 = window.setTimeout(() => marks.forEach((m) => m.classList.remove('ann-flash')), 2000)
        const t2 = seg ? window.setTimeout(() => seg.style.removeProperty('content-visibility'), 2000) : 0
        return () => { window.clearTimeout(t1); if (t2) window.clearTimeout(t2) }
      }
    }

    if (jump.anchor.startsWith('el:')) {
      const id = jump.anchor.slice(3)
      const target = proseRef.current?.querySelector<HTMLElement>('#' + CSS.escape(id))
      if (!target) return
      const seg = target.closest<HTMLElement>('[data-seg]')
      if (seg) seg.style.contentVisibility = 'visible'
      const top = container.scrollTop + (target.getBoundingClientRect().top - container.getBoundingClientRect().top) - 16
      container.scrollTo({ top: Math.max(0, top), behavior: 'smooth' })
      target.classList.add('ann-flash', 'rounded-[8px]')
      const t1 = window.setTimeout(() => target.classList.remove('ann-flash', 'rounded-[8px]'), 1600)
      const t2 = seg ? window.setTimeout(() => seg.style.removeProperty('content-visibility'), 2000) : 0
      return () => { window.clearTimeout(t1); if (t2) window.clearTimeout(t2) }
    }
    const m = jump.anchor.match(/^f(\d+)(?:@(\d*\.?\d+))?/)
    if (!m) return
    const idx = Number(m[1])
    const ratio = m[2] != null ? Number(m[2]) : null
    const el = segRefs.current[idx]
    if (el) {
      el.style.contentVisibility = 'visible'
      // 平滑滚过未排版的章节会改变目标偏移量。目录跳转直接对齐目标元素。
      if (flow.unit === 'chapter' && ratio == null) el.scrollIntoView({ block: 'start', behavior: 'instant' })
      else {
        const targetTop = ratio != null && Number.isFinite(ratio)
          ? el.offsetTop + el.offsetHeight * ratio
          : el.offsetTop - 8
        container.scrollTo({ top: Math.max(0, targetTop), behavior: 'smooth' })
      }
      if (ratio == null) setFlashSeg(idx)
      const t1 = setTimeout(() => setFlashSeg(null), 1600)
      const t2 = setTimeout(() => el.style.removeProperty('content-visibility'), 2000)
      return () => { clearTimeout(t1); clearTimeout(t2); el.style.removeProperty('content-visibility') }
    }
  }, [jump, annotations, flow.unit, scrollRef])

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
      popover: {
        left: rect.left + rect.width / 2,
        y: below ? rect.bottom : rect.top,
        below,
      },
    })
  }, [onSelection])

  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined
    const debounced = () => {
      clearTimeout(timer)
      timer = setTimeout(checkSelection, 250)
    }
    document.addEventListener('selectionchange', debounced)
    document.addEventListener('mouseup', checkSelection)
    document.addEventListener('touchend', debounced)
    return () => {
      clearTimeout(timer)
      document.removeEventListener('selectionchange', debounced)
      document.removeEventListener('mouseup', checkSelection)
      document.removeEventListener('touchend', debounced)
    }
  }, [checkSelection])

  const themeCls = `theme-${settings.theme}`

  // 字号/行距/主题变化只改外层 CSS 变量；这棵章节树保持引用不变，React 不会重建整篇 DOM
  const segmentEls = useMemo(() => flow.segments.map((seg, i) => (
    <section
      key={i}
      data-seg={i}
      ref={(el) => { segRefs.current[i] = el }}
      className={cn('flow-doc flow-seg', i > 0 && 'mt-10 pt-8 border-t border-outline/60')}
    >
      {flow.unit !== 'doc' && !startsWithTitleHeading(seg.html, seg.title ?? '') && (
        <h2 className="flow-seg-title">{seg.title}</h2>
      )}
      {/* seg.html 在 flowDoc 解析阶段已过 sanitizeHtml 白名单清洗（事件属性 / 脚本 / 危险协议都会被摘掉），
          这里不要再拼接任何未经清洗的外部 HTML */}
      <div className="flow-body" dangerouslySetInnerHTML={{ __html: seg.html }} />
    </section>
  )), [flow])

  return (
    <>
    {/* ref 必须挂在这个根节点上：滚动监听、进度上报、位置恢复、目录跳转全走 scrollRef，
        漏挂时这些路径会静默空转（容器是真的能滚，只是没人听见它的 scroll 事件） */}
    <div
      ref={scrollRef}
      // EPUB/DOCX 正文里的链接同样不能改掉 SPA 地址（详见 lib/links）；
      // 图片点开看大图 —— Word 里的图经常是整页扫描件，靠缩略图看不清
      onClick={(e) => {
        const target = e.target as Element
        const img = target.closest?.('img')
        if (img) {
          // 还没按需加载的 EPUB 图片只有一个透明占位，别拿它开大图
          if (img.hasAttribute('data-epub-src')) return
          const src = img.getAttribute('src')
          if (src) {
            e.preventDefault()
            setPreview({ src, alt: img.getAttribute('alt') ?? '' })
            return
          }
        }
        const a = target.closest?.('a[href]')
        if (a) { handleDocLink(e, a.getAttribute('href')); return }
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
      style={{ touchAction: 'pan-x pan-y' }}
      className={cn('h-full overflow-y-auto overscroll-contain', themeCls)}
    >
      <div
        ref={setProseNode}
        className="reader-prose mx-auto py-8 md:py-12"
      >
        {flow.styles && <style>{flow.styles}</style>}
        {segmentEls}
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
