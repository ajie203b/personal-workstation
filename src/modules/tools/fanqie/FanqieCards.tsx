import { useState } from 'react'
import { AlertTriangle, BookOpen, Pause, Play, RefreshCw, RotateCcw, Trash2 } from 'lucide-react'
import { Button } from '@/shared/ui/Button'
import { TopProgressLine } from '@/shared/ui/TopProgressLine'
import type { FanqieJob } from '@/stores/fanqie'
import type { FanqieBook } from '@/db/db'
import { formatDate, formatWordCount, type FanqieBookInfo } from '@/lib/fanqie'
import type { NovelSearchResult } from '@/lib/novelSearchService'
import { readingSourceLabel } from '@/lib/readingSources'
import { formatReadingLatency, readingSourceFailureLabel } from '@/lib/readingSourceQuality'
import { cn } from '@/lib/cn'

export function Cover({ src, title, className }: { src?: string; title: string; className?: string }) {
  const [failedSrc, setFailedSrc] = useState<string>()
  if (!src || failedSrc === src) {
    return (
      <span className={cn('grid place-items-center bg-surface-3 text-on-surface-2 shrink-0', className)} aria-hidden>
        <BookOpen size={20} />
      </span>
    )
  }
  return (
    <img
      src={src}
      alt={`《${title}》封面`}
      referrerPolicy="no-referrer"
      loading="lazy"
      draggable={false}
      onError={() => setFailedSrc(src)}
      className={cn('object-cover bg-surface-3 shrink-0', className)}
    />
  )
}

function StatusPill({ status }: { status?: string }) {
  if (!status) return null
  const done = status.includes('完结')
  return (
    <span
      className={cn(
        'inline-flex items-center px-2 py-0.5 rounded-full text-[10.5px] font-medium shrink-0',
        done ? 'bg-ok/10 text-ok' : 'bg-primary-soft text-primary',
      )}
    >
      {status}
    </span>
  )
}

export function SearchResultCard({ item, onClick, showSource }: {
  item: NovelSearchResult
  onClick: () => void
  showSource?: boolean
}) {
  const meta = [
    formatWordCount(item.wordCount), item.chapterCount ? `声明 ${item.chapterCount} 章` : '',
    item.sourceQuality !== undefined ? `质量 ${item.sourceQuality}` : '',
    item.sourceLatencyMs !== undefined ? formatReadingLatency(item.sourceLatencyMs) : '',
  ].filter(Boolean).join(' · ')
  const source = item.readingSource ? readingSourceLabel(item.readingSource.source.name) : '番茄完整节点'
  const sourceText = item.otherSources?.length ? `${source} +${item.otherSources.length}` : source
  return (
    <button
      type="button"
      onClick={onClick}
      className="card card-hover press p-3 flex gap-3 text-left w-full cursor-pointer select-none"
    >
      <Cover src={item.cover} title={item.title} className="w-12 h-16 rounded-[8px]" />
      <div className="min-w-0 flex-1">
        <div className="flex items-start gap-2">
          <p className="text-[13.5px] font-medium leading-5 min-w-0 break-words">{item.title}</p>
          <StatusPill status={item.status} />
        </div>
        <p className="text-[11.5px] text-on-surface-2 mt-0.5 truncate">{item.author || '作者待查询'}</p>
        {item.aliases?.length ? <p className="text-[11px] text-on-surface-2 mt-1 break-words">又名 {item.aliases.join('、')}</p> : null}
        <p className="text-[11px] text-on-surface-2 mt-1 tabular-nums">
          {[meta, showSource && sourceText, item.guessedFrom && `由“${item.guessedFrom}”联想`, item.partialTitle && '部分书名匹配', item.approximate && '近似书名', item.topics?.join('、')].filter(Boolean).join(' · ') || '点击查看详情'}
        </p>
        {item.abstract && <p className="text-[11px] text-on-surface-2 mt-1 line-clamp-2 leading-relaxed">{item.abstract}</p>}
      </div>
      <span className="self-center text-[11.5px] text-primary shrink-0">查看</span>
    </button>
  )
}

export function BookCard({
  book,
  downloaded,
  lastError,
  onResumeMissing,
  resumeDisabled,
  onSwitchSource,
}: {
  book: FanqieBookInfo
  downloaded: number
  lastError?: string
  onResumeMissing?: () => void
  resumeDisabled?: boolean
  onSwitchSource?: () => void
}) {
  const [expanded, setExpanded] = useState(false)
  const words = formatWordCount(book.wordCount)
  const updated = formatDate(book.updatedAt)
  const totalChapters = Math.max(book.chapters.length, book.chapterCount)
  const missingCount = Math.max(0, totalChapters - downloaded)
  const incomplete = book.catalogComplete === false || book.chapters.length < totalChapters

  return (
    <section className="card p-4">
      <div className="flex gap-3.5">
        <Cover src={book.cover} title={book.title} className="w-[76px] h-[104px] rounded-[10px]" />
        <div className="min-w-0 flex-1">
          <div className="flex items-start gap-2">
            <h2 className="text-[17px] font-bold leading-6 min-w-0 break-words">{book.title}</h2>
            <StatusPill status={book.status} />
          </div>
          <p className="text-[12.5px] text-on-surface-2 mt-1 truncate">{book.author}</p>
          <p className="text-[11.5px] text-on-surface-2 mt-1.5 tabular-nums">
            {words && <>{words} · </>}
            {incomplete ? `已加载 ${book.chapters.length} / 声明 ${totalChapters} 章` : `${totalChapters} 章`}
            {updated && <> · {updated}</>}
          </p>
          {book.tags.length > 0 && (
            <div className="flex flex-wrap gap-1.5 mt-2">
              {book.tags.slice(0, 4).map((t) => (
                <span key={t} className="px-1.5 py-0.5 rounded-[6px] bg-surface-3 text-[10.5px] text-on-surface-2">
                  {t}
                </span>
              ))}
            </div>
          )}
          {downloaded > 0 && (
            <p className="text-[11.5px] text-primary mt-2 tabular-nums">
              本地已存 {downloaded} 章{missingCount > 0 ? ` · 缺 ${missingCount} 章` : ' · 已齐'}
            </p>
          )}
        </div>
      </div>

      {incomplete && (
        <div className="mt-3 flex flex-wrap items-center justify-between gap-2 rounded-[10px] border border-p1/30 bg-p1/10 px-3 py-2 text-[11.5px] text-p1">
          <span className="min-w-0 flex-1 leading-relaxed">{book.catalogNote || `当前目录只加载了 ${book.chapters.length} / ${totalChapters} 章，暂不能作为整本下载。`}</span>
          {book.alternates?.length && onSwitchSource && <Button size="sm" variant="outline" disabled={resumeDisabled} onClick={onSwitchSource}>尝试备用来源</Button>}
        </div>
      )}

      {book.fontChanged && (
        <div className="mt-3 rounded-[10px] border border-p1/30 bg-p1/10 px-3 py-2 flex items-start gap-2 text-[11.5px] text-p1 leading-relaxed">
          <AlertTriangle size={14} className="shrink-0 mt-0.5" />
          <span>书源的字体映射已更新，下载的正文可能有未识别字符。</span>
        </div>
      )}

      {lastError && (
        <div className="mt-3 rounded-[10px] border border-danger/25 bg-danger/5 px-3 py-2 flex flex-wrap items-center justify-between gap-2 text-[11.5px]">
          <span className="text-danger leading-relaxed min-w-0 flex-1">上次下载错误：{lastError}</span>
          {missingCount > 0 && onResumeMissing && (
            <Button size="sm" variant="outline" disabled={resumeDisabled} onClick={onResumeMissing} className="shrink-0">
              <RotateCcw size={13} /> 续传缺失章节（{missingCount}）
            </Button>
          )}
        </div>
      )}

      {book.abstract && (
        <div className="mt-3">
          <p className={cn('text-[12px] text-on-surface-2 leading-relaxed whitespace-pre-line', !expanded && 'line-clamp-3')}>
            {book.abstract}
          </p>
          {book.abstract.length > 110 && (
            <button
              type="button"
              onClick={() => setExpanded((v) => !v)}
              className="text-[11.5px] text-primary mt-1 hover:underline cursor-pointer"
            >
              {expanded ? '收起' : '展开简介'}
            </button>
          )}
        </div>
      )}

      <p className="mt-3 pt-3 border-t border-outline text-[11.5px] text-on-surface-2 leading-relaxed">
        {book.readingSource ? `来源：${readingSourceLabel(book.readingSource.source.name)} · ` : ''}
        已加载 {book.chapters.length} 章{incomplete ? `，站点声明共 ${totalChapters} 章` : ''}。正文只用于个人离线阅读。
      </p>
    </section>
  )
}

function downloadSuccessRate(succeeded: number, failed: number): number | undefined {
  const total = succeeded + failed
  if (!total) return undefined
  return failed ? Math.min(99.9, Math.round(succeeded / total * 1000) / 10) : 100
}

export function ProgressCard({
  job,
  processed,
  onPause,
  onResume,
  resumeDisabled,
  onClose,
}: {
  job: FanqieJob
  processed: number
  onPause: () => void
  onResume: () => void
  resumeDisabled?: boolean
  onClose: () => void
}) {
  const running = job.phase === 'running'
  const progress = job.total ? Math.min(1, (job.phase === 'error' ? job.done : processed) / job.total) : job.phase === 'done' ? 1 : 0
  const pct = Math.round(progress * 100)
  const successRate = downloadSuccessRate(job.succeeded ?? 0, job.failed + job.skipped)
  const lineRatio = job.savingFile ? null : progress
  const lineTone = job.phase === 'error' ? 'danger' : job.phase === 'done' ? 'ok' : 'primary'
  const hasMissing = job.failed + job.skipped > 0 && processed >= job.total
  const status = job.savingFile ? '正在保存整本 ' + job.wholeBookFormat?.toUpperCase() + ' · '
    : running ? (job.wholeBookFormat ? '正在下载整本' : '正在下载')
      : job.phase === 'paused' ? '已暂停' : job.phase === 'done' ? '下载完成' : hasMissing ? '下载结束，仍有缺章' : '下载中断'
  return (
    <section className="card relative overflow-hidden p-4">
      <TopProgressLine
        active
        progress={lineRatio}
        tone={lineTone}
        label={`《${job.title}》下载进度`}
      />
      <div className="flex items-center gap-2 flex-wrap">
        <RefreshCw size={15} className={cn('text-primary shrink-0', running && 'animate-spin')} />
        <p className="text-[13px] font-medium min-w-0 flex-1 truncate">
          {status}
          《{job.title}》
        </p>
        <span className="text-[11.5px] text-on-surface-2 tabular-nums">{pct}%</span>
      </div>
      <div className="flex items-center gap-3 mt-2 text-[11.5px] text-on-surface-2 flex-wrap">
        <span className="tabular-nums">完成 {job.done}</span>
        {job.chaptersPerSec !== undefined && job.chaptersPerSec > 0 && (
          <span className="text-primary tabular-nums">{job.chaptersPerSec} 章/秒</span>
        )}
        {(job.activeSources ?? 1) > 1 && (
          <span className="text-ok tabular-nums">{job.activeSources} 源并行</span>
        )}
        {job.failed > 0 && <span className="text-danger tabular-nums">失败 {job.failed}</span>}
        {job.skipped > 0 && <span className="text-p1 tabular-nums">跳过 {job.skipped}</span>}
        {successRate !== undefined && <span className="tabular-nums">成功率 {successRate}%</span>}
        {(job.retried ?? 0) > 0 && <span className="tabular-nums">重试 {job.retried}</span>}
        {(job.fallbacks ?? 0) > 0 && <span className="text-ok tabular-nums">备用源成功 {job.fallbacks}</span>}
        {job.unknownGlyphs > 0 && (
          <span className="text-p1 tabular-nums">含 {job.unknownGlyphs} 章未识别字形</span>
        )}
        <span className="tabular-nums">共 {job.total}</span>
        {job.current && <span className="truncate max-w-[220px]">{job.current}</span>}
        <span className="flex-1" />
        {running && !job.savingFile && (
          <Button size="sm" variant="outline" onClick={onPause}>
            <Pause size={13} /> 暂停
          </Button>
        )}
        {(job.phase === 'paused' || job.phase === 'error') && (
          <Button size="sm" variant="outline" disabled={resumeDisabled} onClick={onResume}>
            <Play size={13} /> {job.wholeBookFormat ? '继续整本下载' : job.phase === 'error' ? '续传缺失章节' : '继续'}
          </Button>
        )}
        {!running && (
          <Button size="sm" variant="ghost" onClick={onClose}>
            关闭
          </Button>
        )}
      </div>
      {job.unknownGlyphs > 0 && job.phase === 'done' && (
        <p className="text-[11.5px] text-p1 mt-1.5 leading-relaxed">
          有 {job.unknownGlyphs} 章正文含少量未映射字形（可能来自字体更新或生僻字），阅读或导出前可留意核对。
        </p>
      )}
      {job.error && <p className="text-[11.5px] text-danger mt-1.5 leading-relaxed">
        {job.failureKind && <span className="mr-1 font-medium">{readingSourceFailureLabel(job.failureKind)}：</span>}{job.error}
      </p>}
      {job.suggestion && <p className="text-[11.5px] text-on-surface-2 mt-1 leading-relaxed">建议：{job.suggestion}</p>}
    </section>
  )
}

export function LibraryRow({
  book,
  busyAction,
  onOpen,
  onRead,
  onExport,
  onResume,
  onDelete,
}: {
  book: FanqieBook
  busyAction: string
  onOpen: () => void
  onRead: () => void
  onExport: (format: 'txt' | 'epub') => void
  onResume?: () => void
  onDelete: () => void
}) {
  const pct = book.chapterCount ? Math.min(100, Math.round((book.downloadedCount / book.chapterCount) * 100)) : 0
  const readBusy = busyAction === `read:${book.id}`
  const txtBusy = busyAction === `txt:${book.id}`
  const epubBusy = busyAction === `epub:${book.id}`
  const delBusy = busyAction === `del:${book.id}`
  const hasMissing = book.chapters.length > 0 && book.downloadedCount < book.chapterCount
  const successRate = downloadSuccessRate(book.downloadStats?.succeeded ?? 0, book.downloadStats?.failed ?? 0)

  return (
    <div className="flex gap-3 py-3">
      <button type="button" onClick={onOpen} className="shrink-0 cursor-pointer" aria-label={`查看《${book.title}》`}>
        <Cover src={book.cover} title={book.title} className="w-12 h-16 rounded-[8px]" />
      </button>
      <div className="min-w-0 flex-1">
        <button type="button" onClick={onOpen} className="text-left max-w-full cursor-pointer">
          <div className="flex items-center gap-1.5 flex-wrap">
            <p className="text-[13px] font-medium truncate hover:text-primary transition-colors">{book.title}</p>
            {book.lastError && (
              <span className="px-1.5 py-0.5 rounded-[5px] bg-danger/10 text-danger text-[10px] leading-none shrink-0">
                中断
              </span>
            )}
          </div>
          <p className="text-[11px] text-on-surface-2 mt-0.5 truncate">
            {book.author} · {book.downloadedCount} / {book.chapterCount} 章
            {successRate !== undefined && ` · 累计成功率 ${successRate}%`}
            {(book.downloadStats?.fallbacks ?? 0) > 0 && ` · 备用源 ${book.downloadStats?.fallbacks} 章`}
          </p>
        </button>
        <div className="h-1 rounded-full bg-surface-3 mt-1.5 overflow-hidden max-w-[180px]">
          <div className="h-full rounded-full bg-primary/70" style={{ width: `${pct}%` }} />
        </div>
        <div className="flex items-center gap-1 mt-2 flex-wrap">
          <Button size="sm" variant="outline" state={readBusy ? 'loading' : 'idle'} disabled={!book.downloadedCount || Boolean(busyAction)} onClick={onRead}>
            阅读
          </Button>
          {hasMissing && onResume && (
            <Button size="sm" variant="outline" disabled={Boolean(busyAction)} onClick={onResume}>
              <RotateCcw size={12} /> 续传
            </Button>
          )}
          <Button size="sm" variant="ghost" state={txtBusy ? 'loading' : 'idle'} disabled={!book.downloadedCount || Boolean(busyAction)} onClick={() => onExport('txt')}>
            TXT
          </Button>
          <Button size="sm" variant="ghost" state={epubBusy ? 'loading' : 'idle'} disabled={!book.downloadedCount || Boolean(busyAction)} onClick={() => onExport('epub')}>
            EPUB
          </Button>
          <button
            type="button"
            aria-label={`删除《${book.title}》的本地正文`}
            title="删除本地正文"
            disabled={Boolean(busyAction)}
            onClick={onDelete}
            className="ml-auto grid place-items-center w-8 h-8 rounded-[8px] text-on-surface-2 hover:bg-danger/10 hover:text-danger transition-colors disabled:opacity-40 cursor-pointer"
          >
            <Trash2 size={15} className={cn(delBusy && 'animate-pulse')} />
          </button>
        </div>
      </div>
    </div>
  )
}
