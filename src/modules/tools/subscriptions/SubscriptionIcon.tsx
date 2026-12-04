import { useState } from 'react'
import { Rss } from 'lucide-react'
import { cn } from '@/lib/cn'
import type { RssSourceKind } from './types'

const PALETTES = [
  'bg-amber-500/15 text-amber-600 dark:text-amber-400',
  'bg-sky-500/15 text-sky-600 dark:text-sky-400',
  'bg-emerald-500/15 text-emerald-600 dark:text-emerald-400',
  'bg-violet-500/15 text-violet-600 dark:text-violet-400',
  'bg-rose-500/15 text-rose-600 dark:text-rose-400',
  'bg-cyan-500/15 text-cyan-600 dark:text-cyan-400',
]

function colorFor(seed: string): string {
  let hash = 0
  for (let i = 0; i < seed.length; i++) {
    hash = (hash * 31 + seed.charCodeAt(i)) >>> 0
  }
  return PALETTES[hash % PALETTES.length]
}

interface Props {
  name: string
  icon?: string
  kind?: RssSourceKind
  size?: 'sm' | 'md' | 'lg'
  className?: string
}

export function SubscriptionIcon({ name, icon, kind = 'webview', size = 'lg', className }: Props) {
  const [failed, setFailed] = useState(false)
  const sizeCls = size === 'sm' ? 'size-9 rounded-xl' : size === 'md' ? 'size-12 rounded-2xl' : 'size-14 rounded-2xl'
  const showImg = Boolean(icon) && !failed

  if (showImg) {
    return (
      <span
        aria-hidden
        className={cn(
          'grid shrink-0 place-items-center overflow-hidden bg-surface-2 ring-1 ring-inset ring-outline/70 shadow-xs',
          sizeCls,
          className,
        )}
      >
        <img
          src={icon}
          alt=""
          loading="lazy"
          referrerPolicy="no-referrer"
          onError={() => setFailed(true)}
          className="size-full object-cover"
        />
      </span>
    )
  }

  const clean = name.replace(/^[\p{Emoji_Presentation}\p{Extended_Pictographic}\s]+/u, '').trim()
  const glyph = (clean || name || 'R').slice(0, 1).toUpperCase()

  return (
    <span
      aria-hidden
      className={cn(
        'grid shrink-0 place-items-center overflow-hidden ring-1 ring-inset ring-outline/60 font-semibold select-none',
        sizeCls,
        kind === 'rss' ? 'bg-orange-500/15 text-orange-600 dark:text-orange-400' : colorFor(name),
        className,
      )}
    >
      {kind === 'rss' ? (
        <Rss size={size === 'sm' ? 18 : size === 'md' ? 22 : 26} strokeWidth={2.2} />
      ) : (
        <span className={size === 'sm' ? 'text-sm' : size === 'md' ? 'text-lg' : 'text-xl'}>{glyph}</span>
      )}
    </span>
  )
}
