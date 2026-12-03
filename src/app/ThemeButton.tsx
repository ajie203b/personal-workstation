import { useEffect, useRef, useState } from 'react'
import { Check, Monitor, Moon, Sun } from 'lucide-react'
import { useUi, type ThemeMode } from '@/stores/ui'
import { cn } from '@/lib/cn'
import { setThemeWithTransition } from '@/shared/theme'
import { haptic } from '@/lib/haptics'

const META: Record<ThemeMode, { icon: typeof Sun; label: string }> = {
  system: { icon: Monitor, label: '跟随系统' },
  light: { icon: Sun, label: '浅色' },
  dark: { icon: Moon, label: '深色' },
}
const MODES: ThemeMode[] = ['system', 'light', 'dark']

/** 侧栏主题入口：零第三方弹层依赖的三档菜单，避免首屏引入 Radix/Floating-UI */
export function ThemeButton({ compact = false }: { compact?: boolean }) {
  const mode = useUi((s) => s.themeMode)
  const setThemeMode = useUi((s) => s.setThemeMode)
  const [open, setOpen] = useState(false)
  const rootRef = useRef<HTMLDivElement>(null)
  const { icon: Icon, label } = META[mode]

  useEffect(() => {
    if (!open) return
    const onPointerDown = (e: PointerEvent) => {
      if (!rootRef.current?.contains(e.target as Node)) setOpen(false)
    }
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false)
    }
    document.addEventListener('pointerdown', onPointerDown)
    document.addEventListener('keydown', onKeyDown)
    return () => {
      document.removeEventListener('pointerdown', onPointerDown)
      document.removeEventListener('keydown', onKeyDown)
    }
  }, [open])

  const choose = (next: ThemeMode) => {
    setOpen(false)
    if (next === mode) return
    haptic('light')
    if (next === 'system') setThemeMode('system')
    else setThemeWithTransition(next)
  }

  return (
    <div ref={rootRef} className="relative">
      <button
        type="button"
        aria-label={`主题：${label}`}
        aria-haspopup="menu"
        aria-expanded={open}
        title={`主题：${label}`}
        onClick={() => setOpen((v) => !v)}
        className={cn(
          'chrome-button press flex items-center gap-2 h-10 rounded-md text-on-surface-2 cursor-pointer shrink-0',
          compact ? 'w-10 justify-center' : 'w-10 justify-center lg:w-auto lg:px-2.5 text-caption',
        )}
      >
        <Icon size={20} strokeWidth={1.9} />
        {!compact && <span className="hidden lg:block">{label}</span>}
      </button>

      {open && (
        <div
          role="menu"
          aria-label="主题模式"
          className="pop enter absolute bottom-full left-0 mb-2 z-50 min-w-[148px] p-1.5"
        >
          <div className="px-3 py-1.5 text-xs font-medium text-on-surface-2 select-none">主题</div>
          {MODES.map((m) => {
            const M = META[m]
            const active = mode === m
            return (
              <button
                key={m}
                type="button"
                role="menuitemradio"
                aria-checked={active}
                onClick={() => choose(m)}
                className={cn(
                  'w-full flex items-center gap-2.5 px-3 h-9 rounded-sm text-caption text-left cursor-pointer transition-colors hover:bg-surface-3',
                  active && 'text-primary font-semibold bg-primary-soft/45',
                )}
              >
                <M.icon size={16} />
                <span className="flex-1">{M.label}</span>
                {active && <Check size={16} />}
              </button>
            )
          })}
        </div>
      )}
    </div>
  )
}
