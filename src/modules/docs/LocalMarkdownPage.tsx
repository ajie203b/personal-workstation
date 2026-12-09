import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { useNavigate, useSearchParams } from 'react-router'
import {
  ArrowLeft,
  ArrowUp,
  Check,
  ChevronRight,
  ExternalLink,
  FileText,
  Folder,
  FolderInput,
  FolderOpen,
  ListTree,
  MessageSquareText,
  PanelLeftClose,
  PanelLeftOpen,
  PenLine,
  RefreshCw,
  Search,
  Settings2,
  X,
} from 'lucide-react'
import { isMainWindow, isTauri } from '@/lib/native'
import {
  displayPath,
  fileName,
  isLocalPreviewable,
  isPathInside,
  localFileKind,
  localLink,
  localMarkdown,
  normalizePathForCompare,
  parentPath,
  parseLocalFileUri,
  relativePathFrom,
  sortLocalEntries,
  type LocalDocument,
  type LocalEntry,
  type LocalFolder,
  type LocalLinkResolution,
} from '@/lib/localMarkdown'
import { openExternal } from '@/lib/links'
import { cn } from '@/lib/cn'
import { useUi } from '@/stores/ui'
import { useThemeEffect } from '@/shared/theme'
import { useDocumentPrintTitle } from '@/lib/printDocument'
import { registerUnsavedGuard } from '@/lib/unsavedGuard'
import { LocalReadingPane } from './LocalReadingPane'
import { LocalFileIcon } from './LocalFileIcon'
import { LocalRichEditor } from './LocalRichEditor'
import { LocalFilePreview, LocalTextEditor } from './LocalFilePreview'
import { ImageLightbox, prepareMarkdown, type PreparedMarkdown } from './MdReader'
import { normalizeWikiTitle } from './wikiLinks'
import { Button, useAsyncButton } from '@/shared/ui/Button'
import { Dialog } from '@/shared/ui/Sheet'
import type { JumpTarget } from './reader/useReadingPosition'
import { captureLocalPosition, restoreLocalPosition, type LocalScrollPosition } from './localScrollPosition'
import type { FlowTocItem } from './flowDoc'
import { TocList } from './reader/ReaderPanels'

const iconButton = 'grid h-9 w-9 shrink-0 place-items-center rounded-lg text-on-surface-2 hover:bg-surface-3 focus-visible:outline-primary cursor-pointer'
const emptyHeadings: PreparedMarkdown['headings'] = []
const slugHyphen = (text: string) => text.trim().toLowerCase().replace(/[^\w\u3400-\u9fff]+/g, '-').replace(/^-|-$/g, '')
const slugGithub = (text: string) => text.trim().toLowerCase().replace(/[^\w\u3400-\u9fff\s-]+/g, '').replace(/\s+/g, '-')

async function hydrateDocument(doc: LocalDocument | null): Promise<LocalDocument | null> {
  if (!doc) return null
  if (doc.binary && !doc.base64 && !doc.bytes && typeof localMarkdown.readBinary === 'function') {
    const bytes = await localMarkdown.readBinary(doc.path)
    return { ...doc, bytes }
  }
  return doc
}

function LocalImage({
  src,
  alt,
  file,
  refresh,
  openLightbox,
}: {
  src?: string
  alt?: string
  file: string
  refresh: number
  openLightbox?: (src: string, alt: string) => void
}) {
  const relative = useMemo(() => src ? localLink(file, src) : null, [file, src])
  const [image, setImage] = useState('')
  const [error, setError] = useState('')
  useEffect(() => {
    let alive = true
    setImage(''); setError('')
    if (relative) void localMarkdown.image(relative.path).then(value => { if (alive) setImage(value) }).catch(() => { if (alive) setError('本地图片无法读取') })
    return () => { alive = false }
  }, [relative, refresh])
  const url = relative ? image : src && /^(https?:|data:image\/)/i.test(src) ? src : ''
  if (!url) return <span className="text-sm text-on-surface-2">{error || alt || '加载图片…'}</span>
  return (
    <img
      src={url}
      alt={alt ?? ''}
      loading="lazy"
      onClick={() => openLightbox?.(url, alt ?? '')}
      className={cn('max-w-full rounded-md border border-outline/40', openLightbox && 'cursor-zoom-in')}
    />
  )
}

interface PendingLinkGrant {
  resolution: LocalLinkResolution
  hash: string
  persistLink: boolean
}

/** Reads and edits original files in place; annotations and tasks still link into the document library. */
export function LocalMarkdownPage() {
  useThemeEffect()
  const navigate = useNavigate()
  const [params, setParams] = useSearchParams()
  const file = params.get('file') ?? ''
  const initialFolder = params.get('folder') ?? ''
  const linkedDirectory = params.get('linked') ?? ''
  const [folder, setFolder] = useState<LocalFolder | null>(null)
  const [doc, setDoc] = useState<LocalDocument | null>(null)
  const kind = doc ? localFileKind(doc.path) : undefined
  const mainWindow = isMainWindow()
  const editable = kind === 'md' || kind === 'text' || kind === 'html'
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(false)
  const [sideOpen, setSideOpen] = useState(true)
  const [tab, setTab] = useState<'files' | 'outline'>('files')
  const [sideFilter, setSideFilter] = useState('')
  const [linkGrant, setLinkGrant] = useState<PendingLinkGrant | null>(null)
  const [granting, setGranting] = useState(false)
  const [directLightbox, setDirectLightbox] = useState<{ src: string; alt: string; scale: number } | null>(null)

  const docMarkdown = doc?.markdown
  const prepared = useMemo(() => kind === 'md' && docMarkdown != null ? prepareMarkdown(docMarkdown) : undefined, [kind, docMarkdown])
  const outlineScroll = useRef<HTMLDivElement>(null)
  const [flowOutline, setFlowOutline] = useState<{ key: string; items: FlowTocItem[] }>()
  const [mdOutline, setMdOutline] = useState<{ key: string; headings: PreparedMarkdown['headings'] }>()
  const [activeFlowAnchor, setActiveFlowAnchor] = useState('')
  const outlineKey = doc ? `${doc.path}:${doc.version}` : ''
  const renderedHeadings = mdOutline?.key === outlineKey ? mdOutline.headings : undefined
  const headings = renderedHeadings ?? prepared?.headings ?? emptyHeadings
  const onMdOutline = useCallback((headings: PreparedMarkdown['headings']) => setMdOutline({ key: outlineKey, headings }), [outlineKey])
  const onFlowOutline = useCallback((items: FlowTocItem[]) => {
    setFlowOutline({ key: outlineKey, items })
  }, [outlineKey])
  const localToc = useMemo(() => flowOutline?.key === outlineKey
    ? flowOutline.items.map((item) => ({ ...item, page: (item.segIdx ?? 0) + 1 })) : [], [flowOutline, outlineKey])
  const [jump, setJump] = useState<JumpTarget | null>(null)
  const refresh = useAsyncButton()
  const refreshLock = useRef(false)
  const [picking, setPicking] = useState(false)
  const [imageRefresh, setImageRefresh] = useState(0)
  const [settings, setSettings] = useState(false)
  const [annotationsOpen, setAnnotationsOpen] = useState(false)
  const readerScroll = useRef<HTMLDivElement>(null)
  const editorScroll = useRef<HTMLElement | null>(null)
  const [trail, setTrail] = useState<{ params: URLSearchParams; position?: LocalScrollPosition }[]>([])
  const [readerPosition, setReaderPosition] = useState<LocalScrollPosition>()
  const editPosition = useRef<LocalScrollPosition>()
  const current = useRef<LocalDocument | null>(null)
  const folderRef = useRef<LocalFolder | null>(null)
  folderRef.current = folder
  const viewDir = useRef('')
  const folderRequest = useRef(0)
  const choosingFolder = useRef(false)
  const pendingAnchor = useRef('')
  const canonicalLoadedRef = useRef('')
  const toast = useUi(s => s.toast)

  // 编辑直接写回原文件：草稿与最后落盘版本分开存，外部改动靠版本号冲突保护
  const [editing, setEditing] = useState(false)
  const [draft, setDraft] = useState('')
  const [saveState, setSaveState] = useState<'saved' | 'unsaved' | 'saving' | 'error'>('saved')
  const [conflict, setConflict] = useState(false)
  const editingRef = useRef(false)
  const draftRef = useRef('')
  const saveChain = useRef(Promise.resolve(true))
  const saveStateRef = useRef<'saved' | 'unsaved' | 'saving' | 'error'>('saved')
  const updateSaveState = useCallback((value: 'saved' | 'unsaved' | 'saving' | 'error') => { saveStateRef.current = value; setSaveState(value) }, [])

  const capturePosition = useCallback(() => {
    const view = editingRef.current ? editorScroll.current : readerScroll.current
    return view ? captureLocalPosition(view, view.querySelector('.md-body')) : undefined
  }, [])

  const docPath = doc?.path
  useLayoutEffect(() => {
    if (!readerPosition || !docPath || docPath !== file || editing || loading) return
    const frame = requestAnimationFrame(() => {
      const view = readerScroll.current
      if (view) restoreLocalPosition(view, readerPosition, view.querySelector('.md-body'))
    })
    return () => cancelAnimationFrame(frame)
  }, [readerPosition, docPath, file, editing, loading])

  useEffect(() => {
    if (!directLightbox) return
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setDirectLightbox(null) }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [directLightbox])

  const saveDraft = useCallback((force = false, target?: LocalDocument): Promise<boolean> => {
    const original = target ?? current.current
    const text = draftRef.current
    const run = saveChain.current.then(async () => {
      const cur = current.current?.path === original?.path ? current.current : original
      if (!cur) return false
      if (text === cur.markdown) { if (draftRef.current === text) updateSaveState('saved'); return draftRef.current === text }
      updateSaveState('saving')
      try {
        const next = await localMarkdown.write(cur.path, text, force ? undefined : cur.version)
        if (current.current?.path === next.path) { current.current = next; setDoc(next) }
        setConflict(false)
        updateSaveState(draftRef.current === text ? 'saved' : 'unsaved')
        return draftRef.current === text
      } catch (e) {
        const message = String(e)
        updateSaveState('error')
        if (message.includes('文件已被外部修改')) {
          setConflict(true)
          if (!editingRef.current) toast('上一份文件的草稿未保存：' + message)
        } else toast('保存失败：' + message)
        return false
      }
    })
    saveChain.current = run.catch(() => false)
    return run
  }, [toast, updateSaveState])

  useEffect(() => {
    if (!editing) return
    return registerUnsavedGuard(proceed => {
      if (saveStateRef.current === 'saved') return false
      void saveDraft().then(saved => { if (saved) proceed() })
      return true
    }, navigate)
  }, [editing, navigate, saveDraft])

  const startEditing = () => {
    if (!doc) return
    editPosition.current = capturePosition()
    setAnnotationsOpen(false)
    draftRef.current = doc.markdown
    setDraft(doc.markdown)
    updateSaveState('saved')
    setConflict(false)
    editingRef.current = true
    setEditing(true)
  }
  const finishEditing = async () => {
    if (await saveDraft()) {
      setReaderPosition(capturePosition())
      setJump(null)
      editingRef.current = false
      setEditing(false)
    }
  }
  const reloadExternal = async () => {
    const cur = current.current
    if (!cur) return
    const draftAtStart = draftRef.current
    try {
      const next = await hydrateDocument(await localMarkdown.read(cur.path))
      if (!next || current.current !== cur || draftRef.current !== draftAtStart) return
      current.current = next
      setDoc(next)
      draftRef.current = next.markdown
      setDraft(next.markdown)
      updateSaveState('saved')
      setConflict(false)
      setError('')
    } catch (e) { setError(String(e)) }
  }

  useEffect(() => {
    if (!editing || conflict || saveState !== 'unsaved') return
    const timer = window.setTimeout(() => void saveDraft(), 600)
    return () => window.clearTimeout(timer)
  }, [editing, conflict, saveState, draft, saveDraft])

  useEffect(() => {
    if (!editing) return
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') { e.preventDefault(); void saveDraft() }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [editing, saveDraft])

  useEffect(() => {
    if (!editing || saveState === 'saved') return
    const guard = (e: BeforeUnloadEvent) => { e.preventDefault() }
    window.addEventListener('beforeunload', guard)
    return () => window.removeEventListener('beforeunload', guard)
  }, [editing, saveState])

  // 点 X / Alt+F4 退出：先把草稿写回原文件再关窗；保存失败（如外部冲突）则留在窗口里处理
  useEffect(() => {
    if (!isTauri()) return
    let alive = true
    let closing = false
    let unlisten: (() => void) | undefined
    void import('@tauri-apps/api/window').then(async m => {
      const win = m.getCurrentWindow()
      const stop = await win.onCloseRequested(event => {
        if (!alive || closing) return
        const cur = current.current
        if (!editingRef.current || !cur || (saveStateRef.current === 'saved' && draftRef.current === cur.markdown)) return
        event.preventDefault()
        closing = true
        void saveDraft(false, cur).then(ok => {
          if (ok) void win.destroy()
          else { closing = false; toast('修改尚未保存，已留在窗口中：处理后会自动保存，再关闭即可') }
        })
      })
      if (!alive) stop()
      else unlisten = stop
    }).catch(() => undefined)
    return () => { alive = false; unlisten?.() }
  }, [saveDraft, toast])

  const goToAnchor = useCallback((id: string) => {
    if (kind === 'pdf') {
      const fromQuery = new URLSearchParams(id).get('page')
      const fromShort = /^p(?:age)?[=-]?(\d+)$/i.exec(id)?.[1]
      const page = fromQuery ?? fromShort
      if (page && /^\d+$/.test(page) && Number(page) > 0) {
        setJump({ anchor: 'p' + page, ts: Date.now() })
      }
      return
    }
    if (kind === 'html') {
      const anchors = readerScroll.current?.querySelectorAll('[id], a[name]') ?? []
      Array.from(anchors).find(el => el.id === id || el.getAttribute('name') === id)?.scrollIntoView({ block: 'start' })
      return
    }
    const lower = id.toLowerCase()
    const target = headings.find(h => 'b' + h.blockIdx === id || slugHyphen(h.text) === lower || slugGithub(h.text) === lower)
    if (target) setJump({ anchor: 'b' + target.blockIdx, ts: Date.now() })
  }, [kind, headings])

  const effectiveLinkedRoot = linkedDirectory || folder?.linkedRoot || ''

  const goFile = useCallback(async (path: string, hash = '', explicitLinkedRoot?: string) => {
    if (normalizePathForCompare(path) === normalizePathForCompare(file)) { if (hash) goToAnchor(hash); return }
    if (editingRef.current && !(await saveDraft())) return
    const position = capturePosition()
    setTrail(prev => [...prev, { params: new URLSearchParams(params), position }])
    setReaderPosition(undefined)
    pendingAnchor.current = hash
    setJump(null)
    editingRef.current = false
    setEditing(false)
    const rootCandidate = explicitLinkedRoot ?? effectiveLinkedRoot
    const nextParams: Record<string, string> = { file: path }
    if (rootCandidate && isPathInside(path, rootCandidate)) nextParams.linked = rootCandidate
    setParams(nextParams, { replace: true })
  }, [setParams, file, saveDraft, goToAnchor, params, capturePosition, effectiveLinkedRoot])

  const browse = useCallback(async (path: string, from?: string) => {
    const request = ++folderRequest.current
    try {
      const next = from ? await localMarkdown.navigate(from, path) : await localMarkdown.list(path)
      if (request !== folderRequest.current) return
      viewDir.current = next.directory
      setFolder(next)
      setSideFilter('')
      setError('')
    } catch (e) { if (request === folderRequest.current) setError(String(e)) }
  }, [])

  const folderAction = async (action: () => Promise<void>) => {
    if (choosingFolder.current) return
    choosingFolder.current = true
    setPicking(true)
    try { await action() } catch (e) { setError(String(e)) }
    finally { choosingFolder.current = false; setPicking(false) }
  }

  const pick = async (directory: boolean) => {
    await folderAction(async () => {
      const path = await localMarkdown.pick(directory)
      if (!path) return
      if (!directory) await goFile(path)
      else if (file) await browse(path)
      else setParams({ folder: path })
    })
  }

  const browseAdjacent = (target: string) => folder && folderAction(() => browse(target, folder.directory))

  const openInWorkstation = useCallback(async (rootDir: string, currentDir?: string) => {
    const search = new URLSearchParams({ local: rootDir })
    if (currentDir && isPathInside(currentDir, rootDir)) {
      const rel = relativePathFrom(rootDir, currentDir)
      if (rel) search.set('sub', rel)
    }
    const route = '/docs?' + search.toString()
    if (mainWindow) {
      navigate(route)
    } else if (typeof localMarkdown.focusMain === 'function') {
      await localMarkdown.focusMain(route)
    } else {
      navigate(route)
    }
  }, [mainWindow, navigate])

  const linkFolder = () => folder && folderAction(async () => {
    if (editingRef.current && !(await saveDraft())) return
    const targetRoot = folder.linkedRoot || folder.directory
    if (!folder.linked && !folder.linkedRoot) {
      await localMarkdown.setLinked(folder.directory, true)
      setFolder(prev => prev ? { ...prev, linked: true, linkedRoot: prev.directory } : prev)
    }
    await openInWorkstation(targetRoot, folder.directory)
  })

  // 监听操作系统级拖放事件（文件或文件夹）
  useEffect(() => {
    if (!isTauri()) return
    let alive = true
    const listener = import('@tauri-apps/api/window').then(({ getCurrentWindow }) =>
      getCurrentWindow().listen<LocalEntry[]>('kairos-files-dropped', ({ payload }) => {
        if (!alive || !Array.isArray(payload) || !payload.length) return
        const first = payload[0]
        if (first.directory) {
          setSideOpen(true)
          setTab('files')
          if (current.current) void browse(first.path)
          else setParams({ folder: first.path }, { replace: true })
        } else if (isLocalPreviewable(first)) {
          void goFile(first.path)
        } else {
          void localMarkdown.openDefault(first.path).then(action => {
            if (action === 'revealed') toast('可执行文件已在文件资源管理器中定位')
          }).catch(e => toast(String(e)))
        }
      })).catch(() => undefined)
    return () => { alive = false; void listener.then(stop => stop?.()) }
  }, [browse, goFile, setParams, toast])

  useEffect(() => {
    if (!isTauri()) return
    ++folderRequest.current
    if (editingRef.current) void saveDraft(false, current.current ?? undefined)
    editingRef.current = false
    setEditing(false)
    setConflict(false)
    updateSaveState('saved')
    if (!file) {
      canonicalLoadedRef.current = ''
      setDoc(null); current.current = null; setLoading(false)
      if (initialFolder) void browse(initialFolder)
      return
    }
    // 规范化路径同步到 URL 后避免触发重复读取
    if (canonicalLoadedRef.current && canonicalLoadedRef.current === file && current.current?.path === file) {
      return
    }
    let alive = true
    const hadPrevious = Boolean(current.current)
    setLoading(true)
    setError('')
    // 不在请求成功前销毁当前文档和侧栏，避免目标越界或不存在时退回空白欢迎页
    void (async () => {
      const targetParent = parentPath(file).replace(/[\\/]+$/, '')
      if (linkedDirectory) {
        const sub = isPathInside(targetParent, linkedDirectory) ? relativePathFrom(linkedDirectory, targetParent) : ''
        const linked = await localMarkdown.openLinked(linkedDirectory, sub || undefined)
        const next = await hydrateDocument(await localMarkdown.read(file))
        if (!next) throw new Error('原文件已移动或不可访问，请在文档工作站重新选择。')
        const nextParent = parentPath(next.path).replace(/[\\/]+$/, '')
        const list = normalizePathForCompare(nextParent) === normalizePathForCompare(linked.directory)
          ? linked
          : await localMarkdown.list(nextParent)
        return { next, list }
      }
      const next = await hydrateDocument(await localMarkdown.read(file))
      const list = await localMarkdown.list(parentPath(next?.path ?? file))
      return { next, list }
    })().then(({ next, list }) => {
      if (!alive) return
      if (next) {
        current.current = next
        canonicalLoadedRef.current = next.path
        setDoc(next)
        if (next.path !== file) {
          const nextParams: Record<string, string> = { file: next.path }
          const root = linkedDirectory || list.linkedRoot || ''
          if (root && isPathInside(next.path, root)) nextParams.linked = root
          setParams(nextParams, { replace: true })
        }
      }
      setFolder(list)
      viewDir.current = list.directory
      setError('')
    }).catch(e => {
      if (!alive) return
      const message = String(e)
      if (hadPrevious && current.current) {
        // 保留当前正在阅读的文档，并回退失败的 URL 参数
        toast(message)
        setError(message)
        setTrail(prev => prev.slice(0, -1))
        pendingAnchor.current = ''
        const prevParams: Record<string, string> = { file: current.current.path }
        const root = linkedDirectory || folderRef.current?.linkedRoot || ''
        if (root && isPathInside(current.current.path, root)) prevParams.linked = root
        canonicalLoadedRef.current = current.current.path
        setParams(prevParams, { replace: true })
      } else {
        setDoc(null); current.current = null
        setFolder(null); viewDir.current = ''
        setError(message)
      }
    }).finally(() => { if (alive) setLoading(false) })
    return () => { alive = false }
  }, [file, initialFolder, linkedDirectory, browse, saveDraft, updateSaveState, setParams, toast])

  // Compare metadata in native code; unchanged files return without loading their contents.
  useEffect(() => {
    if (!file || !isTauri()) return
    let alive = true, checking = false
    const check = async () => {
      const observed = current.current
      if (checking || editingRef.current || document.visibilityState === 'hidden' || observed?.path !== file) return
      checking = true
      try {
        const next = await hydrateDocument(await localMarkdown.read(file, observed.version))
        if (alive && next && !editingRef.current && current.current === observed) {
          current.current = next
          setDoc(next)
          setError('')
        }
      } catch (e) { if (alive) setError(String(e)) }
      finally { checking = false }
    }
    const timer = window.setInterval(() => void check(), 3000)
    const focus = () => { void check(); if (!choosingFolder.current && viewDir.current) void browse(viewDir.current) }
    const onVis = () => { if (document.visibilityState === 'visible') focus() }
    window.addEventListener('focus', focus)
    document.addEventListener('visibilitychange', onVis)
    return () => {
      alive = false
      window.clearInterval(timer)
      window.removeEventListener('focus', focus)
      document.removeEventListener('visibilitychange', onVis)
    }
  }, [file, browse])

  useEffect(() => {
    if (!pendingAnchor.current || doc?.path !== file || loading) return
    if (kind === 'md' && !renderedHeadings) return
    goToAnchor(pendingAnchor.current)
    pendingAnchor.current = ''
  }, [doc, file, loading, goToAnchor, kind, renderedHeadings])

  const refreshDocument = async () => {
    if (refreshLock.current) return
    if (editingRef.current && !(await saveDraft())) return
    const observed = current.current
    const wasEditing = editingRef.current
    const draftAtStart = draftRef.current
    refreshLock.current = true
    await refresh.run(async () => {
      try {
        const [rawNext, nextFolder] = await Promise.all([
          file ? localMarkdown.read(file) : Promise.resolve(null),
          folder ? localMarkdown.list(folder.directory) : Promise.resolve(null),
        ])
        const next = await hydrateDocument(rawNext)
        if (current.current !== observed || editingRef.current !== wasEditing || draftRef.current !== draftAtStart) return
        const changed = next && next.version !== current.current?.version
        if (next && changed) { current.current = next; setDoc(next) }
        if (next && editingRef.current) {
          current.current = next
          draftRef.current = next.markdown
          setDraft(next.markdown)
          updateSaveState('saved')
          setConflict(false)
        }
        if (nextFolder && nextFolder.directory === viewDir.current) setFolder(nextFolder)
        setImageRefresh(v => v + 1)
        setError('')
        toast(changed ? '文档已更新' : '已刷新，当前内容是最新的')
      } catch (e) { setError(String(e)); toast('刷新失败，请重试'); throw e }
    }).catch(() => undefined)
    refreshLock.current = false
  }

  const leavePage = async () => {
    if (editingRef.current && !(await saveDraft())) return
    const previous = trail.at(-1)
    if (!previous) {
      const root = linkedDirectory || folder?.linkedRoot || ''
      if (root) {
        await openInWorkstation(root, folder?.directory)
      } else if (mainWindow) {
        navigate('/docs')
      } else if (typeof localMarkdown.focusMain === 'function') {
        await localMarkdown.focusMain('/docs')
      } else {
        navigate('/docs')
      }
      return
    }
    editingRef.current = false
    setEditing(false)
    pendingAnchor.current = ''
    setJump(null)
    setReaderPosition(previous.position)
    setTrail(prev => prev.slice(0, -1))
    setParams(previous.params, { replace: true })
  }

  useDocumentPrintTitle(docPath ? fileName(docPath) : undefined)

  useEffect(() => {
    if (!isTauri()) return
    const name = docPath ? `${fileName(docPath)} — Kairos` : '本地文档 — Kairos'
    void import('@tauri-apps/api/window').then(m => m.getCurrentWindow().setTitle(name)).catch(() => undefined)
    return () => { void import('@tauri-apps/api/window').then(m => m.getCurrentWindow().setTitle('Kairos')).catch(() => undefined) }
  }, [docPath])

  const openResolvedEntry = useCallback(async (entry: LocalEntry, hash: string, resolvedLinkedRoot?: string | null) => {
    if (entry.directory) {
      setSideOpen(true)
      setTab('files')
      await browse(entry.path)
      return
    }
    if (entry.kind === 'image' && typeof localMarkdown.image === 'function') {
      try {
        const dataUrl = await localMarkdown.image(entry.path)
        setDirectLightbox({ src: dataUrl, alt: entry.name, scale: 1 })
        return
      } catch { /* fall back to full page preview */ }
    }
    if (isLocalPreviewable(entry)) {
      await goFile(entry.path, hash, resolvedLinkedRoot ?? undefined)
      return
    }
    try {
      const action = await localMarkdown.openDefault(entry.path)
      if (action === 'revealed') toast('可执行文件已在文件资源管理器中定位')
    } catch (e) {
      toast(String(e))
    }
  }, [browse, goFile, toast])

  const openLink = useCallback((href: string) => {
    if (href.startsWith('#')) {
      try { goToAnchor(decodeURIComponent(href.slice(1))) } catch { return }
      return
    }
    if (/^(https?:|mailto:|tel:)/i.test(href)) { openExternal(href); return }
    const link = localLink(file, href) ?? parseLocalFileUri(href)
    if (!link) { toast('此链接暂不支持直接打开'); return }
    if (typeof localMarkdown.resolveLink === 'function' && file) {
      void localMarkdown.resolveLink(file, link.path).then(res => {
        if (res.status === 'allowed') {
          void openResolvedEntry(res.entry, link.hash, res.linkedRoot)
        } else {
          setLinkGrant({ resolution: res, hash: link.hash, persistLink: false })
        }
      }).catch(e => {
        toast(String(e))
      })
      return
    }
    if (localFileKind(link.path)) void goFile(link.path, link.hash)
    else toast('此链接的文件格式不受支持')
  }, [file, goFile, goToAnchor, openResolvedEntry, toast])

  const confirmLinkGrant = async (grantScope: 'ancestor' | 'target_dir') => {
    if (!linkGrant || !file || granting) return
    setGranting(true)
    try {
      const { resolution, hash, persistLink } = linkGrant
      await localMarkdown.grantLink(file, resolution.entry.path, grantScope, grantScope === 'ancestor' && persistLink)
      const linkedRoot = grantScope === 'ancestor' && persistLink ? (resolution.commonAncestor ?? undefined) : undefined
      setLinkGrant(null)
      if (linkedRoot) toast(`已关联「${fileName(linkedRoot)}」到文档工作站`)
      await openResolvedEntry(resolution.entry, hash, linkedRoot)
    } catch (e) {
      toast(String(e))
    } finally {
      setGranting(false)
    }
  }

  const openWikiLink = useCallback((target: string) => {
    const wanted = normalizeWikiTitle(target)
    if (!wanted) return
    const localHit = folderRef.current?.entries.find(e => !e.directory && normalizeWikiTitle(e.name) === wanted)
    if (localHit) { void goFile(localHit.path); return }
    const root = folderRef.current?.linkedRoot || folderRef.current?.directory
    if (root && typeof localMarkdown.search === 'function') {
      void localMarkdown.search(root, target).then(hits => {
        const hit = hits.find(e => !e.directory && normalizeWikiTitle(e.name) === wanted)
          ?? hits.find(e => !e.directory && isLocalPreviewable(e))
        if (hit) void goFile(hit.path)
        else toast(`未在当前目录找到「${target}」`)
      }).catch(() => toast(`未在当前目录找到「${target}」`))
      return
    }
    toast(`未在当前目录找到「${target}」`)
  }, [goFile, toast])

  const renderImage = useCallback(
    (src: string | undefined, alt: string | undefined, openLightbox?: (src: string, alt: string) => void) => (
      <LocalImage file={file} src={src} alt={alt} refresh={imageRefresh} openLightbox={openLightbox} />
    ),
    [file, imageRefresh],
  )

  const updateDraft = (text: string) => { draftRef.current = text; setDraft(text); updateSaveState('unsaved') }
  const openWithOtherApp = async () => {
    if (!file) return
    if (editingRef.current && !(await saveDraft())) return
    await localMarkdown.openWith(file).catch(e => toast(String(e)))
  }
  const revealCurrent = async (path?: string, openFolder = false) => {
    const target = path || file || folder?.directory
    if (!target) return
    await localMarkdown.reveal(target, openFolder).catch(e => toast(String(e)))
  }

  const sortedEntries = useMemo(() => {
    if (!folder) return []
    const q = sideFilter.trim().toLocaleLowerCase()
    const list = q ? folder.entries.filter(e => e.name.toLocaleLowerCase().includes(q)) : folder.entries
    return sortLocalEntries(list, 'name')
  }, [folder, sideFilter])

  const sideBreadcrumbs = useMemo(() => {
    if (!folder) return []
    const root = folder.linkedRoot || linkedDirectory
    if (!root || !isPathInside(folder.directory, root)) return []
    const rel = relativePathFrom(root, folder.directory)
    const parts = rel ? rel.split('/').filter(Boolean) : []
    const items: { label: string; path: string }[] = [{ label: fileName(root), path: root }]
    let acc = root.replace(/[\\/]+$/, '')
    const sep = root.includes('\\') ? '\\' : '/'
    for (const part of parts) {
      acc += sep + part
      items.push({ label: part, path: acc })
    }
    return items
  }, [folder, linkedDirectory])

  const onClickSideEntry = (entry: LocalEntry) => {
    if (entry.directory) {
      void browseAdjacent(entry.path)
      return
    }
    if (isLocalPreviewable(entry)) {
      void goFile(entry.path)
      return
    }
    void localMarkdown.openDefault(entry.path).then(action => {
      if (action === 'revealed') toast('可执行文件已在文件资源管理器中定位')
    }).catch(e => toast(String(e)))
  }

  if (!isTauri()) return <div className="p-8 text-on-surface"><h1 className="text-xl font-semibold">本地文档</h1><p className="mt-3 text-on-surface-2">请在 Windows 桌面版中打开本地文件夹。</p><button className="mt-5 text-primary" onClick={() => navigate('/docs')}>返回文档工作站</button></div>

  const headerTitle = file ? fileName(file) : '本地文档'
  const headerTooltip = file ? displayPath(file) : folder ? displayPath(folder.directory) : undefined

  return <div className="local-markdown h-full min-h-0 flex flex-col bg-surface text-on-surface">
    <header className="h-12 shrink-0 flex items-center gap-1 border-b border-outline/70 px-2">
      <button className={iconButton} title={trail.length ? '返回上一份文件' : '返回文档工作站'} aria-label={trail.length ? '返回上一份文件' : '返回文档工作站'} onClick={() => void leavePage()}><ArrowLeft size={17} /></button>
      <button className={iconButton} title={sideOpen ? '收起侧栏' : '展开侧栏'} aria-label={sideOpen ? '收起侧栏' : '展开侧栏'} onClick={() => setSideOpen(v => !v)}>{sideOpen ? <PanelLeftClose size={16} /> : <PanelLeftOpen size={16} />}</button>
      <span className="ml-1 flex-1 min-w-0 truncate text-caption text-on-surface-2" title={headerTooltip}>
        {headerTitle}
        {loading && doc && <span className="ml-2 text-xs text-primary">切换中…</span>}
        {editing && <span className={cn('ml-2', saveState === 'error' ? 'text-danger' : saveState === 'saved' ? 'text-on-surface-2' : 'text-primary')}>{saveState === 'saving' ? '保存中…' : saveState === 'unsaved' ? '未保存' : saveState === 'error' ? '保存失败' : '已保存到原文件'}</span>}
      </span>
      {!file && mainWindow && <>
        <Button size="sm" disabled={picking} aria-label="打开本地文件" onClick={() => void pick(false)}><FileText size={16} /><span className="hidden sm:inline">打开文件</span></Button>
        <Button size="sm" disabled={picking} aria-label="打开本地文件夹" onClick={() => void pick(true)}><FolderOpen size={16} /><span className="hidden sm:inline">打开文件夹</span></Button>
      </>}
      {doc && !loading && editable && (editing
        ? <Button size="sm" variant="primary" title="完成编辑（Ctrl+S 立即保存）" aria-label="完成编辑" onClick={() => void finishEditing()}><Check size={16} /><span className="hidden sm:inline">完成编辑</span></Button>
        : <Button size="sm" variant="outline" title="在本页实时编辑原文件，修改自动写回磁盘" aria-label="编辑文档" onClick={startEditing}><PenLine size={16} /><span className="hidden sm:inline">编辑</span></Button>)}
      {file && !loading && (
        <Button size="icon" title="在文件资源管理器中显示" aria-label="在文件资源管理器中显示" onClick={() => void revealCurrent(file, false)}><FolderOpen size={16} /></Button>
      )}
      {file && localFileKind(file) && !loading && (editable
        ? <Button size="icon" title="用其他应用编辑" aria-label="用其他应用编辑" onClick={() => void openWithOtherApp()}><ExternalLink size={16} /></Button>
        : <Button size="sm" aria-label="用其他应用编辑" onClick={() => void openWithOtherApp()}><ExternalLink size={16} />用其他应用编辑</Button>)}
      <Button size="icon" state={refresh.state} disabled={!file && !folder} title="刷新文档和文件夹" aria-label="刷新文档" onClick={() => void refreshDocument()}><RefreshCw size={16} /></Button>
      {kind === 'md' && !loading && !editing && <button className={cn(iconButton, annotationsOpen && 'bg-surface-3')} title="批注与评论" aria-label="批注与评论" aria-expanded={annotationsOpen} onClick={() => setAnnotationsOpen(v => !v)}><MessageSquareText size={16} /></button>}
      {doc && kind !== 'image' && <button className={cn(iconButton, settings && 'bg-surface-3', editing && 'opacity-40')} disabled={editing} title="阅读设置" aria-label="阅读设置" aria-controls="reader-settings" aria-expanded={settings} onClick={() => setSettings(v => !v)}><Settings2 size={16} /></button>}
    </header>
    <div className="flex-1 min-h-0 flex relative">
      {sideOpen && <aside className="w-64 max-w-[82vw] shrink-0 flex flex-col border-r border-outline/70 bg-surface absolute inset-y-0 left-0 z-10 shadow-lg md:static md:shadow-none" aria-label="文档导航">
        <div className="grid grid-cols-2 border-b border-outline/70 px-3" role="tablist" aria-label="侧栏内容">
          {(['files', 'outline'] as const).map(value => <button key={value} role="tab" aria-selected={tab === value} onClick={() => setTab(value)} className={cn('flex items-center justify-center gap-2 py-3 text-caption border-b-2 cursor-pointer', tab === value ? 'border-primary text-primary' : 'border-transparent text-on-surface-2')}>{value === 'files' ? <><Folder size={16} />文件</> : <><ListTree size={16} />目录</>}</button>)}
        </div>
        <div className="flex min-h-0 flex-1 flex-col" role="tabpanel">
          {tab === 'files' ? <>
            <div className="shrink-0 px-2 pt-2">
              {folder && <div className="flex items-center gap-1">
                {folder.parent && <button className={cn(iconButton, 'w-auto px-2 gap-1 flex text-caption')} disabled={picking} onClick={() => void browseAdjacent(folder.parent!)}><ArrowUp size={16} />上一级</button>}
                {mainWindow && <button className={iconButton} title="切换文件夹" aria-label="切换文件夹" disabled={picking} onClick={() => void pick(true)}><FolderOpen size={16} /></button>}
                <button className={cn(iconButton, 'ml-auto')} title="在资源管理器中打开此文件夹" aria-label="在资源管理器中打开此文件夹" onClick={() => void revealCurrent(folder.directory, true)}><ExternalLink size={15} /></button>
              </div>}
              {sideBreadcrumbs.length > 1 ? (
                <div className="flex flex-wrap items-center gap-0.5 px-2 py-1.5 text-xs text-on-surface-2" title={folder ? displayPath(folder.directory) : undefined}>
                  {sideBreadcrumbs.map((crumb, idx) => {
                    const last = idx === sideBreadcrumbs.length - 1
                    return (
                      <span key={crumb.path} className="inline-flex items-center gap-0.5 max-w-full">
                        {idx > 0 && <ChevronRight size={11} className="shrink-0 opacity-70" />}
                        {last ? (
                          <span className="truncate font-medium text-on-surface">{crumb.label}</span>
                        ) : (
                          <button type="button" className="truncate hover:text-primary cursor-pointer" onClick={() => void browse(crumb.path)}>
                            {crumb.label}
                          </button>
                        )}
                      </span>
                    )
                  })}
                </div>
              ) : (
                <p className="truncate px-2 py-2 text-xs text-on-surface-2" title={folder ? displayPath(folder.directory) : undefined}>{folder ? fileName(folder.directory) : '尚未打开文件夹'}</p>
              )}
              {folder && folder.entries.length >= 8 && (
                <div className="relative px-1 pb-1.5">
                  <Search size={13} className="pointer-events-none absolute left-3 top-2 text-on-surface-2/70" aria-hidden />
                  <input
                    value={sideFilter}
                    onChange={e => setSideFilter(e.target.value)}
                    placeholder="筛选当前目录…"
                    aria-label="筛选当前目录文件"
                    className="h-7 w-full rounded-md border border-outline/70 bg-surface-2/60 pl-7 pr-6 text-xs outline-none focus:border-primary/60"
                  />
                  {sideFilter && (
                    <button type="button" aria-label="清空筛选" onClick={() => setSideFilter('')} className="absolute right-2.5 top-1.5 text-on-surface-2 hover:text-on-surface cursor-pointer">
                      <X size={13} />
                    </button>
                  )}
                </div>
              )}
            </div>
            <div className="min-h-0 flex-1 overflow-y-auto py-1">
              {sortedEntries.map(entry => {
                const previewable = isLocalPreviewable(entry)
                const active = entry.path === doc?.path
                return (
                  <button
                    key={entry.path}
                    disabled={picking}
                    aria-current={active ? 'page' : undefined}
                    className={cn(
                      'flex w-full min-w-0 items-center gap-2 border-l-2 px-4 py-2 text-left text-caption hover:bg-surface-2 cursor-pointer',
                      active ? 'border-primary text-primary bg-primary-soft' : 'border-transparent',
                      !entry.directory && !previewable && 'text-on-surface-2',
                    )}
                    onClick={() => onClickSideEntry(entry)}
                  >
                    {entry.directory ? <Folder size={16} className="shrink-0 text-primary/80" /> : <LocalFileIcon path={entry.path} executable={entry.executable} />}
                    <span className="truncate flex-1" title={entry.name}>{entry.name}</span>
                    {!entry.directory && !previewable && <ExternalLink size={12} className="shrink-0 opacity-60" aria-hidden />}
                  </button>
                )
              })}
              {folder && !sortedEntries.length && (
                <p className="px-4 py-3 text-xs text-on-surface-2">
                  {sideFilter ? '没有匹配的文件' : '此文件夹为空'}
                </p>
              )}
            </div>
          </> : <div ref={outlineScroll} className="min-h-0 flex-1 overflow-y-auto px-2 py-2">
            {localToc.length > 0 ? (
              <TocList items={localToc} activeIndex={localToc.findIndex((item) => item.anchor === activeFlowAnchor)}
                anchor={(item) => item.anchor ?? `f${item.page - 1}`} badge={() => ''} scrollRef={outlineScroll}
                onJump={(anchor) => { setJump({ anchor, ts: Date.now() }); if (window.innerWidth < 768) setSideOpen(false) }} />
            ) : headings.length ? headings.map(heading => <button key={heading.blockIdx} className="block w-full truncate py-2 pr-3 text-left text-caption text-on-surface-2 hover:bg-surface-2 hover:text-on-surface cursor-pointer" style={{ paddingLeft: 16 + (heading.level - 1) * 12 }} onClick={() => { setJump({ anchor: 'b' + heading.blockIdx, ts: Date.now() }); if (window.innerWidth < 768) setSideOpen(false) }}>{heading.text}</button>) : <p className="px-4 py-3 text-xs text-on-surface-2">文章没有标题目录</p>}
          </div>}
        </div>
        {tab === 'files' && (folder?.canLink || folder?.linked || folder?.linkedRoot) && (
          <button type="button" disabled={picking} className="flex shrink-0 items-center gap-2 border-t border-outline px-4 py-3 text-left text-caption text-on-surface-2 hover:bg-surface-2 hover:text-primary disabled:opacity-50 cursor-pointer" onClick={() => void linkFolder()}>
            <FolderInput size={16} className="shrink-0" />
            {folder.linked || folder.linkedRoot ? '在文档工作站查看' : '转入文档工作站'}
          </button>
        )}
      </aside>}
      <div className="relative flex-1 min-w-0 min-h-0 overflow-hidden flex flex-col">
        {error && !conflict && (
          <div role="alert" className="mx-6 mt-4 flex items-center gap-2 rounded-lg bg-danger/10 px-4 py-3 text-sm text-danger">
            <span className="flex-1 min-w-0">{error}</span>
            <button type="button" aria-label="关闭提示" onClick={() => setError('')} className="grid size-6 shrink-0 place-items-center rounded hover:bg-danger/15 cursor-pointer"><X size={14} /></button>
          </div>
        )}
        {conflict && editing && <div role="alert" className="mx-6 mt-4 flex flex-wrap items-center gap-2 rounded-lg bg-danger/10 px-4 py-3 text-sm text-danger">
          <span className="flex-1 min-w-40">文件已被其他程序修改，自动保存已暂停。</span>
          <button className="rounded-lg border border-outline px-3 py-1.5 text-xs text-on-surface hover:bg-surface-2 cursor-pointer" onClick={() => void reloadExternal()}>重新加载外部版本</button>
          <button className="rounded-lg bg-primary-action px-3 py-1.5 text-xs text-on-primary-action cursor-pointer" onClick={() => void saveDraft(true)}>覆盖保存我的修改</button>
        </div>}
        {loading && !doc ? <p role="status" className="px-8 py-12 text-sm text-on-surface-2">正在读取文件…</p> : editing && doc ? (kind === 'md'
          ? <LocalRichEditor markdown={draft} onChange={updateDraft} scrollRef={editorScroll} initialPosition={editPosition.current} renderImage={renderImage} />
          : <LocalTextEditor text={draft} onChange={updateDraft} scrollRef={editorScroll} position={editPosition.current} />
        ) : doc ? (kind === 'md'
          ? <LocalReadingPane key={doc.path} document={doc} prepared={prepared} onOutline={onMdOutline} onLink={openLink} onWikiLink={openWikiLink} renderImage={renderImage} jump={jump} scrollRef={readerScroll} restorePosition={!!readerPosition} settingsOpen={settings} onCloseSettings={() => setSettings(false)} annotationsOpen={annotationsOpen} onCloseAnnotations={() => setAnnotationsOpen(false)} onOpenAnnotations={() => setAnnotationsOpen(true)} />
          : <LocalFilePreview key={outlineKey} doc={doc} scrollRef={readerScroll} onLink={openLink} position={readerPosition} jump={jump} settingsOpen={settings} onCloseSettings={() => setSettings(false)} onOutline={onFlowOutline} onActiveAnchor={setActiveFlowAnchor} />
        ) : <div className="max-w-lg mx-auto px-8 py-24"><h1 className="text-2xl font-semibold">本地文档</h1><p className="mt-3 text-sm leading-6 text-on-surface-2">打开文件或文件夹，或直接从文件资源管理器拖入。支持 Markdown、文本、代码、图片、HTML、PDF、DOCX、PPTX 和 EPUB。</p><div className="flex gap-3 mt-6"><button className="rounded-lg bg-primary-action text-on-primary-action px-4 py-2 text-sm cursor-pointer" onClick={() => void pick(false)}>打开文件</button><button className="rounded-lg border border-outline px-4 py-2 text-sm cursor-pointer" onClick={() => void pick(true)}>打开文件夹</button></div></div>}
      </div>
    </div>

    <Dialog open={!!linkGrant} onOpenChange={open => { if (!open && !granting) setLinkGrant(null) }} title="访问当前目录外的本地链接">
      {linkGrant && (
        <div className="space-y-3 text-sm">
          <p className="text-on-surface-2">
            该链接指向当前已授权目录之外的本地目标，确认后将授权并打开，不会丢失当前阅读位置：
          </p>
          <div className="rounded-lg border border-outline/80 bg-surface-2/60 p-3 text-xs space-y-1.5 break-all">
            <div><span className="text-on-surface-2">目标：</span><span className="font-medium text-on-surface">{displayPath(linkGrant.resolution.entry.path)}</span></div>
            {linkGrant.resolution.commonAncestor && (
              <div><span className="text-on-surface-2">所属大文件夹：</span><span className="font-medium text-primary">{displayPath(linkGrant.resolution.commonAncestor)}</span></div>
            )}
          </div>
          {linkGrant.resolution.canGrantAncestor && linkGrant.resolution.commonAncestor && (
            <label className="flex items-center gap-2 text-xs text-on-surface cursor-pointer select-none">
              <input
                type="checkbox"
                checked={linkGrant.persistLink}
                onChange={e => setLinkGrant(prev => prev ? { ...prev, persistLink: e.target.checked } : null)}
                className="rounded border-outline accent-primary"
              />
              <span>同时将「{fileName(linkGrant.resolution.commonAncestor)}」关联到文档工作站（后续跨子目录链接直接打开）</span>
            </label>
          )}
          <div className="flex flex-wrap justify-end gap-2 pt-2">
            <Button disabled={granting} onClick={() => setLinkGrant(null)}>取消</Button>
            <Button disabled={granting} onClick={() => void confirmLinkGrant('target_dir')}>
              仅打开目标所在文件夹
            </Button>
            {linkGrant.resolution.canGrantAncestor && linkGrant.resolution.commonAncestor && (
              <Button variant="primary" disabled={granting} onClick={() => void confirmLinkGrant('ancestor')}>
                授权「{fileName(linkGrant.resolution.commonAncestor)}」并打开
              </Button>
            )}
          </div>
        </div>
      )}
    </Dialog>

    {directLightbox && (
      <ImageLightbox
        src={directLightbox.src}
        alt={directLightbox.alt}
        scale={directLightbox.scale}
        onScaleChange={scale => setDirectLightbox(prev => prev ? { ...prev, scale } : null)}
        onClose={() => setDirectLightbox(null)}
      />
    )}
  </div>
}
