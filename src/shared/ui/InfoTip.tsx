import * as Popover from '@radix-ui/react-popover'
import { Info } from 'lucide-react'
import { useEffect, useRef, useState, type PointerEvent, type ReactNode } from 'react'

interface InfoTipProps {
  children: ReactNode
  label?: string
}

const supportsHover = () => typeof window.matchMedia === 'function'
  && window.matchMedia('(hover: hover) and (pointer: fine)').matches

export function InfoTip({ children, label = '查看说明' }: InfoTipProps) {
  const [hoverOpen, setHoverOpen] = useState(false)
  const [pinned, setPinned] = useState(false)
  const timer = useRef<number | undefined>(undefined)
  const open = pinned || hoverOpen

  const clearTimer = () => {
    window.clearTimeout(timer.current)
    timer.current = undefined
  }

  const scheduleHover = (next: boolean, delay: number) => {
    clearTimer()
    timer.current = window.setTimeout(() => setHoverOpen(next), delay)
  }

  useEffect(() => () => clearTimer(), [])

  const onPointerEnter = (event: PointerEvent) => {
    if (event.pointerType !== 'mouse' || !supportsHover()) return
    scheduleHover(true, 120)
  }

  const onPointerLeave = (event: PointerEvent) => {
    if (event.pointerType !== 'mouse' || !supportsHover()) return
    scheduleHover(false, 160)
  }

  const handleOpenChange = (next: boolean) => {
    clearTimer()
    setPinned(next)
    if (!next) setHoverOpen(false)
  }

  return (
    <Popover.Root open={open} onOpenChange={handleOpenChange}>
      <Popover.Trigger asChild>
        <button
          type="button"
          aria-label={label}
          aria-expanded={open}
          onPointerEnter={onPointerEnter}
          onPointerLeave={onPointerLeave}
          onClick={(event) => {
            clearTimer()
            if (!pinned && hoverOpen) {
              // 鼠标悬停已展示时再点击：钉住气泡而不是立即关掉
              event.preventDefault()
              setPinned(true)
            }
          }}
          className="inline-grid size-5 shrink-0 cursor-pointer place-items-center rounded-full align-middle text-on-surface-2/60 transition-colors hover:text-on-surface focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary"
        >
          <Info size={14} aria-hidden="true" />
        </button>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content
          side="top"
          align="start"
          sideOffset={6}
          collisionPadding={12}
          aria-label={label}
          onPointerEnter={onPointerEnter}
          onPointerLeave={onPointerLeave}
          onOpenAutoFocus={(event) => event.preventDefault()}
          className="z-50 max-w-72 rounded-md border border-outline bg-surface px-3 py-2 text-xs leading-relaxed text-on-surface-2 shadow-lg outline-none"
        >
          {children}
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  )
}
