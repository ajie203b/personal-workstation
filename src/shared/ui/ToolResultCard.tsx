import { useEffect, useState, type ReactNode } from 'react'
import { FileCheck2 } from 'lucide-react'
import { cn } from '@/lib/cn'
import { formatBytes } from '@/lib/format'
import { prefersReducedMotion } from '@/lib/motion'

/** 体积变化数字滚动（遵循减弱动效偏好） */
export function AnimatedBytes({ from, to }: { from?: number; to: number }) {
  const [shown, setShown] = useState(from !== undefined && !prefersReducedMotion() ? from : to)
  useEffect(() => {
    if (from === undefined || from === to || prefersReducedMotion()) {
      setShown(to)
      return
    }
    let raf = 0
    const duration = 360
    const startAt = performance.now()
    const tick = (now: number) => {
      const t = Math.min(1, (now - startAt) / duration)
      const eased = 1 - (1 - t) ** 3
      setShown(Math.round(from + (to - from) * eased))
      if (t < 1) raf = requestAnimationFrame(tick)
    }
    raf = requestAnimationFrame(tick)
    return () => cancelAnimationFrame(raf)
  }, [from, to])
  return <>{formatBytes(shown)}</>
}

export interface ToolResultCardProps {
  /** 主标题，通常为产出文件名或结果名称 */
  title: string
  /** 副标题或自定义指标；传入 outputBytes 时自动展示体积（含可选原体积对比滚动） */
  meta?: ReactNode
  outputBytes?: number
  originalBytes?: number
  /** 状态说明（自动绑定 role="status"） */
  summary?: ReactNode
  /** 自定义图标，默认使用 FileCheck2 */
  icon?: ReactNode
  /** 可选预览内容区域 */
  preview?: ReactNode
  /** 底部操作区（下载、进文档库、发送其他工具等） */
  actions?: ReactNode
  /** 外观风格：primary（强调结果）或 neutral（轻量确认） */
  tone?: 'primary' | 'neutral'
  ariaLabel?: string
  className?: string
}

/**
 * 跨工具统一的结果卡片：
 * 统一淡入动效（.enter）、标题/体积对比（AnimatedBytes）、可选预览区与导出操作区。
 */
export function ToolResultCard({
  title,
  meta,
  outputBytes,
  originalBytes,
  summary,
  icon,
  preview,
  actions,
  tone = 'primary',
  ariaLabel = '处理结果',
  className,
}: ToolResultCardProps) {
  return (
    <section
      aria-label={ariaLabel}
      className={cn(
        'enter flex flex-col gap-3 rounded-md border p-3.5',
        tone === 'primary'
          ? 'border-primary/25 bg-primary-soft/30'
          : 'border-outline bg-surface-2/80',
        className,
      )}
    >
      <div className="flex items-center gap-2.5">
        <span className="shrink-0 text-primary" aria-hidden>
          {icon ?? <FileCheck2 size={20} />}
        </span>
        <div className="min-w-0 flex-1">
          <h3 className="break-all text-sm font-semibold text-on-surface">{title}</h3>
          {(meta !== undefined || outputBytes !== undefined) && (
            <p className="text-xs tabular-nums text-on-surface-2">
              {outputBytes !== undefined && (
                <>
                  {originalBytes !== undefined && <>{formatBytes(originalBytes)} → </>}
                  <AnimatedBytes from={originalBytes} to={outputBytes} />
                </>
              )}
              {outputBytes !== undefined && meta !== undefined && ' · '}
              {meta}
            </p>
          )}
        </div>
      </div>
      {summary && (
        <div className="text-xs text-on-surface-2 leading-relaxed" role="status">
          {summary}
        </div>
      )}
      {preview}
      {actions}
    </section>
  )
}
