import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type RefObject } from 'react'
import { useLiveQuery } from 'dexie-react-hooks'
import { useNavigate } from 'react-router'
import {
  ArrowUpDown, ArrowUpRight, Bookmark, ChevronLeft, ChevronRight, Highlighter, List,
  LocateFixed, MessageSquareText, Plus, ScanText, Search, Trash2, X,
} from 'lucide-react'
import type { LucideIcon } from 'lucide-react'
import type { Annotation, Doc, Task } from '@/db/db'
import { db } from '@/db/db'
import { cn } from '@/lib/cn'
import { fmtListDate } from '@/lib/date'
import type { TocItem } from '../PdfReader'
import { FLOW_KINDS, annotationAnchor, highlightLocator } from './locator'
import { annotationColorClass, HL_COLORS } from './types'

/**
 * 阅读器侧栏与小组件（从 DocReaderPage 抽出，纯展示、无业务状态）。
 * 目录 / 高亮 / 书签 / 批注 / 反链都在这里，页面只管把数据与回调传进来。
 */

export function IconBtn({
  children, label, onClick, className = '', active = false, compact = false, ...rest
}: {
  children: React.ReactNode
  label: string
  onClick?: () => void
  className?: string
  active?: boolean
  compact?: boolean
  'aria-expanded'?: boolean
  'aria-controls'?: string
  'aria-haspopup'?: 'dialog'
}) {
  return (
    <button
      aria-label={label}
      title={label}
      onClick={onClick}
      {...rest}
      className={cn('grid place-items-center shrink-0 transition-colors cursor-pointer',
        compact ? 'size-7 rounded-md' : 'size-11 rounded-[10px] md:rounded-[12px]',
        active ? 'bg-primary-soft text-primary' : 'text-on-surface-2 hover:bg-surface-3 hover:text-on-surface', className)}
    >
      {children}
    </button>
  )
}

type PanelTabOption<V extends string> = { value: V; label: string; count?: number }

/** 侧栏页签：轻量胶囊 + 计数，右侧留折叠按钮（抽屉里不传 collapse） */
export function PanelHead<V extends string>({
  value, onChange, tabs, collapse, className,
}: {
  value: V
  onChange: (v: V) => void
  tabs: PanelTabOption<V>[]
  collapse?: { side: 'left' | 'right'; onCollapse: () => void }
  className?: string
}) {
  const CollapseIcon = collapse?.side === 'left' ? ChevronLeft : ChevronRight
  return (
    <div className={cn('shrink-0 flex items-center gap-1 h-11 px-2.5 border-b border-outline/60', className)}>
      <div role="tablist" aria-label="面板切换" className="flex items-center gap-0.5 min-w-0">
        {tabs.map((t) => {
          const active = t.value === value
          return (
            <button
              key={t.value}
              type="button"
              role="tab"
              aria-selected={active}
              onClick={() => onChange(t.value)}
              className={cn(
                'h-7 px-2.5 rounded-[8px] text-[12.5px] font-medium inline-flex items-center gap-1.5 whitespace-nowrap transition-colors cursor-pointer',
                active
                  ? 'bg-surface text-on-surface shadow-sm'
                  : 'text-on-surface-2 hover:text-on-surface hover:bg-surface-3/60',
              )}
            >
              {t.label}
              {t.count != null && t.count > 0 && (
                <span className={cn(
                  'min-w-[16px] h-4 px-1 rounded-full grid place-items-center text-[10px] leading-none tabular-nums',
                  active ? 'bg-primary-soft text-primary' : 'bg-surface-3 text-on-surface-2',
                )}>
                  {t.count}
                </span>
              )}
            </button>
          )
        })}
      </div>
      {collapse && (
        <button
          type="button"
          aria-label={collapse.side === 'left' ? '收起目录栏' : '收起批注栏'}
          title="收起侧栏"
          onClick={collapse.onCollapse}
          className="ml-auto shrink-0 grid place-items-center w-7 h-7 rounded-[8px] text-on-surface-2 hover:text-on-surface hover:bg-surface-3/70 transition-colors cursor-pointer"
        >
          <CollapseIcon size={15} />
        </button>
      )}
    </div>
  )
}

/** 可拖拽分隔线：命中区 ±4px，双击复位；键盘 ←/→ 按 16px 步进（Shift 32px） */
export function PanelSplitter({
  side, width, min, max, label, ...rest
}: React.ComponentProps<'div'> & {
  side: 'left' | 'right'
  width: number
  min: number
  max: number
  label: string
}) {
  return (
    <div
      role="separator"
      aria-orientation="vertical"
      aria-label={label}
      aria-valuenow={Math.round(width)}
      aria-valuemin={min}
      aria-valuemax={max}
      tabIndex={0}
      title="拖动调节宽度，双击恢复默认"
      className={cn('reader-splitter', side === 'left' ? 'hidden lg:block' : 'hidden xl:block')}
      {...rest}
    />
  )
}

export function Stepper({ label, value, onMinus, onPlus }: { label: string; value: string; onMinus: () => void; onPlus: () => void }) {
  return (
    <div className="flex items-center justify-between">
      <span className="text-[12px] font-medium text-on-surface-2">{label}</span>
      <div className="flex items-center gap-2">
        <button type="button" aria-label={`减小${label}`} className="touch-target w-7 h-7 rounded-lg bg-surface-3 text-on-surface-2 hover:text-on-surface cursor-pointer" onClick={onMinus}>−</button>
        <span className="text-[13px] font-medium w-12 text-center tabular-nums">{value}</span>
        <button type="button" aria-label={`增大${label}`} className="touch-target w-7 h-7 rounded-lg bg-surface-3 text-on-surface-2 hover:text-on-surface cursor-pointer" onClick={onPlus}>+</button>
      </div>
    </div>
  )
}

/* ---------- 左栏内容 ---------- */

export function TocContent({
  doc, toc, mdHeadings, annotations, leftTab, currentLocator, activeAnchor, onJump, onDeleteBookmark,
}: {
  doc: Doc
  toc: TocItem[]
  mdHeadings: { level: number; text: string; blockIdx: number }[]
  annotations: Annotation[]
  leftTab: 'toc' | 'marks'
  currentLocator: string
  activeAnchor?: string
  onJump: (anchor: string, hl?: string) => void
  onDeleteBookmark: (id: string) => void
}) {
  const marks = useLiveQueryBookmarks(doc.hash)
  const tocScroll = useRef<HTMLDivElement>(null)
  const currentNum = currentLocator ? Number(currentLocator.slice(1)) : NaN

  // 当前章节 = 最后一个「已经到达」的目录项；还没滚动过时默认第一章，避免目录全灰
  const activeIndex = useMemo(() => {
    if (leftTab !== 'toc' || toc.length === 0) return -1
    if (toc.some((t) => t.anchor)) {
      return toc.findIndex((t) => t.anchor === activeAnchor)
    }
    if (!Number.isFinite(currentNum)) return 0
    let idx = 0
    let reachedPage = 0
    for (let i = 0; i < toc.length; i++) {
      const position = doc.kind === 'pdf' ? toc[i].page : toc[i].page - 1
      if (position <= currentNum && position >= reachedPage) {
        idx = i
        reachedPage = position
      }
    }
    return idx
  }, [leftTab, doc.kind, toc, currentNum, activeAnchor])

  return (
    <div ref={tocScroll} className="flex-1 overflow-y-auto px-2 pb-4 min-h-0">
      {leftTab === 'toc' ? (
        doc.kind === 'pdf' ? (
          toc.length > 0 ? (
            <TocList
              items={toc}
              activeIndex={activeIndex}
              anchor={(item) => item.anchor ?? `p${item.page}`}
              badge={(item) => String(item.page)}
              scrollRef={tocScroll}
              onJump={onJump}
            />
          ) : (
            <PanelEmpty icon={List} title="没有书签大纲" hint="这份 PDF 没有内置目录，可以用书签记位置。" />
          )
        ) : FLOW_KINDS.includes(doc.kind) ? (
          toc.length > 1 || toc.some((t) => t.anchor) ? (
            <TocList
              items={toc}
              activeIndex={activeIndex}
              anchor={(item) => item.anchor ?? `f${item.page - 1}`}
              badge={(item) => (item.anchor ? '' : String(item.page))}
              scrollRef={tocScroll}
              onJump={onJump}
            />
          ) : (
            <PanelEmpty icon={List} title="没有章节结构" hint="这份文档没有可解析的章节，直接滚动阅读即可。" />
          )
        ) : (
          <MdToc
            headings={mdHeadings}
            currentBlock={currentLocator.startsWith('b') ? Number(currentLocator.slice(1)) : null}
            onJump={onJump}
          />
        )
      ) : annotations.length === 0 ? (
        <PanelEmpty icon={Highlighter} title="还没有高亮" hint="划选正文，点浮条上的颜色即可高亮。" />
      ) : (
        <ul className="py-1.5">
          {annotations.map((a) => {
            const locator = highlightLocator(doc, a)
            return (
              <li key={a.id}>
                <button
                  type="button"
                  onClick={() => onJump(annotationAnchor(doc, a), a.id)}
                  className="relative w-full text-left rounded-[9px] pl-3 pr-2 py-2 hover:bg-surface-3/60 transition-colors cursor-pointer flex gap-2"
                >
                  <span className={cn('absolute left-0.5 top-2 bottom-2 w-[2.5px] rounded-full', annotationColorClass(a))} />
                  <span className="flex-1 min-w-0">
                    <span className="block text-[12.5px] leading-[1.55] line-clamp-3">{a.text}</span>
                    {(locator || a.comment) && (
                      <span className="mt-1 flex items-center gap-1.5 text-[10.5px] text-on-surface-2">
                        {locator && <span className="tabular-nums">{locator}</span>}
                        {a.comment && <MessageSquareText size={10} className="shrink-0" />}
                      </span>
                    )}
                  </span>
                </button>
              </li>
            )
          })}
        </ul>
      )}

      {marks.length > 0 && (
        <BookmarkList marks={marks} onJump={onJump} onDelete={onDeleteBookmark} />
      )}
    </div>
  )
}

// 目录里的高亮跳转需要同一个定位规则，这里从 locator 取，避免两处各写一份

/** PDF / 流式文档目录共用：当前章节着色 + 自动滚入视野 */
export function TocList({
  items, activeIndex, anchor, badge, onJump, scrollRef,
}: {
  items: TocItem[]
  activeIndex: number
  anchor: (item: TocItem) => string
  badge: (item: TocItem) => string
  onJump: (anchor: string) => void
  scrollRef: RefObject<HTMLDivElement>
}) {
  const rowHeight = 38
  const rowsRef = useRef<HTMLDivElement>(null)
  const toolsRef = useRef<HTMLDivElement>(null)
  const browsing = useRef(false)
  const [filter, setFilter] = useState('')
  const [reverse, setReverse] = useState(false)
  const [range, setRange] = useState({ first: 0, last: 24 })
  const display = useMemo(() => {
    const needle = filter.trim().toLowerCase()
    const filtered = items.map((item, index) => ({ item, index }))
      .filter(({ item }) => !needle || item.title.toLowerCase().includes(needle))
    return reverse ? filtered.reverse() : filtered
  }, [items, filter, reverse])
  const active = display.findIndex(({ index }) => index === activeIndex)
  const readPosition = useCallback(() => {
    const scroller = scrollRef.current
    const rows = rowsRef.current
    if (!scroller || !rows) return null
    const scrollerTop = scroller.getBoundingClientRect().top
    const toolsHeight = toolsRef.current?.offsetHeight ?? 0
    return { scroller, toolsHeight, top: rows.getBoundingClientRect().top - scrollerTop + scroller.scrollTop }
  }, [scrollRef])
  const updateRange = useCallback(() => {
    const position = readPosition()
    if (!position) return
    const { scroller, top } = position
    const start = Math.max(0, Math.floor((scroller.scrollTop - top) / rowHeight) - 8)
    const first = Math.min(start, Math.max(display.length - 1, 0))
    const last = Math.min(display.length, first + Math.ceil((scroller.clientHeight || 608) / rowHeight) + 17)
    setRange((prev) => prev.first === first && prev.last === last ? prev : { first, last })
  }, [display.length, readPosition])
  const locate = useCallback((index: number) => {
    const position = readPosition()
    if (index < 0 || !position) return
    const { scroller, top, toolsHeight } = position
    const y = top + index * rowHeight
    if (y < scroller.scrollTop + toolsHeight || y + rowHeight > scroller.scrollTop + scroller.clientHeight) {
      scroller.scrollTop = Math.max(0, y - toolsHeight - (scroller.clientHeight - toolsHeight) / 2)
    }
    updateRange()
  }, [readPosition, updateRange])

  useLayoutEffect(updateRange, [updateRange, display])
  useLayoutEffect(() => { if (!filter && !browsing.current) locate(active) }, [active, filter, locate])
  useEffect(() => {
    const el = scrollRef.current
    if (!el) return
    el.addEventListener('scroll', updateRange, { passive: true })
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(updateRange)
    observer?.observe(el)
    return () => { el.removeEventListener('scroll', updateRange); observer?.disconnect() }
  }, [scrollRef, updateRange])

  return (
    <nav className="py-1.5" aria-label="文档目录">
      <div ref={toolsRef} className="sticky top-0 z-10 flex items-center gap-1 bg-surface py-1.5">
        <input aria-label="筛选目录" value={filter} placeholder="筛选目录" className="min-w-0 flex-1 rounded-md bg-surface-3 px-2 py-1.5 text-xs"
          onChange={(event) => { browsing.current = true; setFilter(event.target.value); if (scrollRef.current) scrollRef.current.scrollTop = 0 }} />
        <IconBtn compact label={reverse ? '改为正序' : '改为倒序'} onClick={() => {
          browsing.current = true
          setReverse(!reverse)
          if (scrollRef.current) scrollRef.current.scrollTop = 0
          updateRange()
        }}><ArrowUpDown size={15} /></IconBtn>
        <IconBtn compact label="定位当前章节" onClick={() => { browsing.current = false; setFilter(''); if (!filter) locate(active) }}><LocateFixed size={15} /></IconBtn>
      </div>
      {!display.length && <p className="px-2 py-4 text-xs text-on-surface-2">没有匹配的目录项</p>}
      <div ref={rowsRef} className="relative" style={{ height: display.length * rowHeight }}>
      {display.slice(range.first, range.last).map(({ item, index }, visibleIndex) => {
        const selected = index === activeIndex
        return (
          <button
            key={`${item.anchor ?? item.page}-${index}`}
            type="button"
            aria-current={selected ? 'location' : undefined}
            title={item.title}
            onClick={() => onJump(anchor(item))}
            className={cn(
              'group absolute w-full flex items-center gap-2 text-left rounded-[9px] pr-2 transition-colors cursor-pointer',
              selected ? 'bg-primary-soft/70 text-on-surface' : 'text-on-surface-2 hover:bg-surface-3/60 hover:text-on-surface',
            )}
            style={{ top: (range.first + visibleIndex) * rowHeight, height: rowHeight, paddingLeft: 10 + Math.min(item.level, 4) * 12 }}
          >
            <span className={cn('shrink-0 w-1.5 h-1.5 rounded-full transition-colors', selected ? 'bg-primary' : 'bg-outline group-hover:bg-on-surface-2/50')} />
            <span className={cn('flex-1 min-w-0 text-[12.5px] leading-[1.35] line-clamp-2', selected && 'font-medium')}>{item.title}</span>
            <span className={cn('shrink-0 text-[10.5px] tabular-nums', selected ? 'text-primary' : 'text-on-surface-2/75')}>{badge(item)}</span>
          </button>
        )
      })}
      </div>
    </nav>
  )
}

function BookmarkList({
  marks, onJump, onDelete,
}: {
  marks: { id: string; label: string; anchor: string; quote?: string }[]
  onJump: (anchor: string) => void
  onDelete: (id: string) => void
}) {
  return (
    <section className="mt-2 border-t border-outline/60 pt-2" aria-label="书签">
      <div className="flex items-center gap-1.5 px-2.5 pt-0.5 pb-1 text-[11px] font-medium text-on-surface-2">
        <Bookmark size={12} />
        <span>书签</span>
        <span className="tabular-nums opacity-70">{marks.length}</span>
      </div>
      {marks.map((b) => (
        <div key={b.id} className="group flex items-start gap-1.5 rounded-[9px] pl-2.5 pr-1.5 py-1.5 hover:bg-surface-3/60 transition-colors">
          <button type="button" className="flex-1 min-w-0 text-left cursor-pointer" onClick={() => onJump(b.anchor)}>
            <span className="block text-[12.5px] leading-snug">{b.label}</span>
            {b.quote && <span className="block mt-0.5 text-[11px] leading-snug text-on-surface-2 line-clamp-2">{b.quote}</span>}
          </button>
          <button
            type="button"
            aria-label="删除书签"
            onClick={() => onDelete(b.id)}
            className="mt-0.5 shrink-0 opacity-0 group-hover:opacity-100 text-on-surface-2 hover:text-danger transition-opacity cursor-pointer"
          >
            <X size={12} />
          </button>
        </div>
      ))}
    </section>
  )
}

export function PanelEmpty({ icon: Icon, title, hint }: { icon: LucideIcon; title: string; hint: string }) {
  return (
    <div className="grid place-items-center text-center px-4 py-12">
      <div className="grid place-items-center w-11 h-11 rounded-[14px] bg-surface-3/60 text-on-surface-2 mb-3">
        <Icon size={18} strokeWidth={1.8} />
      </div>
      <p className="text-[12.5px] font-medium">{title}</p>
      <p className="text-[11.5px] text-on-surface-2 leading-relaxed mt-1 max-w-[210px]">{hint}</p>
    </div>
  )
}

/** MD 目录：标题由页面加载时一并解析，不再二次读文件 */
function MdToc({
  headings, currentBlock, onJump,
}: {
  headings: { level: number; text: string; blockIdx: number }[]
  currentBlock: number | null
  onJump: (anchor: string, hl?: string) => void
}) {
  const activeRef = useRef<HTMLButtonElement | null>(null)
  const activeIndex = useMemo(() => {
    if (currentBlock == null) return headings.length > 0 ? 0 : -1
    let idx = 0
    for (let i = 0; i < headings.length; i++) {
      if (headings[i].blockIdx <= currentBlock) idx = i
    }
    return idx
  }, [headings, currentBlock])

  useEffect(() => {
    if (activeIndex >= 0) activeRef.current?.scrollIntoView({ block: 'nearest' })
  }, [activeIndex])

  if (!headings.length) {
    return <PanelEmpty icon={List} title="没有标题" hint="在 Markdown 里用 # 写标题，目录会自动生成。" />
  }
  return (
    <nav className="py-1.5" aria-label="标题目录">
      {headings.map((h, i) => {
        const active = i === activeIndex
        const levelClass = h.level === 1 ? 'text-[13px] font-semibold' : h.level === 2 ? 'text-[12.5px]' : 'text-[12px]'
        return (
          <button
            key={`${h.blockIdx}-${i}`}
            ref={active ? activeRef : undefined}
            type="button"
            aria-current={active ? 'location' : undefined}
            onClick={() => onJump(`b${h.blockIdx}`)}
            className={cn(
              'group w-full flex items-start gap-2 text-left rounded-[9px] py-[7px] pr-2 transition-colors cursor-pointer',
              active ? 'bg-primary-soft/70 text-on-surface' : 'text-on-surface-2 hover:bg-surface-3/60 hover:text-on-surface',
            )}
            style={{ paddingLeft: 10 + Math.min(h.level - 1, 3) * 12 }}
          >
            <span className={cn('shrink-0 mt-[6px] w-1.5 h-1.5 rounded-full transition-colors', active ? 'bg-primary' : 'bg-outline group-hover:bg-on-surface-2/50')} />
            <span className={cn('flex-1 min-w-0 leading-[1.55] line-clamp-2', levelClass)}>{h.text}</span>
          </button>
        )
      })}
    </nav>
  )
}

/* ---------- 右栏内容 ---------- */

export type AnnotationKindFilter = 'all' | 'highlight' | 'shot' | 'commented'
export type AnnotationSortMode = 'position' | 'newest'

function annotationPosScore(a: Annotation): number {
  if (a.page != null) return a.page * 10000 + Math.round((a.rects?.[0]?.y ?? 0) * 1000)
  if (a.blockIdx != null) return a.blockIdx * 10000 + (a.textAnchors?.[0]?.start ?? 0)
  if (a.textAnchors?.[0]) return a.textAnchors[0].blockIdx * 10000 + a.textAnchors[0].start
  return Number.MAX_SAFE_INTEGER
}

/** 批注侧栏筛选与排序（纯函数） */
export function filterAndSortReaderAnnotations(
  annotations: Annotation[],
  opts: {
    query?: string
    color?: 'all' | Annotation['color']
    kind?: AnnotationKindFilter
    sortBy?: AnnotationSortMode
  },
): Annotation[] {
  const q = (opts.query ?? '').trim().toLowerCase()
  const color = opts.color ?? 'all'
  const kind = opts.kind ?? 'all'
  const sortBy = opts.sortBy ?? 'newest'

  const filtered = annotations.filter((a) => {
    if (color !== 'all' && a.color !== color) return false
    if (kind === 'shot' && a.kind !== 'shot') return false
    if (kind === 'highlight' && a.kind === 'shot') return false
    if (kind === 'commented' && !a.comment?.trim()) return false
    if (q) {
      const hay = `${a.text}\n${a.comment ?? ''}`.toLowerCase()
      if (!hay.includes(q)) return false
    }
    return true
  })

  return [...filtered].sort((a, b) => {
    if (sortBy === 'position') {
      const diff = annotationPosScore(a) - annotationPosScore(b)
      if (diff !== 0) return diff
    }
    return b.createdAt - a.createdAt
  })
}

export function RightContent({
  annotations, backlinks, docBacklinks = [], rightTab, onJump, onToTask, onDelete, onRecolor, onComment, onOcr, ocrBusyId, docId, anchorFor, focusAnnId,
}: {
  annotations: Annotation[]
  backlinks: Task[]
  docBacklinks?: Doc[]
  rightTab: 'anns' | 'backlinks'
  onJump: (anchor: string, hl?: string) => void
  onToTask: (ann: Annotation) => void
  onDelete: (id: string) => void
  onRecolor: (id: string, color: Annotation['color']) => void
  onComment: (id: string, comment?: string) => void
  onOcr?: (ann: Annotation) => void
  ocrBusyId?: string | null
  docId?: string
  anchorFor: (a: Annotation) => string
  focusAnnId?: { id: string; ts: number } | null
}) {
  const navigate = useNavigate()
  const [editing, setEditing] = useState<string | null>(null)
  const [commentDraft, setCommentDraft] = useState('')
  const [query, setQuery] = useState('')
  const [colorFilter, setColorFilter] = useState<'all' | Annotation['color']>('all')
  const [kindFilter, setKindFilter] = useState<AnnotationKindFilter>('all')
  const [sortBy, setSortBy] = useState<AnnotationSortMode>('position')

  const lastFocusTsRef = useRef(0)

  useEffect(() => {
    if (!focusAnnId || focusAnnId.ts === lastFocusTsRef.current) return
    const target = annotations.find((a) => a.id === focusAnnId.id)
    if (!target) return
    lastFocusTsRef.current = focusAnnId.ts
    setEditing(target.id)
    setCommentDraft(target.comment ?? '')
  }, [focusAnnId, annotations])

  const visible = useMemo(
    () => filterAndSortReaderAnnotations(annotations, { query, color: colorFilter, kind: kindFilter, sortBy }),
    [annotations, query, colorFilter, kindFilter, sortBy],
  )

  const commitComment = (id: string) => {
    onComment(id, commentDraft.trim() || undefined)
    setEditing(null)
  }

  if (rightTab === 'backlinks') {
    const empty = backlinks.length === 0 && docBacklinks.length === 0
    return (
      <div className="flex-1 overflow-y-auto px-2.5 pb-4 min-h-0">
        {empty ? (
          <PanelEmpty
            icon={ArrowUpRight}
            title="暂无引用"
            hint={docId ? '在其他文档中写 [[本文档标题]]，或从批注点「转任务」，双向引用都会显示在这里。' : '还没有任务或文档引用本文档。'}
          />
        ) : (
          <div className="flex flex-col gap-3 pt-2.5">
            {docBacklinks.length > 0 && (
              <div>
                <p className="text-[11px] text-on-surface-2 px-1.5 pb-2 tabular-nums">
                  {docBacklinks.length} 篇文档通过双链引用了本文档
                </p>
                <div className="flex flex-col gap-2">
                  {docBacklinks.map((d) => (
                    <button
                      key={d.id}
                      type="button"
                      onClick={() => navigate(`/docs/${d.id}`)}
                      className="group w-full text-left rounded-[12px] border border-outline bg-surface-2 px-3 py-2.5 hover:border-primary/35 hover:-translate-y-px transition-[border-color,transform] cursor-pointer"
                    >
                      <div className="flex items-start gap-2">
                        <span className="mt-[7px] w-1.5 h-1.5 rounded-full bg-ok/80 shrink-0" />
                        <p className="flex-1 text-[12.5px] font-medium leading-snug line-clamp-2">{d.title}</p>
                        <ArrowUpRight size={13} className="shrink-0 mt-0.5 text-on-surface-2 opacity-0 group-hover:opacity-100 transition-opacity" />
                      </div>
                      <p className="text-[10.5px] text-on-surface-2 mt-1 pl-3.5">
                        文档双链 · {d.kind.toUpperCase()}
                      </p>
                    </button>
                  ))}
                </div>
              </div>
            )}

            {backlinks.length > 0 && (
              <div>
                <p className="text-[11px] text-on-surface-2 px-1.5 pb-2 tabular-nums">
                  {backlinks.length} 个任务引用了本文档
                </p>
                <div className="flex flex-col gap-2">
                  {backlinks.map((t) => (
                    <button
                      key={t.id}
                      type="button"
                      onClick={() => {
                        navigate(`/tasks?tier=${t.tier}&focus=${t.id}`)
                      }}
                      className="group w-full text-left rounded-[12px] border border-outline bg-surface-2 px-3 py-2.5 hover:border-primary/30 hover:-translate-y-px transition-[border-color,transform] cursor-pointer"
                    >
                      <div className="flex items-start gap-2">
                        <span className="mt-[7px] w-1.5 h-1.5 rounded-full bg-primary/70 shrink-0" />
                        <p className="flex-1 text-[12.5px] font-medium leading-snug line-clamp-2">{t.title}</p>
                        <ArrowUpRight size={13} className="shrink-0 mt-0.5 text-on-surface-2 opacity-0 group-hover:opacity-100 transition-opacity" />
                      </div>
                      <p className="text-[10.5px] text-on-surface-2 mt-1 pl-3.5">
                        {t.tier === 'today' ? '今日' : t.tier === 'upcoming' ? '近期' : t.tier === 'anytime' ? '随时' : '将来'} · {t.status === 'doing' ? '进行中' : '待办'}
                      </p>
                    </button>
                  ))}
                </div>
              </div>
            )}
          </div>
        )}
      </div>
    )
  }

  return (
    <div className="flex-1 overflow-y-auto px-2.5 pb-4 min-h-0">
      {annotations.length === 0 ? (
        <PanelEmpty icon={Highlighter} title="还没有批注" hint="划选正文 → 选颜色高亮 → 高亮可加评论、一键转任务。" />
      ) : (
        <div className="pt-2 flex flex-col gap-2">
          {/* 批注筛选与排序 */}
          <div className="flex flex-col gap-1.5 pb-1">
            <div className="flex items-center gap-1.5">
              <div className="relative flex-1 min-w-0">
                <Search size={12} className="absolute left-2.5 top-1/2 -translate-y-1/2 text-on-surface-2/70 pointer-events-none" />
                <input
                  type="search"
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  placeholder="搜批注/评论…"
                  aria-label="搜索批注"
                  className="w-full h-7 pl-7 pr-2 rounded-[8px] bg-surface-2 border border-outline text-[11.5px] outline-none focus:border-primary/60"
                />
              </div>
              <button
                type="button"
                onClick={() => setSortBy((s) => (s === 'position' ? 'newest' : 'position'))}
                title={sortBy === 'position' ? '当前按原文位置排序，点击切换为最新' : '当前按最新时间排序，点击切换为原文顺序'}
                className="shrink-0 h-7 px-2 rounded-[8px] border border-outline bg-surface-2 text-[11px] text-on-surface-2 hover:text-on-surface inline-flex items-center gap-1 cursor-pointer"
              >
                <ArrowUpDown size={11} />
                {sortBy === 'position' ? '页序' : '最新'}
              </button>
            </div>
            <div className="flex items-center gap-1 flex-wrap px-0.5">
              <button
                type="button"
                onClick={() => setColorFilter('all')}
                className={cn(
                  'h-5 px-1.5 rounded text-[10.5px] cursor-pointer transition-colors',
                  colorFilter === 'all' ? 'bg-primary-soft text-primary font-medium' : 'text-on-surface-2 hover:bg-surface-3',
                )}
              >
                全色
              </button>
              {HL_COLORS.map((c) => (
                <button
                  key={c}
                  type="button"
                  aria-label={`仅看${c}色`}
                  onClick={() => setColorFilter((prev) => (prev === c ? 'all' : c))}
                  className={cn(
                    `w-3.5 h-3.5 rounded-full hl-${c} border cursor-pointer transition-transform`,
                    colorFilter === c ? 'border-on-surface scale-115 ring-1 ring-on-surface' : 'border-outline/60 opacity-80 hover:opacity-100',
                  )}
                />
              ))}
              <span className="w-px h-3 bg-outline mx-0.5" />
              {([
                ['all', '全部'],
                ['commented', '有评'],
                ['shot', '截图'],
              ] as const).map(([k, lbl]) => (
                <button
                  key={k}
                  type="button"
                  onClick={() => setKindFilter((prev) => (prev === k && k !== 'all' ? 'all' : k))}
                  className={cn(
                    'h-5 px-1.5 rounded text-[10.5px] cursor-pointer transition-colors',
                    kindFilter === k ? 'bg-primary-soft text-primary font-medium' : 'text-on-surface-2 hover:bg-surface-3',
                  )}
                >
                  {lbl}
                </button>
              ))}
              <span className="ml-auto text-[10.5px] text-on-surface-2 tabular-nums">
                {visible.length === annotations.length ? `${annotations.length} 条` : `${visible.length}/${annotations.length}`}
              </span>
            </div>
          </div>

          {visible.length === 0 ? (
            <p className="text-[12px] text-on-surface-2 text-center py-6">没有符合筛选条件的批注</p>
          ) : (
            visible.map((a) => (
              <article key={a.id} className="group relative rounded-[12px] border border-outline bg-surface-2 overflow-hidden transition-colors hover:border-primary/30">
                <span className={cn('absolute left-0 top-0 bottom-0 w-[3px]', annotationColorClass(a))} aria-hidden />
                <div className="pl-3 pr-2.5 py-2.5">
                  {a.kind === 'shot' && a.img && (
                    <div className="mb-2">
                      <button
                        type="button"
                        onClick={() => onJump(anchorFor(a), a.id)}
                        className="block w-full cursor-zoom-in"
                        aria-label="跳到截图所在页"
                      >
                        <img src={a.img} alt="区域截图" className="w-full rounded-[8px] border border-outline/70" />
                      </button>
                      {onOcr && (
                        <button
                          type="button"
                          disabled={ocrBusyId === a.id}
                          onClick={() => onOcr(a)}
                          className="mt-1.5 h-6 px-2 rounded-md border border-outline/80 bg-surface text-[11px] text-primary hover:bg-primary-soft/50 disabled:opacity-50 inline-flex items-center gap-1 cursor-pointer"
                        >
                          <ScanText size={11} />
                          {ocrBusyId === a.id ? 'OCR 识别中…' : a.text && a.text !== '区域截图' ? '重新识图' : 'OCR 识图取字'}
                        </button>
                      )}
                    </div>
                  )}
                  <button
                    type="button"
                    onClick={() => onJump(anchorFor(a), a.id)}
                    title="跳到原文位置"
                    className="w-full text-left cursor-pointer"
                  >
                    <span className="block text-[12.5px] leading-[1.6] text-on-surface line-clamp-4">{a.text}</span>
                  </button>
                  {a.comment && editing !== a.id && (
                    <p className="mt-1.5 ml-0.5 pl-2 border-l-2 border-outline/70 text-[11.5px] leading-relaxed text-on-surface-2 whitespace-pre-wrap">{a.comment}</p>
                  )}
                  {editing === a.id ? (
                    <div className="mt-1.5 flex flex-col gap-1.5">
                      <textarea
                        autoFocus
                        value={commentDraft}
                        onChange={(e) => setCommentDraft(e.target.value)}
                        onKeyDown={(e) => {
                          if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
                            e.preventDefault()
                            commitComment(a.id)
                          } else if (e.key === 'Escape') {
                            setEditing(null)
                          }
                        }}
                        rows={2}
                        placeholder="写下想法（Ctrl+Enter 保存）…"
                        className="w-full rounded-[8px] bg-surface border border-primary/50 px-2.5 py-1.5 text-[12px] outline-none resize-y"
                      />
                      <div className="flex justify-end gap-1.5">
                        <button
                          type="button"
                          onClick={() => setEditing(null)}
                          className="h-6 px-2.5 rounded-[6px] text-[11px] text-on-surface-2 hover:bg-surface-3 cursor-pointer"
                        >
                          取消
                        </button>
                        <button
                          type="button"
                          onClick={() => commitComment(a.id)}
                          className="h-6 px-2.5 rounded-[6px] bg-primary text-on-primary text-[11px] font-medium cursor-pointer"
                        >
                          保存
                        </button>
                      </div>
                    </div>
                  ) : null}
                  <div className="ann-actions mt-2 pt-1.5 border-t border-outline/60 flex items-center gap-0.5 -ml-1">
                    {a.kind !== 'shot' && HL_COLORS.map((c) => (
                      <button
                        key={c}
                        type="button"
                        aria-label={`改为${c}`}
                        onClick={() => onRecolor(a.id, c)}
                        className={`w-[18px] h-[18px] rounded-full hl-${c} border ${a.color === c ? 'border-on-surface' : 'border-outline/50'} cursor-pointer`}
                      />
                    ))}
                    {a.kind !== 'shot' && <span className="w-px h-3.5 bg-outline mx-1" />}
                    <MiniBtn
                      label="评论"
                      onClick={() => {
                        if (editing === a.id) setEditing(null)
                        else {
                          setEditing(a.id)
                          setCommentDraft(a.comment ?? '')
                        }
                      }}
                    >
                      <MessageSquareText size={13} />
                    </MiniBtn>
                    <MiniBtn label="定位" onClick={() => onJump(anchorFor(a), a.id)}><LocateFixed size={13} /></MiniBtn>
                    <MiniBtn label="转任务" onClick={() => onToTask(a)}><Plus size={13} /></MiniBtn>
                    <MiniBtn label="删除" danger onClick={() => onDelete(a.id)}><Trash2 size={13} /></MiniBtn>
                    <span className="ml-auto text-[10.5px] text-on-surface-2 pr-1 tabular-nums">
                      {a.page ? `p.${a.page} · ` : ''}{fmtListDate(a.createdAt)}
                    </span>
                  </div>
                </div>
              </article>
            ))
          )}
        </div>
      )}
    </div>
  )
}

function MiniBtn({ children, label, onClick, danger = false }: { children: React.ReactNode; label: string; onClick: () => void; danger?: boolean }) {
  return (
    <button
      aria-label={label}
      title={label}
      onClick={onClick}
      className={`grid place-items-center w-7 h-7 rounded-lg hover:bg-surface-3 cursor-pointer ${danger ? 'text-on-surface-2 hover:text-danger' : 'text-on-surface-2 hover:text-on-surface'}`}
    >
      {children}
    </button>
  )
}

/* 书签 live query（局部 hook） */
function useLiveQueryBookmarks(docHash: string) {
  return (
    useLiveQuery(
      () => db.bookmarks.where('docHash').equals(docHash).reverse().sortBy('createdAt'),
      [docHash],
      [] as { id: string; label: string; anchor: string; quote?: string; createdAt: number }[],
    ) ?? []
  )
}
