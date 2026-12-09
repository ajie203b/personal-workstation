import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { useNavigate, useSearchParams } from 'react-router'
import { CheckSquare, FolderOpen, FolderPlus, Import, MoreHorizontal, PenLine, Plus, Search, Settings2, SlidersHorizontal, Trash2, X } from 'lucide-react'
import { cn } from '@/lib/cn'
import { fileName, isLocalPreviewable, localMarkdown, type LocalEntry } from '@/lib/localMarkdown'
import { isTauri } from '@/lib/native'
import { IconDocs } from '@/shared/icons'
import { type Annotation, type Doc, type DocKind, type DocReadStatus, type Folder } from '@/db/db'
import { deleteDoc, getDocBlob, importDoc, restoreDoc, updateDocMeta, type ImportProgress } from '@/db/docs'
import { readDocumentText } from '@/lib/readDocumentText'
import { shareMarkdown } from '@/lib/shareDoc'
import { createFolder, deleteFolder, setDocFolder } from '@/db/folders'
import { useDocsLive } from '@/db/hooks'
import { DocCardSkeleton } from '@/shared/ui/Skeleton'
import { useLiveQuery } from 'dexie-react-hooks'
import { db } from '@/db/db'
import { useUi } from '@/stores/ui'
import { EmptyState } from '@/shared/ui/EmptyState'
import { Button, useAsyncButton } from '@/shared/ui/Button'
import { docPath, docHitPath } from '@/shared/DeepLink'
import { backfillDocTextIndex } from '@/lib/docTextIndex'
import { morphOpen } from '@/lib/viewTransition'
import { DocDragWorkspace, DocDragItem, TRASH_FOLDER } from './DocDrag'
import { DocTrash } from './DocTrash'
import { FolderStripMobile, FolderTree } from './DocsFolderNav'
import { DocCard, ImportingCard } from './DocsCards'
import { DocsGrid } from './DocsGrid'
import { DocsTable } from './DocsTable'
import { DocsDialogs, type FolderDialogState } from './DocsDialogs'
import { DocsAnnotationHits, DocsBatchBar, DocsBatchDialogs, DocsFilterControls } from './DocsOverlays'
import { CitationDialog } from './CitationDialog'
import { LinkedLocalFolder } from './LinkedLocalFolder'
import { formatCitation } from './citation'
import { searchExcerpt } from './searchExcerpt'
import { Sheet } from '@/shared/ui/Sheet'
import { DropdownMenu, DropdownMenuTrigger, MenuContent, MenuItem, MenuSeparator } from '@/shared/ui/Menu'
import {
  STARRED_VIEW,
  filterAndSortDocs,
  type DocSortKey,
} from './libraryModel'

const DESKTOP_DOCS = '(min-width: 1024px)'
const RETIRED_FOLDER_VIEWS = new Set(['__recent__', '__annotated__', '__unfiled__'])
function subscribeToWidth(onChange: () => void) {
  const query = window.matchMedia(DESKTOP_DOCS)
  query.addEventListener('change', onChange)
  return () => query.removeEventListener('change', onChange)
}
const isDesktopWidth = () => window.matchMedia(DESKTOP_DOCS).matches

/** 文档工作站 · 文档库（三栏工作区的入口） */
export function DocsPage() {
  const navigate = useNavigate()
  const docsLive = useDocsLive()
  const docs = useMemo(() => docsLive ?? [], [docsLive])
  const [params, setParams] = useSearchParams()
  const [filtersOpen, setFiltersOpen] = useState(false)
  const [citationDoc, setCitationDoc] = useState<Doc | null>(null)
  const desktop = useSyncExternalStore(subscribeToWidth, isDesktopWidth)
  const nativeDesktop = isTauri()
  const folderParam = params.get('folder')
  const activeFolder = folderParam && !RETIRED_FOLDER_VIEWS.has(folderParam) ? folderParam : null
  const activeLocal = nativeDesktop && !activeFolder ? params.get('local') : null
  const activeLocalSub = activeLocal ? (params.get('sub') ?? '') : ''
  const [linkedPaths, setLinkedPaths] = useState<string[]>([])
  const inTrash = activeFolder === TRASH_FOLDER
  const trashCount = useLiveQuery(() => db.docs.filter(d => !!d.deletedAt).count(), [], 0)
  const folders = useLiveQuery(() => db.folders.toArray(), [], [] as Folder[])
  const allAnnotations = useLiveQuery(() => db.annotations.toArray(), [], [] as Annotation[])
  const annCountByHash = useMemo(() => {
    const m: Record<string, number> = {}
    for (const a of allAnnotations) m[a.docHash] = (m[a.docHash] ?? 0) + 1
    return m
  }, [allAnnotations])
  const folderCounts = useMemo(() => {
    const m: Record<string, number> = {}
    for (const d of docs) if (d.folderId) m[d.folderId] = (m[d.folderId] ?? 0) + 1
    return m
  }, [docs])
  const starredCount = useMemo(() => docs.filter((d) => !!d.starred).length, [docs])
  const allTags = useMemo(() => [...new Set(docs.flatMap((d) => d.tags ?? []))].sort((a, b) => a.localeCompare(b, 'zh-CN')), [docs])
  const [kindFilter, setKindFilter] = useState<DocKind | 'all'>('all')
  const [statusFilter, setStatusFilter] = useState<DocReadStatus | 'all'>('all')
  const [tagFilter, setTagFilter] = useState('')
  const [sortBy, setSortBy] = useState<DocSortKey>('recent')
  const [viewMode, setViewMode] = useState<'grid' | 'table'>(() => {
    try {
      return localStorage.getItem('docs:viewMode') === 'table' ? 'table' : 'grid'
    } catch {
      return 'grid'
    }
  })
  const [folderDialog, setFolderDialog] = useState<FolderDialogState>(null)
  const [folderName, setFolderName] = useState('')
  const [folderParentId, setFolderParentId] = useState('')
  const [folderToDelete, setFolderToDelete] = useState<Folder | null>(null)
  const [metaDoc, setMetaDoc] = useState<Doc | null>(null)
  const [selectMode, setSelectMode] = useState(false)
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set())
  const [batchMoveOpen, setBatchMoveOpen] = useState(false)
  const [batchTagOpen, setBatchTagOpen] = useState(false)
  const [batchTagInput, setBatchTagInput] = useState('')
  const toast = useUi((s) => s.toast)
  useEffect(() => {
    if (!nativeDesktop) return
    let sequence = 0
    const refresh = async () => {
      const request = ++sequence
      try {
        const paths = await localMarkdown.linkedFolders()
        if (request === sequence) setLinkedPaths(paths)
      } catch (error) {
        if (request === sequence && !activeLocal) toast(String(error))
      }
    }
    void refresh()
    window.addEventListener('focus', refresh)
    return () => { ++sequence; window.removeEventListener('focus', refresh) }
  }, [nativeDesktop, activeLocal, toast])
  const [keyword, setKeyword] = useState('')
  // 搜索防抖：全文命中要扫所有 docText，逐字符触发会把主线程按住（文档库卡死的直接来源）
  const [query, setQuery] = useState('')
  useEffect(() => {
    const t = setTimeout(() => setQuery(keyword), 250)
    return () => clearTimeout(t)
  }, [keyword])
  const fileRef = useRef<HTMLInputElement>(null)
  /** 全文搜索用小写副本缓存（hash → {indexedAt, lower}），避免每次改关键词都整篇 toLowerCase */

  const progressMap = useLiveQuery(
    async () => {
      const all = await db.positions.toArray()
      return Object.fromEntries(all.map((p) => [p.hash, p]))
    },
    [],
    {} as Record<string, { progressPct?: number; updatedAt: number }>,
  )

  // 全文索引：进入页面静默回填，一次一篇、篇间让出主线程。
  // 原来一轮 5 篇接一轮地跑，手机上等于连续几十秒的满负载，表现就是「点到文档工作站就卡死」。
  useEffect(() => {
    let alive = true
    let timer: ReturnType<typeof setTimeout> | undefined
    const tick = async () => {
      if (!alive) return
      if (document.visibilityState === 'hidden') {
        timer = setTimeout(tick, 3000)
        return
      }
      try {
        const n = await backfillDocTextIndex(1)
        timer = setTimeout(tick, n > 0 ? 400 : 5000)
      } catch {
        timer = setTimeout(tick, 5000)
      }
    }
    timer = setTimeout(tick, 1200)
    return () => {
      alive = false
      if (timer) clearTimeout(timer)
    }
  }, [])

  const textHits = useLiveQuery(async () => {
    const kw = query.trim().toLowerCase()
    if (!kw || kw.length < 2) return {}
    const map: Record<string, { count: number; snippet: string; seg?: number }> = {}
    await db.docText.each((r) => {
      const lower = r.text.toLowerCase()
      const idx = lower.indexOf(kw)
      if (idx === -1) return
      let count = 0
      let pos = idx
      while (pos !== -1 && count < 500) { count++; pos = lower.indexOf(kw, pos + kw.length) }
      let seg: number | undefined
      if (r.segments?.length) {
        let acc = 0
        for (let i = 0; i < r.segments.length; i++) {
          acc += r.segments[i].length + 1
          if (acc > idx) { seg = i + 1; break }
        }
      }
      const snippet = searchExcerpt(r.text, r.kind, idx, kw)
      map[r.hash] = { count, snippet, seg }
    })
    return map
  }, [query], {} as Record<string, { count: number; snippet: string; seg?: number }>)

  const visibleDocs = useMemo(
    () => filterAndSortDocs({
      docs,
      view: activeFolder,
      folders,
      kindFilter,
      statusFilter,
      tagFilter,
      annCountByHash,
      progressMap,
      sortBy,
      query,
      textHits,
    }),
    [docs, activeFolder, folders, kindFilter, statusFilter, tagFilter, annCountByHash, progressMap, sortBy, query, textHits],
  )

  /** 批注与评论检索命中（支持在文档库直接搜批注内容并回跳原位） */
  const annotationHits = useMemo(() => {
    const kw = query.trim().toLowerCase()
    if (kw.length < 2) return [] as { doc: Doc; ann: Annotation }[]
    const docByHash = new Map(docs.map((d) => [d.hash, d]))
    const out: { doc: Doc; ann: Annotation }[] = []
    for (const ann of allAnnotations) {
      const doc = docByHash.get(ann.docHash)
      if (!doc) continue
      const hay = `${ann.text}\n${ann.comment ?? ''}`.toLowerCase()
      if (hay.includes(kw)) out.push({ doc, ann })
      if (out.length >= 20) break
    }
    return out
  }, [allAnnotations, docs, query])

  const selectedDocs = useMemo(
    () => visibleDocs.filter((d) => selectedIds.has(d.id)),
    [visibleDocs, selectedIds],
  )

  const toggleSelectMode = () => {
    setSelectMode((prev) => {
      if (prev) setSelectedIds(new Set())
      return !prev
    })
  }

  const toggleSelectId = (id: string) => {
    setSelectedIds((prev) => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }

  const toggleSelectAllVisible = () => {
    setSelectedIds((prev) => {
      if (visibleDocs.length > 0 && visibleDocs.every((d) => prev.has(d.id))) return new Set()
      return new Set(visibleDocs.map((d) => d.id))
    })
  }

  const runBatchMove = async (targetFolderId: string | undefined, label: string) => {
    if (!selectedDocs.length) return
    try {
      await Promise.all(selectedDocs.map((d) => setDocFolder(d.id, targetFolderId)))
      toast(`已将 ${selectedDocs.length} 篇文档移至「${label}」`)
      setBatchMoveOpen(false)
      setSelectedIds(new Set())
      setSelectMode(false)
    } catch {
      toast('批量移动失败，请重试')
    }
  }

  const runBatchAddTag = async () => {
    const raw = batchTagInput.trim().replace(/^#+/, '')
    if (!raw || !selectedDocs.length) return
    const nextTags = raw.split(/[,，\s]+/).map((t) => t.trim().replace(/^#+/, '')).filter(Boolean)
    if (!nextTags.length) return
    try {
      await Promise.all(
        selectedDocs.map((d) => {
          const merged = Array.from(new Set([...(d.tags ?? []), ...nextTags]))
          return updateDocMeta(d.id, { tags: merged })
        }),
      )
      toast(`已为 ${selectedDocs.length} 篇文档添加标签`)
      setBatchTagInput('')
      setBatchTagOpen(false)
      setSelectedIds(new Set())
      setSelectMode(false)
    } catch {
      toast('批量加标签失败，请重试')
    }
  }

  const runBatchCopyCitations = async (style: 'gbt7714' | 'bibtex') => {
    if (!selectedDocs.length) return
    try {
      const text = selectedDocs
        .map((d, idx) => (style === 'gbt7714' ? `[${idx + 1}] ${formatCitation(d, style)}` : formatCitation(d, style)))
        .join(style === 'bibtex' ? '\n\n' : '\n')
      await navigator.clipboard.writeText(text)
      toast(`已复制 ${selectedDocs.length} 篇文档的 ${style === 'gbt7714' ? 'GB/T 7714' : 'BibTeX'} 引文`)
    } catch {
      toast('复制失败，请重试')
    }
  }

  const runBatchTrash = async () => {
    if (!selectedDocs.length) return
    const targets = [...selectedDocs]
    try {
      await Promise.all(targets.map((d) => deleteDoc(d)))
      setSelectedIds(new Set())
      setSelectMode(false)
      toast(`已将 ${targets.length} 篇文档移入回收站`, {
        label: '撤销',
        run: () => {
          void Promise.all(targets.map((d) => restoreDoc(d.id)))
            .then(() => toast(`已恢复 ${targets.length} 篇文档`))
            .catch(() => toast('恢复失败，请重试'))
        },
      })
    } catch {
      toast('批量移入回收站失败，请重试')
    }
  }

  const openCreateFolder = (parentId?: string) => {
    setFolderName('')
    setFolderParentId(parentId ?? (folders.some((f) => f.id === activeFolder) ? activeFolder ?? '' : ''))
    setFolderDialog({ mode: 'create', parentId })
  }

  const toggleStar = (doc: Doc) => {
    void updateDocMeta(doc.id, { starred: !doc.starred })
  }

  const switchViewMode = (mode: 'grid' | 'table') => {
    setViewMode(mode)
    try { localStorage.setItem('docs:viewMode', mode) } catch { /* ignore */ }
  }

  /** 当前筛选的文件夹或智能视图；null = 全部文档 */
  function setFolderParam(id: string | null) {
    setParams((prev) => {
      const next = new URLSearchParams(prev)
      next.delete('local')
      next.delete('sub')
      if (id) next.set('folder', id)
      else next.delete('folder')
      return next
    }, { replace: true })
  }

  const setLocalFolder = useCallback((path: string | null) => {
    setParams((prev) => {
      const next = new URLSearchParams(prev)
      next.delete('folder')
      next.delete('sub')
      if (path) next.set('local', path)
      else next.delete('local')
      return next
    }, { replace: true })
  }, [setParams])

  function setLocalSub(sub: string | null) {
    setParams((prev) => {
      const next = new URLSearchParams(prev)
      if (sub) next.set('sub', sub)
      else next.delete('sub')
      return next
    }, { replace: true })
  }

  const addLinkedFolder = async () => {
    try {
      const path = await localMarkdown.pick(true)
      if (!path) return
      await localMarkdown.setLinked(path, true)
      const paths = await localMarkdown.linkedFolders()
      setLinkedPaths(paths)
      setLocalFolder(path)
      toast(`已关联本地文件夹「${fileName(path)}」`)
    } catch (e) {
      toast(String(e))
    }
  }

  // 支持从 Windows 文件资源管理器直接拖入文件或文件夹到文档工作站
  useEffect(() => {
    if (!nativeDesktop) return
    let alive = true
    const listener = import('@tauri-apps/api/window').then(({ getCurrentWindow }) =>
      getCurrentWindow().listen<LocalEntry[]>('kairos-files-dropped', ({ payload }) => {
        if (!alive || !Array.isArray(payload) || !payload.length) return
        const first = payload[0]
        if (first.directory) {
          void (async () => {
            try {
              await localMarkdown.setLinked(first.path, true)
              const paths = await localMarkdown.linkedFolders()
              if (alive) {
                setLinkedPaths(paths)
                setLocalFolder(first.path)
                toast(`已关联本地文件夹「${first.name}」`, {
                  label: '解除关联',
                  run: () => {
                    void localMarkdown.setLinked(first.path, false).then(async () => {
                      setLinkedPaths(await localMarkdown.linkedFolders())
                      setLocalFolder(null)
                    }).catch(() => undefined)
                  },
                })
              }
            } catch (e) {
              toast(String(e))
            }
          })()
        } else if (isLocalPreviewable(first)) {
          navigate('/local-markdown?' + new URLSearchParams({ file: first.path }))
        } else {
          void localMarkdown.openDefault(first.path).then(action => {
            if (action === 'revealed') toast('可执行文件已在文件资源管理器中定位')
          }).catch(e => toast(String(e)))
        }
      })).catch(() => undefined)
    return () => { alive = false; void listener.then(stop => stop?.()) }
  }, [nativeDesktop, navigate, setLocalFolder, toast])

  async function doCreateFolder() {
    const name = folderName.trim()
    if (!name) return
    const f = await createFolder(name, undefined, folderParentId || undefined)
    setFolderDialog(null)
    setFolderParam(f.id)
    toast(`已创建「${f.name}」`)
  }

  const { state: importState, run: runImport } = useAsyncButton({ successHoldMs: 900 })

  /** 正在导入的文件：卡片先出现，进度在卡片上走（大 PDF 算指纹要好几百毫秒） */
  const [pending, setPending] = useState<{ id: string; name: string; progress?: ImportProgress }[]>([])

  const onImport = async (files: FileList | null) => {
    if (!files?.length) return
    let added = 0
    let dup = 0
    let failed = 0
    const list = Array.from(files)
    const jobs = list.map((f, i) => ({ id: Date.now() + '-' + i, name: f.name }))
    setPending(jobs)
    const targetFolderId = activeFolder && folders.some((f) => f.id === activeFolder) ? activeFolder : undefined
    try {
      await runImport(async () => {
        for (const [i, file] of list.entries()) {
          const jobId = jobs[i].id
          try {
            const r = await importDoc(file, progress => {
              setPending(items => items.map(item => item.id === jobId ? { ...item, progress } : item))
            })
            if (targetFolderId && !r.duplicated) await setDocFolder(r.doc.id, targetFolderId)
            else if (activeFolder === STARRED_VIEW && !r.duplicated) await updateDocMeta(r.doc.id, { starred: true })
            if (r.duplicated) dup++
            else added++
          } catch {
            failed++
            toast(`「${file.name}」导入失败`)
          } finally {
            setPending((p) => p.filter((x) => x.id !== jobId))
          }
        }
        if (added) toast(`已导入 ${added} 个文档${dup ? `，${dup} 个重复已跳过` : ''}`)
        else if (dup) toast('文档已存在（内容相同），无需重复导入')
        if (!added && failed) throw new Error('导入失败')
      })
    } catch {
      /* 失败态已由按钮呈现 */
    } finally {
      setPending([])
    }
  }

  const hasFilters = kindFilter !== 'all' || statusFilter !== 'all' || !!tagFilter || !!query.trim()
  const isUserFolder = folders.some((f) => f.id === activeFolder)
  const linked = nativeDesktop ? {
    paths: activeLocal && !linkedPaths.includes(activeLocal) ? [...linkedPaths, activeLocal] : linkedPaths,
    active: activeLocal,
    onPick: setLocalFolder,
    onAdd: () => { void addLinkedFolder() },
  } : undefined
  const hasOptions = kindFilter !== 'all' || statusFilter !== 'all' || !!tagFilter || sortBy !== 'recent'
  const requestFolderDelete = () => setFolderToDelete(folders.find((f) => f.id === activeFolder) ?? null)

  const filters = (compact: boolean) => (
    <DocsFilterControls
      compact={compact}
      desktop={desktop}
      kindFilter={kindFilter}
      onKindChange={setKindFilter}
      statusFilter={statusFilter}
      onStatusChange={setStatusFilter}
      tagFilter={tagFilter}
      onTagChange={setTagFilter}
      allTags={allTags}
      sortBy={sortBy}
      onSortChange={setSortBy}
      hasOptions={hasOptions}
      hasFilters={hasFilters}
      onReset={(clearKeyword) => {
        setKindFilter('all')
        setStatusFilter('all')
        setTagFilter('')
        setSortBy('recent')
        if (clearKeyword) setKeyword('')
      }}
      visibleCount={visibleDocs.length}
      selectMode={selectMode}
      onToggleSelectMode={toggleSelectMode}
      viewMode={viewMode}
      onSwitchViewMode={switchViewMode}
    />
  )

  const moveToTrash = async (doc: Doc) => {
    try {
      await deleteDoc(doc)
      toast(`已将「${doc.title}」移入回收站`, {
        label: '撤销',
        run: () => {
          void restoreDoc(doc.id).then(() => toast('文档已恢复')).catch(() => toast('恢复失败，请重试'))
        },
      })
    } catch {
      toast('移入回收站失败，请重试')
    }
  }

  return (
    <DocDragWorkspace docs={docs} onDrop={async (doc, target) => {
      try {
        if (target === TRASH_FOLDER) await moveToTrash(doc)
        else if (folders.some(f => f.id === target)) {
          await setDocFolder(doc.id, target)
          toast('已移动到文件夹')
        }
      } catch { toast('移动失败，请重试') }
    }}>
    <div className="mx-auto flex w-full max-w-[1500px] flex-col gap-4 px-4 pb-28 pt-3 md:px-6 md:pt-4 lg:pb-14 xl:px-8 cascade">
      <div className="hidden grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-3 lg:grid">
        <h1 className="whitespace-nowrap text-3xl font-semibold leading-tight tracking-tight">文档工作站</h1>
        <div className="relative flex w-full min-w-0 max-w-72 items-center justify-self-end">
          <Search size={16} className="pointer-events-none absolute left-3 text-on-surface-2/80" aria-hidden />
          <input
            value={keyword}
            onChange={(e) => setKeyword(e.target.value)}
            placeholder={activeLocal ? '搜索文件名…' : '搜索标题、作者、标签、批注或全文…'}
            aria-label="搜索文档"
            className={cn(
              'h-9 w-full min-w-0 pl-9 rounded-md bg-surface border border-outline shadow-[var(--elev-card)] text-caption outline-none transition-colors focus:border-primary/60',
              keyword ? 'pr-8' : 'pr-3.5',
            )}
          />
          {keyword && (
            <button
              type="button"
              aria-label="清空文档搜索"
              onClick={() => setKeyword('')}
              className="absolute right-2 grid place-items-center size-5 rounded-full text-on-surface-2 hover:bg-surface-3 hover:text-on-surface cursor-pointer"
            >
              <X size={16} />
            </button>
          )}
        </div>
        <div className="flex items-center gap-1 whitespace-nowrap xl:gap-2">
          {nativeDesktop && <Button size="sm" onClick={() => navigate('/local-markdown')}><FolderOpen size={16} /> 本地文档</Button>}
          <Button size="sm" onClick={() => navigate('/docs/new')}>
            <PenLine size={16} /> 写文档
          </Button>
          <Button variant="primary" size="sm" state={importState} onClick={() => fileRef.current?.click()}>
            <Import size={16} /> 导入
          </Button>
        </div>
      </div>

      {/* 平板（md..lg 无顶栏时）显示页面标题；手机端已统一由 TopBar 显示「文档工作站」 */}
      <h1 className="hidden md:block lg:hidden text-2xl font-bold leading-tight tracking-tight">文档工作站</h1>
      <div className="lg:hidden flex items-center gap-2">
        <div className="relative flex-1 min-w-0">
          <Search size={16} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-on-surface-2/75" aria-hidden />
          <input
            value={keyword}
            onChange={(e) => setKeyword(e.target.value)}
            placeholder={activeLocal ? '搜索文件名…' : '搜索标题、批注或全文…'}
            aria-label="搜索文档"
            className={cn(
              'w-full h-10 pl-9 rounded-md bg-surface/95 border border-outline shadow-[var(--elev-card)] text-sm outline-none focus:border-primary/60',
              keyword ? 'pr-9' : 'pr-3',
            )}
          />
          {keyword && (
            <button
              type="button"
              aria-label="清空文档搜索"
              onClick={() => setKeyword('')}
              className="absolute right-2 top-1/2 -translate-y-1/2 grid place-items-center size-6 rounded-full text-on-surface-2 hover:bg-surface-3 hover:text-on-surface cursor-pointer"
            >
              <X size={16} />
            </button>
          )}
        </div>
        {!inTrash && !activeLocal && (
          <button type="button" aria-label="筛选文档" aria-haspopup="dialog" onClick={() => setFiltersOpen(true)}
            className="relative grid place-items-center shrink-0 size-10 rounded-md border border-outline bg-surface/95 shadow-[var(--elev-card)] text-on-surface cursor-pointer">
            <SlidersHorizontal size={16} />
            {hasOptions && <span aria-hidden className="absolute top-1.5 right-1.5 size-2 rounded-full bg-primary" />}
          </button>
        )}
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <button type="button" aria-label="更多文档操作" className="grid place-items-center shrink-0 size-10 rounded-md border border-outline bg-surface/95 shadow-[var(--elev-card)] text-on-surface-2 hover:text-on-surface cursor-pointer">
              <MoreHorizontal size={20} />
            </button>
          </DropdownMenuTrigger>
          <MenuContent>
            {!inTrash && !activeLocal && visibleDocs.length > 0 && (
              <MenuItem active={selectMode} onSelect={toggleSelectMode}>
                <CheckSquare size={16} />{selectMode ? '退出批量管理' : '批量管理文档'}
              </MenuItem>
            )}
            <MenuItem onSelect={() => openCreateFolder()}><FolderPlus size={16} />新建文件夹</MenuItem>
            {isUserFolder && <MenuItem onSelect={requestFolderDelete}><Trash2 size={16} />删除文件夹</MenuItem>}
            {nativeDesktop && <MenuItem onSelect={() => navigate('/local-markdown')}><FolderOpen size={16} />本地文档</MenuItem>}
            <MenuSeparator />
            <MenuItem active={inTrash} onSelect={() => setFolderParam(TRASH_FOLDER)}><Trash2 size={16} />回收站{trashCount > 0 ? ` (${trashCount})` : ''}</MenuItem>
            <div role="presentation" className="hidden md:contents"><MenuItem onSelect={() => navigate('/settings')}><Settings2 size={16} />设置</MenuItem></div>
          </MenuContent>
        </DropdownMenu>
      </div>

      <div className="flex items-start gap-4">
        <FolderTree
          folders={folders}
          counts={folderCounts}
          allCount={docs.length}
          starredCount={starredCount}
          trashCount={trashCount}
          active={activeFolder}
          linked={linked}
          onPick={setFolderParam}
          onCreate={openCreateFolder}
          onDelete={requestFolderDelete}
        />

        <div className="flex-1 min-w-0 flex flex-col gap-3.5">
          <FolderStripMobile
            folders={folders}
            counts={folderCounts}
            allCount={docs.length}
            starredCount={starredCount}
            activeFolder={activeFolder}
            linked={linked}
            onPick={setFolderParam}
          />

          {activeLocal ? <LinkedLocalFolder key={activeLocal} directory={activeLocal} sub={activeLocalSub} query={query} onSelect={setLocalFolder} onSubChange={setLocalSub} /> : inTrash ? <><Button size="sm" className="self-start" onClick={() => setFolderParam(null)}>返回全部</Button><DocTrash /></> : <>
          {desktop && docs.length > 0 && filters(false)}

          {selectMode && (
            <DocsBatchBar
              selectedCount={selectedDocs.length}
              visibleCount={visibleDocs.length}
              allSelected={visibleDocs.length > 0 && visibleDocs.every((d) => selectedIds.has(d.id))}
              onToggleSelectAll={toggleSelectAllVisible}
              onOpenMove={() => setBatchMoveOpen(true)}
              onOpenTag={() => setBatchTagOpen(true)}
              onCopyCitation={(style) => void runBatchCopyCitations(style)}
              onTrash={() => void runBatchTrash()}
              onExit={toggleSelectMode}
            />
          )}

          {annotationHits.length > 0 && (
            <DocsAnnotationHits hits={annotationHits} onNavigate={navigate} />
          )}

          {pending.length > 0 && (
            <div className="grid gap-3 [grid-template-columns:repeat(auto-fill,minmax(260px,1fr))]">
              {pending.map((p) => <ImportingCard key={p.id} name={p.name} progress={p.progress} />)}
            </div>
          )}

          <section tabIndex={-1} data-main-start aria-label="文档列表">
          {docsLive === undefined ? (
            <div className="grid gap-3 [grid-template-columns:repeat(auto-fill,minmax(260px,1fr))]">
              {Array.from({ length: 6 }).map((_, i) => <DocCardSkeleton key={i} />)}
            </div>
          ) : docs.length === 0 && pending.length === 0 && !isUserFolder ? (
            <EmptyState
              icon={IconDocs}
              title="文档库还是空的"
              hint="导入 PDF、EPUB、Word、PPT、Markdown、TXT 或单文件 HTML。HTML 可以播放动画和运行交互演示。"
            >
              <div className="flex gap-2 justify-center">
                <Button variant="primary" size="sm" className="rounded-sm" onClick={() => navigate('/docs/new')}>
                  <PenLine size={16} /> 写文档
                </Button>
                <Button variant="outline" size="sm" className="rounded-sm" onClick={() => fileRef.current?.click()}>
                  <Import size={16} /> 选择文件
                </Button>
              </div>
            </EmptyState>
          ) : visibleDocs.length === 0 ? (
            hasFilters ? (
              <EmptyState icon={Search} title="没有匹配的文档" hint="调整格式/状态/标签筛选，或换个关键词试试（全文搜索需 2 个字符以上）。" />
            ) : (
              <EmptyState
                icon={IconDocs}
                title={
                  isUserFolder
                    ? '这个文件夹还是空的'
                    : activeFolder === STARRED_VIEW
                      ? '还没有星标文档'
                      : '没有可显示的文档'
                }
                hint={isUserFolder
                  ? desktop ? '把文档拖进此文件夹，或在这里直接导入。' : '选择要放入此文件夹的文件。'
                  : activeFolder === STARRED_VIEW ? '给文档加星标后，会在这里显示。' : undefined}
              >
                {isUserFolder && <Button variant="primary" size="sm" state={importState} onClick={() => fileRef.current?.click()}><Import size={16} />导入到此文件夹</Button>}
              </EmptyState>
            )
          ) : desktop && viewMode === 'table' ? (
            <DocsTable
              rows={visibleDocs.map((d) => ({
                doc: d,
                hit: keyword.trim().length >= 2 ? textHits[d.hash] : undefined,
              }))}
              folders={folders}
              progressMap={progressMap}
              annCountByHash={annCountByHash}
              selectable={selectMode}
              selectedIds={selectedIds}
              onToggleSelect={toggleSelectId}
              onToggleSelectAll={toggleSelectAllVisible}
              onOpen={(d, hit) =>
                morphOpen(
                  () => document.getElementById(`doc-${d.id}`),
                  () => navigate(hit ? docHitPath(d, hit.seg, query.trim()) : docPath({ docId: d.id })),
                )
              }
              onRead={(d) => navigate(docPath({ docId: d.id }))}
              onEdit={(d) => navigate(`/docs/edit/${d.id}`)}
              onShare={(d) => {
                void getDocBlob(d.hash).then(async (blob) => {
                  if (!blob) { toast('文件本体没找到，可能被系统清理了'); return }
                  const msg = await shareMarkdown(d.title, await readDocumentText(blob))
                  if (msg) toast(msg)
                }).catch(() => toast('分享失败，请重试'))
              }}
              onMove={(d) => { setFolderName(''); setFolderDialog({ mode: 'move', doc: d }) }}
              onToggleStar={toggleStar}
              onEditMeta={(d) => setMetaDoc(d)}
              onOpenCitation={setCitationDoc}
              onTrash={(d) => void moveToTrash(d)}
            />
          ) : (
            <DocsGrid docs={visibleDocs} showSnippets={keyword.trim().length >= 2}
              renderCard={(d, compact) => {
                const hit = keyword.trim().length >= 2 ? textHits[d.hash] : undefined
                return (
                  <DocDragItem key={d.id} doc={d}><DocCard
                    doc={d}
                    pct={Math.round((progressMap[d.hash]?.progressPct ?? 0) * 100)}
                    hit={hit}
                    compact={compact}
                    selectable={selectMode}
                    selected={selectedIds.has(d.id)}
                    onToggleSelect={() => toggleSelectId(d.id)}
                    onOpen={() =>
                      morphOpen(
                        () => document.getElementById(`doc-${d.id}`),
                        () => navigate(hit ? docHitPath(d, hit.seg, query.trim()) : docPath({ docId: d.id })),
                      )
                    }
                    onRead={() => navigate(docPath({ docId: d.id }))}
                    onEdit={d.kind === 'md' ? () => navigate(`/docs/edit/${d.id}`) : undefined}
                    onToggleStar={() => toggleStar(d)}
                    onEditMeta={() => setMetaDoc(d)}
                    onOpenCitation={() => setCitationDoc(d)}
                    onMove={() => { setFolderName(''); setFolderDialog({ mode: 'move', doc: d }) }}
                    onTrash={() => void moveToTrash(d)}
                  /></DocDragItem>
                )
              }}
            />
          )}
          </section>
          </>}
        </div>
      </div>

      <DocsBatchDialogs
        selectedCount={selectedDocs.length}
        folders={folders}
        batchMoveOpen={batchMoveOpen}
        onBatchMoveOpenChange={setBatchMoveOpen}
        onRunBatchMove={(fid, label) => void runBatchMove(fid, label)}
        batchTagOpen={batchTagOpen}
        onBatchTagOpenChange={setBatchTagOpen}
        batchTagInput={batchTagInput}
        onBatchTagInputChange={setBatchTagInput}
        onRunBatchAddTag={() => void runBatchAddTag()}
      />

      <Sheet open={filtersOpen} onOpenChange={setFiltersOpen} title="筛选文档" compact>
        {filters(true)}
      </Sheet>
      {citationDoc && <CitationDialog doc={citationDoc} onClose={() => setCitationDoc(null)} />}
      {!inTrash && (
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <button type="button" aria-label="添加文档"
              className="mobile-actions-offset press btn-primary-glow lg:hidden fixed md:bottom-6 right-[calc(.85rem+var(--safe-right))] z-30 grid place-items-center size-12 rounded-full bg-primary-action text-on-primary-action cursor-pointer">
              <Plus size={24} strokeWidth={2.2} />
            </button>
          </DropdownMenuTrigger>
          <MenuContent>
            <MenuItem onSelect={() => navigate('/docs/new')}><PenLine size={16} />写文档</MenuItem>
            <MenuItem onSelect={() => fileRef.current?.click()}><Import size={16} />导入文档</MenuItem>
          </MenuContent>
        </DropdownMenu>
      )}

      <input
        ref={fileRef}
        type="file"
        multiple
        accept=".pdf,.md,.markdown,.txt,.epub,.docx,.pptx,.html,.htm,text/html"
        className="hidden"
        onChange={(e) => {
          void onImport(e.target.files)
          e.target.value = ''
        }}
      />

      <DocsDialogs
        folders={folders}
        folderCounts={folderCounts}
        folderDialog={folderDialog}
        folderName={folderName}
        onFolderNameChange={setFolderName}
        folderParentId={folderParentId}
        onFolderParentIdChange={setFolderParentId}
        onCloseFolderDialog={() => setFolderDialog(null)}
        onCreateFolder={() => void doCreateFolder()}
        onMoveDoc={(d, fid, fname) => {
          setFolderDialog(null)
          void setDocFolder(d.id, fid).then(() => toast(fname ? `已移到「${fname}」` : '已移回未分类'))
        }}
        folderToDelete={folderToDelete}
        onCloseFolderToDelete={() => setFolderToDelete(null)}
        onConfirmDeleteFolder={(f) => {
          setFolderToDelete(null)
          void deleteFolder(f.id).then(() => {
            if (activeFolder === f.id) setFolderParam(null)
            toast('文件夹已删除')
          })
        }}
        metaDoc={metaDoc}
        onCloseMetaDoc={() => setMetaDoc(null)}
        onMetaSaved={(msg) => toast(msg)}
      />
    </div>
    </DocDragWorkspace>
  )
}

/** 手机「＋」菜单里的一项 */
