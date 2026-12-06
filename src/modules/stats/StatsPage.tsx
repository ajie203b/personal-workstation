import { Fragment, useEffect, useMemo, useRef, useState } from 'react'
import { Link, useSearchParams } from 'react-router'
import { useLiveQuery } from 'dexie-react-hooks'
import { CheckCircle2, Flame, Highlighter, Timer, X } from 'lucide-react'
import { db } from '@/db/db'
import { useDateTick } from '@/db/hooks'
import { migrateLegacyFocusRecords } from '@/db/focus'
import { cn } from '@/lib/cn'
import { fmtListDate, toDateStr } from '@/lib/date'
import { durMs, prefersReducedMotion } from '@/lib/motion'
import { WalletCards, BarChart3 } from 'lucide-react'
import { Segmented } from '@/shared/ui/Segmented'
import { AiQuotaPage } from './AiQuotaPage'

/** 统计页（v1.3）：完成热力图 + 周报 + 标签分布 + 专注排行。全部本地数据。 */

type Metric = 'tasks' | 'focus' | 'notes'

const METRIC_LABEL: Record<Metric, string> = { tasks: '任务', focus: '专注', notes: '批注' }

/** 从今天往回数的连续完成天数 */
function calcStreak(doneDays: Set<string>): number {
  let streak = 0
  const cur = new Date()
  if (!doneDays.has(toDateStr(cur))) cur.setDate(cur.getDate() - 1) // 今天还没打卡不断签
  for (;;) {
    if (!doneDays.has(toDateStr(cur))) break
    streak++
    cur.setDate(cur.getDate() - 1)
  }
  return streak
}

function mondayOf(d: Date): Date {
  const x = new Date(d)
  const dow = (x.getDay() + 6) % 7 // 周一=0
  x.setDate(x.getDate() - dow)
  x.setHours(0, 0, 0, 0)
  return x
}

export function StatsPage() {
  const [params, setParams] = useSearchParams()
  const view: 'tasks' | 'quota' = params.get('tab') === 'quota' ? 'quota' : 'tasks'
  const setView = (next: 'tasks' | 'quota') => {
    const p = new URLSearchParams(params)
    if (next === 'quota') p.set('tab', 'quota')
    else p.delete('tab')
    setParams(p, { replace: true })
  }
  const [range, setRange] = useState<'week' | 'month'>('week')
  return (
    <div>
      <div className="mx-auto w-full max-w-7xl px-4 md:px-8 pt-3 md:pt-4">
        <h1 className="hidden md:block mb-4 text-3xl font-semibold leading-tight tracking-tight">统计</h1>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <Segmented
            ariaLabel="统计页面切换"
            size="sm"
            touchSized
            showLabels
            value={view}
            onChange={(v) => setView(v as 'tasks' | 'quota')}
            options={[
              { value: 'tasks', label: '任务统计', icon: BarChart3 },
              { value: 'quota', label: '模型额度', icon: WalletCards },
            ]}
          />
          {view === 'tasks' && (
            <Segmented
              ariaLabel="统计时间范围"
              asRadio
              size="sm"
              touchSized
              value={range}
              onChange={(v) => setRange(v as 'week' | 'month')}
              options={[
                { value: 'week', label: '周' },
                { value: 'month', label: '月' },
              ]}
            />
          )}
        </div>
      </div>
      <div key={view} className="stats-view-transition">{view === 'tasks' ? <TaskStatistics range={range} /> : <AiQuotaPage />}</div>
    </div>
  )
}

function TaskStatistics({ range }: { range: 'week' | 'month' }) {
  const [metric, setMetric] = useState<Metric>('tasks')
  const [selectedDay, setSelectedDay] = useState<string | null>(null)
  const todayKey = useDateTick()

  useEffect(() => { void migrateLegacyFocusRecords() }, [])

  const tasks = useLiveQuery(() => db.tasks.toArray(), [], [])
  const sessions = useLiveQuery(() => db.focusSessions.toArray(), [], [])
  const annotations = useLiveQuery(() => db.annotations.toArray(), [], [])

  const doneTasks = useMemo(() => (tasks ?? []).filter((t) => t.status === 'done' && t.doneAt), [tasks])

  // 日聚合
  const dayCounts = useMemo(() => {
    const map: Record<string, { tasks: number; focus: number; notes: number }> = {}
    const bump = (k: string, m: Metric, n = 1) => {
      map[k] = map[k] ?? { tasks: 0, focus: 0, notes: 0 }
      map[k][m] += n
    }
    for (const t of doneTasks) bump(toDateStr(new Date(t.doneAt!)), 'tasks')
    for (const s of sessions ?? []) bump(s.day, 'focus', s.minutes)
    for (const a of annotations ?? []) bump(toDateStr(new Date(a.createdAt)), 'notes')
    return map
  }, [doneTasks, sessions, annotations])

  const doneDays = useMemo(() => new Set(Object.keys(dayCounts).filter((k) => dayCounts[k].tasks > 0)), [dayCounts])
  const streak = useMemo(() => calcStreak(doneDays), [doneDays])

  // 热力图：最近 13 周（含本周），宽度固定在一屏内，始终落在最近的数据上
  const weeks = useMemo(() => {
    void todayKey
    const end = mondayOf(new Date())
    const cols: { key: string; count: number; date: Date }[][] = []
    for (let w = 12; w >= 0; w--) {
      const start = new Date(end)
      start.setDate(start.getDate() - w * 7)
      const col: { key: string; count: number; date: Date }[] = []
      for (let d = 0; d < 7; d++) {
        const day = new Date(start)
        day.setDate(day.getDate() + d)
        const key = toDateStr(day)
        col.push({ key, count: dayCounts[key]?.[metric] ?? 0, date: day })
      }
      cols.push(col)
    }
    return cols
  }, [dayCounts, metric, todayKey])

  const maxCount = useMemo(() => Math.max(1, ...weeks.flat().map((c) => c.count)), [weeks])
  // 按行铺进 CSS Grid：每行「周几 + 13 个格子」，格子用 aspect-square 自适应屏宽
  const heatRows = useMemo(() => Array.from({ length: 7 }, (_, d) => weeks.map((col) => col[d])), [weeks])
  const heatMonths = useMemo(() => {
    const months: { month: number; start: number; span: number }[] = []
    weeks.forEach((col, start) => {
      const month = (col.find(day => day.key === todayKey) ?? col.find(day => day.date.getDate() === 1) ?? col[0]).date.getMonth()
      const previous = months.at(-1)
      if (previous?.month === month) previous.span++
      else months.push({ month, start, span: 1 })
    })
    return months
  }, [weeks, todayKey])

  // 本周 vs 上周 / 本月 vs 上月：同期公平对比（已过 N 天 vs 上期前 N 天，避免周一/月初误判断崖下跌）
  const { compare, compareCaption } = useMemo(() => {
    void todayKey
    const now = new Date()
    const sumDays = (from: Date, days: number, m: Metric) => {
      let total = 0
      for (let i = 0; i < days; i++) {
        const d = new Date(from); d.setDate(d.getDate() + i)
        total += dayCounts[toDateStr(d)]?.[m] ?? 0
      }
      return total
    }
    if (range === 'month') {
      const mStart = new Date(now.getFullYear(), now.getMonth(), 1)
      const lStart = new Date(now.getFullYear(), now.getMonth() - 1, 1)
      const lDays = new Date(now.getFullYear(), now.getMonth(), 0).getDate()
      const elapsed = now.getDate()
      const prevSpan = Math.min(elapsed, lDays)
      return {
        compareCaption: `同期对比 · 本月前 ${elapsed} 天 vs 上月前 ${prevSpan} 天`,
        compare: (['tasks', 'focus', 'notes'] as Metric[]).map((m) => ({
          metric: m,
          current: sumDays(mStart, elapsed, m),
          previous: sumDays(lStart, prevSpan, m),
        })),
      }
    }
    const thisMon = mondayOf(now)
    const lastMon = new Date(thisMon); lastMon.setDate(lastMon.getDate() - 7)
    const dow = ((now.getDay() + 6) % 7) + 1
    return {
      compareCaption: `同期对比 · 本周前 ${dow} 天 vs 上周前 ${dow} 天`,
      compare: (['tasks', 'focus', 'notes'] as Metric[]).map((m) => ({
        metric: m,
        current: sumDays(thisMon, dow, m),
        previous: sumDays(lastMon, dow, m),
      })),
    }
  }, [dayCounts, range, todayKey])

  // 点击热力图日期后的当日明细钻取
  const dayDetail = useMemo(() => {
    if (!selectedDay) return null
    const dayDone = doneTasks.filter((t) => toDateStr(new Date(t.doneAt!)) === selectedDay)
    const dayFocus = (sessions ?? []).filter((s) => s.day === selectedDay)
    const dayNotes = (annotations ?? []).filter((a) => toDateStr(new Date(a.createdAt)) === selectedDay)
    return {
      day: selectedDay,
      tasks: dayDone,
      focusMinutes: dayFocus.reduce((s, r) => s + r.minutes, 0),
      focusCount: dayFocus.length,
      notesCount: dayNotes.length,
    }
  }, [selectedDay, doneTasks, sessions, annotations])

  // 标签分布（完成任务口径）
  const tagRank = useMemo(() => {
    const counts = new Map<string, number>()
    for (const t of doneTasks) for (const tag of t.tags) counts.set(tag, (counts.get(tag) ?? 0) + 1)
    return [...counts.entries()].sort((a, b) => b[1] - a[1]).slice(0, 6)
  }, [doneTasks])

  // 专注排行（按任务聚合，使用唯一 id 作为 key 防同名/已删任务冲突）
  const focusRank = useMemo(() => {
    const byTask = new Map<string, number>()
    const titleById = new Map((tasks ?? []).map((t) => [t.id, t.title]))
    let orphan = 0
    for (const s of sessions ?? []) {
      if (s.taskId) byTask.set(s.taskId, (byTask.get(s.taskId) ?? 0) + s.minutes)
      else orphan += s.minutes
    }
    const rows = [...byTask.entries()]
      .map(([id, minutes]) => ({ id, title: titleById.get(id) ?? '（已删除任务）', minutes }))
      .sort((a, b) => b.minutes - a.minutes)
      .slice(0, 5)
    return { rows, orphan }
  }, [sessions, tasks])

  const totalFocus = useMemo(() => (sessions ?? []).reduce((s, r) => s + r.minutes, 0), [sessions])

  if (!tasks || !sessions || !annotations) return null

  return (
    <div className="mx-auto w-full max-w-7xl px-4 md:px-8 pt-3 md:pt-4 pb-24 md:pb-14 flex flex-col gap-4 cascade">
      {/* 手机用两列，宽屏恢复四列。 */}
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 md:gap-3">
        <StatCard icon={<CheckCircle2 size={16} />} label="累计完成" shortLabel="完成" value={doneTasks.length} unit="件" />
        <StatCard icon={<Flame size={16} />} label="连续打卡" shortLabel="打卡" value={streak} unit="天" accent="var(--p0)" />
        <StatCard icon={<Timer size={16} />} label="专注总时长" shortLabel="专注" value={Math.round((totalFocus / 60) * 10) / 10} unit="小时" accent="var(--primary)" decimals={1} />
        <StatCard icon={<Highlighter size={16} />} label="批注总数" shortLabel="批注" value={annotations.length} unit="条" />
      </div>

      {/* 热力图：近 13 周固定铺满一屏，今天用双描边点出来 */}
      <div className="card p-3.5 md:p-4">
        <div className="flex items-center gap-3 mb-3">
          <h2 className="text-sm font-semibold whitespace-nowrap">近 13 周</h2>
          <p className="hidden sm:block text-xs text-on-surface-2 truncate">颜色越深，当天{METRIC_LABEL[metric] === '专注' ? '专注分钟' : METRIC_LABEL[metric] + '数'}越多</p>
          <div className="ml-auto shrink-0">
            <Segmented
              ariaLabel="热力图指标"
              asRadio
              size="sm"
              touchSized
              value={metric}
              onChange={(v) => setMetric(v as Metric)}
              options={[
                { value: 'tasks', label: '任务' },
                { value: 'focus', label: '专注' },
                { value: 'notes', label: '批注' },
              ]}
            />
          </div>
        </div>
        <div className="mx-auto w-full max-w-[360px]">
          <div className="grid gap-[3px]" style={{ gridTemplateColumns: 'auto repeat(13, minmax(0, 1fr))' }}>
            <span aria-hidden />
            {heatMonths.map(({ month, start, span }, i) => (
              <span
                key={start}
                className={cn(
                  'flex h-4 whitespace-nowrap text-xs leading-4 text-on-surface-2 select-none',
                  i === 0 ? 'justify-start' : i === heatMonths.length - 1 ? 'justify-end' : 'justify-center',
                )}
                style={{ gridColumn: `${start + 2} / span ${span}`, gridRow: 1 }}
              >
                {month + 1}月
              </span>
            ))}
            {heatRows.map((row, ri) => (
              <Fragment key={ri}>
                <span className="flex items-center justify-end pr-0.5 text-xs leading-none text-on-surface-2 select-none">
                  {['一', '二', '三', '四', '五', '六', '日'][ri]}
                </span>
                {row.map((cell) => {
                  const isToday = cell.key === todayKey
                  const isSelected = selectedDay === cell.key
                  const isFuture = cell.date.getTime() > Date.now()
                  const unitText = metric === 'focus' ? '分钟专注' : METRIC_LABEL[metric]
                  return (
                    <button
                      key={cell.key}
                      type="button"
                      disabled={isFuture}
                      onClick={() => setSelectedDay((prev) => (prev === cell.key ? null : cell.key))}
                      title={`${isToday ? '今天 · ' : ''}${fmtListDate(cell.key)} · ${cell.count} ${unitText}`}
                      aria-label={`${isToday ? '今天，' : ''}${fmtListDate(cell.key)}，${cell.count} ${unitText}`}
                      aria-pressed={isSelected}
                      className={cn(
                        'aspect-square min-w-0 rounded-xs transition-[background,box-shadow,transform] duration-[var(--dur-2)]',
                        !isFuture && 'cursor-pointer hover:scale-110',
                      )}
                      style={{
                        background: isToday && cell.count === 0
                          ? 'var(--primary-soft)'
                          : cell.count === 0
                            ? 'var(--surface-3)'
                            : `color-mix(in srgb, var(--primary) ${Math.round(20 + (cell.count / maxCount) * 80)}%, transparent)`,
                        opacity: isFuture ? 0.35 : 1,
                        boxShadow: isSelected
                          ? '0 0 0 2px var(--surface), 0 0 0 3.5px var(--ok)'
                          : isToday
                            ? '0 0 0 2px var(--surface), 0 0 0 3.5px var(--primary)'
                            : undefined,
                        position: isToday || isSelected ? 'relative' : undefined,
                        zIndex: isSelected ? 2 : isToday ? 1 : undefined,
                      }}
                    />
                  )
                })}
              </Fragment>
            ))}
          </div>
        </div>
        <div className="mx-auto mt-2.5 flex max-w-[360px] flex-wrap items-center gap-x-3 gap-y-1 text-xs text-on-surface-2">
          <span className="inline-flex items-center gap-1.5">
            <span
              aria-hidden
              className="inline-block w-2.5 h-2.5 rounded-xs"
              style={{ background: 'var(--primary-soft)', boxShadow: '0 0 0 1px var(--surface), 0 0 0 2px var(--primary)' }}
            />
            今天（点任意格子看当日明细）
          </span>
          <span className="inline-flex items-center gap-1 ml-auto">
            少
            {[0, 0.25, 0.5, 0.75, 1].map((p) => (
              <span
                key={p}
                aria-hidden
                className="inline-block w-2.5 h-2.5 rounded-xs"
                style={{ background: p === 0 ? 'var(--surface-3)' : `color-mix(in srgb, var(--primary) ${20 + p * 80}%, transparent)` }}
              />
            ))}
            多
          </span>
        </div>
        {dayDetail && (
          <div className="mt-3 rounded-md border border-outline/80 bg-surface-2/85 p-3 flex flex-col gap-2">
            <div className="flex items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-2 text-caption">
                <span className="font-semibold text-on-surface">{fmtListDate(dayDetail.day)} 明细</span>
                <span className="text-on-surface-2 tabular-nums">
                  完成 {dayDetail.tasks.length} 项 · 专注 {dayDetail.focusMinutes} 分钟 · 批注 {dayDetail.notesCount} 条
                </span>
              </div>
              <button
                type="button"
                aria-label="收起当日明细"
                onClick={() => setSelectedDay(null)}
                className="grid place-items-center size-6 rounded-md text-on-surface-2 hover:bg-surface-3 cursor-pointer"
              >
                <X size={16} />
              </button>
            </div>
            {dayDetail.tasks.length > 0 ? (
              <ul className="flex flex-col gap-1 text-xs text-on-surface-2">
                {dayDetail.tasks.slice(0, 8).map((t) => (
                  <li key={t.id} className="flex items-center gap-1.5 truncate">
                    <CheckCircle2 size={12} className="text-ok shrink-0" />
                    <span className="truncate text-on-surface">{t.title}</span>
                  </li>
                ))}
                {dayDetail.tasks.length > 8 && (
                  <li className="text-xs text-on-surface-2/80">另有 {dayDetail.tasks.length - 8} 项已完成任务…</li>
                )}
              </ul>
            ) : (
              <p className="text-xs text-on-surface-2/80">当天没有已完成的任务记录。</p>
            )}
          </div>
        )}
      </div>

      {/* 对比卡：周 / 月由顶部开关决定。切范围时柱子就地变形（改高度做过渡），不重挂重画 */}
      <div className="card p-4">
        <div className="flex flex-wrap items-center gap-2 mb-3">
          <h2 className="text-sm font-semibold">{range === 'week' ? '本周 vs 上周' : '本月 vs 上月'}</h2>
          <p className="ml-auto text-xs text-on-surface-2">{compareCaption}</p>
        </div>
        <div className="grid grid-cols-3 gap-2.5 sm:gap-3 max-md:border-b max-md:border-outline/65">
          {compare.map(({ metric: m, current, previous }, i) => {
            const delta = current - previous
            const focusMode = m === 'focus'
            return (
              <div key={m} className="flex min-w-0 flex-col py-2 text-center md:rounded-md md:bg-surface-2/75 md:border md:border-outline/75 md:px-3.5 md:py-3.5 md:transition-colors md:hover:border-primary/25">
                <p className="text-xs sm:text-xs font-medium text-on-surface-2">{METRIC_LABEL[m]}{focusMode ? '（分钟）' : ''}</p>
                <p className="text-xl md:text-2xl font-bold tracking-[-0.02em] tabular-nums mt-1 leading-tight">{current}</p>
                <div className="mt-1.5 flex flex-wrap items-center justify-center gap-1">
                  <span className={cn(
                    'inline-flex items-center rounded-full px-1.5 py-0.5 text-xs font-semibold tabular-nums leading-none',
                    delta > 0
                      ? 'bg-ok/12 text-ok'
                      : delta < 0
                        ? 'bg-surface-3 text-on-surface-2'
                        : 'bg-surface-3/80 text-on-surface-2',
                  )}>
                    {delta > 0 ? `↑ +${delta}` : delta < 0 ? `↓ ${delta}` : '持平'}
                  </span>
                  <span className="text-xs text-on-surface-2 tabular-nums whitespace-nowrap">上期 {previous}</span>
                </div>
                {/* 两根柱子：本期高亮、上期弱化，入场时从 0 长到各自高度；
                    两边都是 0 时不画柱子，免得空轨道看着像「已经满了」 */}
                <div className="mt-auto pt-2 md:pt-3 flex items-end justify-center gap-1.5 h-12 md:h-[68px]">
                  {current + previous > 0 ? (
                    <>
                      <CompareBar value={current} max={Math.max(current, previous, 1)} delay={i * 60} />
                      <CompareBar value={previous} max={Math.max(current, previous, 1)} delay={i * 60 + 90} muted />
                    </>
                  ) : (
                    <span className="text-xs text-on-surface-2 self-center">暂无数据</span>
                  )}
                </div>
              </div>
            )
          })}
        </div>
      </div>

      <FocusTrend range={range} dayCounts={dayCounts} />

      <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
        {/* 标签分布 */}
        <div className="card p-4">
          <h2 className="text-sm font-semibold mb-3">常做领域（按完成任务标签）</h2>
          {tagRank.length === 0 ? (
            <p className="text-xs text-on-surface-2/70 py-4 text-center">完成的任务还没有标签</p>
          ) : (
            <div className="flex flex-col gap-2">
              {tagRank.map(([tag, n]) => (
                <div key={tag} className="flex items-center gap-2">
                  <span className="text-xs text-on-surface-2 w-20 truncate">#{tag}</span>
                  <span className="flex-1 h-2 rounded-full bg-surface-3 overflow-hidden">
                    <span
                      className="block h-full rounded-full bg-primary"
                      style={{ width: `${(n / tagRank[0][1]) * 100}%` }}
                    />
                  </span>
                  <span className="text-xs tabular-nums text-on-surface-2">{n}</span>
                </div>
              ))}
            </div>
          )}
        </div>

        {/* 专注排行 */}
        <div className="card p-4">
          <h2 className="text-sm font-semibold mb-3">专注最多的任务</h2>
          {focusRank.rows.length === 0 && focusRank.orphan === 0 ? (
            <div className="flex flex-col items-center gap-2 py-4 text-sm">
              <p className="text-on-surface-2">还没有专注记录</p>
              <Link to="/today?focus=1" className="inline-flex min-h-11 items-center rounded-lg bg-primary-soft px-3 font-medium text-primary">开始第一个番茄钟</Link>
            </div>
          ) : (
            <div className="flex flex-col gap-2">
              {focusRank.rows.map((r) => (
                <div key={r.id} className="flex items-center gap-2">
                  <span className="flex-1 text-caption truncate">{r.title}</span>
                  <span className="text-xs tabular-nums text-on-surface-2">{r.minutes} 分钟</span>
                </div>
              ))}
              {focusRank.rows.length === 0 && focusRank.orphan > 0 && (
                <p className="text-xs text-on-surface-2">未绑定任务共 {focusRank.orphan} 分钟</p>
              )}
              {focusRank.rows.length > 0 && focusRank.orphan > 0 && (
                <p className="text-xs text-on-surface-2/70">另有未绑定任务的专注 {focusRank.orphan} 分钟</p>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  )
}

/** 数字滚动：500ms rAF 缓动到目标值（reduced-motion 时直接落定） */
function useCountUp(target: number, decimals = 0): string {
  const [val, setVal] = useState(target)
  const fromRef = useRef(target)
  useEffect(() => {
    const reduced = prefersReducedMotion()
    if (reduced || target === fromRef.current) {
      fromRef.current = target
      setVal(target)
      return
    }
    const from = fromRef.current
    const start = performance.now()
    // 时长取自令牌，随「减弱动效」一并压平
    const DUR = durMs('--dur-3', 400)
    let raf = 0
    const tick = (t: number) => {
      const p = Math.min(1, (t - start) / DUR)
      const eased = 1 - Math.pow(1 - p, 3)
      setVal(from + (target - from) * eased)
      if (p < 1) raf = requestAnimationFrame(tick)
      else fromRef.current = target
    }
    raf = requestAnimationFrame(tick)
    return () => cancelAnimationFrame(raf)
  }, [target])
  return val.toFixed(decimals)
}

function StatCard({ icon, label, shortLabel, value, unit, accent, decimals = 0 }: {
  icon: React.ReactNode; label: string; shortLabel: string; value: number; unit: string; accent?: string; decimals?: number
}) {
  const shown = useCountUp(value, decimals)
  return (
    <div className="card card-hover p-2.5 md:p-4 flex flex-col gap-1.5 md:gap-2 h-full min-w-0">
      <span className="inline-flex items-center gap-1.5 md:gap-2 min-w-0 text-xs md:text-caption leading-tight text-on-surface-2">
        <span
          className="grid place-items-center size-6 md:size-7 rounded-sm bg-primary-soft/80 text-primary shrink-0 [&_svg]:size-3 md:[&_svg]:size-4"
          style={accent ? { color: accent, background: `color-mix(in srgb, ${accent} 14%, transparent)` } : undefined}
        >
          {icon}
        </span>
        <span className="md:hidden truncate">{shortLabel}</span>
        <span className="hidden md:inline truncate">{label}</span>
      </span>
      <span className="text-lg sm:text-2xl md:text-2xl font-bold tracking-[-0.025em] tabular-nums leading-none whitespace-nowrap">
        {shown}
        <span className="text-xs md:text-xs font-normal text-on-surface-2 ml-1">{unit}</span>
      </span>
    </div>
  )
}

/**
 * 对比柱：首次挂载从 0 长到目标高度（scaleY），之后数值变化走 height 过渡 ——
 * 切周/月时柱子是「就地变形」而不是重挂重画，形状连续才看得出前后关系。
 */
function CompareBar({ value, max, delay, muted }: { value: number; max: number; delay: number; muted?: boolean }) {
  const [grown, setGrown] = useState(false)
  useEffect(() => {
    const id = requestAnimationFrame(() => setGrown(true))
    return () => cancelAnimationFrame(id)
  }, [])
  const pct = Math.max(3, Math.round((value / max) * 100))
  return (
    <span className="w-3 h-full flex items-end rounded-full overflow-hidden bg-surface-3/70">
      <span
        className={cn('w-full rounded-full', muted ? 'bg-on-surface-2/25' : 'bg-primary')}
        style={{
          height: `${pct}%`,
          transform: grown ? 'scaleY(1)' : 'scaleY(0)',
          transformOrigin: 'bottom',
          transition: `transform 420ms cubic-bezier(.22,.61,.36,1) ${delay}ms, height 460ms cubic-bezier(.22,.61,.36,1) ${delay}ms, background-color 300ms linear`,
        }}
      />
    </span>
  )
}

/**
 * 每日专注走势（ui-motion「折线画出来 Line Draw」，带拖动看数）。
 * 折线只画一次：进入 / 切换周月时用 stroke-dashoffset 一笔画出；
 * 手指按住横向拖动，读数跟着走，松手回到最新一天。
 */
function FocusTrend({ range, dayCounts }: { range: 'week' | 'month'; dayCounts: Record<string, { tasks: number; focus: number; notes: number }> }) {
  const n = range === 'week' ? 7 : 30
  const data = useMemo(() => {
    const out: { key: string; v: number; label: string }[] = []
    for (let i = n - 1; i >= 0; i--) {
      const d = new Date(); d.setDate(d.getDate() - i)
      const key = toDateStr(d)
      out.push({ key, v: dayCounts[key]?.focus ?? 0, label: `${d.getMonth() + 1}/${d.getDate()}` })
    }
    return out
  }, [n, dayCounts])

  const max = Math.max(1, ...data.map((d) => d.v))
  const W = 600
  const H = 96
  const pad = 6
  const pts = data.map((d, i) => ({
    x: (i / Math.max(1, n - 1)) * W,
    y: H - pad - (d.v / max) * (H - pad * 2),
  }))
  const path = pts.map((p, i) => `${i === 0 ? 'M' : 'L'} ${p.x.toFixed(1)} ${p.y.toFixed(1)}`).join(' ')
  const areaPath = pts.length > 0 ? `${path} L ${pts[pts.length - 1].x.toFixed(1)} ${H} L ${pts[0].x.toFixed(1)} ${H} Z` : ''

  // 一笔画出：先 dashoffset=1，下一帧归零
  const [drawn, setDrawn] = useState(false)
  useEffect(() => {
    setDrawn(false)
    const id = requestAnimationFrame(() => setDrawn(true))
    return () => cancelAnimationFrame(id)
  }, [range, path])

  const [hover, setHover] = useState<number | null>(null)
  const svgRef = useRef<SVGSVGElement>(null)
  const scrub = (clientX: number) => {
    const el = svgRef.current
    if (!el) return
    const r = el.getBoundingClientRect()
    const t = Math.min(1, Math.max(0, (clientX - r.left) / r.width))
    setHover(Math.round(t * (n - 1)))
  }
  const shown = data[hover ?? data.length - 1] ?? data[data.length - 1]
  const total = data.reduce((s, d) => s + d.v, 0)

  return (
    <div className="card p-4">
      <div className="flex items-baseline gap-2 mb-2">
        <h2 className="text-sm font-semibold">每日专注</h2>
        <span className="text-xs text-on-surface-2">近 {n} 天 · 共 {total} 分钟</span>
        <span className="ml-auto text-xs tabular-nums text-on-surface-2">
          {shown.label} · <b className="text-on-surface font-semibold">{shown.v}</b> 分钟
        </span>
      </div>
      <svg
        ref={svgRef}
        viewBox={`0 0 ${W} ${H}`}
        preserveAspectRatio="none"
        className="w-full h-[96px] touch-pan-y select-none"
        onPointerDown={(e) => { e.currentTarget.setPointerCapture(e.pointerId); scrub(e.clientX) }}
        onPointerMove={(e) => { if (e.buttons || e.pointerType === 'touch') scrub(e.clientX) }}
        onPointerLeave={() => setHover(null)}
        onPointerUp={() => setHover(null)}
        onPointerCancel={() => setHover(null)}
        role="img"
        aria-label={`近 ${n} 天每日专注分钟`}
      >
        <defs>
          <linearGradient id="focus-trend-area" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="var(--primary)" stopOpacity="0.22" />
            <stop offset="100%" stopColor="var(--primary)" stopOpacity="0" />
          </linearGradient>
        </defs>
        {areaPath && (
          <path d={areaPath} fill="url(#focus-trend-area)" style={{ opacity: drawn ? 1 : 0, transition: 'opacity 500ms ease' }} />
        )}
        <path d={path} fill="none" stroke="var(--primary)" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round"
          pathLength={1} strokeDasharray={1}
          style={{ strokeDashoffset: drawn ? 0 : 1, transition: 'stroke-dashoffset 720ms cubic-bezier(.22,.61,.36,1)' }}
        />
        {hover != null && pts[hover] && (
          <>
            <line x1={pts[hover].x} y1={0} x2={pts[hover].x} y2={H} stroke="var(--outline)" strokeWidth="1" strokeDasharray="3 3" />
            <circle cx={pts[hover].x} cy={pts[hover].y} r="4" fill="var(--primary)" />
          </>
        )}
      </svg>
    </div>
  )
}
