import { useEffect, useRef, useState } from 'react'
import { useLiveQuery } from 'dexie-react-hooks'
import { ExternalLink } from 'lucide-react'
import { db } from '@/db/db'
import { currentReadingCheck, isReadingSourceEnabled, loadReadingSourceLibrary } from '@/db/readingSources'
import { openExternal } from '@/lib/links'
import { checkReadingSources, importReadingDirectory, importReadingFile, READING_DIRECTORY_URL } from '@/lib/readingSourceLibrary'
import { cachedReadingRuleCount, READING_SOURCE_PACKS } from '@/lib/readingSources'
import { Button } from '@/shared/ui/Button'

const batchSize = 12
const checkLabels = { available: '可用', inconclusive: '待确认', failed: '检测失败' }
const checkStages = { search: '搜索', toc: '目录', chapter: '正文' }

export function ReadingSourcesPanel() {
  const library = useLiveQuery(loadReadingSourceLibrary)
  const directory = useLiveQuery(() => db.readingDirectory.get('yckceo'))
  const input = useRef<HTMLInputElement>(null)
  const task = useRef<AbortController | null>(null)
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState('')
  const [importSummary, setImportSummary] = useState('')
  const [error, setError] = useState('')
  const [filter, setFilter] = useState('')
  const [limit, setLimit] = useState(batchSize)
  useEffect(() => () => task.current?.abort(), [])

  const run = async (initial: string, action: (signal: AbortSignal) => Promise<void>) => {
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

  const check = (signal: AbortSignal, includePresets: boolean, pageLabel = '') => checkReadingSources(signal, includePresets, (done, total, failedPacks) => {
    setMessage(`${pageLabel}${done === total ? '检测完成' : '正在检测'} ${done}/${total} 个启用的书源${failedPacks ? ` · ${failedPacks} 个预设包加载失败` : ''}`)
  })
  const importDirectory = () => run('正在读取源仓库目录…', async signal => {
    const result = await importReadingDirectory(signal, progress => {
      setMessage(`导入第 ${progress.page - 1}/${progress.lastPage} 页 · 已处理 ${progress.reviewed} 条 · 已保存 ${progress.saved} 条`)
    }, progress => check(signal, false, progress.page <= progress.lastPage ? `已导入第 ${progress.page - 1} 页 · ` : ''))
    setImportSummary(`源仓库导入完成 · 保存 ${result.saved} 条 · 重复 ${result.duplicates} 条 · 跳过 ${result.skipped} 条`)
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
  const matches = rows.filter(({ source }) => `${source.name} ${source.group ?? ''} ${source.base}`.toLowerCase().includes(key))

  return (
    <section className="card flex flex-col gap-3 p-4" aria-labelledby="reading-sources-heading">
      <h2 id="reading-sources-heading" className="text-sm font-semibold">书源</h2>
      <div className="flex flex-wrap items-center gap-2">
        <Button size="sm" variant="primary" onClick={importDirectory} disabled={busy}>{resume ? '继续导入源仓库' : directory ? '更新源仓库' : '导入源仓库'}</Button>
        <Button size="sm" variant="outline" onClick={() => input.current?.click()} disabled={busy}>导入 JSON</Button>
        <Button size="sm" variant="outline" disabled={busy} onClick={() => void run('正在加载预设书源…', signal => check(signal, true))}>检测书源</Button>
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
      {rows.length > 0 && (
        <div className="flex flex-col gap-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="text-xs font-medium">已导入 {rows.length} 条 · {available} 条可用</p>
            <input type="search" aria-label="筛选已导入书源" placeholder="书源名称、分组或网址" value={filter}
              onChange={event => { setFilter(event.target.value); setLimit(batchSize) }}
              className="rounded border border-outline bg-transparent px-2 py-1.5 text-xs" />
          </div>
          {matches.length ? <ul className="divide-y divide-outline">
            {matches.slice(0, limit).map(row => {
              const { source } = row
              const enabled = isReadingSourceEnabled(row)
              const status = library && currentReadingCheck(source, library.checks)
              const reason = status && 'reason' in status ? `${checkStages[status.stage]} · ${status.reason}` : ''
              return (
                <li key={row.id} className="flex items-center gap-3 py-2 text-xs">
                  <div className="min-w-0 flex-1">
                    <p className="break-words font-medium">{source.name}</p>
                    <p className="mt-0.5 break-words text-on-surface-2">{[source.group, new URL(source.base).hostname].filter(Boolean).join(' · ')}</p>
                    {enabled && reason && <p className="mt-0.5 break-words text-on-surface-2">{reason}</p>}
                  </div>
                  <span className="shrink-0 text-on-surface-2">{enabled ? status ? checkLabels[status.state] : '待检测' : '已停用'}</span>
                  <Button size="sm" variant="outline" aria-label={`${enabled ? '停用' : '启用'} ${source.name}`}
                    onClick={() => void db.readingSources.update(row.id, { enabled: !enabled }).then(() => {
                      if (!enabled && !status) return run('正在检测已启用的书源…', signal => check(signal, false))
                    }).catch(cause => setError(String(cause)))}>
                    {enabled ? '停用' : '启用'}
                  </Button>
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
            return (
              <li key={pack.id} className="flex items-center gap-1 py-1 text-[12.5px] text-on-surface-2">
                <span>{pack.title}</span>
                {count !== undefined && <span>· {count === 0 ? '无兼容规则' : count + ' 条兼容规则'}</span>}
                <a href={pack.url} target="_blank" rel="noreferrer" aria-label={`打开原始地址：${pack.title}`}
                  onClick={event => { event.preventDefault(); openExternal(pack.url) }}
                  className="inline-flex size-8 shrink-0 items-center justify-center rounded hover:text-primary">
                  <ExternalLink size={15} aria-hidden />
                </a>
              </li>
            )
          })}
        </ul>
      </details>
    </section>
  )
}
