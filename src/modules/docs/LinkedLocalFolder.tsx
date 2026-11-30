import { useEffect, useState } from 'react'
import { useNavigate } from 'react-router'
import { Unlink } from 'lucide-react'
import { fileName, localMarkdown, type LocalFolder } from '@/lib/localMarkdown'
import { LocalFileIcon } from './LocalFileIcon'

const chapterOrder = new Intl.Collator('zh-CN', { numeric: true })

/** Enumerate the original files only while their linked folder is selected. */
export function LinkedLocalFolder({ directory, query, onSelect }: { directory: string; query: string; onSelect: (path: string | null) => void }) {
  const navigate = useNavigate()
  const [folder, setFolder] = useState<LocalFolder>()
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  useEffect(() => {
    let sequence = 0
    const refresh = async () => {
      const request = ++sequence
      try {
        const next = await localMarkdown.openLinked(directory)
        if (request === sequence) { setFolder(next); setError('') }
      } catch (e) { if (request === sequence) { setFolder(undefined); setError(String(e)) } }
    }
    void refresh()
    window.addEventListener('focus', refresh)
    return () => { ++sequence; window.removeEventListener('focus', refresh) }
  }, [directory])
  const changeLink = async (relocate: boolean) => {
    if (busy) return
    setBusy(true)
    try {
      if (relocate) {
        const path = await localMarkdown.pick(true)
        if (!path) return
        await localMarkdown.setLinked(path, true)
        if (path === directory) {
          setFolder(await localMarkdown.openLinked(path))
          setError('')
        } else {
          await localMarkdown.setLinked(directory, false)
          onSelect(path)
        }
      } else {
        await localMarkdown.setLinked(directory, false)
        onSelect(null)
      }
    } catch (e) { setError(String(e)) } finally { setBusy(false) }
  }
  const keyword = query.trim().toLocaleLowerCase()
  const files = folder?.entries.filter(entry => entry.name.toLocaleLowerCase().includes(keyword))
    .sort((a, b) => chapterOrder.compare(a.name, b.name))
  return <section className="card min-w-0 p-3 sm:p-4" aria-label="本地文件夹文档" data-main-start tabIndex={-1}>
    <div className="flex items-center justify-between gap-3 border-b border-outline pb-3">
      <div className="min-w-0">
        <h2 className="truncate text-[15px] font-semibold" title={fileName(directory)}>{fileName(directory)}</h2>
        <p className="mt-1 truncate text-xs text-on-surface-2" title={directory}>{directory.replace(/^\\\\\?\\/, '')}</p>
      </div>
      <button type="button" disabled={busy} title="解除关联，保留磁盘原件" className="flex shrink-0 items-center gap-1.5 rounded-lg px-2 py-2 text-xs text-on-surface-2 hover:bg-surface-3 hover:text-on-surface" onClick={() => void changeLink(false)}><Unlink size={13} />解除关联</button>
    </div>
    {error && <p role="alert" className="mt-3 text-sm text-danger">{error}</p>}
    {error && <button type="button" disabled={busy} className="mt-2 text-sm text-primary" onClick={() => void changeLink(true)}>重新选择文件夹</button>}
    {files ? <ul className="mt-2">
      {files.map(entry => <li key={entry.path}><button type="button" className="flex w-full items-center gap-2 rounded-lg px-2 py-2 text-left text-sm hover:bg-surface-2" onClick={() => navigate('/local-markdown?' + new URLSearchParams({ linked: directory, file: entry.path }))}><LocalFileIcon path={entry.path} /><span className="truncate" title={entry.name}>{entry.name}</span></button></li>)}
      {!files.length && <li className="py-2 text-sm text-on-surface-2">{keyword ? '没有匹配的文件' : '此目录没有支持的文档'}</li>}
    </ul> : !error && <p role="status" className="mt-2 text-sm text-on-surface-2">正在读取文件夹…</p>}
  </section>
}
