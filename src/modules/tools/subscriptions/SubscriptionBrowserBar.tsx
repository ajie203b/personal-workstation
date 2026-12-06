import type { ReactNode } from 'react'
import { ArrowLeft, ArrowRight, Ellipsis, RefreshCw, X } from 'lucide-react'
import { DropdownMenu, DropdownMenuTrigger, MenuContent } from '@/shared/ui/Menu'

interface Props {
  title: string
  address: string
  icon?: ReactNode
  exitLabel: string
  onExit: () => void
  onBack?: () => void
  onForward?: () => void
  onReload?: () => void
  actions?: ReactNode
  menuOpen: boolean
  onMenuOpenChange: (open: boolean) => void
  children: ReactNode
}

const button = 'grid size-10 md:size-8 shrink-0 place-items-center rounded-md text-on-surface-2 hover:bg-surface-2 disabled:opacity-35'

export function SubscriptionBrowserBar({ title, address, icon, exitLabel, onExit, onBack, onForward, onReload, actions, menuOpen, onMenuOpenChange, children }: Props) {
  let host = address
  try { host = new URL(address).hostname || address } catch { /* Display the source label */ }
  return (
    <header className="flex shrink-0 items-center gap-1 md:gap-1.5 border-b border-outline bg-surface px-2 md:px-4 pb-2 pt-[calc(0.5rem+var(--safe-top))]">
      <button type="button" className={button} title={exitLabel} aria-label={exitLabel} onClick={onExit}><X size={17} /></button>
      <span aria-hidden="true" className="mx-0.5 hidden h-5 w-px shrink-0 bg-outline md:block" />
      <button type="button" className={`${button}${onBack ? '' : ' max-md:hidden'}`} title="后退" aria-label="后退" disabled={!onBack} onClick={onBack}><ArrowLeft size={16} /></button>
      <button type="button" className={`${button}${onForward ? '' : ' max-md:hidden'}`} title="前进" aria-label="前进" disabled={!onForward} onClick={onForward}><ArrowRight size={16} /></button>
      <button type="button" className={button} title="刷新" aria-label="刷新" disabled={!onReload} onClick={onReload}><RefreshCw size={15} /></button>
      {icon && <span className="hidden shrink-0 sm:block">{icon}</span>}
      <div className="min-w-0 flex-1" title={address}>
        <div className="truncate text-sm font-semibold text-on-surface">{title}</div>
        <div className="truncate text-xs text-on-surface-2">{host}</div>
      </div>
      {actions}
      <DropdownMenu open={menuOpen} onOpenChange={onMenuOpenChange}>
        <DropdownMenuTrigger asChild>
          <button className={button} type="button" aria-label="更多" title="更多"><Ellipsis size={18} /></button>
        </DropdownMenuTrigger>
        <MenuContent>{children}</MenuContent>
      </DropdownMenu>
    </header>
  )
}
