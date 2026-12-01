import { useEffect, useRef, useState } from 'react'
import { Copy, ExternalLink } from 'lucide-react'
import { openExternal } from '@/lib/links'
import { loadReadingPack, readingSourceLabel, READING_SOURCE_PACKS, type ReadingPackSummary, type ReadingSource, type ReadingSourcePack } from '@/lib/readingSources'
import { Button } from '@/shared/ui/Button'

export function ReadingSourcesPanel({ selected, onChoose }: {
  selected: ReadingSource | null
  onChoose: (source: ReadingSource | null) => void
}) {
  const request = useRef<AbortController | null>(null)
  const [pack, setPack] = useState<ReadingSourcePack>()
  const [summary, setSummary] = useState<ReadingPackSummary>()
  const [filter, setFilter] = useState('')
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(false)
  const [copyStatus, setCopyStatus] = useState('')
  useEffect(() => () => request.current?.abort(), [])

  async function openPack(next: ReadingSourcePack) {
    request.current?.abort()
    const controller = new AbortController()
    request.current = controller
    setPack(next)
    setSummary(undefined)
    setFilter('')
    setError('')
    setCopyStatus('')
    setLoading(true)
    try {
      const result = await loadReadingPack(next, controller.signal)
      if (!controller.signal.aborted) setSummary(result)
    } catch (error) {
      if (!controller.signal.aborted) setError(error instanceof Error ? error.message : '书源包加载失败')
    } finally {
      if (!controller.signal.aborted) setLoading(false)
    }
  }

  const keyword = filter.trim().toLowerCase()
  const matches = summary?.sources.filter(source =>
    !keyword || (readingSourceLabel(source.name) + ' ' + source.base).toLowerCase().includes(keyword)) ?? []

  async function copyLink() {
    if (!pack) return
    try {
      await navigator.clipboard.writeText(pack.url)
      setCopyStatus('已复制书源链接')
    } catch {
      setCopyStatus('无法访问剪贴板，可打开原始地址后复制')
    }
  }

  return (
    <section className="card flex flex-col gap-3 p-4" aria-labelledby="reading-sources-heading">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 id="reading-sources-heading" className="text-sm font-semibold">书源</h2>
        {selected && <Button size="sm" variant="outline" onClick={() => onChoose(null)}>切回内置书源</Button>}
      </div>
      <ul className="grid gap-x-5 divide-y divide-outline sm:grid-cols-2 sm:divide-y-0">
        {READING_SOURCE_PACKS.map(item => (
          <li key={item.id} className="flex flex-wrap items-center gap-1 py-1">
            <Button size="sm" variant={pack?.id === item.id ? 'primary' : 'ghost'} onClick={() => void openPack(item)}>
              {item.title} · {item.count}
            </Button>
            <a href={item.url} target="_blank" rel="noreferrer"
              aria-label={'打开原始地址：' + item.title}
              onClick={event => { event.preventDefault(); openExternal(item.url) }}
              className="inline-flex size-8 shrink-0 items-center justify-center rounded text-on-surface-2 hover:text-primary">
              <ExternalLink size={15} aria-hidden />
            </a>
          </li>
        ))}
      </ul>
      {loading && <p role="status" className="text-xs text-on-surface-2">正在加载{pack?.title}…</p>}
      {error && <p role="alert" className="text-xs text-danger">{error}</p>}
      {summary && (
        <div className="flex flex-col gap-2 border-t border-outline pt-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="text-xs text-on-surface-2">
              {pack?.title} · {summary.sources.length} 个符合文本规则的书源 / 共 {summary.total} 个
            </p>
            <Button size="sm" variant="ghost" onClick={() => void copyLink()}><Copy size={14} /> 复制链接</Button>
          </div>
          {copyStatus && <p role="status" className="text-xs text-on-surface-2">{copyStatus}</p>}
          {summary.sources.length ? (
            <>
              <input value={filter} onChange={event => setFilter(event.target.value)} aria-label="按名称或网址筛选书源"
                placeholder="按名称或网址筛选书源"
                className="h-9 rounded-[10px] border border-outline bg-surface px-3 text-sm" />
              <select aria-label="选择小说书源" value="" onChange={event => {
                const source = matches[Number(event.target.value)]
                if (event.target.value && source) onChoose(source)
              }} className="h-9 rounded-[10px] border border-outline bg-surface px-2 text-sm">
                <option value="" disabled>{matches.length ? '选择小说书源' : '没有符合条件的书源'}</option>
                {matches.slice(0, 100).map((source, index) => (
                  <option key={source.base + ' ' + source.name} value={index}>{readingSourceLabel(source.name)} · {new URL(source.base).hostname}</option>
                ))}
              </select>
              {matches.length > 100 && <p className="text-xs text-on-surface-2">当前显示前 100 项，输入名称可查找其余书源。</p>}
            </>
          ) : (
            <p className="text-xs text-on-surface-2">
              {summary.total === 1 && summary.firstSourceName && <>原始条目为「{readingSourceLabel(summary.firstSourceName)}」。</>}
              可复制链接，在《阅读》中导入这个书源包。
            </p>
          )}
        </div>
      )}
    </section>
  )
}
