import { useEffect, useRef, useState } from 'react'
import { useLiveQuery } from 'dexie-react-hooks'
import { db } from '@/db/db'
import {
  currentReadingCheck, isReadingSourceEnabled, latestReadingCheck, loadReadingSourceLibrary,
  type ReadingSourceCheck,
} from '@/db/readingSources'
import { openExternal } from '@/lib/links'
import {
  checkReadingSources, importReadingDirectory, importReadingFile, READING_DIRECTORY_URL,
  type ReadingCheckSummary,
} from '@/lib/readingSourceLibrary'
import { cachedReadingRuleCount, READING_SOURCE_PACKS } from '@/lib/readingSources'
import {
  formatReadingLatency, readingSourceFailureLabel, readingSourceQuality, type ReadingSourceFailureKind,
} from '@/lib/readingSourceQuality'
import { Button } from '@/shared/ui/Button'
import { cn } from '@/lib/cn'

const batchSize = 12
const checkLabels = { available: '可用', inconclusive: '待确认', failed: '检测失败', stale: '待复检', unchecked: '待检测', disabled: '已停用' }
const checkStages = { search: '搜索', toc: '目录', chapter: '正文' }
type StatusFilter = 'all' | 'available' | 'issues' | 'unchecked' | 'disabled'
type SortKey = 'quality' | 'latency' | 'name' | 'updated'

export function ReadingSourcesPanel() {
  const library = useLiveQuery(loadReadingSourceLibrary)
  const directory = useLiveQuery(() => db.readingDirectory.get('yckceo'))
  const input = useRef<HTMLInputElement>(null)
  const task = useRef<AbortController | null>(null)
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState('')
  const [importSummary, setImportSummary] = useState('')
  const [checkSummary, setCheckSummary] = useState<ReadingCheckSummary | null>(null)
  const [error, setError] = useState('')
  const [filter, setFilter] = useState('')
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('all')
  const [sort, setSort] = useState<SortKey>('quality')
  const [limit, setLimit] = useState(batchSize)
  useEffect(() => () => task.current?.abort(), [])

  const run = async (initial: string, action: (signal: AbortSignal) => Promise<unknown>) => {
    if (task.current) return
    const controller = new AbortController()
    task.current = controller
    setBusy(true)
    setMessage(initial)
    setImportSummary('')
    setError('')
    try { await action(controller.signal) }
    catch (cause) {
      if (controller.signal.aborted) setMessage('已暂停，已完成的进度已保存。')
      else setError(cause instanceof Error ? cause.message : String(cause))
    } finally {
      task.current = null
      setBusy(false)
    }
  }

  const check = (signal: AbortSignal, includePresets: boolean, pageLabel = '') => checkReadingSources(signal, includePresets,
    (done, total, failedPacks) => {
      setMessage(`${pageLabel}${done === total ? '检测完成' : '正在检测'} ${done}/${total} 个书源${failedPacks ? ` · ${failedPacks} 个预设包加载失败` : ''}`)
    }, { force: !pageLabel }).then(summary => {
      setCheckSummary(summary)
      if (summary.autoDisabled) setMessage(`检测完成，${summary.autoDisabled} 个连续失败的书源已自动停用；复检成功后会自动恢复。`)
    })
  const importDirectory = () => run('正在读取源仓库目录…', async signal => {
    const result = await importReadingDirectory(signal, progress => {
      setMessage(`导入第 ${progress.page - 1}/${progress.lastPage} 页 · 已处理 ${progress.reviewed} 条 · 待处理 ${progress.pending.length} 条 · 已保存 ${progress.saved} 条 · 失败 ${progress.failed ?? 0} 条`)
    }, progress => check(signal, false, progress.page <= progress.lastPage ? `已导入第 ${progress.page - 1} 页 · ` : ''))
    setImportSummary(`源仓库导入完成 · 保存 ${result.saved} 条 · 重复 ${result.duplicates} 条 · 跳过 ${result.skipped} 条 · 失败 ${result.failed ?? 0} 条`)
  })
  const importFiles = (files: File[]) => run('正在读取书源文件…', async signal => {
    let saved = 0
    let duplicates = 0
    let skipped = 0
    const errors: string[] = []
    for (const file of files) {
      signal.throwIfAborted()
      try {
        const result = await importReadingFile(file)
        saved += result.saved
        duplicates += result.duplicates
        skipped += result.skipped
      } catch (cause) {
        errors.push(`${file.name}（${cause instanceof Error ? cause.message : String(cause)}）`)
      }
    }
    if (errors.length) setError(`导入失败：${errors.join('、')}`)
    setImportSummary(`保存 ${saved} 条 · 重复 ${duplicates} 条 · 跳过 ${skipped} 条`)
    setMessage(saved ? '正在准备检测新导入的书源…' : '')
    if (saved) await check(signal, false)
  })

  const resume = directory && (directory.pending.length > 0 || directory.page <= directory.lastPage)
  const key = filter.trim().toLowerCase()
  const rows = library?.rows ?? []
  const available = rows.filter(row => isReadingSourceEnabled(row) && library &&
    currentReadingCheck(row.source, library.checks)?.state === 'available').length
  const autoDisabled = rows.filter(row => row.autoDisabled).length
  const annotated = rows.map(row => {
    const check: ReadingSourceCheck | undefined = library && latestReadingCheck(row.source, library.checks)
    const current = library && currentReadingCheck(row.source, library.checks)
    const enabled = isReadingSourceEnabled(row)
    const status: keyof typeof checkLabels = !enabled ? 'disabled' : current?.state ?? (check ? 'stale' : 'unchecked')
    return { row, check, current, enabled, status, quality: readingSourceQuality(check, row.source.curated) }
  }).filter(({ row, check, status }) => {
    if (statusFilter === 'available' && status !== 'available') return false
    if (statusFilter === 'issues' && !(check && check.state !== 'available')) return false
    if (statusFilter === 'unchecked' && check) return false
    if (statusFilter === 'disabled' && isReadingSourceEnabled(row)) return false
    const { source } = row
    return `${source.name} ${source.group ?? ''} ${source.base} ${check && 'reason' in check ? check.reason : ''}`.toLowerCase().includes(key)
  })
  const matches = annotated.sort((a, b) => {
    if (sort === 'name') return a.row.source.name.localeCompare(b.row.source.name, 'zh-CN')
    if (sort === 'updated') return (b.row.source.updatedAt ?? 0) - (a.row.source.updatedAt ?? 0)
    if (sort === 'latency') return (a.quality.latencyMs ?? Infinity) - (b.quality.latencyMs ?? Infinity)
    return b.quality.score - a.quality.score
  })

  return (
    <section className="card flex flex-col gap-3 p-4" aria-labelledby="reading-sources-heading">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <h2 id="reading-sources-heading" className="text-sm font-semibold">书源</h2>
          <p className="mt-0.5 text-[11.5px] text-on-surface-2">可用性、响应速度、目录完整度共同决定搜索优先级。</p>
        </div>
        {checkSummary && <p className="text-[11px] text-on-surface-2 tabular-nums">
          最近检测 {checkSummary.done}/{checkSummary.total} · 可用 {checkSummary.available} · 失败 {checkSummary.failed}
        </p>}
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <Button size="sm" variant="primary" onClick={importDirectory} disabled={busy}>{resume ? '继续导入源仓库' : directory ? '更新源仓库' : '导入源仓库'}</Button>
        <Button size="sm" variant="outline" onClick={() => input.current?.click()} disabled={busy}>导入 JSON</Button>
        <Button size="sm" variant="outline" disabled={busy} onClick={() => void run('正在全量复检书源…', signal => check(signal, true))}>重新检测</Button>
        {busy && <Button size="sm" variant="outline" onClick={() => task.current?.abort()}>暂停</Button>}
        <input type="file" accept=".json,.txt,application/json" multiple hidden ref={input} onChange={event => {
          const files = Array.from(event.currentTarget.files ?? [])
          event.currentTarget.value = ''
          if (files.length) void importFiles(files)
        }} />
      </div>
      <p className="text-xs leading-relaxed text-on-surface-2">
        桌面版和安卓版可直接导入目录。网页版可先下载 JSON 再导入。
        <a className="ml-1 text-primary underline underline-offset-2" href={READING_DIRECTORY_URL} target="_blank" rel="noreferrer"
          onClick={event => { event.preventDefault(); openExternal(READING_DIRECTORY_URL) }}>打开源仓库</a>
      </p>
      {importSummary && <p className="text-xs text-on-surface-2">{importSummary}</p>}
      {message && <p role="status" className="text-xs text-on-surface-2">{message}</p>}
      {error && <p role="alert" className="text-xs text-danger">{error}</p>}
      {directory?.failureSamples?.length ? <details className="text-xs text-on-surface-2">
        <summary className="cursor-pointer py-1">查看最近 {directory.failureSamples.length} 条导入失败原因</summary>
        <ul className="mt-1 flex flex-col gap-1">{directory.failureSamples.map((failure, index) => (
          <li key={`${failure.id}-${index}`} className="break-words">ID {failure.id} · {readingSourceFailureLabel(failure.kind as ReadingSourceFailureKind)} · {failure.message}</li>
        ))}</ul>
      </details> : null}
      {rows.length > 0 && (
        <div className="flex flex-col gap-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="text-xs font-medium">已导入 {rows.length} 条 · {available} 条可用{autoDisabled ? ` · ${autoDisabled} 条自动停用` : ''}</p>
            <div className="flex flex-wrap items-center gap-2">
              <input type="search" aria-label="筛选已导入书源" placeholder="书源、分组或网址" value={filter}
                onChange={event => { setFilter(event.target.value); setLimit(batchSize) }}
                className="h-8 w-40 rounded border border-outline bg-transparent px-2 py-1.5 text-xs" />
              <select aria-label="书源状态筛选" value={statusFilter} onChange={event => { setStatusFilter(event.target.value as StatusFilter); setLimit(batchSize) }}
                className="h-8 rounded border border-outline bg-transparent px-2 text-xs text-on-surface-2">
                <option value="all">全部状态</option><option value="available">仅可用</option><option value="issues">异常或待确认</option>
                <option value="unchecked">尚未检测</option><option value="disabled">已停用</option>
              </select>
              <select aria-label="书源排序" value={sort} onChange={event => { setSort(event.target.value as SortKey); setLimit(batchSize) }}
                className="h-8 rounded border border-outline bg-transparent px-2 text-xs text-on-surface-2">
                <option value="quality">质量优先</option><option value="latency">速度优先</option><option value="updated">最近更新</option><option value="name">名称排序</option>
              </select>
            </div>
          </div>
          {matches.length ? <ul className="divide-y divide-outline">
            {matches.slice(0, limit).map(({ row, check, status, quality }) => {
              const { source } = row
              const enabled = isReadingSourceEnabled(row)
              const reason = check && 'reason' in check
                ? `${checkStages[check.stage]} · ${readingSourceFailureLabel(check.kind)} · ${check.reason}` : ''
              const incomplete = check?.state === 'available' && (check.loadedChapterCount ?? 0) < (check.chapterCount ?? 0)
              return (
                <li key={row.id} className="flex flex-col gap-1.5 py-2.5 text-xs sm:flex-row sm:items-center sm:gap-3">
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                      <p className="break-words font-medium">{source.name}</p>
                      {source.curated && <span className="rounded bg-primary-soft px-1.5 py-0.5 text-[10px] text-primary">实测精选</span>}
                      {incomplete && <span className="text-p1">目录不完整</span>}
                    </div>
                    <p className="mt-0.5 break-words text-on-surface-2">{[source.group, new URL(source.base).hostname].filter(Boolean).join(' · ')}</p>
                    <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-on-surface-2 tabular-nums">
                      <span className={cn('font-medium', quality.score >= 75 ? 'text-ok' : quality.score < 35 ? 'text-danger' : 'text-on-surface')}>质量 {quality.score}</span>
                      {quality.latencyMs !== undefined && <span>耗时 {formatReadingLatency(quality.latencyMs)}</span>}
                      {check?.state === 'available' && <span>目录 {check.loadedChapterCount ?? '—'} / {check.chapterCount ?? '—'} 章</span>}
                      {check?.contentLength !== undefined && <span>样本正文 {check.contentLength} 字</span>}
                    </div>
                    <div className="mt-1.5 h-1 max-w-[360px] overflow-hidden rounded-full bg-surface-3" aria-hidden>
                      <div className={cn('h-full rounded-full', quality.score >= 75 ? 'bg-ok' : quality.score < 35 ? 'bg-danger' : 'bg-primary')} style={{ width: `${quality.score}%` }} />
                    </div>
                    {enabled && reason && <p className="mt-1 break-words text-on-surface-2">{reason}</p>}
                    {enabled && check && 'suggestion' in check && <p className="mt-0.5 break-words text-on-surface-2">{check.suggestion}</p>}
                    {row.autoDisabled && <p className="mt-1 break-words text-p1">自动停用：{row.disabledReason}。重新检测成功后会恢复。</p>}
                  </div>
                  <div className="flex shrink-0 items-center gap-2 sm:flex-col sm:items-stretch">
                    <span className="text-on-surface-2">{checkLabels[status]}</span>
                    <Button size="sm" variant="outline" aria-label={`${enabled ? '停用' : '启用'} ${source.name}`}
                      onClick={() => void db.readingSources.update(row.id, enabled
                        ? { enabled: false, autoDisabled: false, disabledReason: undefined }
                        : { enabled: true, autoDisabled: false, disabledReason: undefined }).catch(cause => setError(String(cause)))}>
                      {enabled ? '停用' : '启用'}
                    </Button>
                  </div>
                </li>
              )
            })}
          </ul> : <p className="text-xs text-on-surface-2">没有匹配的书源</p>}
          {limit < matches.length && <Button className="self-start" variant="outline" size="sm" onClick={() => setLimit(count => count + batchSize)}>显示更多</Button>}
        </div>
      )}
      <details className="text-xs text-on-surface-2">
        <summary className="cursor-pointer py-1">预设书源包</summary>
        <ul className="grid gap-x-5 divide-y divide-outline sm:grid-cols-2 sm:divide-y-0">
          {READING_SOURCE_PACKS.filter(pack => pack.kind === '小说').map(pack => {
            const count = cachedReadingRuleCount(pack)
            const compatible = 'compatibleCount' in pack ? pack.compatibleCount : undefined
            return (
              <li key={pack.id} className="flex items-center gap-1 py-1 text-[12.5px] text-on-surface-2">
                <span>{pack.title}</span>
                <span>· {pack.id === 'b778fe6b'
                  ? `${pack.count} 条原始记录，${count ?? compatible ?? 0} 条兼容规则`
                  : count !== undefined ? (count === 0 ? '无兼容规则' : `${count} 条兼容规则`) : `${pack.count} 条`}</span>
                {pack.id !== 'b778fe6b' && <a href={pack.url} target="_blank" rel="noreferrer" aria-label={`打开原始地址：${pack.title}`}
                  onClick={event => { event.preventDefault(); openExternal(pack.url) }}
                  className="inline-flex size-8 shrink-0 items-center justify-center rounded hover:text-primary">↗</a>}
              </li>
            )
          })}
        </ul>
        <p className="mt-1 leading-relaxed">阅读精选已随应用提供；需要登录、脚本执行或不兼容的条目不会进入兼容规则。</p>
      </details>
    </section>
  )
}
