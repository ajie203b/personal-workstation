import { X } from 'lucide-react'
import type { ReactNode } from 'react'
import { useSeenOnce } from '@/lib/useSeenOnce'
import { cn } from '@/lib/cn'

/** 首次使用时出现的操作提示，关闭后不再自动展示。 */
export function FirstUseHint({
  hintKey,
  children,
  className,
}: {
  hintKey: string
  children: ReactNode
  className?: string
}) {
  const { showHint, dismissHint } = useSeenOnce(hintKey)
  if (!showHint) return null

  return (
    <div role="status" className={cn('flex items-start gap-2 rounded-sm bg-primary-soft/45 px-3 py-2 text-xs text-on-surface-2 leading-relaxed', className)}>
      <span className="min-w-0 flex-1">{children}</span>
      <button
        type="button"
        aria-label="关闭操作提示"
        onClick={dismissHint}
        className="grid size-6 shrink-0 place-items-center rounded-xs text-on-surface-2 hover:bg-surface-3 hover:text-on-surface cursor-pointer"
      >
        <X size={14} />
      </button>
    </div>
  )
}
