import type { ReactNode } from 'react'
import { cn } from '@/lib/cn'
import './ipMetrics.css'

type Tone = 'good' | 'warn' | 'bad' | 'neutral'

export function scoreTone(value: number | null): Tone {
  if (value === null) return 'neutral'
  if (value >= 80) return 'good'
  return value < 25 ? 'bad' : 'warn'
}

export function IpStatus({ tone, children }: { tone: Tone; children: ReactNode }) {
  return (
    <span data-tone={tone} className="ip-tone ip-status inline-flex w-fit max-w-full items-center gap-1.5 rounded-full px-2.5 py-1 text-xs leading-tight font-semibold">
      <span aria-hidden className="size-1.5 shrink-0 rounded-full bg-current" />
      {children}
    </span>
  )
}

export function IpScoreRing({ value, max, label, tone, compact = false }: {
  value: number | null
  max: number
  label: string
  tone?: Tone
  compact?: boolean
}) {
  const pct = value === null ? 0 : Math.min(100, Math.max(0, value / max * 100))
  return (
    <div
      className={cn('ip-tone grid aspect-square shrink-0 place-items-center rounded-full', compact ? 'size-13 p-1 sm:size-15' : 'size-25 p-[6px] sm:size-28 sm:p-[7px]')}
      data-tone={tone ?? scoreTone(value === null ? null : pct)}
      style={{ background: `conic-gradient(var(--ip-fill) ${pct}%, var(--surface-3) 0)` }}
      role={value === null ? undefined : 'meter'}
      aria-label={value === null ? undefined : label}
      aria-valuenow={value ?? undefined}
      aria-valuemax={value === null ? undefined : max}
      aria-valuemin={value === null ? undefined : 0}
    >
      <div className="grid size-full content-center justify-items-center rounded-full bg-surface leading-none">
        <span className={cn('ip-tone-text font-bold tracking-tight tabular-nums', compact ? 'text-lg' : 'text-4xl sm:text-[40px]')}>{value ?? '—'}</span>
        {value !== null && <span className={cn('font-medium text-on-surface-2', compact ? 'mt-0.5 text-[10px]' : 'mt-1 text-xs')}>/ {max}</span>}
      </div>
    </div>
  )
}

export function IpMeterBar({ label, value, tone }: { label: string; value: number; tone: Tone }) {
  const percent = Math.max(0, Math.min(100, value))
  return (
    <div
      className="ip-tone h-1.5 overflow-hidden rounded-full bg-surface-3"
      data-tone={tone}
      role="meter" aria-label={label} aria-valuenow={percent} aria-valuemin={0} aria-valuemax={100}
      aria-valuetext={`${value}%`}
    >
      <div className="ip-meter-fill h-full rounded-full" style={{ width: `${percent}%` }} />
    </div>
  )
}
