import { useEffect, useMemo, useState } from 'react'
import {
  DndContext, DragOverlay, KeyboardSensor, MouseSensor, TouchSensor, useSensor, useSensors, useDroppable,
  closestCorners, pointerWithin, type CollisionDetection, type DragEndEvent, type DragStartEvent,
} from '@dnd-kit/core'
import { arraySwap, rectSwappingStrategy, SortableContext, sortableKeyboardCoordinates, useSortable } from '@dnd-kit/sortable'
import { CSS } from '@dnd-kit/utilities'
import { CalendarCheck, CalendarDays, Hourglass, Inbox, GripVertical, type LucideIcon } from 'lucide-react'
import { TIERS, TIER_LABEL, type Task, type Tier } from '@/db/db'
import { sortTasks } from '@/db/tasks'
import { moveTier, reorderTasks } from '@/db/tasks'
import { useUi } from '@/stores/ui'
import { TaskItem } from './TaskItem'
import { haptic } from '@/lib/haptics'
import { cn } from '@/lib/cn'
import { SORT_EASING, SORT_TRANSITION } from '@/lib/sortMotion'
import { prefersReducedMotion } from '@/lib/motion'

const TIER_ICON: Record<Tier, LucideIcon> = {
  today: CalendarCheck,
  upcoming: CalendarDays,
  anytime: Inbox,
  someday: Hourglass,
}

const TIER_COLOR: Record<Tier, string> = {
  today: 'var(--primary)',
  upcoming: 'var(--p2)',
  anytime: 'var(--ok)',
  someday: 'var(--p3)',
}

/**
 * 拖拽中的碰撞策略：指针明确落在某一列内时用「列内最近卡片」，
 * 否则退回「四角最近」——纯 closestCorners 在跨列时会被相邻列的卡片抢走落点。
 */
const collision: CollisionDetection = (args) => {
  const inColumn = pointerWithin(args)
  if (inColumn.length) return inColumn
  return closestCorners(args)
}

/** 同数据四视图之「看板」：按四清单分列，长按拖拽跨列移动 + 列内 FLIP 补位 */
export function BoardView({ tasks }: { tasks: Task[] }) {
  const [activeId, setActiveId] = useState<string | null>(null)
  const [pendingOrder, setPendingOrder] = useState<{ tier: Tier; ids: string[] } | null>(null)
  // 桌面按下拖动 6px 起拖；移动端长按 200ms 起拖——轻点仍是「打开详情」，滑动仍能滚页
  const sensors = useSensors(
    useSensor(MouseSensor, { activationConstraint: { distance: 6 } }),
    useSensor(TouchSensor, { activationConstraint: { delay: 200, tolerance: 8 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  )
  const taskLabel = (id: string | number) => tasks.find(task => task.id === id)?.title ?? '任务'
  const dropLabel = (id: string | number) => TIERS.includes(id as Tier) ? TIER_LABEL[id as Tier] : taskLabel(id)

  const byTier = useMemo(() => {
    const map = {} as Record<Tier, Task[]>
    for (const t of TIERS) map[t] = []
    for (const task of sortTasks(tasks.filter((t) => t.status !== 'done'))) map[task.tier].push(task)
    if (pendingOrder) {
      const tierTasks = map[pendingOrder.tier]
      const byId = new Map(tierTasks.map(task => [task.id, task]))
      map[pendingOrder.tier] = [...pendingOrder.ids.map(id => byId.get(id)).filter((task): task is Task => !!task), ...tierTasks.filter(task => !pendingOrder.ids.includes(task.id))]
    }
    return map
  }, [tasks, pendingOrder])

  useEffect(() => {
    if (!pendingOrder) return
    const saved = sortTasks(tasks.filter(t => t.status !== 'done' && t.tier === pendingOrder.tier)).map(t => t.id)
    if (saved.length !== pendingOrder.ids.length || saved.every((id, index) => id === pendingOrder.ids[index])) setPendingOrder(null)
  }, [tasks, pendingOrder])

  const activeTask = activeId ? tasks.find((t) => t.id === activeId) : null

  const onDragStart = (e: DragStartEvent) => {
    setActiveId(String(e.active.id))
    haptic('medium')
  }

  const onDragEnd = (e: DragEndEvent) => {
    setActiveId(null)
    const target = e.over?.id
    if (!target) return
    const id = String(e.active.id)
    const toTier = (TIERS as readonly string[]).includes(String(target))
      ? (String(target) as Tier)
      : tasks.find((t) => t.id === String(target))?.tier
    if (!toTier) return
    const from = tasks.find((t) => t.id === id)
    if (from && from.tier !== toTier) {
      haptic('light')
      void moveTier(id, toTier).catch(() => useUi.getState().toast('移动任务失败，请重试'))
    } else if (from && String(target) !== toTier) {
      const ids = byTier[toTier].map(t => t.id)
      const fromIndex = ids.indexOf(id)
      const toIndex = ids.indexOf(String(target))
      if (fromIndex < 0 || toIndex < 0 || fromIndex === toIndex) return
      setPendingOrder({ tier: toTier, ids: arraySwap(ids, fromIndex, toIndex) })
      void reorderTasks(ids, id, String(target), 'swap')
        .catch(() => { setPendingOrder(null); useUi.getState().toast('排序保存失败，请重试') })
    }
  }

  return (
    <DndContext
      sensors={sensors}
      collisionDetection={collision}
      onDragStart={onDragStart}
      onDragEnd={onDragEnd}
      onDragCancel={() => setActiveId(null)}
      accessibility={{
        screenReaderInstructions: { draggable: '按空格键拿起任务，方向键移动，再按空格键放下，Escape 键取消。' },
        announcements: {
          onDragStart: ({ active }) => `已拿起「${taskLabel(active.id)}」。`,
          onDragOver: ({ over }) => over ? `已移到「${dropLabel(over.id)}」。` : '当前没有可放置的位置。',
          onDragEnd: ({ over }) => over ? `已放到「${dropLabel(over.id)}」。` : '已取消移动。',
          onDragCancel: () => '已取消移动。',
        },
      }}
    >
      {/* 窄屏一列一屏左右滑（吸附），到 sm 才铺成 2 列 / xl 4 列 */}
      <div className="flex gap-3.5 md:gap-4 overflow-x-auto snap-x snap-mandatory pb-3 -mx-3.5 px-3.5 md:mx-0 md:px-0 enter">
        {TIERS.map((tier) => (
          <div key={tier} className="snap-start shrink-0 w-[86vw] sm:w-[280px] md:flex-1 md:min-w-[260px]">
            <BoardColumn tier={tier} tasks={byTier[tier]} />
          </div>
        ))}
      </div>
      <DragOverlay dropAnimation={{ duration: prefersReducedMotion() ? 0 : 220, easing: SORT_EASING }}>
        {activeTask && (
          <div aria-hidden="true" className="overflow-hidden rounded-md shadow-xl ring-1 ring-primary/15">
            <TaskItem task={activeTask} overlay />
          </div>
        )}
      </DragOverlay>
    </DndContext>
  )
}

function BoardColumn({ tier, tasks }: { tier: Tier; tasks: Task[] }) {
  const { setNodeRef, isOver } = useDroppable({ id: tier })
  const Icon = TIER_ICON[tier]
  const color = TIER_COLOR[tier]
  return (
    <div
      ref={setNodeRef}
      role="region"
      aria-label={`${TIER_LABEL[tier]}任务`}
      className={cn(
        // 只过渡 transform / 边框 / 背景，避免 transition-all 连带阴影逐帧重算
        'flex flex-col rounded-lg border p-2.5 min-h-[240px] transition-[transform,border-color,background-color] duration-[var(--dur-1)] ease-standard',
        isOver
          ? 'border-primary/60 bg-primary-soft/45 scale-[1.005]'
          : 'border-outline/90 bg-surface shadow-[var(--elev-card)]',
      )}
    >
      <div className="flex items-center gap-2 px-1.5 pt-1 pb-3">
        <span
          aria-hidden
          className="grid place-items-center size-6 rounded-sm shrink-0"
          style={{
            background: `color-mix(in srgb, ${color} 14%, transparent)`,
            color,
          }}
        >
          <Icon size={13.5} />
        </span>
        <span className="text-caption font-semibold tracking-[-0.01em]">{TIER_LABEL[tier]}</span>
        <span className="ml-auto inline-flex items-center justify-center h-5 min-w-5 px-1.5 rounded-full bg-surface-3/90 text-xs font-semibold text-on-surface-2 tabular-nums">
          {tasks.length}
        </span>
      </div>
      <SortableContext items={tasks.map((t) => t.id)} strategy={rectSwappingStrategy}>
        <div className="flex flex-col gap-2 flex-1">
          {tasks.map((task) => (
            <SortableCard key={task.id} task={task} />
          ))}
        </div>
      </SortableContext>
      {tasks.length === 0 && (
        <div className="grid place-items-center flex-1 min-h-[104px] px-3 text-center text-xs text-on-surface-2/85 border border-dashed border-outline/80 bg-surface-2/40 rounded-md">
          拖任务到这里，或用上方输入框 / 右下角加号添加
        </div>
      )}
    </div>
  )
}

/** sortable 卡片自带 droppable，所以落点可能是别的卡片 id；列容器另外注册成整列落点兜底 */
function SortableCard({ task }: { task: Task }) {
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({
    id: task.id,
    transition: SORT_TRANSITION,
  })
  return (
    <div
      ref={setNodeRef}
      style={{ transform: CSS.Translate.toString(transform), transition }}
      className={cn('group relative', isDragging && 'opacity-30')}
      data-dragging={isDragging ? 'true' : undefined}
      {...attributes}
      {...listeners}
    >
      <TaskItem task={task} />
      {/* 桌面端的显式可拖提示；手势本身在整张卡上，长按 200ms 才起拖 */}
      <span
        aria-hidden
        className="absolute right-9 top-1/2 -translate-y-1/2 grid place-items-center w-6 h-8 text-on-surface-2/80 opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 pointer-events-none transition-opacity"
      >
        <GripVertical size={16} />
      </span>
    </div>
  )
}
