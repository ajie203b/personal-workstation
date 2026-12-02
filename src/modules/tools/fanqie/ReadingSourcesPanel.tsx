import { useEffect, useRef, useState } from 'react'
import { useLiveQuery } from 'dexie-react-hooks'
import { db } from '@/db/db'
import {
  currentReadingCheck, isReadingSourceEnabled, latestReadingCheck, loadReadingSourceLibrary,
  type ReadingSourceCheck,
} from '@/db/readingSources'
import { CURATED_READING_SOURCES } from '@/lib/curatedReadingSources'
import { checkFqwebHealth, getCustomFqwebBase, setCustomFqwebBase } from '@/lib/fanqieFqweb'
import { openExternal } from '@/lib/links'
import {
  checkReadingSources, importReadingDirectory, importReadingFile, importReadingJsonText, importReadingPackPreset,
  importReadingSubscriptionUrl, loadReadingSubscriptions, READING_DIRECTORY_URL, removeReadingSubscription,
  type ReadingCheckSummary, type ReadingSourceSubscription,
} from '@/lib/readingSourceLibrary'
import { cachedReadingRuleCount, READING_SOURCE_PACKS, type ReadingSourcePack } from '@/lib/readingSources'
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
  const subscriptions = useLiveQuery(loadReadingSubscriptions) ?? []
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

  const [subUrl, setSubUrl] = useState('')
  const [subName, setSubName] = useState('')
  const [pasteJson, setPasteJson] = useState('')
  const [fqwebInput, setFqwebInput] = useState(() => getCustomFqwebBase())
  const [fqwebStatus, setFqwebStatus] = useState('')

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

  const check = (signal: AbortSignal, includeCurated: boolean, pageLabel = '') => checkReadingSources(signal, includeCurated,
    (done, total) => {
      setMessage(`${pageLabel}${done === total ? '三点免费验真完成' : '正在三点验真（首/中/尾章）'} ${done}/${total} 个书源`)
    }, { force: !pageLabel }).then(summary => {
      setCheckSummary(summary)
      if (summary.autoDisabled) setMessage(`检测完成，${summary.autoDisabled} 个付费/失效书源已自动停用；复检通过后会自动恢复。`)
    })

  const importSubscription = (url: string, name?: string) => run('正在拉取订阅书源并过滤付费站…', async signal => {
    const res = await importReadingSubscriptionUrl(url, signal, name)
    setSubUrl('')
    setSubName('')
    setImportSummary(
      `已同步「${res.subscription.name}」：新增/更新 ${res.saved} 条 · 重复 ${res.duplicates} 条 · 自动拦截付费/不兼容 ${res.blockedPaid + res.skipped} 条`,
    )
    if (res.saved) {
      setMessage('正在对新导入的书源执行首/中/尾三点免费验真…')
      await check(signal, false)
    } else {
      setMessage('')
    }
  })

  const importPreset = (pack: ReadingSourcePack) => run(`正在同步「${pack.title}」…`, async signal => {
    const res = await importReadingPackPreset(pack, signal)
    setImportSummary(
      `已同步「${pack.title}」：新增/更新 ${res.saved} 条 · 重复 ${res.duplicates} 条 · 自动拦截付费/不兼容 ${res.blockedPaid + res.skipped} 条`,
    )
    if (res.saved) {
      setMessage('正在对新导入的书源执行首/中/尾三点免费验真…')
      await check(signal, false)
    } else {
      setMessage('')
    }
  })

  const importDirectory = () => run('正在读取源仓库目录…', async signal => {
    const result = await importReadingDirectory(signal, progress => {
      setMessage(`导入第 ${progress.page - 1}/${progress.lastPage} 页 · 已处理 ${progress.reviewed} 条 · 待处理 ${progress.pending.length} 条 · 已保存 ${progress.saved} 条 · 失败 ${progress.failed ?? 0} 条`)
    }, progress => check(signal, false, progress.page <= progress.lastPage ? `已导入第 ${progress.page - 1} 页 · ` : ''))
    setImportSummary(`源仓库导入完成 · 保存 ${result.saved} 条 · 重复 ${result.duplicates} 条 · 跳过 ${result.skipped} 条 · 失败 ${result.failed ?? 0} 条`)
  })

  const importPastedJson = () => run('正在解析粘贴的书源 JSON 代码…', async signal => {
    const result = await importReadingJsonText(pasteJson)
    setPasteJson('')
    setImportSummary(`粘贴导入：保存 ${result.saved} 条 · 重复 ${result.duplicates} 条 · 拦截付费 ${result.blockedPaid} 条 · 跳过不兼容 ${result.skipped} 条`)
    setMessage(result.saved ? '正在对新导入的书源执行首/中/尾三点免费验真…' : '')
    if (result.saved) await check(signal, false)
  })

  const importFiles = (files: File[]) => run('正在读取书源文件…', async signal => {
    let saved = 0
    let duplicates = 0
    let skipped = 0
    let blockedPaid = 0
    const errors: string[] = []
    for (const file of files) {
      signal.throwIfAborted()
      try {
        const result = await importReadingFile(file)
        saved += result.saved
        duplicates += result.duplicates
        skipped += result.skipped
        blockedPaid += result.blockedPaid
      } catch (cause) {
        errors.push(`${file.name}（${cause instanceof Error ? cause.message : String(cause)}）`)
      }
    }
    if (errors.length) setError(`导入失败：${errors.join('、')}`)
    setImportSummary(`保存 ${saved} 条 · 重复 ${duplicates} 条 · 拦截付费 ${blockedPaid} 条 · 跳过不兼容 ${skipped} 条`)
    setMessage(saved ? '正在准备对新导入书源执行三点免费验真…' : '')
    if (saved) await check(signal, false)
  })

  const saveAndCheckFqweb = async (nextUrl: string) => {
    setError('')
    setFqwebStatus('正在检测番茄完整正文节点…')
    try {
      const normalized = setCustomFqwebBase(nextUrl)
      setFqwebInput(normalized)
      const ok = await checkFqwebHealth(undefined, true)
      setFqwebStatus(ok
        ? '节点健康：番茄通道已启用（支持全本正文）'
        : '节点暂不可用：已自动隐藏番茄通道，绝不回退官网试读锁章')
    } catch (cause) {
      setFqwebStatus('')
      setError(cause instanceof Error ? cause.message : String(cause))
    }
  }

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
          <h2 id="reading-sources-heading" className="text-sm font-semibold">免费书源管理</h2>
          <p className="mt-0.5 text-[11.5px] text-on-surface-2">
            内置 {CURATED_READING_SOURCES.length} 条黄金实测免费源。所有导入源均自动拦截商业付费站并执行首/中/尾三点全分页验真。
          </p>
        </div>
        {checkSummary && <p className="text-[11px] text-on-surface-2 tabular-nums">
          最近检测 {checkSummary.done}/{checkSummary.total} · 可用 {checkSummary.available} · 淘汰 {checkSummary.failed}
        </p>}
      </div>

      {/* 网络订阅链接一键导入 */}
      <form
        className="flex flex-col gap-2 rounded-[10px] border border-outline bg-surface-2/40 p-3"
        onSubmit={event => {
          event.preventDefault()
          if (subUrl.trim() && !busy) void importSubscription(subUrl, subName)
        }}
      >
        <p className="text-xs font-medium">网络订阅链接（GitHub / Bitbucket / jsDelivr / 社区分享直链）</p>
        <div className="flex flex-wrap items-center gap-2">
          <input
            type="url"
            value={subUrl}
            onChange={event => setSubUrl(event.target.value)}
            placeholder="粘贴 Legado 书源 JSON 直链，例如 https://yuedu.xiu2.xyz/shuyuan"
            aria-label="书源订阅地址"
            className="h-8 min-w-[200px] flex-1 rounded-[8px] border border-outline bg-surface px-2.5 text-xs outline-none focus:border-primary/60"
          />
          <input
            type="text"
            value={subName}
            onChange={event => setSubName(event.target.value)}
            placeholder="备注名称（可选）"
            aria-label="订阅备注名称"
            className="h-8 w-32 rounded-[8px] border border-outline bg-surface px-2.5 text-xs outline-none focus:border-primary/60"
          />
          <Button type="submit" size="sm" variant="primary" disabled={busy || !subUrl.trim()}>
            订阅并验活
          </Button>
        </div>
        {subscriptions.length > 0 && (
          <ul className="mt-1 divide-y divide-outline/70">
            {subscriptions.map((sub: ReadingSourceSubscription) => (
              <li key={sub.id} className="flex flex-wrap items-center justify-between gap-2 py-1.5 text-[11.5px]">
                <div className="min-w-0 flex-1">
                  <span className="font-medium text-on-surface">{sub.name}</span>
                  {sub.lastCount !== undefined && (
                    <span className="ml-2 text-on-surface-2 tabular-nums">
                      兼容免费 {sub.lastCount} 条{sub.lastBlockedPaid ? ` · 拦截付费 ${sub.lastBlockedPaid} 条` : ''}
                    </span>
                  )}
                  <p className="truncate text-[11px] text-on-surface-2">{sub.url}</p>
                </div>
                <div className="flex items-center gap-1.5 shrink-0">
                  <Button size="sm" variant="outline" disabled={busy} onClick={() => void importSubscription(sub.url, sub.name)}>
                    更新
                  </Button>
                  <Button size="sm" variant="ghost" disabled={busy} onClick={() => void removeReadingSubscription(sub.id)}>
                    移除
                  </Button>
                </div>
              </li>
            ))}
          </ul>
        )}
      </form>

      <div className="flex flex-wrap items-center gap-2">
        <Button size="sm" variant="outline" onClick={() => input.current?.click()} disabled={busy}>导入本地 JSON</Button>
        <Button size="sm" variant="outline" disabled={busy} onClick={() => void run('正在对书源执行三点免费全本复检…', signal => check(signal, true))}>三点全量复检</Button>
        <Button size="sm" variant="ghost" onClick={importDirectory} disabled={busy}>{resume ? '继续导入源仓库' : directory ? '更新源仓库' : '导入源仓库目录'}</Button>
        {busy && <Button size="sm" variant="outline" onClick={() => task.current?.abort()}>暂停</Button>}
        <input type="file" accept=".json,.txt,application/json" multiple hidden ref={input} onChange={event => {
          const files = Array.from(event.currentTarget.files ?? [])
          event.currentTarget.value = ''
          if (files.length) void importFiles(files)
        }} />
      </div>

      {/* 粘贴 JSON 代码导入（对应源仓库「复制代码」按钮） */}
      <details className="text-xs text-on-surface-2">
        <summary className="cursor-pointer py-1 font-medium text-on-surface">粘贴 JSON 代码导入（对应源仓库「复制代码」）</summary>
        <div className="mt-1.5 flex flex-col gap-2 rounded-[8px] border border-outline bg-surface-2/30 p-2.5">
          <textarea
            rows={4}
            value={pasteJson}
            onChange={event => setPasteJson(event.target.value)}
            placeholder="在源仓库详情页点击「复制代码」后，直接粘贴单条或数组书源 JSON 到这里…"
            aria-label="粘贴书源 JSON 代码"
            className="w-full rounded-[8px] border border-outline bg-surface p-2 font-mono text-[11px] outline-none focus:border-primary/60"
          />
          <div className="flex items-center gap-2">
            <Button size="sm" variant="primary" disabled={busy || !pasteJson.trim()} onClick={() => void importPastedJson()}>
              导入并三点验活
            </Button>
            {pasteJson && <Button size="sm" variant="ghost" onClick={() => setPasteJson('')}>清空</Button>}
          </div>
        </div>
      </details>

      {/* 社区持续维护精选订阅源 */}
      <details className="text-xs text-on-surface-2">
        <summary className="cursor-pointer py-1 font-medium text-on-surface">社区精选免费订阅源（一键同步）</summary>
        <ul className="mt-1.5 grid gap-2 sm:grid-cols-2">
          {READING_SOURCE_PACKS.map(pack => {
            const count = cachedReadingRuleCount(pack)
            return (
              <li key={pack.id} className="flex items-center justify-between gap-2 rounded-[8px] border border-outline bg-surface-2/30 px-2.5 py-2">
                <div className="min-w-0 flex-1">
                  <p className="font-medium text-on-surface truncate">{pack.title}</p>
                  <p className="text-[11px] text-on-surface-2 truncate">
                    {pack.description ?? ''}{count !== undefined ? ` · ${count} 条兼容免费` : ''}
                  </p>
                </div>
                <div className="flex items-center gap-1 shrink-0">
                  <Button size="sm" variant="outline" disabled={busy} onClick={() => void importPreset(pack)}>同步</Button>
                  <a href={pack.url} target="_blank" rel="noreferrer" aria-label={`打开原始地址：${pack.title}`}
                    onClick={event => { event.preventDefault(); openExternal(pack.url) }}
                    className="inline-flex size-7 shrink-0 items-center justify-center rounded hover:text-primary">↗</a>
                </div>
              </li>
            )
          })}
        </ul>
        <p className="mt-1.5 text-[11px] leading-relaxed">
          也可前往
          <a className="mx-1 text-primary underline underline-offset-2" href={READING_DIRECTORY_URL} target="_blank" rel="noreferrer"
            onClick={event => { event.preventDefault(); openExternal(READING_DIRECTORY_URL) }}>源仓库</a>
          挑选近期维护的免费源并粘贴链接到上方订阅。
        </p>
      </details>

      {/* 番茄 FQWeb 完整节点配置 */}
      <details className="text-xs text-on-surface-2">
        <summary className="cursor-pointer py-1 font-medium text-on-surface">番茄完整正文节点（FQWeb，可选）</summary>
        <div className="mt-1.5 flex flex-col gap-2 rounded-[8px] border border-outline bg-surface-2/30 p-2.5">
          <p className="text-[11px] leading-relaxed">
            仅当完整正文节点健康时才启用番茄通道；节点异常时会自动静默隐藏，绝不回退官网试读锁章。
          </p>
          <div className="flex flex-wrap items-center gap-2">
            <input
              type="url"
              value={fqwebInput}
              onChange={event => setFqwebInput(event.target.value)}
              placeholder="自定义 FQWeb 节点地址（留空使用内置默认节点）"
              aria-label="自定义 FQWeb 节点地址"
              className="h-8 min-w-[200px] flex-1 rounded-[8px] border border-outline bg-surface px-2.5 text-xs outline-none focus:border-primary/60"
            />
            <Button size="sm" variant="outline" onClick={() => void saveAndCheckFqweb(fqwebInput)}>保存并检测</Button>
            {fqwebInput && <Button size="sm" variant="ghost" onClick={() => void saveAndCheckFqweb('')}>恢复默认</Button>}
          </div>
          {fqwebStatus && <p className="text-[11px] text-primary">{fqwebStatus}</p>}
        </div>
      </details>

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
            <p className="text-xs font-medium">已保存 {rows.length} 条 · {available} 条通过三点验真{autoDisabled ? ` · ${autoDisabled} 条已自动停用` : ''}</p>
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
              return (
                <li key={row.id} className="flex flex-col gap-1.5 py-2.5 text-xs sm:flex-row sm:items-center sm:gap-3">
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                      <p className="break-words font-medium">{source.name}</p>
                      {source.curated && <span className="rounded bg-primary-soft px-1.5 py-0.5 text-[10px] text-primary">黄金免费精选</span>}
                      {check?.state === 'available' && check.tailVerified && (
                        <span className="rounded bg-ok/10 px-1.5 py-0.5 text-[10px] text-ok">三点免费验真</span>
                      )}
                    </div>
                    <p className="mt-0.5 break-words text-on-surface-2">{[source.group, new URL(source.base).hostname].filter(Boolean).join(' · ')}</p>
                    <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-on-surface-2 tabular-nums">
                      <span className={cn('font-medium', quality.score >= 75 ? 'text-ok' : quality.score < 35 ? 'text-danger' : 'text-on-surface')}>质量 {quality.score}</span>
                      {quality.latencyMs !== undefined && <span>耗时 {formatReadingLatency(quality.latencyMs)}</span>}
                      {check?.state === 'available' && <span>目录 {check.loadedChapterCount ?? '—'} 章</span>}
                      {check?.contentLength !== undefined && <span>均章 {check.contentLength} 字</span>}
                    </div>
                    <div className="mt-1.5 h-1 max-w-[360px] overflow-hidden rounded-full bg-surface-3" aria-hidden>
                      <div className={cn('h-full rounded-full', quality.score >= 75 ? 'bg-ok' : quality.score < 35 ? 'bg-danger' : 'bg-primary')} style={{ width: `${quality.score}%` }} />
                    </div>
                    {enabled && reason && <p className="mt-1 break-words text-on-surface-2">{reason}</p>}
                    {row.autoDisabled && <p className="mt-1 break-words text-p1">自动停用：{row.disabledReason}。复检通过后会自动恢复。</p>}
                    {source.comment && (
                      <details className="mt-1 text-[11px] text-on-surface-2">
                        <summary className="cursor-pointer hover:text-on-surface">作者说明 / 用法</summary>
                        <p className="mt-1 whitespace-pre-line break-words rounded bg-surface-2/60 p-2 leading-relaxed">{source.comment}</p>
                      </details>
                    )}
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
    </section>
  )
}
