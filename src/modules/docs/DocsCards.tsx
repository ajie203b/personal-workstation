import { useNavigate } from 'react-router'
import { BookOpen, ExternalLink, FileType2, FolderInput, MoreHorizontal, PenLine, Quote, Star, Tag, Trash2, Wrench } from 'lucide-react'
import { db, DOC_KIND_LABEL, type Doc } from '@/db/db'
import { openExternal } from '@/lib/links'
import { findMatchingSubscriptionSource } from '@/modules/tools/subscriptions/saveToDocs'
import type { ImportProgress } from '@/db/docs'
import { TopProgressLine } from '@/shared/ui/TopProgressLine'
import { FileTypeIcon } from '@/shared/FileTypeIcon'
import { DropdownMenu, DropdownMenuTrigger, MenuContent, MenuItem as DropdownItem, MenuSeparator } from '@/shared/ui/Menu'
import { fmtListDate } from '@/lib/date'
import { formatBytes } from '@/lib/format'
import { cn } from '@/lib/cn'

function segLabel(kind: Doc['kind'], seg: number): string {
  if (kind === 'pdf') return `第${seg}页`
  if (kind === 'pptx') return `第${seg}片`
  if (kind === 'epub') return `第${seg}章`
  return `#${seg}`
}

export interface DocCardProps {
  doc: Doc
  pct: number
  compact?: boolean
  hit?: { count: number; snippet: string; seg?: number }
  selectable?: boolean
  selected?: boolean
  onToggleSelect?: () => void
  onToggleStar?: () => void
  onEditMeta?: () => void
  onOpenCitation: () => void
  onMove: () => void
  onOpen: () => void
  onRead: () => void
  onEdit?: () => void
  onTrash: () => void
}

export function DocCard({
  doc: d, pct, compact, hit, selectable, selected, onToggleSelect, onToggleStar, onEditMeta, onOpenCitation, onMove, onOpen, onRead, onEdit, onTrash,
}: DocCardProps) {
  const navigate = useNavigate()
  return (
    <article
      id={`doc-${d.id}`}
      className={cn(
        'card card-hover group relative flex h-full items-center overflow-hidden',
        selectable && selected && 'ring-2 ring-primary/70 border-primary/50 bg-primary-soft/20',
      )}
    >
      <button
        type="button"
        onClick={selectable ? onToggleSelect : onOpen}
        aria-label={selectable ? `${selected ? '取消选中' : '选中'} ${d.title}` : `阅读 ${d.title}`}
        className={cn('flex flex-1 min-w-0 items-center pr-1 self-stretch text-left cursor-pointer', compact ? 'gap-2.5 pl-3 py-2' : 'gap-3.5 pl-3.5 py-3')}
      >
        {selectable && (
          <input
            type="checkbox"
            checked={Boolean(selected)}
            readOnly
            tabIndex={-1}
            aria-hidden
            className="app-checkbox shrink-0 pointer-events-none"
          />
        )}
        <span className={cn('grid place-items-center shrink-0 transition-transform duration-[var(--dur-2)] group-hover:scale-105', compact ? 'size-8' : 'w-10 h-11')} aria-hidden>
          <FileTypeIcon kind={d.kind} size={compact ? 26 : 30} />
        </span>
        <span className="flex-1 min-w-0">
          <span title={d.title} className={cn('line-clamp-2 [overflow-wrap:anywhere] font-semibold tracking-[-0.01em] group-hover:text-primary transition-colors', compact ? 'text-sm leading-tight' : 'text-base leading-snug')}>{d.title}</span>
          <span className={cn('block text-xs text-on-surface-2 truncate', compact ? 'mt-0.5' : 'mt-1')}>
            {DOC_KIND_LABEL[d.kind]} · {formatBytes(d.size)} · {fmtListDate(d.lastOpenedAt ?? d.addedAt)}
          </span>
          {!hit && d.tags && d.tags.length > 0 && (
            <span className={cn('flex items-center gap-1 overflow-hidden', compact ? 'mt-0.5' : 'mt-1.5')}>
              {d.tags.slice(0, 2).map((tag) => (
                <span
                  key={tag}
                  className={cn('inline-flex items-center rounded-full bg-surface-3/85 text-xs font-medium text-on-surface-2 truncate max-w-[96px]', compact ? 'px-1.5' : 'px-2 py-0.5')}
                >
                  {tag}
                </span>
              ))}
              {d.tags.length > 2 && (
                <span className="text-xs text-on-surface-2/80 tabular-nums">+{d.tags.length - 2}</span>
              )}
            </span>
          )}
          {hit && (
            <span className="line-clamp-2 [overflow-wrap:anywhere] text-ui-caption text-on-surface mt-2 leading-relaxed">
              <span className="text-primary font-medium">{hit.count} 处命中{hit.seg ? ` · ${segLabel(d.kind, hit.seg)}` : ''}：</span>{hit.snippet}
            </span>
          )}
          {pct > 0 && <span className={cn('flex items-center gap-2', compact ? 'mt-0.5' : 'mt-2')}>
            <span className="flex-1 h-1.5 rounded-full bg-surface-3 overflow-hidden">
              <span className={cn('block h-full w-full rounded-full transition-transform duration-[var(--dur-3)] origin-left', pct >= 100 ? 'bg-ok' : 'bg-primary')} style={{ transform: `scaleX(${pct / 100})` }} />
            </span>
            <span className="text-xs font-medium text-on-surface-2 tabular-nums">{pct}%</span>
          </span>}
        </span>
      </button>
      <div className="flex items-center shrink-0 p-1">
        {d.starred && <Star size={16} className="text-p1" fill="currentColor" aria-label="已星标" />}
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <button type="button" onMouseDown={e => e.stopPropagation()} onTouchStart={e => e.stopPropagation()} aria-label={`文档操作：${d.title}`} className="grid place-items-center w-11 h-11 md:w-8 md:h-8 rounded-sm shrink-0 text-on-surface-2 hover:bg-surface-2 hover:text-on-surface cursor-pointer transition-opacity md:opacity-0 md:group-hover:opacity-100 md:group-focus-within:opacity-100 data-[state=open]:opacity-100">
              <MoreHorizontal size={20} strokeWidth={1.8} aria-hidden />
            </button>
          </DropdownMenuTrigger>
          <MenuContent>
            <DropdownItem onSelect={onRead}><BookOpen size={16} aria-hidden />继续阅读</DropdownItem>
            {onEdit && <DropdownItem onSelect={onEdit}><PenLine size={16} aria-hidden />编辑文档</DropdownItem>}
            {onEditMeta && <DropdownItem onSelect={onEditMeta}><Tag size={16} aria-hidden />文献信息与标签</DropdownItem>}
            {onToggleStar && <DropdownItem onSelect={onToggleStar}><Star size={16} aria-hidden />{d.starred ? '取消星标' : '设为星标'}</DropdownItem>}
            {d.sourceUrl && (
              <DropdownItem
                onSelect={() => {
                  void db.rssSources.toArray().then((sources) => {
                    const matched = findMatchingSubscriptionSource(d.sourceUrl, sources)
                    if (matched) {
                      navigate(`/tools/subscriptions/view/${matched.id}`, { state: { openUrl: d.sourceUrl } })
                    } else if (d.sourceUrl && /^https?:\/\//i.test(d.sourceUrl)) {
                      openExternal(d.sourceUrl)
                    }
                  })
                }}
              >
                <ExternalLink size={16} aria-hidden />回到原订阅源 / 来源页
              </DropdownItem>
            )}
            <DropdownItem onSelect={onOpenCitation}><Quote size={16} aria-hidden />引用…</DropdownItem>
            {d.kind === 'pdf' && (
              <DropdownItem onSelect={() => navigate(`/tools/pdf?docId=${d.id}&tool=compress`)}>
                <Wrench size={16} aria-hidden />用 PDF 工具箱处理
              </DropdownItem>
            )}
            {(d.kind === 'md' || d.kind === 'txt' || d.kind === 'docx') && (
              <DropdownItem onSelect={() => navigate(`/tools/njust-report?docId=${d.id}`)}>
                <Wrench size={16} aria-hidden />用 NJUST 报告排版
              </DropdownItem>
            )}
            <DropdownItem onSelect={onMove}><FolderInput size={16} aria-hidden />移动到文件夹</DropdownItem>
            <MenuSeparator />
            <DropdownItem danger onSelect={onTrash}><Trash2 size={16} aria-hidden />移入回收站</DropdownItem>
          </MenuContent>
        </DropdownMenu>
      </div>
    </article>
  )
}

/**
 * 导入中的卡片（ui-motion 43「照片上传进度」的信息版）：
 * 卡片先到位、占住真实卡片的位置，扫光条来回走，等指纹算完再换成真卡。
 * 大 PDF 算 SHA-256 要好几百毫秒起步，之前点完「导入」什么都不动，像没反应。
 */
export function ImportingCard({ name, progress }: { name: string; progress?: ImportProgress }) {
  const label = progress?.phase === 'reading'
    ? '正在读取文件 · ' + Math.round(progress.ratio * 100) + '%'
    : progress?.phase === 'checking' ? '正在校验并检查重复'
      : progress?.phase === 'saving' ? '正在保存到文档库' : '等待导入'
  return (
    <div className="card relative overflow-hidden px-4 py-3.5 flex gap-3.5">
      <TopProgressLine active={Boolean(progress)} progress={progress?.phase === 'reading' ? progress.ratio : null} label={'导入 ' + name} />
      <span className="grid place-items-center w-11 h-11 rounded-md text-on-surface-2/80 shrink-0">
        <FileType2 size={20} />
      </span>
      <span className="flex-1 min-w-0">
        <span className="block text-base font-semibold truncate">{name}</span>
        <span className="block text-xs text-on-surface-2 mt-0.5 tabular-nums" aria-live={progress?.phase === 'reading' ? 'off' : 'polite'}>
          {label}
        </span>
      </span>
    </div>
  )
}
