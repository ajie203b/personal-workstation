import { useEffect, useState } from 'react'
import { useNavigate, useSearchParams } from 'react-router'
import { FileText, FolderOpen, Unlink } from 'lucide-react'
import { fileName, localFileKind, localMarkdown, type LocalFolder } from '@/lib/localMarkdown'

const chapterOrder = new Intl.Collator('zh-CN', { numeric: true })

/** Persisted folder grants belong to the desktop app. Only enumerate files when the user opens a folder. */
export function LinkedLocalFolders({ query, onCount }: { query: string; onCount: (count: number) => void }) {
  const navigate = useNavigate()
  const [params, setParams] = useSearchParams()
  const selected = params.get('local')
  const [directories, setDirectories] = useState<string[]>([])
  const [folder, setFolder] = useState<LocalFolder>()
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  useEffect(() => {
    let sequence = 0
    const refresh = async () => {
      const request = ++sequence
      try {
        const dirs = await localMarkdown.linkedFolders()
        if (request !== sequence) return
        setDirectories(dirs); onCount(dirs.length)
        const next = selected ? await localMarkdown.openLinked(selected) : undefined
        if (request === sequence) { setFolder(next); setError('') }
      } catch (e) { if (request === sequence) { setFolder(undefined); setError(String(e)) } }
    }
    void refresh()
    window.addEventListener('focus', refresh)
    return () => { ++sequence; window.removeEventListener('focus', refresh) }
  }, [selected, onCount])
  const select = (path?: string) => setParams(prev => {
    const next = new URLSearchParams(prev)
    if (path) next.set('local', path)
    else next.delete('local')
    return next
  })
  const changeLink = async (relocate: boolean) => {
    if (!selected || busy) return
    setBusy(true)
    try {
      if (relocate) {
        const path = await localMarkdown.pick(true)
        if (!path || !await localMarkdown.setLinked(path, true)) return
        if (path !== selected) await localMarkdown.setLinked(selected, false)
        select(path)
      } else {
        await localMarkdown.setLinked(selected, false)
        select()
      }
    } catch (e) { setError(String(e)) } finally { setBusy(false) }
  }
  if (!directories.length && !selected && !error) return null
  const current = folder?.directory === selected ? folder : undefined
  const files = current?.entries.filter(entry => !entry.directory && ['md', 'html', 'text'].includes(localFileKind(entry.path) ?? '') && entry.name.toLocaleLowerCase().includes(query.trim().toLocaleLowerCase()))
    .sort((a, b) => chapterOrder.compare(a.name, b.name))
  return <section className="card p-4" aria-label="关联的本地文件夹">
    <h2 className="mb-2 text-sm font-semibold">关联的本地文件夹</h2>
    <div className="flex flex-wrap gap-2">
      {directories.map(path => <button key={path} title={path} aria-pressed={selected === path} className="flex max-w-full items-center gap-2 rounded-lg border border-outline px-3 py-2 text-sm aria-pressed:bg-primary-soft aria-pressed:text-primary" onClick={() => select(selected === path ? undefined : path)}>
        <FolderOpen size={16} /><span className="truncate">{fileName(path)}</span>
      </button>)}
    </div>
    {error && <p role="alert" className="mt-3 text-sm text-danger">{error}</p>}
    {selected && <>
      <div className="mt-3 flex items-center justify-between gap-2 border-t border-outline pt-3">
        <span title={selected} className="truncate text-xs text-on-surface-2">{selected.replace(/^\\\\\?\\/, '')}</span>
        <button disabled={busy} title="解除关联，保留磁盘原件" className="flex shrink-0 items-center gap-1 text-xs text-on-surface-2" onClick={() => void changeLink(false)}><Unlink size={13} />解除关联</button>
      </div>
      {error && <button disabled={busy} className="mt-2 text-sm text-primary" onClick={() => void changeLink(true)}>重新选择文件夹</button>}
      {files ? <ul className="mt-2 max-h-[60vh] overflow-y-auto">
        {files.map(entry => <li key={entry.path}><button className="flex w-full items-center gap-2 rounded-lg px-2 py-2 text-left text-sm hover:bg-surface-2" onClick={() => navigate('/local-markdown?' + new URLSearchParams({ linked: selected, file: entry.path }))}><FileText size={15} className="shrink-0 text-on-surface-2" /><span className="truncate">{entry.name}</span></button></li>)}
        {!files.length && <li className="py-2 text-sm text-on-surface-2">{query ? '没有匹配的文件' : '此目录没有可阅读文本'}</li>}
      </ul> : !error && <p role="status" className="mt-2 text-sm text-on-surface-2">正在读取文件夹…</p>}
    </>}
  </section>
}
