import type { ReactNode } from 'react'
import { ArrowUpRight, Check, Circle } from 'lucide-react'
import { Link } from 'react-router'
import type { DailyDigest } from './dailyDigest'

function Section({ title, detail, children }: { title: string; detail?: string; children: ReactNode }) {
  return <section className="space-y-2.5">
    <div className="flex flex-wrap items-baseline gap-x-2">
      <h3 className="text-base font-semibold">{title}</h3>
      {detail && <span className="text-xs text-on-surface-2">{detail}</span>}
    </div>
    {children}
  </section>
}

export function DailyDigestPreview({ digest }: { digest: DailyDigest }) {
  const metrics = [
    { label: '完成任务', value: digest.doneTasks.length, unit: '项' },
    { label: '专注时长', value: digest.focusMinutes, unit: '分钟' },
    { label: '阅读批注', value: digest.annotationCount, unit: '条' },
  ]
  return <article aria-label="日报内容" tabIndex={0} className="min-h-0 overflow-y-auto overscroll-contain rounded-sm px-1 pb-1 text-[15px] leading-7 text-on-surface [overflow-wrap:anywhere] focus-visible:outline-primary">
    <dl className="grid grid-cols-3 divide-x divide-outline rounded-xl bg-surface-2 py-3.5">
      {metrics.map(({ label, value, unit }) => <div key={label} className="min-w-0 px-3 sm:px-5">
        <dt className="text-xs font-medium text-on-surface-2">{label}</dt>
        <dd className="mt-1 flex flex-wrap items-baseline gap-x-1.5">
          <span className="text-2xl font-semibold leading-tight tabular-nums">{value}</span>
          <span className="text-xs text-on-surface-2">{unit}</span>
        </dd>
      </div>)}
    </dl>
    <div className="space-y-5 pt-5">
      <Section title="已完成任务">
        {digest.doneTasks.length ? <ul className="space-y-1.5">
          {digest.doneTasks.map(task => <li key={task.id} className="flex items-start gap-2.5">
            <Check size={16} aria-hidden className="mt-1.5 shrink-0 text-primary" />
            <div className="min-w-0">
              {task.title}
              {task.tags.map((tag, i) => (
                <span key={i} className="ml-2 inline-block max-w-full rounded-md bg-surface-2 px-1.5 align-middle text-xs leading-5 text-on-surface-2">{tag}</span>
              ))}
            </div>
          </li>)}
        </ul> : <p className="text-on-surface-2">今日暂无已完成任务</p>}
      </Section>
      {digest.sessionCount > 0 && <Section title="专注投入" detail={`${digest.sessionCount} 个番茄`}>
        <dl className="space-y-1">
          {digest.focusByTask.map(([title, minutes]) => <div key={title} className="flex items-baseline justify-between gap-4">
            <dt>{title}</dt><dd className="shrink-0 tabular-nums">{minutes} 分钟</dd>
          </div>)}
        </dl>
      </Section>}
      {digest.notes.length > 0 && <Section title="今日阅读批注" detail={digest.notes.length < digest.annotationCount ? `显示前 ${digest.notes.length} 条，共 ${digest.annotationCount} 条` : undefined}>
        <ul className="space-y-4">
          {digest.notes.map(note => <li key={note.id} className="border-l-2 border-primary/45 pl-3.5">
            {note.to && <div className="mb-1 flex flex-wrap items-baseline justify-between gap-x-3">
              <span className="min-w-0 text-sm font-semibold">{note.title}</span>
              <Link to={note.to} aria-label={`查看《${note.title}》原文`}
                className="inline-flex items-center gap-0.5 rounded-sm text-sm text-primary underline-offset-4 hover:underline focus-visible:outline-primary">
                查看原文<ArrowUpRight size={14} aria-hidden />
              </Link>
            </div>}
            <blockquote className="whitespace-pre-wrap">{note.text}</blockquote>
            {note.comment && <p className="mt-2 whitespace-pre-wrap rounded-lg bg-surface-2 px-3 py-1.5 text-sm leading-6">
              <span className="mr-2 font-medium text-on-surface-2">思考</span>{note.comment}
            </p>}
          </li>)}
        </ul>
      </Section>}
      {digest.pendingTasks.length > 0 && <Section title="待推进事项" detail={digest.pendingTasks.length < digest.pendingCount ? `显示前 ${digest.pendingTasks.length} 项，共 ${digest.pendingCount} 项` : undefined}>
        <ul className="space-y-1.5">
          {digest.pendingTasks.map(task => <li key={task.id} className="flex items-start gap-2.5">
            <Circle size={13} aria-hidden className="mt-2 shrink-0 text-on-surface-2" />
            <span>{task.title}</span>
          </li>)}
        </ul>
      </Section>}
    </div>
  </article>
}
