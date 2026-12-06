import { Clock, FileText, ListChecks, Pin, Repeat } from 'lucide-react'
import { useNavigate } from 'react-router'
import { PRIORITY_LABEL, PRIORITY_VAR, type Task } from '@/db/db'
import { fmtDue, fmtStartAt, futureReason, isFutureTask } from '@/lib/date'
import { repeatLabel } from '@/lib/repeat'
import { checkinProgress } from '@/db/tasks'
import { cn } from '@/lib/cn'
import { CheckCircle } from '@/shared/ui/CheckCircle'
import { checkInWithUndo, toggleTaskWithUndo } from './taskActions'
import { docPath } from '@/shared/DeepLink'
import { useTasksUi } from '@/stores/tasks'
import { morphOpen } from '@/lib/viewTransition'

interface Props {
  task: Task
  /** 键盘流高亮 */
  focused?: boolean
  /** 看板拖拽态：隐藏交互控件 */
  overlay?: boolean
  /** 参与列表 FLIP 补位（只有列表视图的卡片需要） */
  flip?: boolean
  tabIndex?: number
}

export function TaskItem({ task, focused, overlay, flip, tabIndex }: Props) {
  const navigate = useNavigate()
  const openDetail = useTasksUi((s) => s.openDetail)
  const done = task.status === 'done'
  const future = isFutureTask(task)
  const futureWhy = futureReason(task)
  const due = task.due ? fmtDue(task.due, task.dueTime) : null
  const overdue = due?.overdue && !done
  // 打卡任务：点勾是「打一次卡」，打满 repeatCount 次才归档
  const habit = !!task.repeat
  const { count: checkinCount, total: checkinTotal } = habit ? checkinProgress(task) : { count: 0, total: 1 }
  const checkedOut = habit && checkinCount >= checkinTotal
  const habitTimes = task.repeatTimes?.length ? task.repeatTimes : task.dueTime ? [task.dueTime] : []

  return (
    <div
      id={overlay ? undefined : `task-${task.id}`}
      data-flip-id={flip ? `task-${task.id}` : undefined}
      data-task-row={task.id}
      tabIndex={tabIndex}
      role={flip ? 'group' : undefined}
      aria-label={flip ? task.title : undefined}
      aria-current={focused ? 'true' : undefined}
      // 共享元素转场：这张卡在旧快照里带转场名，详情容器在新快照里带同名，
      // 于是「卡片 → 详情」在空间上连续生长（不支持时自动退化为直接打开）
      onClick={overlay ? undefined : () => morphOpen(() => document.getElementById(`task-${task.id}`), () => openDetail(task.id))}
      className={cn(
        // 悬停/按压反馈统一由 .card-hover 的 transform + 描边承担，不再逐帧改阴影
        'card task-card card-hover relative px-3.5 py-3 md:px-4 md:py-3.5 cursor-pointer select-none',
        focused && 'ring-2 ring-primary/50',
        done && 'opacity-60',
      )}
    >
      <div className="flex items-start gap-3">
        <div className="relative shrink-0 mt-0.5">
          <CheckCircle
            className="mt-0"
            tabIndex={flip || overlay ? -1 : undefined}
            checked={done || (habit && checkinTotal > 1 && checkedOut)}
            disabled={future}
            onChange={() => void (habit ? checkInWithUndo(task) : toggleTaskWithUndo(task))}
            label={future
              ? (futureWhy === 'start' ? '未来任务，开始时间到了再完成' : '未来任务，到截止日后再完成')
              : done ? `恢复：${task.title}`
                : habit && checkinTotal > 1 ? `打卡（${checkinCount}/${checkinTotal}）`
                  : `完成：${task.title}`}
          />
          {/* 打卡进度：1/3 这样的数字比一句「进行中」更能说明还差几次 */}
          {habit && checkinTotal > 1 && !done && (
            <span
              className="absolute -bottom-1.5 left-1/2 -translate-x-1/2 px-1 rounded-full text-xs font-semibold tabular-nums leading-[13px] border border-surface"
              style={{
                background: checkedOut ? 'var(--ok)' : 'var(--surface-3)',
                color: checkedOut ? '#fff' : 'var(--on-surface-2)',
              }}
            >
              {checkinCount}/{checkinTotal}
            </span>
          )}
        </div>

        <div className="flex-1 min-w-0">
          <p
            className={cn(
              'text-ui-body font-medium leading-6 break-words transition-colors duration-[var(--dur-1)]',
              done && 'line-through text-on-surface-2',
            )}
          >
            {task.title}
          </p>
          {/* 只设了开始时间的任务没有截止/标签，以前整行都不渲染，连「未来任务」都看不见 */}
          {(task.priority < 3 || due || task.tags.length > 0 || task.repeat || task.docRef || task.status === 'doing' || future) && (
            <div className="flex flex-wrap items-center gap-x-2 gap-y-1 mt-1.5 text-ui-caption max-md:leading-4 max-md:[&_svg]:size-[13.5px] md:gap-x-2.5 md:gap-y-1.5">
              {task.priority < 3 && (
                <span className="inline-flex items-center gap-1.5 text-on-surface-2">
                  <span className="w-1.5 h-1.5 rounded-full shrink-0" style={{ background: PRIORITY_VAR[task.priority] }} aria-hidden />
                  {PRIORITY_LABEL[task.priority]}
                </span>
              )}
              {task.status === 'doing' && (
                <span className="inline-flex items-center gap-1.5 text-ok">
                  <span className="w-1.5 h-1.5 rounded-full bg-ok" />
                  进行中
                </span>
              )}
              {due && (
                <span className={cn('inline-flex items-center gap-1', overdue ? 'text-danger font-medium' : 'text-on-surface-2')}>
                  <Clock size={16} aria-hidden />
                  {due.text}
                </span>
              )}
              {future && (
                <span className="inline-flex items-center text-p1">
                  {futureWhy === 'start' && task.startAt != null
                    ? `${fmtStartAt(task.startAt)} 开始`
                    : '到截止日可完成'}
                </span>
              )}
              {task.repeat && (
                <span className="inline-flex items-center gap-1 text-on-surface-2">
                  <Repeat size={16} aria-hidden />
                  {repeatLabel(task.repeat, { days: task.repeatDays, monthDay: task.repeatMonthDay })}
                  {checkinTotal > 1 && <b className="font-semibold text-on-surface tabular-nums">×{checkinTotal}</b>}
                  {/* 第一个时间点已经在「今天 08:00」里显示过了，这里只补其余的 */}
                  {habitTimes.length > 1 && (
                    <span className="tabular-nums text-xs">
                      · {habitTimes.slice(1, 4).join(' ')}{habitTimes.length > 4 ? ` +${habitTimes.length - 4}` : ''}
                    </span>
                  )}
                </span>
              )}
              {task.docRef && (
                <button
                  type="button"
                  data-task-document=""
                  tabIndex={flip || overlay ? -1 : undefined}
                  onClick={(e) => {
                    e.stopPropagation()
                    navigate(docPath(task.docRef!))
                  }}
                  title="打开关联文档"
                  className="inline-flex max-w-full min-w-0 items-center gap-1 text-primary hover:underline cursor-pointer"
                >
                  <FileText size={16} className="shrink-0" aria-hidden />
                  <span className="truncate">{task.docRef.label ?? '关联文档'}</span>
                </button>
              )}
              {task.tags.slice(0, 2).map((t) => (
                <span key={t} className="text-on-surface-2">
                  #{t}
                </span>
              ))}
              {task.tags.length > 2 && (
                <span className="text-on-surface-2" title={task.tags.slice(2).join('、')}>+{task.tags.length - 2}</span>
              )}
              {task.pinned && (
                <span className="inline-flex items-center gap-1 text-on-surface-2" title="已置顶">
                  <Pin size={16} aria-label="已置顶" />
                </span>
              )}
              {!!task.subtasks?.length && (
                <span className="inline-flex items-center gap-1 tabular-nums text-on-surface-2">
                  <ListChecks size={16} aria-hidden />
                  {task.subtasks.filter((s) => s.done).length}/{task.subtasks.length}
                </span>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  )
}
