import { useMemo, type DragEvent } from 'react'
import { Link, useNavigate } from 'react-router'
import { ArrowUpRight } from 'lucide-react'
import { useLiveQuery } from 'dexie-react-hooks'
import { db } from '@/db/db'
import { IntelligenceCard } from '@/modules/intelligence/IntelligenceCard'
import { privateTools } from '@private-tools'
import { useUi } from '@/stores/ui'
import { cn } from '@/lib/cn'
import { isNative, isTauri } from '@/lib/native'
import { ToolIconTile } from '@/shared/ui/ToolIconTile'
import { TOOL_CATALOG, type ToolEntry } from './toolCatalog'
import { orderTools, TOOL_VISITS_KEY } from './toolOrder'
import { fileToolFor, stageToolFiles, type FileTool } from './toolFileDrop'
import { setPendingOcrFiles } from './ocr/ocrHandoff'

const DROP_TARGETS: Partial<Record<string, FileTool>> = {
  '/tools/pdf': 'pdf', '/tools/ocr': 'ocr', '/tools/idphoto': 'idphoto',
}

export function ToolsPage() {
  const privateBadges = privateTools.useToolBadges()
  const savedVisits = useLiveQuery(() => db.settings.get(TOOL_VISITS_KEY), [])
  const navigate = useNavigate()
  const nativeClient = isNative() || isTauri()

  const tools = useMemo(() => orderTools(TOOL_CATALOG, savedVisits?.value), [savedVisits?.value])

  const allowDrop = (event: DragEvent) => {
    if (!event.dataTransfer.types.includes('Files')) return
    event.preventDefault()
    event.dataTransfer.dropEffect = 'copy'
  }

  const dropFiles = (event: DragEvent, target?: FileTool) => {
    const files = Array.from(event.dataTransfer.files)
    if (!files.length) return
    event.preventDefault()
    event.stopPropagation()
    const tool = fileToolFor(files, target)
    if (!tool) {
      useUi.getState().toast(target === 'idphoto' ? '证件照一次接收一张图片' : '请拖入同一类型的 PDF 或图片')
      return
    }
    if (tool === 'ocr') setPendingOcrFiles(files)
    else stageToolFiles(tool, files)
    navigate(tool === 'pdf' ? '/tools/pdf?tool=merge' : `/tools/${tool}`)
  }

  const statusBadgeFor = (t: ToolEntry): { text: string; tone: string } | undefined => {
    const customBadge = privateBadges[t.to]
    if (customBadge) return customBadge
    if (t.nativeOnly && !nativeClient) {
      return { text: '仅客户端', tone: 'bg-surface-3/90 text-on-surface-2' }
    }
  }

  const toolCard = (t: ToolEntry) => {
    const badge = statusBadgeFor(t)
    return (
      <Link
        to={t.to}
        key={t.to}
        draggable={false}
        onDrop={DROP_TARGETS[t.to] ? (event) => dropFiles(event, DROP_TARGETS[t.to]) : undefined}
        aria-label={t.title}
        className={cn(
          'tool-list-card flex h-full w-full select-none',
          'flex-row items-center gap-3 px-3.5 py-3 rounded-md min-h-[68px]',
          'sm:gap-3.5 sm:px-4 sm:py-3.5 sm:min-h-[82px]',
        )}
      >
        <ToolIconTile icon={t.icon} size="md" />
        <span className="min-w-0 flex-1">
          <span className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
            <span className="text-sm font-semibold tracking-[-0.01em] leading-snug text-on-surface">
              {t.title}
            </span>
            {badge && (
              <span className={cn('inline-flex rounded-full px-2 py-0.5 text-xs font-medium leading-none', badge.tone)}>
                {badge.text}
              </span>
            )}
          </span>
          <span className="mt-0.5 block text-xs sm:text-caption leading-[1.4] text-on-surface-2 line-clamp-2">
            {t.sub}
          </span>
        </span>
        <span aria-hidden className="tool-arrow">
          <ArrowUpRight size={15} strokeWidth={2} />
        </span>
      </Link>
    )
  }

  return (
    <div className="mx-auto w-full max-w-6xl px-3.5 md:px-8 pt-3 md:pt-6 pb-24 md:pb-14 flex flex-col gap-5 md:gap-7 enter">
      <h1 className="sr-only">工具</h1>

      {/* 排行榜独立于目录的分类与排序。 */}
      <IntelligenceCard />

      <section aria-labelledby="tool-directory-heading" data-tool-directory="true" onDragOver={allowDrop} onDrop={dropFiles} className="flex flex-col gap-3 md:gap-3.5">
        <h2 id="tool-directory-heading" className="text-xl font-bold leading-tight">小工具</h2>
        <p className="hidden md:block text-sm text-on-surface-2">拖入 PDF 或图片可直接处理。把单张图片拖到证件照卡片可开始制作。</p>
        <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-3 sm:gap-2.5">
          {tools.map(toolCard)}
        </div>
      </section>
    </div>
  )
}
