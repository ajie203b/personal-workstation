import { useEffect, useMemo, useRef, useState, type DragEvent, type MouseEvent, type PointerEvent as ReactPointerEvent } from 'react'
import { Link, useNavigate } from 'react-router'
import {
  ChevronDown,
  Compass,
  Ellipsis,
  FolderKanban,
  PictureInPicture2,
  Pin,
  PinOff,
  Plus,
  Search,
  Settings,
  SlidersHorizontal,
  Trash2,
  X,
} from 'lucide-react'
import { useLiveQuery } from 'dexie-react-hooks'
import { db } from '@/db/db'
import { IntelligenceCard } from '@/modules/intelligence/IntelligenceCard'
import { privateTools } from '@private-tools'
import { useUi } from '@/stores/ui'
import { cn } from '@/lib/cn'
import { isNative, isTauri } from '@/lib/native'
import { ToolIconTile } from '@/shared/ui/ToolIconTile'
import { Sheet } from '@/shared/ui/Sheet'
import { Button } from '@/shared/ui/Button'
import { DropdownMenu, DropdownMenuTrigger, MenuContent, MenuItem } from '@/shared/ui/Menu'
import { TOOL_CATALOG, type ToolEntry } from './toolCatalog'
import {
  activePinRemainingMs,
  orderGridItems,
  parseGridState,
  pinGridItemForOneDay,
  recordGridVisit,
  subGridId,
  TOOL_GRID_STATE_KEY,
  TOOL_VISITS_KEY,
  toolGridId,
  unpinGridItem,
} from './toolOrder'
import { fileToolFor, stageToolFiles, type FileTool } from './toolFileDrop'
import { setPendingOcrFiles } from './ocr/ocrHandoff'
import { ImportSubscriptionsSheet } from './subscriptions/ImportSubscriptionsSheet'
import { SubscriptionIcon } from './subscriptions/SubscriptionIcon'
import { deleteRssSources } from './subscriptions/store'
import { openDetachedWindow } from './subscriptions/containerBridge'
import type { RssSource } from './subscriptions/types'

const DROP_TARGETS: Partial<Record<string, FileTool>> = {
  '/tools/pdf': 'pdf',
  '/tools/ocr': 'ocr',
  '/tools/idphoto': 'idphoto',
}

type UnifiedGridItem =
  | {
      kind: 'tool'
      gridId: string
      title: string
      keywords: string
      group: string
      to: string
      tool: ToolEntry
    }
  | {
      kind: 'sub'
      gridId: string
      title: string
      keywords: string
      group: string
      to: string
      source: RssSource
    }

interface ActivePointerDrag {
  item: UnifiedGridItem
  fromIndex: number
  overIndex: number
  x: number
  y: number
}

function formatRemainingHours(ms: number): string {
  const hours = Math.ceil(ms / (60 * 60 * 1000))
  return hours >= 1 ? `${hours} 小时` : '不到 1 小时'
}

export function ToolsPage() {
  const privateBadges = privateTools.useToolBadges()
  const savedVisits = useLiveQuery(() => db.settings.get(TOOL_VISITS_KEY), [])
  const savedGrid = useLiveQuery(() => db.settings.get(TOOL_GRID_STATE_KEY), [])
  const rssSources = useLiveQuery(
    () => db.rssSources.filter((s) => s.enabled).toArray(),
    [],
  ) ?? []

  const navigate = useNavigate()
  const nativeClient = isNative() || isTauri()

  const [query, setQuery] = useState('')
  const [filterKey, setFilterKey] = useState<string>('all')
  const [filterOpen, setFilterOpen] = useState(false)
  const [rankingOpen, setRankingOpen] = useState(false)
  const [importOpen, setImportOpen] = useState(false)
  const [dragState, setDragState] = useState<ActivePointerDrag | null>(null)
  const [actionItem, setActionItem] = useState<{ item: UnifiedGridItem; index: number } | null>(null)

  const pendingPressRef = useRef<{
    item: UnifiedGridItem
    index: number
    startX: number
    startY: number
    pointerId: number
    pointerType: string
    touchTimer: number | null
  } | null>(null)
  const dragRef = useRef<ActivePointerDrag | null>(null)
  const suppressClickRef = useRef(false)

  const gridState = useMemo(
    () => parseGridState(savedGrid?.value, savedVisits?.value),
    [savedGrid?.value, savedVisits?.value],
  )

  const allItems = useMemo<UnifiedGridItem[]>(() => {
    const toolItems: UnifiedGridItem[] = TOOL_CATALOG.map((tool) => ({
      kind: 'tool',
      gridId: toolGridId(tool.to),
      title: tool.title,
      keywords: `${tool.title} ${tool.sub} ${tool.keywords}`.toLowerCase(),
      group: '本地工具',
      to: tool.to,
      tool,
    }))
    const subItems: UnifiedGridItem[] = rssSources.map((source) => ({
      kind: 'sub',
      gridId: subGridId(source.id),
      title: source.name,
      keywords: `${source.name} ${source.url} ${source.group ?? ''} ${source.comment ?? ''}`.toLowerCase(),
      group: source.group?.trim() || '未分组订阅',
      to: `/tools/subscriptions/view/${source.id}`,
      source,
    }))
    return orderGridItems([...toolItems, ...subItems], gridState)
  }, [rssSources, gridState])

  const subGroups = useMemo(() => {
    const set = new Set<string>()
    for (const s of rssSources) {
      if (s.group?.trim()) set.add(s.group.trim())
    }
    return [...set]
  }, [rssSources])

  const isFiltered = query.trim().length > 0 || filterKey !== 'all'

  const visibleItems = useMemo(() => {
    const q = query.trim().toLowerCase()
    return allItems.filter((item) => {
      if (filterKey === 'local' && item.kind !== 'tool') return false
      if (filterKey === 'subs' && item.kind !== 'sub') return false
      if (filterKey.startsWith('group:')) {
        const target = filterKey.slice(6)
        if (item.kind !== 'sub' || (item.source.group?.trim() || '') !== target) return false
      }
      if (!q) return true
      return item.keywords.includes(q)
    })
  }, [allItems, query, filterKey])

  // Pointer Events 拖拽引擎：不依赖 HTML5 drag，彻底兼容 Tauri WebView2（不会与系统文件拖放冲突）
  useEffect(() => {
    const clearPending = () => {
      const p = pendingPressRef.current
      if (p?.touchTimer !== null && p?.touchTimer !== undefined) {
        window.clearTimeout(p.touchTimer)
      }
      pendingPressRef.current = null
    }

    const hitGridIndex = (x: number, y: number): number | null => {
      const elements = document.elementsFromPoint(x, y)
      for (const el of elements) {
        const tile = (el as HTMLElement).closest?.('[data-grid-index]') as HTMLElement | null
        if (tile) {
          const raw = Number.parseInt(tile.dataset.gridIndex ?? '', 10)
          if (Number.isInteger(raw) && raw >= 0) return raw
        }
      }
      return null
    }

    const onPointerMove = (e: PointerEvent) => {
      const active = dragRef.current
      if (active) {
        e.preventDefault()
        const over = hitGridIndex(e.clientX, e.clientY)
        const next: ActivePointerDrag = {
          ...active,
          x: e.clientX,
          y: e.clientY,
          overIndex: over !== null ? over : active.overIndex,
        }
        dragRef.current = next
        setDragState(next)
        return
      }

      const pending = pendingPressRef.current
      if (!pending || pending.pointerId !== e.pointerId) return
      const dist = Math.hypot(e.clientX - pending.startX, e.clientY - pending.startY)
      if (pending.pointerType === 'touch') {
        // 触屏移动超过阈值且尚未进入长按态，按正常滚动取消长按
        if (dist > 10) clearPending()
        return
      }
      // 鼠标 / 触控板移动超过 7px 立即起拖
      if (dist > 7) {
        const started: ActivePointerDrag = {
          item: pending.item,
          fromIndex: pending.index,
          overIndex: pending.index,
          x: e.clientX,
          y: e.clientY,
        }
        clearPending()
        dragRef.current = started
        setDragState(started)
        document.body.style.userSelect = 'none'
      }
    }

    const finishPointer = () => {
      clearPending()
      const active = dragRef.current
      if (!active) return
      dragRef.current = null
      setDragState(null)
      document.body.style.userSelect = ''
      suppressClickRef.current = true
      window.setTimeout(() => { suppressClickRef.current = false }, 180)

      if (active.overIndex !== active.fromIndex) {
        void pinGridItemForOneDay(active.item.gridId, active.overIndex)
      }
    }

    window.addEventListener('pointermove', onPointerMove, { passive: false })
    window.addEventListener('pointerup', finishPointer)
    window.addEventListener('pointercancel', finishPointer)
    return () => {
      clearPending()
      document.body.style.userSelect = ''
      window.removeEventListener('pointermove', onPointerMove)
      window.removeEventListener('pointerup', finishPointer)
      window.removeEventListener('pointercancel', finishPointer)
    }
  }, [])

  const handleTilePointerDown = (event: ReactPointerEvent, item: UnifiedGridItem, index: number) => {
    if (event.button !== 0 && event.pointerType === 'mouse') return
    if (isFiltered) {
      if (event.pointerType === 'touch') {
        const timer = window.setTimeout(() => {
          suppressClickRef.current = true
          setActionItem({ item, index })
        }, 420)
        pendingPressRef.current = {
          item,
          index,
          startX: event.clientX,
          startY: event.clientY,
          pointerId: event.pointerId,
          pointerType: event.pointerType,
          touchTimer: timer,
        }
      }
      return
    }

    let touchTimer: number | null = null
    if (event.pointerType === 'touch') {
      const startX = event.clientX
      const startY = event.clientY
      touchTimer = window.setTimeout(() => {
        const cur = pendingPressRef.current
        if (!cur || cur.item.gridId !== item.gridId) return
        pendingPressRef.current = null
        const started: ActivePointerDrag = {
          item,
          fromIndex: index,
          overIndex: index,
          x: startX,
          y: startY,
        }
        dragRef.current = started
        setDragState(started)
        document.body.style.userSelect = 'none'
      }, 280)
    }

    pendingPressRef.current = {
      item,
      index,
      startX: event.clientX,
      startY: event.clientY,
      pointerId: event.pointerId,
      pointerType: event.pointerType,
      touchTimer,
    }
  }

  const allowFileDrop = (event: DragEvent) => {
    if (!event.dataTransfer.types.includes('Files')) return
    event.preventDefault()
    event.dataTransfer.dropEffect = 'copy'
  }

  const dropFiles = (event: DragEvent, target?: FileTool) => {
    const files = Array.from(event.dataTransfer.files)
    if (!files.length) return
    event.preventDefault()
    event.stopPropagation()
    const tool = fileToolFor(files, target)
    if (!tool) {
      useUi.getState().toast(target === 'idphoto' ? '证件照一次接收一张图片' : '请拖入同一类型的 PDF 或图片')
      return
    }
    if (tool === 'ocr') setPendingOcrFiles(files)
    else stageToolFiles(tool, files)
    navigate(tool === 'pdf' ? '/tools/pdf?tool=merge' : `/tools/${tool}`)
  }

  const handleContextMenu = (event: MouseEvent, item: UnifiedGridItem, index: number) => {
    event.preventDefault()
    setActionItem({ item, index })
  }

  const statusBadgeFor = (t: ToolEntry): { text: string; tone: string } | undefined => {
    const customBadge = privateBadges[t.to]
    if (customBadge) return customBadge
    if (t.nativeOnly && !nativeClient) {
      return { text: '客户端', tone: 'bg-surface-3/95 text-on-surface-2' }
    }
  }

  const moveItemToSlot = async (item: UnifiedGridItem, targetSlot: number) => {
    const clamped = Math.max(0, Math.min(allItems.length - 1, targetSlot))
    await pinGridItemForOneDay(item.gridId, clamped)
    setActionItem(null)
  }

  const renderTile = (item: UnifiedGridItem, idx: number) => {
    const isDragging = dragState?.item.gridId === item.gridId
    const isOver = dragState !== null && dragState.overIndex === idx && dragState.item.gridId !== item.gridId
    const badge = item.kind === 'tool' ? statusBadgeFor(item.tool) : undefined

    return (
      <Link
        key={item.gridId}
        to={item.to}
        draggable={false}
        data-grid-index={idx}
        onPointerDown={(e) => handleTilePointerDown(e, item, idx)}
        onDragOver={allowFileDrop}
        onDrop={(e) => {
          if (!e.dataTransfer.types.includes('Files')) return
          const targetTool = item.kind === 'tool' ? DROP_TARGETS[item.to] : undefined
          dropFiles(e, targetTool)
        }}
        onContextMenu={(e) => handleContextMenu(e, item, idx)}
        onClick={(e) => {
          if (suppressClickRef.current) {
            e.preventDefault()
            return
          }
          if (item.kind === 'sub') {
            void recordGridVisit(item.gridId)
          }
        }}
        title={item.title}
        aria-label={item.title}
        className={cn(
          'group relative flex flex-col items-center gap-1.5 rounded-2xl px-1.5 py-2.5 text-center select-none transition-all',
          !isFiltered && 'cursor-grab active:cursor-grabbing',
          'hover:bg-surface-2/85 active:scale-[0.97]',
          isDragging && 'opacity-35 scale-95 ring-1 ring-dashed ring-outline',
          isOver && 'ring-2 ring-primary bg-primary-soft/45 scale-[1.03]',
        )}
      >
        <div className="relative pointer-events-none">
          {item.kind === 'tool' ? (
            <ToolIconTile
              icon={item.tool.icon}
              size="lg"
              className="size-12 md:size-[60px] rounded-2xl shadow-xs ring-1 ring-inset ring-outline/60"
            />
          ) : (
            <SubscriptionIcon
              name={item.source.name}
              icon={item.source.icon}
              kind={item.source.kind}
              size="lg"
              className="size-12 md:size-[60px] rounded-2xl shadow-xs"
            />
          )}

          {badge && (
            <span
              className={cn(
                'absolute -right-1.5 -top-1.5 max-w-[68px] truncate rounded-full px-1.5 py-0.5 text-xs font-medium leading-none shadow-xs ring-1 ring-canvas',
                badge.tone,
              )}
            >
              {badge.text}
            </span>
          )}
        </div>

        <span className="pointer-events-none w-full text-xs md:text-caption font-medium leading-[1.3] text-on-surface line-clamp-2 break-words">
          {item.title}
        </span>
      </Link>
    )
  }

  return (
    <div className="mx-auto w-full max-w-6xl px-4 md:px-8 pt-3 md:pt-6 pb-24 md:pb-14 flex flex-col gap-4 md:gap-6 enter">
      <h1 className="sr-only">工具</h1>

      {/* 排行榜独立于目录的分类与排序。 */}
      <div>
        <button type="button" aria-controls="tool-ranking" aria-expanded={rankingOpen} onClick={() => setRankingOpen(open => !open)}
          className="flex min-h-11 w-full items-center justify-between rounded-xl bg-surface-2 px-3 text-sm font-semibold md:hidden">
          AI 模型智能排行榜
          <ChevronDown size={16} className={cn('text-on-surface-2 transition-transform', rankingOpen && 'rotate-180')} aria-hidden />
        </button>
        <div id="tool-ranking" className={cn(rankingOpen ? 'mt-2 md:mt-0' : 'hidden md:block')}>
          <IntelligenceCard />
        </div>
      </div>

      <section
        aria-labelledby="tool-directory-heading"
        data-tool-directory="true"
        onDragOver={allowFileDrop}
        onDrop={(e) => {
          if (e.dataTransfer.types.includes('Files')) dropFiles(e)
        }}
        className="flex flex-col gap-3"
      >
        <h2 id="tool-directory-heading" className="sr-only">小工具与订阅源</h2>

        <div className="flex items-center gap-2">
          <div className="relative flex-1 min-w-0">
            <Search size={15} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-on-surface-2" />
            <input
              type="search"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              aria-label="搜索工具或订阅源"
              placeholder="搜索工具或订阅源"
              className="h-11 md:h-9 w-full rounded-full border border-outline/80 bg-surface-2/80 pl-9 pr-8 text-sm text-on-surface focus:border-primary focus:bg-surface focus:outline-none md:placeholder:text-transparent transition-colors"
            />
            {query && (
              <button
                type="button"
                onClick={() => setQuery('')}
                aria-label="清空搜索"
                className="absolute right-2.5 top-1/2 -translate-y-1/2 text-on-surface-2 hover:text-on-surface"
              >
                <X size={14} />
              </button>
            )}
          </div>

          <button
            type="button"
            onClick={() => navigate('/tools/subscriptions/market')}
            title="源聚集地"
            aria-label="源聚集地"
            className="hidden size-9 shrink-0 place-items-center rounded-full bg-surface-2/80 text-on-surface-2 hover:bg-surface-3 hover:text-on-surface border border-outline/70 transition-colors md:grid"
          >
            <Compass size={17} />
          </button>

          <button
            type="button"
            onClick={() => setFilterOpen((v) => !v)}
            title="分组筛选"
            aria-label="分组筛选"
            className={cn(
              'grid size-11 md:size-9 shrink-0 place-items-center rounded-full border transition-colors',
              filterKey !== 'all' || filterOpen
                ? 'border-primary/40 bg-primary-soft text-primary'
                : 'border-outline/70 bg-surface-2/80 text-on-surface-2 hover:bg-surface-3 hover:text-on-surface',
            )}
          >
            <FolderKanban size={17} />
          </button>

          <button
            type="button"
            onClick={() => setImportOpen(true)}
            title="导入订阅源 / 新建轻应用"
            aria-label="导入订阅源"
            className="hidden size-9 shrink-0 place-items-center rounded-full bg-surface-2/80 text-on-surface-2 hover:bg-surface-3 hover:text-on-surface border border-outline/70 transition-colors md:grid"
          >
            <Plus size={18} />
          </button>

          <button
            type="button"
            onClick={() => navigate('/tools/subscriptions')}
            title="管理订阅源与轻应用"
            aria-label="管理订阅源"
            className="hidden size-9 shrink-0 place-items-center rounded-full bg-surface-2/80 text-on-surface-2 hover:bg-surface-3 hover:text-on-surface border border-outline/70 transition-colors md:grid"
          >
            <Settings size={17} />
          </button>
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <button type="button" aria-label="更多工具操作" className="grid size-11 shrink-0 place-items-center rounded-full border border-outline/70 bg-surface-2/80 text-on-surface-2 md:hidden">
                <Ellipsis size={19} aria-hidden />
              </button>
            </DropdownMenuTrigger>
            <MenuContent>
              <MenuItem onSelect={() => navigate('/tools/subscriptions/market')}><Compass size={17} aria-hidden />源聚集地</MenuItem>
              <MenuItem onSelect={() => setImportOpen(true)}><Plus size={17} aria-hidden />导入订阅源 / 新建轻应用</MenuItem>
              <MenuItem onSelect={() => navigate('/tools/subscriptions')}><Settings size={17} aria-hidden />管理订阅源与轻应用</MenuItem>
            </MenuContent>
          </DropdownMenu>
        </div>

        {filterOpen && (
          <div className="flex flex-wrap items-center gap-1.5 rounded-xl border border-outline/70 bg-surface px-3 py-2">
            <SlidersHorizontal size={13} className="text-on-surface-2 mr-1" />
            {[
              { key: 'all', label: `全部 (${allItems.length})` },
              { key: 'local', label: `本地工具 (${TOOL_CATALOG.length})` },
              { key: 'subs', label: `订阅源 (${rssSources.length})` },
              ...subGroups.map((g) => ({ key: `group:${g}`, label: g })),
            ].map((chip) => (
              <button
                key={chip.key}
                type="button"
                onClick={() => setFilterKey(chip.key)}
                className={cn(
                  'rounded-full px-2.5 py-1 text-xs font-medium transition-colors',
                  filterKey === chip.key
                    ? 'bg-primary text-on-primary'
                    : 'bg-surface-2 text-on-surface-2 hover:text-on-surface',
                )}
              >
                {chip.label}
              </button>
            ))}
          </div>
        )}

        <div className="grid grid-cols-4 sm:grid-cols-6 lg:grid-cols-7 xl:grid-cols-8 gap-x-2.5 gap-y-3 md:gap-x-3">
          {visibleItems.map((item, idx) => renderTile(item, idx))}
        </div>

        {visibleItems.length === 0 && (
          <div className="rounded-xl border border-dashed border-outline bg-surface p-8 text-center text-xs text-on-surface-2">
            没有匹配的工具或订阅源
          </div>
        )}
      </section>

      {/* 跟随指针的浮起拖拽预览 */}
      {dragState && (
        <div
          aria-hidden
          style={{ left: dragState.x, top: dragState.y }}
          className="pointer-events-none fixed z-[90] -translate-x-1/2 -translate-y-1/2 flex flex-col items-center gap-1 rounded-2xl bg-surface/95 px-3 py-2.5 shadow-xl ring-2 ring-primary/50 backdrop-blur-sm scale-105"
        >
          {dragState.item.kind === 'tool' ? (
            <ToolIconTile icon={dragState.item.tool.icon} size="lg" className="size-14 rounded-2xl" />
          ) : (
            <SubscriptionIcon
              name={dragState.item.source.name}
              icon={dragState.item.source.icon}
              kind={dragState.item.source.kind}
              size="lg"
              className="size-14 rounded-2xl"
            />
          )}
          <span className="max-w-[76px] truncate text-xs font-semibold text-on-surface">
            {dragState.item.title}
          </span>
        </div>
      )}

      <Sheet
        open={Boolean(actionItem)}
        onOpenChange={(open) => { if (!open) setActionItem(null) }}
        title={actionItem?.item.title ?? '操作'}
        compact
      >
        {actionItem && (() => {
          const { item, index } = actionItem
          const remain = activePinRemainingMs(gridState, item.gridId)
          return (
            <div className="flex flex-col gap-2.5 p-5">
              {remain > 0 && (
                <div className="rounded-lg bg-primary-soft/60 px-3 py-2 text-xs text-primary flex items-center justify-between">
                  <span>当前位置已固定（剩余约 {formatRemainingHours(remain)}）</span>
                  <button
                    type="button"
                    onClick={() => void unpinGridItem(item.gridId).then(() => {
                      setActionItem(null)
                      useUi.getState().toast('已取消位置固定，恢复按频率排序')
                    })}
                    className="inline-flex items-center gap-1 font-medium underline"
                  >
                    <PinOff size={12} />
                    取消固定
                  </button>
                </div>
              )}

              {!isFiltered && (
                <div className="grid grid-cols-3 gap-2">
                  <Button size="sm" variant="outline" onClick={() => void moveItemToSlot(item, 0)}>
                    <Pin size={13} />
                    移至首位
                  </Button>
                  <Button size="sm" variant="outline" disabled={index <= 0} onClick={() => void moveItemToSlot(item, index - 1)}>
                    前移一位
                  </Button>
                  <Button size="sm" variant="outline" disabled={index >= allItems.length - 1} onClick={() => void moveItemToSlot(item, index + 1)}>
                    后移一位
                  </Button>
                </div>
              )}

              {item.kind === 'sub' && (
                <div className="flex flex-col gap-2 pt-1 border-t border-outline">
                  {isTauri() && (
                    <Button
                      size="sm"
                      variant="outline"
                      onClick={() => {
                        void openDetachedWindow({
                          url: item.source.url,
                          title: item.source.name,
                          userAgent: item.source.customUa,
                          injectJs: item.source.allowInjectJs ? item.source.injectJs : undefined,
                        })
                        void recordGridVisit(item.gridId)
                        setActionItem(null)
                      }}
                    >
                      <PictureInPicture2 size={14} />
                      直接拆出独立窗口打开
                    </Button>
                  )}
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={() => { setActionItem(null); navigate('/tools/subscriptions') }}
                  >
                    管理 / 编辑此订阅源
                  </Button>
                  <Button
                    size="sm"
                    variant="danger"
                    onClick={() => void deleteRssSources([item.source.id]).then(() => {
                      setActionItem(null)
                      useUi.getState().toast(`已删除「${item.title}」`)
                    })}
                  >
                    <Trash2 size={14} />
                    删除此订阅源
                  </Button>
                </div>
              )}
            </div>
          )
        })()}
      </Sheet>

      <ImportSubscriptionsSheet open={importOpen} onOpenChange={setImportOpen} />
    </div>
  )
}
