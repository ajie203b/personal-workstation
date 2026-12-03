import { useMemo } from 'react'
import { CircleArrowRight, AlertTriangle, CalendarClock, Archive, ArrowLeftRight } from 'lucide-react'
import type { Task } from '@/db/db'
import { sortTasks, updateTask } from '@/db/tasks'
import { Button } from '@/shared/ui/Button'
import { daysFromToday, fmtDue } from '@/lib/date'
import { cn } from '@/lib/cn'

interface Props {
  tasks: Task[]
  onOpenTask: (id: string) => void
}

type Quadrant = 'q1' | 'q2' | 'q3' | 'q4'

interface QuadMeta {
  key: Quadrant
  label: string
  desc: string
  icon: typeof CircleArrowRight
  color: string
}

const QUADS: QuadMeta[] = [
  { key: 'q1', label: '立即做', desc: '紧急 + 重要', icon: CircleArrowRight, color: 'var(--p0)' },
  { key: 'q2', label: '计划做', desc: '重要 · 不紧急', icon: CalendarClock, color: 'var(--p2)' },
  { key: 'q3', label: '委托/简化', desc: '紧急 · 不重要', icon: AlertTriangle, color: 'var(--p1)' },
  { key: 'q4', label: '减少做', desc: '不紧急 · 不重要', icon: Archive, color: 'var(--p3)' },
]

function classify(task: Task): Quadrant {
  const important = task.priority <= 1 // P0/P1
  const due = task.due ?? ''
  const urgent = due ? daysFromToday(due) <= (important ? 7 : 1) : false
  if (important && urgent) return 'q1'
  if (important && !urgent) return 'q2'
  if (!important && urgent) return 'q3'
  return 'q4'
}

/** 四象限视图（v1.2）：重要 × 紧急 2×2 矩阵，点击标签手动改判 */
export function QuadrantView({ tasks, onOpenTask }: Props) {

  const quadrants = useMemo(() => {
    const active = tasks.filter((t) => t.status !== 'done')
    const map: Record<Quadrant, Task[]> = { q1: [], q2: [], q3: [], q4: [] }
    for (const t of active) map[classify(t)].push(t)
    // 每象限内排序
    for (const key of Object.keys(map) as Quadrant[]) map[key] = sortTasks(map[key])
    return map
  }, [tasks])

  return (
    <div className="grid grid-cols-1 md:grid-cols-2 gap-3.5 enter">
      {QUADS.map((q) => (
        <div key={q.key} className="card p-4 flex flex-col gap-3 min-h-[212px]">
          <div className="flex items-center gap-2.5">
            <span
              aria-hidden
              className="grid place-items-center size-7 rounded-sm shrink-0"
              style={{
                background: `color-mix(in srgb, ${q.color} 14%, transparent)`,
                color: q.color,
              }}
            >
              <q.icon size={15} />
            </span>
            <span className="text-sm font-semibold tracking-[-0.01em]">{q.label}</span>
            <span className="text-xs text-on-surface-2">{q.desc}</span>
            <span className="ml-auto inline-flex items-center justify-center h-5 min-w-5 px-1.5 rounded-full bg-surface-3/90 text-xs font-semibold text-on-surface-2 tabular-nums">
              {quadrants[q.key].length}
            </span>
          </div>
          <div className="flex flex-col gap-2 flex-1">
            {quadrants[q.key].length === 0 && (
              <p className="text-xs text-on-surface-2/85 py-6 text-center rounded-md border border-dashed border-outline/80 bg-surface-2/40">
                暂无任务，用上方输入框或右下角加号添加
              </p>
            )}
            {quadrants[q.key].map((t) => (
              <TaskQuadItem key={t.id} task={t} onOpen={onOpenTask} />
            ))}
          </div>
        </div>
      ))}
    </div>
  )
}

function TaskQuadItem({ task, onOpen }: { task: Task; onOpen: (id: string) => void }) {
  const quad = classify(task)
  const due = task.due ? fmtDue(task.due, task.dueTime) : null
  return (
    <div
      onClick={() => onOpen(task.id)}
      className="px-3 py-2.5 rounded-md bg-surface-2/70 border border-outline/65 cursor-pointer hover:bg-surface hover:border-primary/40 hover:shadow-sm transition-[background-color,border-color,box-shadow] select-none"
    >
      <div className="flex items-start gap-2">
        <span
          className="w-1.5 h-1.5 rounded-full shrink-0 mt-1.5"
          style={{ background: task.priority === 0 ? 'var(--p0)' : task.priority === 1 ? 'var(--p1)' : task.priority === 2 ? 'var(--p2)' : 'var(--p3)' }}
        />
        <span className={cn('flex-1 text-caption leading-snug', task.status === 'done' && 'line-through text-on-surface-2')}>
          {task.title}
        </span>
        {/* 手动改判：点击移动到下一象限 */}
        <Button
          variant="ghost"
          size="icon"
          aria-label={`切换重要程度（当前${QUADS.find(q => q.key === quad)?.label}）`}
          title="切换重要程度（移至对应象限）"
          onClick={(e) => {
            e.stopPropagation()
            const nextPriority: Record<Quadrant, 0 | 1 | 2 | 3> = { q1: 2, q2: 2, q3: 1, q4: 1 }
            void updateTask(task.id, { priority: nextPriority[quad] })
          }}
          className="touch-target w-7 h-7 rounded-xs shrink-0 mt-0.5"
        >
          <ArrowLeftRight size={16} />
        </Button>
      </div>
      {due && (
        <span className={cn('text-xs mt-0.5 inline-block', due.overdue ? 'text-danger font-medium' : 'text-on-surface-2')}>
          {due.text}
        </span>
      )}
    </div>
  )
}
