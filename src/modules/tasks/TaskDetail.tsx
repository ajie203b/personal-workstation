import { useCallback, useEffect, useRef, useState } from 'react'
import { useNavigate } from 'react-router'
import * as RadixDialog from '@radix-ui/react-dialog'
import { X, Plus, ListChecks, Pin, PinOff, Timer, FolderOpen, CalendarClock, ChevronDown, Clock3, Repeat } from 'lucide-react'
import { PRIORITY_LABEL, PRIORITY_VAR, TIERS, TIER_LABEL, type Priority, type SubTask, type Task, type Tier } from '@/db/db'
import { db } from '@/db/db'
import { postponeTask, updateTask } from '@/db/tasks'
import { createFolder, linkTaskFolder } from '@/db/folders'
import { useLiveQuery } from 'dexie-react-hooks'
import { HabitTimesField } from './HabitTimesField'
import { useTasksUi } from '@/stores/tasks'
import { useUi } from '@/stores/ui'
import { TimePicker } from '@/shared/ui/TimePicker'
import { DatePicker } from '@/shared/ui/DatePicker'
import { CheckCircle } from '@/shared/ui/CheckCircle'
import { Button } from '@/shared/ui/Button'
import { InfoTip } from '@/shared/ui/InfoTip'
import { HoldToConfirm } from '@/shared/ui/HoldToConfirm'
import { Segmented } from '@/shared/ui/Segmented'
import { deleteTaskWithUndo } from './taskActions'
import { SelectMenu } from '@/shared/ui/SelectMenu'
import { cn } from '@/lib/cn'
import { repeatLabel } from '@/lib/repeat'
import { fmtDateTime, fmtDue, fmtStartAt, todayStr } from '@/lib/date'
import { uid } from '@/lib/id'
import { guardNavigation } from '@/lib/unsavedGuard'
import { MORPH_NAME, consumeMorph, morphClose } from '@/lib/viewTransition'

const FIELD = 'text-xs font-medium text-on-surface-2 mb-1.5 block'

/** 时间戳 → datetime-local 的本地值（YYYY-MM-DDTHH:mm） */
function localDateTimeValue(ts?: number): string {
  if (!ts) return ''
  const d = new Date(ts)
  const p = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`
}
const INPUT =
  'w-full h-10 px-3 rounded-sm bg-surface-2 border border-outline text-sm outline-none focus:border-primary/70 transition-colors'

/** 任务编辑：仅在打开时挂载内容并按主键订阅单条任务，避免关闭状态订阅全表 */
export function TaskDetail() {
  const detailId = useTasksUi((s) => s.detailId)
  if (!detailId) return null
  return <TaskDetailContent key={detailId} detailId={detailId} />
}

function TaskDetailContent({ detailId }: { detailId: string }) {
  const navigate = useNavigate()
  const openDetail = useTasksUi((s) => s.openDetail)
  const toast = useUi((s) => s.toast)
  const task = useLiveQuery(() => db.tasks.get(detailId), [detailId]) ?? null
  const [tagDraft, setTagDraft] = useState('')
  const [subDraft, setSubDraft] = useState('')
  const [focusMinutes, setFocusMinutes] = useState<number | null>(null)
  // 打卡任务：时间点与次数（受控编辑，次数失焦才落库，避免输入中把 1 写成 12）
  const [habitTimes, setHabitTimes] = useState<string[]>([])
  const [habitCount, setHabitCount] = useState('')
  // 手机端时间默认收起：详情第一屏留给标题/清单/优先级，需要时点「时间」再展开
  const [showTime, setShowTime] = useState(false)
  const folders = useLiveQuery(() => db.folders.toArray(), [], [])
  const folderDocCount = useLiveQuery(
    () => (task?.folderId ? db.docs.where('folderId').equals(task.folderId).filter(d => !d.deletedAt).count() : 0),
    [task?.folderId],
    0,
  )
  // 标题/笔记本地态 + 400ms 防抖写库 + 关闭/切任务时立即 flush（防丢最后输入）
  const [titleDraft, setTitleDraft] = useState('')
  const [notesDraft, setNotesDraft] = useState('')
  const pendingRef = useRef<{ id: string; title: string; notes: string } | null>(null)
  const initializedRef = useRef(false)

  const flushSave = useCallback(async () => {
    const p = pendingRef.current
    if (!p) return
    pendingRef.current = null
    await updateTask(p.id, { title: p.title, notes: p.notes })
  }, [])

  useEffect(() => {
    if (task && !initializedRef.current) {
      initializedRef.current = true
      setTitleDraft(task.title)
      setNotesDraft(task.notes ?? '')
      setHabitTimes(task.repeatTimes?.length ? task.repeatTimes : task.dueTime ? [task.dueTime] : [])
      setHabitCount(task.repeatCount && task.repeatCount > 1 ? String(task.repeatCount) : '')
    }
  }, [task])

  // 该任务的累计专注分钟（v1.3 专注绑定）
  useEffect(() => {
    let cancelled = false
    setFocusMinutes(null)
    void db.focusSessions.where('taskId').equals(detailId).toArray().then((rows) => {
      if (!cancelled) setFocusMinutes(rows.reduce((s, r) => s + r.minutes, 0))
    })
    return () => { cancelled = true }
  }, [detailId])

  useEffect(() => {
    if (!task || task.id !== detailId) return
    if (titleDraft === task.title && notesDraft === (task.notes ?? '')) { pendingRef.current = null; return }
    pendingRef.current = { id: task.id, title: titleDraft, notes: notesDraft }
    const timer = setTimeout(() => {
      void updateTask(task.id, {
        ...(titleDraft !== task.title ? { title: titleDraft } : {}),
        ...(notesDraft !== (task.notes ?? '') ? { notes: notesDraft } : {}),
      })
      pendingRef.current = null
    }, 400)
    return () => clearTimeout(timer)
  }, [titleDraft, notesDraft, task, detailId])

  // 页面关闭/刷新前 flush
  useEffect(() => {
    const onBeforeUnload = () => flushSave()
    window.addEventListener('beforeunload', onBeforeUnload)
    return () => { window.removeEventListener('beforeunload', onBeforeUnload); flushSave() }
  }, [flushSave])

  // 在「打开详情」这一刻消费一次性标记：morphOpen/morphClose 在调用前已置位，
  // 据此决定详情容器是否挂转场名（挂名后浏览器的共享元素转场才能接管）。
  // 用 ref 记住上次的 detailId，保证同一次打开只判定一次（StrictMode 双渲染也安全）。
  const morphSeen = useRef<string | null>(null)
  const morphFromCard = useRef(false)
  if (detailId !== morphSeen.current) {
    morphSeen.current = detailId
    morphFromCard.current = detailId ? consumeMorph() : false
  }

  if (!task) return null

  const patch = (p: Partial<Task>) => void updateTask(task.id, p)

  // 开始时间拆成「日期 + 时间」两格：手机上并排一行，桌面也只需一格宽
  const startValue = localDateTimeValue(task.startAt)
  const startDate = startValue.slice(0, 10)
  const startTime = startValue.length >= 16 ? startValue.slice(11, 16) : ''
  const setStart = (date: string, time: string) => {
    if (!date) {
      patch({ startAt: undefined })
      return
    }
    patch({ startAt: new Date(`${date}T${time || '00:00'}`).getTime() })
  }
  // 手机上收起时这一行告诉用户「现在是什么时间状态」，不用展开也能读懂
  const timeSummary = `${task.startAt != null ? fmtStartAt(task.startAt) : '未设开始时间'} · ${task.due ? fmtDue(task.due, task.dueTime).text : '无截止时间'}`

  const addTag = () => {
    const t = tagDraft.trim().replace(/^#/, '')
    if (t && !task.tags.includes(t)) patch({ tags: [...task.tags, t] })
    setTagDraft('')
  }

  const setSubtasks = (list: SubTask[]) => patch({ subtasks: list })
  const addSub = () => {
    const t = subDraft.trim()
    if (!t) return
    setSubtasks([...(task.subtasks ?? []), { id: uid(), title: t, done: false }])
    setSubDraft('')
  }
  const toggleSub = (sid: string) =>
    setSubtasks((task.subtasks ?? []).map((s) => (s.id === sid ? { ...s, done: !s.done } : s)))
  const removeSub = (sid: string) => setSubtasks((task.subtasks ?? []).filter((s) => s.id !== sid))
  const doneSubs = (task.subtasks ?? []).filter((s) => s.done).length

  const done = task.status === 'done'

  /** 详情是「编辑」入口：确认保存草稿后关回打开前的列表，不在这里完成/删除 */
  const confirmEdit = async () => {
    if (tagDraft.trim()) addTag()
    if (subDraft.trim()) addSub()
    await flushSave()
    toast('修改已保存')
    morphClose(() => document.getElementById(`task-${task.id}`), () => openDetail(null))
  }

  return (
    <RadixDialog.Root
      open
      onOpenChange={(v) =>
        // 关闭时让详情「长回」列表卡片（ESC / 点遮罩 / 关闭按钮都走这里）
        !v && morphClose(() => document.getElementById(`task-${task.id}`), () => openDetail(null))
      }
    >
      <RadixDialog.Portal>
        <RadixDialog.Overlay className="fixed inset-0 z-40 bg-black/30 backdrop-blur-[6px] overlay-fade" />
        <RadixDialog.Content
          data-app-modal="dialog"
          aria-describedby={undefined}
          className={cn(
            'dialog-panel pop fixed z-50 flex flex-col bg-surface overflow-hidden',
            // 手机：底部弹出的 iOS 原生圆角抽屉；桌面：居中宽面板（比右侧抽屉能少滚很多）
            'left-0 right-0 bottom-0 max-h-[92dvh] rounded-t-lg',
            // v3.1：加宽到 1040 —— 桌面四列把原来三屏的字段压成一屏
            'md:inset-0 md:m-auto md:h-fit md:w-[min(1040px,96vw)] md:max-h-[92dvh] md:rounded-lg md:border md:border-outline',
          )}
          style={{
            // 常挂转场名：打开时若来自卡片则浏览器自动插值形变，关闭时也能「长回」卡片；
            // 不支持 View Transitions 时该属性无副作用。
            viewTransitionName: MORPH_NAME,
            // 由卡片形变而来时抑制自身 scale-in，避免与转场打架；直接打开保留弹簧入场
            animation: morphFromCard.current ? undefined : 'scale-in var(--dur-2) var(--ease-spring)',
          }}
        >
          <div className="sheet-grabber md:hidden" aria-hidden>
            <span />
          </div>
          {/* 标题栏 */}
          <div className="flex items-center justify-between px-4 md:px-5 h-11 md:h-14 shrink-0 border-b border-outline">
            <RadixDialog.Title className="text-base font-semibold">编辑任务</RadixDialog.Title>
            <RadixDialog.Close
              aria-label="关闭"
              className="grid place-items-center w-9 h-9 rounded-sm text-on-surface-2 hover:bg-surface-3 hover:text-on-surface transition-colors cursor-pointer"
            >
              <X size={18} />
            </RadixDialog.Close>
          </div>

          {/* 内容区：桌面四列 —— 标题/笔记横跨整行，其余属性铺开，尽量一屏放下 */}
          <div className="flex-1 overflow-y-auto p-4 md:p-5">
            <div className="grid gap-3 grid-cols-2 md:grid-cols-4 md:gap-x-4 md:gap-y-3.5">
              <div className="col-span-2 md:col-span-4">
                <label className={FIELD}>标题</label>
                <textarea
                  value={titleDraft}
                  onChange={(e) => setTitleDraft(e.target.value)}
                  rows={2}
                  className={cn(INPUT, 'h-auto py-2 resize-none leading-relaxed text-base')}
                />
              </div>

              <div className="col-span-2 md:col-span-4">
                <label className={FIELD}>笔记</label>
                <textarea
                  value={notesDraft}
                  onChange={(e) => setNotesDraft(e.target.value)}
                  rows={2}
                  placeholder="补充说明、链接…"
                  className={cn(INPUT, 'h-auto py-2 resize-none leading-relaxed')}
                />
              </div>

              <div className="col-span-2 md:col-span-2 min-w-0">
                <label className={FIELD}>所属清单</label>
                <div className="max-w-full overflow-x-auto pb-0.5">
                  <Segmented
                    size="sm"
                    className="max-md:w-full max-md:[&>button]:flex-1 max-md:[&>button]:justify-center"
                    value={task.tier}
                    onChange={(v) => patch({ tier: v as Tier })}
                    options={TIERS.map((t) => ({ value: t, label: TIER_LABEL[t] }))}
                  />
                </div>
              </div>

              <div className="col-span-2 md:col-span-2 min-w-0">
                <label className={FIELD}>优先级</label>
                <div className="max-w-full overflow-x-auto pb-0.5">
                  <Segmented
                    size="sm"
                    className="max-md:w-full max-md:[&>button]:flex-1 max-md:[&>button]:justify-center"
                    value={String(task.priority)}
                    onChange={(v) => patch({ priority: Number(v) as Priority })}
                    options={([0, 1, 2, 3] as const).map((p) => ({
                      value: String(p),
                      label: PRIORITY_LABEL[p],
                      dot: PRIORITY_VAR[p],
                    }))}
                  />
                </div>
              </div>

              {/* 时间：手机默认收起（点「时间」才展开），桌面常驻展开。
                  md:contents 让这一组在桌面直接摊进四列网格，手机才是一个可折叠块 */}
              <div className="col-span-2 md:contents">
                <button
                  type="button"
                  onClick={() => setShowTime((v) => !v)}
                  aria-expanded={showTime}
                  aria-label="设置开始时间与截止时间"
                  className="md:hidden w-full flex items-center gap-2 h-11 px-3 rounded-sm bg-surface-2 border border-outline text-left cursor-pointer active:scale-[0.99] transition-transform"
                >
                  <CalendarClock size={16} className="text-on-surface-2 shrink-0" />
                  <span className="text-caption font-medium shrink-0">时间</span>
                  <span className="ml-auto text-xs text-on-surface-2 truncate">{timeSummary}</span>
                  <ChevronDown size={16} className={cn('text-on-surface-2 shrink-0 transition-transform duration-[var(--dur-2)]', showTime && 'rotate-180')} />
                </button>
                <div className={showTime ? 'mt-3 md:contents' : 'hidden md:contents'}>
                  <div className="grid grid-cols-1 gap-3 md:contents">
                    <div className="col-span-2">
                      <div className="flex items-center justify-between mb-1.5 gap-1">
                        <label className={cn(FIELD, 'mb-0 truncate')}><span className="inline-flex items-center gap-1.5"><CalendarClock size={16} /> 开始时间</span></label>
                        <button
                          type="button"
                          onClick={() => void postponeTask(task)}
                          className="shrink-0 text-xs text-primary hover:underline cursor-pointer whitespace-nowrap"
                        >
                          顺延一天
                        </button>
                      </div>
                      <div className="grid min-w-0 gap-2">
                        <DatePicker
                          ariaLabel="开始日期"
                          value={startDate}
                          onChange={(date) => setStart(date, startTime)}
                        />
                        <TimePicker
                          ariaLabel="开始时间"
                          value={startTime}
                          onChange={(t) => setStart(startDate || (t ? todayStr() : ''), t ?? '')}
                          placeholder="不设时间"
                          allowClear
                        />
                      </div>
                    </div>

                    <div className="col-span-2">
                      <div className="flex items-center justify-between mb-1.5 gap-1">
                        <div className="flex items-center gap-1">
                          <label className={cn(FIELD, 'mb-0 truncate')}>截止日期 / 时间</label>
                          {task.repeat && <InfoTip label="重复任务时间规则">打卡任务完成后，下一次会沿用这里的时间。</InfoTip>}
                        </div>
                        {!task.due && <span className="shrink-0 text-xs text-on-surface-2/80" title="没有截止日期 = 无穷远">∞ 无截止</span>}
                      </div>
                      <div className="grid min-w-0 gap-2">
                        <DatePicker
                          ariaLabel="截止日期"
                          value={task.due ?? ''}
                          onChange={(date) => patch(date ? { due: date } : { due: undefined, dueTime: undefined })}
                        />
                        <TimePicker
                          ariaLabel="截止时间"
                          value={task.dueTime}
                          onChange={(v) => patch({ dueTime: v, ...(v && !task.due ? { due: todayStr() } : {}) })}
                          placeholder="不设时间"
                          allowClear
                        />
                      </div>
                    </div>
                  </div>
                </div>
              </div>

              <div className="col-span-2">
                <label className={FIELD}><span className="inline-flex items-center gap-1.5"><FolderOpen size={16} /> 资料文件夹</span></label>
                {task.folderId ? (
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => {
                        openDetail(null)
                        guardNavigation(() => navigate(`/docs?folder=${task.folderId}`))
                      }}
                      className="flex-1 min-w-0 h-10 px-3 rounded-sm bg-surface-2 border border-outline text-left text-caption hover:border-primary/50 transition-colors cursor-pointer flex items-center gap-2"
                    >
                      <FolderOpen size={16} className="text-on-surface-2 shrink-0" />
                      <span className="truncate">{folders.find((f) => f.id === task.folderId)?.name ?? '文件夹'}</span>
                      <span className="ml-auto text-xs text-on-surface-2 shrink-0">{folderDocCount} 篇</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => void linkTaskFolder(task.id, undefined)}
                      className="shrink-0 text-xs text-on-surface-2 hover:text-danger cursor-pointer px-1"
                    >
                      解除
                    </button>
                  </div>
                ) : (
                  <div className="flex gap-2">
                    <Button
                      size="sm"
                      className="shrink-0"
                      onClick={() => void createFolder(task.title, task.id)}
                    >
                      新建文件夹并关联
                    </Button>
                    {folders.length > 0 && (
                      <div className="flex-1 min-w-0">
                        <SelectMenu
                          value=""
                          onChange={(v) => { if (v) void linkTaskFolder(task.id, v) }}
                          options={folders.map((f) => ({ value: f.id, label: f.name }))}
                          ariaLabel="关联已有文件夹"
                          placeholder="关联已有文件夹…"
                          title="关联文件夹"
                          triggerClassName="w-full pr-2 text-sm"
                        />
                      </div>
                    )}
                  </div>
                )}
              </div>

              <div className={cn('col-span-2 min-w-0', task.repeat && 'md:col-span-1')}>
                <label className={FIELD}>标签</label>
                <div className="flex flex-wrap gap-1.5 mb-2">
                  {task.tags.map((t) => (
                    <button
                      key={t}
                      type="button"
                      onClick={() => patch({ tags: task.tags.filter((x) => x !== t) })}
                      className="inline-flex items-center gap-1 h-7 px-2.5 rounded-full bg-surface-3 text-xs hover:bg-danger/10 hover:text-danger transition-colors cursor-pointer"
                      title="点击移除"
                    >
                      #{t} ×
                    </button>
                  ))}
                  {task.tags.length === 0 && <span className="text-caption text-on-surface-2">无标签</span>}
                </div>
                <input
                  value={tagDraft}
                  onChange={(e) => setTagDraft(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
                      e.preventDefault()
                      addTag()
                    }
                  }}
                  placeholder="输入标签后回车添加"
                  className={INPUT}
                />
              </div>

              {task.repeat && (
                <div className="col-span-2 md:col-span-1">
                  <label className={FIELD}>每周期次数</label>
                  <input
                    type="number"
                    min={1}
                    max={99}
                    inputMode="numeric"
                    aria-label="每周期打卡次数"
                    value={habitCount}
                    onChange={(e) => setHabitCount(e.target.value)}
                    onBlur={() => {
                      const n = Math.round(Number(habitCount))
                      patch({ repeatCount: habitCount.trim() && Number.isFinite(n) && n > 1 ? Math.min(99, n) : undefined })
                    }}
                    placeholder="1"
                    className={cn(INPUT, 'tabular-nums')}
                  />
                  <p className="text-xs text-on-surface-2 mt-1">打满才归档；1 = 一次即完成</p>
                </div>
              )}

              {task.repeat && (
                <div className="col-span-2 md:col-span-4">
                  <label className={FIELD}>打卡时间点（可多个）</label>
                  <HabitTimesField
                    value={habitTimes}
                    onChange={(list) => {
                      setHabitTimes(list)
                      patch({
                        repeatTimes: list.length > 1 ? list : undefined,
                        dueTime: list[0],
                        ...(list.length && !task.due ? { due: todayStr() } : {}),
                      })
                    }}
                  />
                </div>
              )}

              <div className="col-span-2 md:col-span-4">
                <label className={FIELD}>
                  <span className="inline-flex items-center gap-1.5">
                    <ListChecks size={16} /> 子任务{task.subtasks?.length ? `（${doneSubs}/${task.subtasks.length}）` : ''}
                  </span>
                </label>
                <div className="flex flex-col gap-1 mb-2">
                  {(task.subtasks ?? []).map((s) => (
                    <div key={s.id} className="group flex items-center gap-2 h-9 px-2.5 rounded-sm bg-surface-2">
                      <CheckCircle
                        checked={s.done}
                        onChange={() => toggleSub(s.id)}
                        label={s.done ? '取消完成子任务' : '完成子任务'}
                      />
                      <span className={cn('flex-1 text-caption truncate', s.done && 'line-through text-on-surface-2')}>{s.title}</span>
                      <button
                        type="button"
                        onClick={() => removeSub(s.id)}
                        aria-label="删除子任务"
                        className="grid place-items-center w-6 h-6 rounded-sm text-on-surface-2 hover:text-danger cursor-pointer shrink-0"
                      >
                        <X size={13} />
                      </button>
                    </div>
                  ))}
                </div>
                <div className="flex gap-2">
                  <input
                    value={subDraft}
                    onChange={(e) => setSubDraft(e.target.value)}
                    onKeyDown={(e) => { if (e.key === 'Enter' && !e.nativeEvent.isComposing) { e.preventDefault(); addSub() } }}
                    placeholder="添加步骤，回车确认"
                    className={INPUT}
                  />
                  <Button size="sm" onClick={addSub} aria-label="添加子任务" className="shrink-0">
                    <Plus size={16} />
                  </Button>
                </div>
              </div>

              {(task.estimateMinutes != null || (focusMinutes != null && focusMinutes > 0) || task.repeat) && (
                <p className="col-span-2 md:col-span-4 flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-on-surface-2">
                  {task.estimateMinutes != null && (
                    <span className="inline-flex items-center gap-1.5"><Clock3 size={16} /> 预计 {task.estimateMinutes} 分钟</span>
                  )}
                  {focusMinutes != null && focusMinutes > 0 && (
                    <span className="inline-flex items-center gap-1.5"><Timer size={16} /> 累计专注 {focusMinutes} 分钟</span>
                  )}
                  {task.repeat && (
                    <span className="inline-flex items-center gap-1.5">
                      <Repeat size={16} /> 重复：{repeatLabel(task.repeat, { days: task.repeatDays, monthDay: task.repeatMonthDay })}
                      {task.repeatCount && task.repeatCount > 1 ? ` · 每周期 ${task.repeatCount} 次` : ''}
                    </span>
                  )}
                </p>
              )}

              <p className="col-span-2 md:col-span-4 text-xs text-on-surface-2/80">
                创建于 {fmtDateTime(task.createdAt)} · 更新于 {fmtDateTime(task.updatedAt)}
              </p>
            </div>
          </div>

          {/* 固定操作栏：确认保存 + 进行中/置顶/专注 + 长按删除（桌面与未来任务均可用） */}
          <div className="shrink-0 border-t border-outline px-4 md:px-5 py-3 pb-[calc(0.75rem+var(--safe-bottom))] md:pb-3">
            <div className="flex flex-wrap items-center gap-1.5 max-md:[&>button:not(:first-child)]:min-w-0 max-md:[&>button:not(:first-child)]:flex-1 max-md:[&>button:not(:first-child)]:gap-1 max-md:[&>button:not(:first-child)]:px-1.5 max-md:[&>button:not(:first-child)]:text-xs">
              <Button variant="primary" className="max-md:w-full md:flex-1 justify-center" onClick={() => void confirmEdit()}>
                确认修改
              </Button>
              {!done && (
                <Button
                  aria-label={task.status === 'doing' ? '停止进行中' : '标记进行中'}
                  title={task.status === 'doing' ? '停止进行中' : '标记为进行中'}
                  onClick={() => patch({ status: task.status === 'doing' ? 'todo' : 'doing' })}
                  className="justify-center"
                >
                  <span className={cn('size-2 rounded-full', task.status === 'doing' ? 'bg-ok' : 'bg-on-surface-2')} />
                  {task.status === 'doing' ? '停止进行' : '进行中'}
                </Button>
              )}
              <Button
                aria-label={task.pinned ? '取消置顶' : '置顶'}
                title={task.pinned ? '取消置顶' : '置顶到列表顶部'}
                onClick={() => { patch({ pinned: !task.pinned || undefined }); openDetail(null) }}
                className="justify-center"
              >
                {task.pinned ? <PinOff size={16} /> : <Pin size={16} />}
                {task.pinned ? '取消置顶' : '置顶'}
              </Button>
              {!done && (
                <Button
                  aria-label="开始专注"
                  title="开始专注（番茄钟绑定本任务）"
                  onClick={() => {
                    // 写「待开始专注」指令：FocusTimer 挂载后消费它，弹出选时小框并自动开始
                    try { localStorage.setItem('ws-focus-start', JSON.stringify({ taskId: task.id, at: Date.now() })) } catch { /* ignore */ }
                    openDetail(null)
                    guardNavigation(() => navigate(`/today?focus-task=${task.id}`))
                  }}
                  className="justify-center"
                >
                  <Timer size={16} />
                  专注
                </Button>
              )}
              <HoldToConfirm
                label="删除"
                dialogTitle="删除任务？"
                dialogDescription={`确定删除「${task.title.slice(0, 28)}」吗？可在提示条中撤销。`}
                holdMs={900}
                size={16}
                className="shrink-0 h-10 px-3 rounded-sm"
                onConfirm={() => {
                  pendingRef.current = null
                  openDetail(null)
                  void deleteTaskWithUndo(task)
                }}
              />
            </div>
          </div>
        </RadixDialog.Content>
      </RadixDialog.Portal>
    </RadixDialog.Root>
  )
}
