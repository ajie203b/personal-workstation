import { useCallback, useEffect, useMemo, useState } from 'react'
import { useNavigate } from 'react-router'
import { ArrowUpDown, ChevronRight, Copy, ExternalLink, Eye, EyeOff, Folder, FolderOpen, MoreHorizontal, RefreshCw, Search, Unlink } from 'lucide-react'
import {
  displayPath,
  fileName,
  formatFileSize,
  isLocalPreviewable,
  isPathInside,
  localMarkdown,
  relativePathFrom,
  sortLocalEntries,
  type LocalEntry,
  type LocalFolder,
  type LocalSearchEntry,
} from '@/lib/localMarkdown'
import { cn } from '@/lib/cn'
import { useUi } from '@/stores/ui'
import { DropdownMenu, DropdownMenuTrigger, MenuContent, MenuItem } from '@/shared/ui/Menu'
import { LocalFileIcon } from './LocalFileIcon'

type SortMode = 'name' | 'modified' | 'type'

const SORT_LABELS: Record<SortMode, string> = {
  name: '按名称',
  modified: '按修改时间',
  type: '按类型',
}

function formatModified(ms?: number): string {
  if (!ms) return ''
  const d = new Date(ms)
  if (Number.isNaN(d.getTime())) return ''
  const now = new Date()
  const sameYear = d.getFullYear() === now.getFullYear()
  const pad = (n: number) => String(n).padStart(2, '0')
  return sameYear
    ? `${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`
    : `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
}

/** Browse a linked local folder tree in place without copying files into IndexedDB. */
export function LinkedLocalFolder({
  directory,
  sub = '',
  query,
  onSelect,
  onSubChange,
}: {
  directory: string
  sub?: string
  query: string
  onSelect: (path: string | null) => void
  onSubChange?: (sub: string | null) => void
}) {
  const navigate = useNavigate()
  const toast = useUi(s => s.toast)
  const [folder, setFolder] = useState<LocalFolder>()
  const [searchResults, setSearchResults] = useState<LocalSearchEntry[] | null>(null)
  const [searching, setSearching] = useState(false)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [refreshing, setRefreshing] = useState(false)
  const [sortMode, setSortMode] = useState<SortMode>('name')
  const [showHidden, setShowHidden] = useState(false)
  const [localSub, setLocalSub] = useState(sub)

  useEffect(() => { setLocalSub(sub) }, [sub, directory])

  const activeSub = onSubChange ? sub : localSub
  const updateSub = useCallback((next: string | null) => {
    const clean = next?.replace(/^[/\\]+|[/\\]+$/g, '') || ''
    if (onSubChange) onSubChange(clean || null)
    else setLocalSub(clean)
  }, [onSubChange])

  const loadFolder = useCallback(async (showSpinner = false) => {
    if (showSpinner) setRefreshing(true)
    try {
      const next = await localMarkdown.openLinked(directory, activeSub || undefined, showHidden || undefined)
      setFolder(next)
      setError('')
    } catch (e) {
      if (activeSub) {
        // Subfolder may have been moved/deleted: fall back to root before failing.
        try {
          const root = await localMarkdown.openLinked(directory, undefined, showHidden || undefined)
          setFolder(root)
          setError('')
          updateSub(null)
          return
        } catch { /* fall through */ }
      }
      setFolder(undefined)
      setError(String(e))
    } finally {
      if (showSpinner) setRefreshing(false)
    }
  }, [directory, activeSub, showHidden, updateSub])

  useEffect(() => {
    let alive = true
    const run = async () => {
      try {
        const next = await localMarkdown.openLinked(directory, activeSub || undefined, showHidden || undefined)
        if (alive) { setFolder(next); setError('') }
      } catch (e) {
        if (!alive) return
        if (activeSub) {
          try {
            const root = await localMarkdown.openLinked(directory, undefined, showHidden || undefined)
            if (alive) { setFolder(root); setError(''); updateSub(null) }
            return
          } catch { /* fall through */ }
        }
        setFolder(undefined)
        setError(String(e))
      }
    }
    void run()
    const onFocus = () => { void run() }
    window.addEventListener('focus', onFocus)
    return () => { alive = false; window.removeEventListener('focus', onFocus) }
  }, [directory, activeSub, showHidden, updateSub])

  const keyword = query.trim()
  useEffect(() => {
    if (!keyword) { setSearchResults(null); setSearching(false); return }
    let alive = true
    setSearching(true)
    const run = async () => {
      if (typeof localMarkdown.search === 'function') {
        try {
          const hits = await localMarkdown.search(directory, keyword, showHidden || undefined)
          if (alive) { setSearchResults(hits); setSearching(false) }
          return
        } catch { /* fallback to current-directory filter */ }
      }
      if (alive) { setSearchResults(null); setSearching(false) }
    }
    void run()
    return () => { alive = false }
  }, [directory, keyword, showHidden])

  const changeLink = async (relocate: boolean) => {
    if (busy) return
    setBusy(true)
    try {
      if (relocate) {
        const path = await localMarkdown.pick(true)
        if (!path) return
        await localMarkdown.setLinked(path, true)
        if (path === directory) {
          setFolder(await localMarkdown.openLinked(path, undefined, showHidden || undefined))
          updateSub(null)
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

  const openEntry = async (entry: LocalEntry) => {
    if (entry.directory) {
      const rel = relativePathFrom(directory, entry.path)
      if (rel || isPathInside(entry.path, directory)) {
        updateSub(rel || null)
        return
      }
      navigate('/local-markdown?' + new URLSearchParams({ folder: entry.path }))
      return
    }
    if (isLocalPreviewable(entry)) {
      navigate('/local-markdown?' + new URLSearchParams({ linked: directory, file: entry.path }))
      return
    }
    try {
      const action = await localMarkdown.openDefault(entry.path)
      if (action === 'revealed') toast('可执行文件已在文件资源管理器中定位')
    } catch (e) {
      toast(String(e))
    }
  }

  const revealEntry = async (path: string, openFolder = false) => {
    try {
      await localMarkdown.reveal(path, openFolder)
    } catch (e) {
      toast(String(e))
    }
  }

  const openWithEntry = async (path: string) => {
    try {
      await localMarkdown.openWith(path)
    } catch (e) {
      toast(String(e))
    }
  }

  const copyPath = async (path: string) => {
    try {
      await navigator.clipboard.writeText(displayPath(path))
      toast('已复制路径')
    } catch {
      toast('复制失败')
    }
  }

  const breadcrumbs = useMemo(() => {
    const rel = folder ? relativePathFrom(directory, folder.directory) : activeSub
    const parts = rel ? rel.split('/').filter(Boolean) : []
    const items: { label: string; sub: string | null }[] = [{ label: fileName(directory), sub: null }]
    parts.forEach((part, idx) => {
      items.push({ label: part, sub: parts.slice(0, idx + 1).join('/') })
    })
    return items
  }, [directory, folder, activeSub])

  const displayEntries: (LocalEntry & { relativePath?: string })[] | undefined = useMemo(() => {
    if (keyword && searchResults) {
      return sortLocalEntries(searchResults, sortMode)
    }
    if (!folder) return undefined
    const lower = keyword.toLocaleLowerCase()
    const filtered = lower
      ? folder.entries.filter(entry => entry.name.toLocaleLowerCase().includes(lower))
      : folder.entries
    return sortLocalEntries(filtered, sortMode)
  }, [folder, keyword, searchResults, sortMode])

  const counts = useMemo(() => {
    if (!displayEntries) return { dirs: 0, files: 0 }
    let dirs = 0
    let files = 0
    for (const item of displayEntries) {
      if (item.directory) dirs++
      else files++
    }
    return { dirs, files }
  }, [displayEntries])

  const currentDirPath = folder?.directory ?? directory
  const cycleSort = () => setSortMode(prev => (prev === 'name' ? 'modified' : prev === 'modified' ? 'type' : 'name'))

  return (
    <section className="card min-w-0 p-3 sm:p-4" aria-label="本地文件夹文档" data-main-start tabIndex={-1}>
      <div className="flex flex-wrap items-start justify-between gap-2 border-b border-outline pb-3">
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-1 text-base font-semibold">
            {breadcrumbs.map((crumb, index) => {
              const last = index === breadcrumbs.length - 1
              return (
                <span key={crumb.sub ?? '__root__'} className="inline-flex items-center gap-1 min-w-0">
                  {index > 0 && <ChevronRight size={14} className="shrink-0 text-on-surface-2" aria-hidden />}
                  {last ? (
                    <span className="truncate" title={crumb.label}>{crumb.label}</span>
                  ) : (
                    <button
                      type="button"
                      onClick={() => updateSub(crumb.sub)}
                      className="truncate text-on-surface-2 hover:text-primary transition-colors cursor-pointer"
                      title={crumb.label}
                    >
                      {crumb.label}
                    </button>
                  )}
                </span>
              )
            })}
          </div>
          <p className="mt-1 truncate text-xs text-on-surface-2" title={displayPath(currentDirPath)}>
            {displayPath(currentDirPath)}
            {displayEntries && !keyword && (
              <span className="ml-2 text-on-surface-2/80">
                {counts.dirs > 0 ? `${counts.dirs} 个文件夹` : ''}
                {counts.dirs > 0 && counts.files > 0 ? ' · ' : ''}
                {counts.files > 0 ? `${counts.files} 个文件` : ''}
              </span>
            )}
          </p>
        </div>

        <div className="flex shrink-0 items-center gap-1">
          <button
            type="button"
            onClick={cycleSort}
            title={`当前排序：${SORT_LABELS[sortMode]}（点击切换）`}
            aria-label={`排序方式：${SORT_LABELS[sortMode]}`}
            className="flex items-center gap-1 rounded-lg px-2 py-1.5 text-xs text-on-surface-2 hover:bg-surface-3 hover:text-on-surface cursor-pointer"
          >
            <ArrowUpDown size={13} />
            <span className="hidden sm:inline">{SORT_LABELS[sortMode]}</span>
          </button>
          <button
            type="button"
            onClick={() => setShowHidden(v => !v)}
            title={showHidden ? '隐藏系统与点文件' : '显示隐藏文件'}
            aria-label={showHidden ? '隐藏系统与点文件' : '显示隐藏文件'}
            aria-pressed={showHidden}
            className={cn(
              'grid size-8 place-items-center rounded-lg text-on-surface-2 hover:bg-surface-3 hover:text-on-surface cursor-pointer',
              showHidden && 'bg-primary-soft text-primary',
            )}
          >
            {showHidden ? <Eye size={14} /> : <EyeOff size={14} />}
          </button>
          <button
            type="button"
            disabled={refreshing}
            onClick={() => void loadFolder(true)}
            title="刷新当前文件夹"
            aria-label="刷新当前文件夹"
            className="grid size-8 place-items-center rounded-lg text-on-surface-2 hover:bg-surface-3 hover:text-on-surface cursor-pointer disabled:opacity-50"
          >
            <RefreshCw size={14} className={cn(refreshing && 'animate-spin')} />
          </button>
          <button
            type="button"
            onClick={() => void revealEntry(currentDirPath, true)}
            title="在文件资源管理器中打开"
            aria-label="在文件资源管理器中打开"
            className="flex items-center gap-1 rounded-lg px-2 py-1.5 text-xs text-on-surface-2 hover:bg-surface-3 hover:text-on-surface cursor-pointer"
          >
            <FolderOpen size={14} />
            <span className="hidden sm:inline">资源管理器</span>
          </button>
          <button
            type="button"
            disabled={busy}
            title="解除关联，保留磁盘原件"
            className="flex shrink-0 items-center gap-1.5 rounded-lg px-2 py-1.5 text-xs text-on-surface-2 hover:bg-surface-3 hover:text-on-surface cursor-pointer"
            onClick={() => void changeLink(false)}
          >
            <Unlink size={13} />
            解除关联
          </button>
        </div>
      </div>

      {keyword && (
        <div className="mt-2.5 flex items-center gap-1.5 text-xs text-on-surface-2">
          <Search size={13} className="shrink-0" />
          {searching ? '正在搜索全部子文件夹…' : searchResults ? `全目录匹配到 ${displayEntries?.length ?? 0} 项` : '在当前目录筛选结果'}
        </div>
      )}

      {error && <p role="alert" className="mt-3 text-sm text-danger">{error}</p>}
      {error && <button type="button" disabled={busy} className="mt-2 text-sm text-primary cursor-pointer" onClick={() => void changeLink(true)}>重新选择文件夹</button>}

      {displayEntries ? (
        <ul className="mt-2 divide-y divide-outline/30">
          {displayEntries.map(entry => {
            const previewable = isLocalPreviewable(entry)
            const relParent = entry.relativePath?.includes('/') ? entry.relativePath.slice(0, entry.relativePath.lastIndexOf('/')) : ''
            const sizeLabel = entry.directory ? '' : formatFileSize(entry.size)
            const modLabel = formatModified(entry.modifiedMs)
            return (
              <li key={entry.path} className="group flex items-center gap-1 rounded-lg hover:bg-surface-2 transition-colors">
                <button
                  type="button"
                  data-local-entry={entry.directory ? 'dir' : 'file'}
                  className="flex flex-1 min-w-0 items-center gap-2.5 px-2 py-2 text-left text-sm cursor-pointer"
                  onClick={() => void openEntry(entry)}
                >
                  {entry.directory ? (
                    <Folder size={16} className="shrink-0 text-primary/80" aria-hidden />
                  ) : (
                    <LocalFileIcon path={entry.path} executable={entry.executable} />
                  )}
                  <span className="min-w-0 flex-1">
                    <span className="flex items-center gap-1.5 min-w-0">
                      <span className="truncate" title={entry.name}>{entry.name}</span>
                      {!entry.directory && !previewable && (
                        <span
                          className="inline-flex shrink-0 items-center gap-0.5 rounded bg-surface-3 px-1.5 py-0.5 text-xs text-on-surface-2"
                          title={entry.executable ? '点击将在资源管理器中定位' : '点击将用系统默认应用打开'}
                        >
                          {entry.executable ? '定位' : '外部打开'}
                          <ExternalLink size={10} aria-hidden />
                        </span>
                      )}
                    </span>
                    {relParent && (
                      <span className="block truncate text-xs text-on-surface-2">{relParent}</span>
                    )}
                  </span>
                  {(sizeLabel || modLabel) && (
                    <span className="hidden md:flex shrink-0 items-center gap-3 text-xs tabular-nums text-on-surface-2/80">
                      {sizeLabel && <span className="w-16 text-right">{sizeLabel}</span>}
                      {modLabel && <span className="w-24 text-right">{modLabel}</span>}
                    </span>
                  )}
                  {entry.directory && <ChevronRight size={14} className="shrink-0 text-on-surface-2/70" aria-hidden />}
                </button>

                <div className="flex shrink-0 items-center pr-1 opacity-0 group-hover:opacity-100 focus-within:opacity-100 transition-opacity">
                  <button
                    type="button"
                    aria-label={`在资源管理器中显示 ${entry.name}`}
                    title="在文件资源管理器中显示"
                    onClick={() => void revealEntry(entry.path)}
                    className="grid size-7 place-items-center rounded-md text-on-surface-2 hover:bg-surface-3 hover:text-on-surface cursor-pointer"
                  >
                    <FolderOpen size={14} />
                  </button>
                  <DropdownMenu>
                    <DropdownMenuTrigger asChild>
                      <button
                        type="button"
                        aria-label={`更多操作 ${entry.name}`}
                        className="grid size-7 place-items-center rounded-md text-on-surface-2 hover:bg-surface-3 hover:text-on-surface cursor-pointer"
                      >
                        <MoreHorizontal size={14} />
                      </button>
                    </DropdownMenuTrigger>
                    <MenuContent>
                      <MenuItem onSelect={() => void revealEntry(entry.path)}>
                        <FolderOpen size={14} />在资源管理器中显示
                      </MenuItem>
                      {!entry.directory && !entry.executable && (
                        <MenuItem onSelect={() => void localMarkdown.openDefault(entry.path).catch(e => toast(String(e)))}>
                          <ExternalLink size={14} />用默认应用打开
                        </MenuItem>
                      )}
                      {!entry.directory && !entry.executable && (
                        <MenuItem onSelect={() => void openWithEntry(entry.path)}>
                          <ExternalLink size={14} />用其他应用打开…
                        </MenuItem>
                      )}
                      <MenuItem onSelect={() => void copyPath(entry.path)}>
                        <Copy size={14} />复制完整路径
                      </MenuItem>
                    </MenuContent>
                  </DropdownMenu>
                </div>
              </li>
            )
          })}
          {!displayEntries.length && (
            <li className="py-4 text-center text-sm text-on-surface-2">
              {keyword ? '没有匹配的文件或文件夹' : '此文件夹为空'}
            </li>
          )}
        </ul>
      ) : !error && <p role="status" className="mt-2 text-sm text-on-surface-2">正在读取文件夹…</p>}
    </section>
  )
}
