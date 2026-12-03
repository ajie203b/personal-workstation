import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useNavigate } from 'react-router'
import { liveQuery } from 'dexie'
import { useLiveQuery } from 'dexie-react-hooks'
import { db } from '@/db/db'
import { useUi } from '@/stores/ui'
import { clusterStrokes, columnRows, detectTrailingEquals, estimateCharHeight, findGraphPlacement, strokeBox, unionBox } from './geometry'
import { transformStrokes } from './lasso'
import { canEvaluateRecognition, manualExpression } from './mathText'
import { createPage, deletePage, getLastPageId, listPages, newPage, setLastPageId } from './store'
import { NoteSession, type EditKind } from './noteSession'
import { PEN_WIDTH, type Action, type OverlayItem, type PenColorId, type Tool } from './canvasDraw'
import { OverlayAnswer } from './MathNotesOverlay'
import { MathNotesToolbar } from './MathNotesToolbar'
import { MathNotesDialogs } from './MathNotesDialogs'
import { MathCanvasStage } from './MathCanvasStage'
import { copyMathPageFormulas, exportMathPageMarkdown, exportMathPagePng } from './mathExport'
import { computeOverlayItems } from './overlayLayout'
import { synthFormulaStrokes } from './synthInk'
import { useCanvasPointer } from './useCanvasPointer'
import { useMathRecognition } from './useMathRecognition'
import { useMathShortcuts } from './useMathShortcuts'
import type { AngleMode, BlockResult, MathNotePage, NoteGraph, Stroke } from './types'
import { uid } from '@/lib/id'

export { OverlayAnswer }

/**
 * 手写计算（数学笔记）：几乎整屏的网格纸画布，手写算式，写下「=」或停笔约 1 秒后
 * 自动识别（本地 Pix2Text MFR 模型），答案用手写风格、暖黄色直接写在等号后面；
 * 没写等号的方程 / 方程组 / 矩阵，结果写在算式下方。点答案可用 MathLive 纠错重算。
 *
 * 画布按笔迹包围盒把笔画聚成独立算式块（横写、竖写都行），每块单独识别、单独出答案。
 * 笔迹和识别结果存本机 IndexedDB（mathNotes 表），支持多页；随 JSON 备份 / 自动快照 / WebDAV 同步走。
 */
export function MathNotesPage() {
  const navigate = useNavigate()
  const toast = useUi((s) => s.toast)

  const containerRef = useRef<HTMLDivElement>(null)
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const overlayRef = useRef<HTMLDivElement>(null)

  // 页列表直接订阅库：同步进来的新页 / 删掉的页 / 冲突副本都会自动出现在翻页里
  const pages = useLiveQuery(listPages, [], [] as MathNotePage[])
  const [pageId, setPageId] = useState<string>('')
  const pageRef = useRef<MathNotePage | null>(null)
  /** 当前页与库之间的保存状态（dirty / baseline / 冲突处理），见 noteSession.ts */
  const sessionRef = useRef<NoteSession | null>(null)
  const strokesRef = useRef<Stroke[]>([])
  const graphsRef = useRef<NoteGraph[]>([])
  const graphDrag = useRef<{ id: string; pointerId: number; x: number; y: number; original: NoteGraph } | null>(null)
  const [selected, setSelected] = useState<string[]>([])
  const lassoRef = useRef<{ pointerId: number; points: {x: number; y: number}[] } | null>(null)
  const selectionDrag = useRef<{ pointerId: number; x: number; y: number; before: Stroke[] } | null>(null)
  const resultsRef = useRef<Map<string, BlockResult>>(new Map())
  const undoRef = useRef<Action[]>([])
  const redoRef = useRef<Action[]>([])
  const [version, setVersion] = useState(0)
  const bump = useCallback(() => setVersion((v) => v + 1), [])

  const [tool, setTool] = useState<Tool>('pen')
  const toolRef = useRef<Tool>('pen')
  toolRef.current = tool
  const [penColor, setPenColor] = useState<PenColorId>('auto')
  const penColorRef = useRef<string>('auto')
  penColorRef.current = penColor
  const [penWidth, setPenWidth] = useState<number>(PEN_WIDTH)
  const penWidthRef = useRef<number>(PEN_WIDTH)
  penWidthRef.current = penWidth
  const [zoom, setZoom] = useState(1)
  const zoomRef = useRef(1)
  zoomRef.current = zoom
  const [penLocked, setPenLocked] = useState(false)
  const [showLatex, setShowLatex] = useState(false)
  const [resultMode, setResultMode] = useState<'auto' | 'suggest' | 'off'>('auto')
  const [angleMode, setAngleMode] = useState<AngleMode>('rad')
  const [revealed, setRevealed] = useState<Set<string>>(new Set())
  useEffect(() => {
    void db.settings.get('mathNotesResultMode').then(row => { if (row?.value === 'auto' || row?.value === 'suggest' || row?.value === 'off') setResultMode(row.value) })
    void db.settings.get('mathNotesAngleMode').then(row => { if (row?.value === 'rad' || row?.value === 'deg') setAngleMode(row.value) })
  }, [])
  const [settingsOpen, setSettingsOpen] = useState(false)
  const [renameOpen, setRenameOpen] = useState(false)
  const [plotOpen, setPlotOpen] = useState(false)
  const [plotInput, setPlotInput] = useState('y=x^2')
  const [plotSource, setPlotSource] = useState<string | undefined>()
  const [plotGraphId, setPlotGraphId] = useState<string | undefined>()
  const [deleteOpen, setDeleteOpen] = useState(false)
  const [editing, setEditing] = useState<string | null>(null)
  const [manualFallback, setManualFallback] = useState<BlockResult | null>(null)
  const [creatingManual, setCreatingManual] = useState(false)
  const [editBusy, setEditBusy] = useState(false)
  const [viewW, setViewW] = useState(0)
  /** 答案元素实测宽度（key → CSS 像素），用于判断等号右侧放不放得下 */
  const [answerSizes, setAnswerSizes] = useState<Map<string, { width: number; height: number }>>(() => new Map())

  const scrollXRef = useRef(0)
  const scrollYRef = useRef(0)
  const sizeRef = useRef({ w: 0, h: 0, dpr: 1 })
  const idleTimer = useRef<number | undefined>(undefined)
  const saveTimer = useRef<number | undefined>(undefined)

  /* ---------- 页面数据 ---------- */

  /** 当前编辑器内容（只保留还对得上笔画的识别结果） */
  const currentDraft = useCallback(() => {
    const keys = new Set(clusterStrokes(strokesRef.current).map((b) => b.key))
    return {
      strokes: strokesRef.current,
      graphs: graphsRef.current,
      results: [...resultsRef.current.values()].filter((r) => keys.has(r.key)),
    }
  }, [])

  /** 有改动才写库（乐观并发，见 noteSession.ts）；没编辑过什么都不写 */
  const flushSave = useCallback(() => {
    window.clearTimeout(saveTimer.current)
    const session = sessionRef.current
    if (!session?.isDirty) return
    void session.save().catch(() => undefined)
  }, [])

  const scheduleSave = useCallback(() => {
    window.clearTimeout(saveTimer.current)
    saveTimer.current = window.setTimeout(flushSave, 600)
  }, [flushSave])

  /** 记一次改动：user = 用户亲手改的；derived = 自动识别写回的结果 */
  const markEdited = useCallback(
    (kind: EditKind) => {
      sessionRef.current?.markEdited(kind)
      scheduleSave()
    },
    [scheduleSave],
  )

  const {
    engineRef,
    queueRef,
    model,
    source,
    setSourceState,
    remoteConfig,
    applyRemoteConfig,
    recognizing,
    pageVariables,
    evaluateEntriesNow,
    plotFunction,
    loadModel,
    getQueue,
    retryBlock,
    afterChange,
    applySource,
    resetEvaluation,
  } = useMathRecognition({
    pageId,
    version,
    angleMode,
    pageRef,
    strokesRef,
    graphsRef,
    resultsRef,
    idleTimer,
    bump,
    markEdited,
    setRevealed,
  })

  /** 把一页内容装进编辑器（换页、或库里的新版本替换当前内容） */
  const loadIntoEditor = useCallback(
    (page: MathNotePage, opts: { keepScroll?: boolean } = {}) => {
      pageRef.current = page
      setSelected([])
      setRevealed(new Set())
      resetEvaluation()
      graphsRef.current = page.graphs?.map(graph => ({ ...graph })) ?? []
      strokesRef.current = page.strokes.map((s) => ({ ...s, points: [...s.points] }))
      resultsRef.current = new Map(page.results.map((r) => [r.key, r]))
      // 撤销栈指向的是旧内容，换了内容就作废
      undoRef.current = []
      redoRef.current = []
      if (!opts.keepScroll) {
        scrollXRef.current = 0
        scrollYRef.current = 0
      }
      bump()
    },
    [bump, resetEvaluation],
  )

  /** 本页在别处被删（同步来的墓碑）：换到别的页，没页了就新建一页 */
  const onCurrentDeletedRef = useRef<() => void>(() => undefined)

  const openPage = useCallback(
    (page: MathNotePage) => {
      const prev = sessionRef.current
      if (prev && prev.id !== page.id) {
        window.clearTimeout(saveTimer.current)
        void prev.close().catch(() => undefined)
      }
      const session = new NoteSession(page, currentDraft, {
        onReplaced: (latest) => {
          if (sessionRef.current !== session) return
          loadIntoEditor(latest, { keepScroll: true })
          toast('这一页已更新为其他设备同步来的版本')
        },
        onConflict: (copy) => {
          toast(`这一页在其他设备上也改过：你的修改已另存为「${copy.title}」，原页保留同步来的版本`)
          // 已换页 / 已离开时只提示；还在这一页就切到副本继续写
          if (sessionRef.current !== session) return
          pageRef.current = copy
          setPageId(copy.id)
          setLastPageId(copy.id)
        },
        onDeleted: () => {
          if (sessionRef.current !== session) return
          onCurrentDeletedRef.current()
        },
        onError: () => toast('笔记保存失败'),
      })
      sessionRef.current = session
      loadIntoEditor(page)
      setPageId(page.id)
      setLastPageId(page.id)
    },
    [currentDraft, loadIntoEditor, toast],
  )

  useEffect(() => {
    let alive = true
    void listPages().then(async (rows) => {
      if (!alive) return
      let list = rows
      if (!list.length) {
        const first = newPage(1)
        await createPage(first)
        list = [first]
      }
      const last = getLastPageId()
      openPage(list.find((p) => p.id === last) ?? list[list.length - 1])
    })
    return () => {
      alive = false
    }
    // 只在进入页面时加载一次
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // 打开期间监听库里这一页：同步写进来的新版本在本地没编辑时自动刷新，编辑过则另存冲突副本
  useEffect(() => {
    if (!pageId) return
    const sub = liveQuery(() => db.mathNotes.get(pageId)).subscribe({
      next: (row) => {
        const session = sessionRef.current
        if (session && session.id === pageId) void session.onExternal(row).catch(() => undefined)
      },
      error: () => undefined,
    })
    return () => sub.unsubscribe()
  }, [pageId])

  // 离开页面 / 切到后台 / 关闭标签页：有改动才保存，没编辑过不写库
  useEffect(() => {
    const flush = () => {
      window.clearTimeout(saveTimer.current)
      void sessionRef.current?.save().catch(() => undefined)
    }
    const onVis = () => {
      if (document.visibilityState === 'hidden') flush()
    }
    document.addEventListener('visibilitychange', onVis)
    window.addEventListener('pagehide', flush)
    return () => {
      document.removeEventListener('visibilitychange', onVis)
      window.removeEventListener('pagehide', flush)
      window.clearTimeout(saveTimer.current)
      void sessionRef.current?.close().catch(() => undefined)
    }
  }, [])

  /* ---------- 编辑操作 ---------- */

  const pushAction = (a: Action) => {
    undoRef.current.push(a)
    if (undoRef.current.length > 200) undoRef.current.shift()
    redoRef.current = []
  }

  const undo = useCallback(() => {
    const a = undoRef.current.pop()
    if (!a) return
    if (a.type === 'graphs') { graphsRef.current = a.before
    } else if (a.type === 'move') {
      const map = new Map(a.before.map(stroke => [stroke.id, stroke]))
      strokesRef.current = strokesRef.current.map(stroke => map.get(stroke.id) ?? stroke)
    } else if (a.type === 'add') {
      const ids = new Set(a.strokes.map((s) => s.id))
      strokesRef.current = strokesRef.current.filter((s) => !ids.has(s.id))
    } else {
      strokesRef.current = [...strokesRef.current, ...a.strokes]
      if (a.type === 'clear' && a.graphs) graphsRef.current = a.graphs
    }
    redoRef.current.push(a)
    afterChange()
  }, [afterChange])

  const redo = useCallback(() => {
    const a = redoRef.current.pop()
    if (!a) return
    if (a.type === 'graphs') { graphsRef.current = a.after
    } else if (a.type === 'move') {
      const map = new Map(a.after.map(stroke => [stroke.id, stroke]))
      strokesRef.current = strokesRef.current.map(stroke => map.get(stroke.id) ?? stroke)
    } else if (a.type === 'add') strokesRef.current = [...strokesRef.current, ...a.strokes]
    else {
      const ids = new Set(a.strokes.map((s) => s.id))
      strokesRef.current = strokesRef.current.filter((s) => !ids.has(s.id))
      if (a.type === 'clear' && a.graphs) graphsRef.current = []
    }
    undoRef.current.push(a)
    afterChange()
  }, [afterChange])

  const clearAll = () => {
    if (!strokesRef.current.length && !graphsRef.current.length) return
    pushAction({ type: 'clear', strokes: strokesRef.current, graphs: graphsRef.current })
    strokesRef.current = []
    graphsRef.current = []
    setSelected([])
    resultsRef.current.clear()
    afterChange()
    toast('已清空本页，可点撤销找回')
  }

  // 撤销重做快捷键已合并进上方的全套快捷键监听中。

  /* ---------- 指针输入 ---------- */

  const { zoomAt, unlockFinger, onPointerDown, onPointerMove, onPointerEnd } = useCanvasPointer({
    containerRef,
    canvasRef,
    overlayRef,
    strokesRef,
    graphsRef,
    lassoRef,
    scrollXRef,
    scrollYRef,
    zoomRef,
    penColorRef,
    penWidthRef,
    sizeRef,
    idleTimer,
    toolRef,
    setSelected,
    setViewW,
    onZoomChange: setZoom,
    onPenLockChange: setPenLocked,
    version,
    pushAction,
    afterChange,
  })

  const selectionStrokes = strokesRef.current.filter(s => selected.includes(s.id))
  const selectionBox = selectionStrokes.length ? selectionStrokes.map(strokeBox).reduce(unionBox) : null
  const changeSelection = (scale: number) => {
    if (!selectionBox || !selectionStrokes.length) return
    const ids = new Set(selected), before = selectionStrokes
    const center = { x: (selectionBox.minX + selectionBox.maxX) / 2, y: (selectionBox.minY + selectionBox.maxY) / 2 }
    strokesRef.current = transformStrokes(strokesRef.current, ids, 0, 0, scale, center)
    pushAction({ type: 'move', before, after: strokesRef.current.filter(s => ids.has(s.id)) }); afterChange()
  }
  const copySelection = () => {
    const copies = transformStrokes(selectionStrokes, new Set(selected), 15, 15).map(s => ({ ...s, id: uid() }))
    strokesRef.current = [...strokesRef.current, ...copies]; setSelected(copies.map(s => s.id)); pushAction({ type: 'add', strokes: copies }); afterChange()
  }
  const deleteSelection = useCallback(() => {
    if (!selected.length) return
    const ids = new Set(selected), removed = strokesRef.current.filter(s => ids.has(s.id))
    strokesRef.current = strokesRef.current.filter(s => !ids.has(s.id)); setSelected([]); pushAction({ type: 'erase', strokes: removed }); afterChange()
  }, [selected, afterChange])

  useMathShortcuts({
    toolRef,
    strokesRef,
    selected,
    setTool,
    setSelected,
    pushAction,
    afterChange,
    undo,
    redo,
    deleteSelection,
  })

  /* ---------- 答案浮层 ---------- */

  const overlay: OverlayItem[] = useMemo(() => {
    void version
    return computeOverlayItems({
      strokes: strokesRef.current,
      results: resultsRef.current,
      failureOf: (key) => queueRef.current?.failureOf(key),
      viewW,
      zoom,
      showLatex,
      answerSizes,
    })
  }, [version, viewW, zoom, showLatex, answerSizes, queueRef])

  const onMeasure = useCallback((key: string, width: number, height: number) => {
    setAnswerSizes((prev) => {
      const old = prev.get(key)
      if (old?.width === width && old.height === height) return prev
      const next = new Map(prev)
      next.set(key, { width, height })
      // 只保留当前还在的块，避免无限增长
      if (next.size > 400) for (const k of [...next.keys()].slice(0, next.size - 400)) next.delete(k)
      return next
    })
  }, [])

  const editingBlock = editing ? (resultsRef.current.get(editing) ?? (manualFallback?.key === editing ? manualFallback : null)) : null

  const openManual = (key: string) => {
    const failed = queueRef.current?.failureOf(key)
    setCreatingManual(false)
    setManualFallback({
      key,
      recognized: '',
      result: {
        kind: 'error',
        latex: '',
        text: '',
        message: failed ? '未能识别，请直接输入算式' : '可直接输入算式并点「重新计算」，无需等待模型加载',
      },
    })
    setEditing(key)
  }

  const openNewManualFormula = () => {
    setCreatingManual(true)
    setManualFallback({
      key: '__new_manual__',
      recognized: '',
      result: {
        kind: 'none',
        latex: '',
        text: '',
      },
    })
    setEditing('__new_manual__')
  }

  const submitEdit = async (latex: string) => {
    const key = editing
    const engine = engineRef.current
    if (!key || !engine) return
    if (creatingManual && key === '__new_manual__') {
      const editingPage = pageRef.current?.id
      setEditBusy(true)
      try {
        const blocks = clusterStrokes(strokesRef.current)
        const maxBottom = blocks.reduce((m, b) => Math.max(m, b.box.maxY), scrollYRef.current + 36)
        const ox = Math.max(24, scrollXRef.current + 28)
        const oy = blocks.length ? maxBottom + 36 : scrollYRef.current + 64
        const color = penColorRef.current === 'auto' ? undefined : penColorRef.current
        const newStrokes = synthFormulaStrokes(latex, ox, oy, 36, penWidthRef.current, color)
        const newIds = new Set(newStrokes.map((s) => s.id))
        const allStrokes = [...strokesRef.current, ...newStrokes]
        const nextBlocks = clusterStrokes(allStrokes)
        const newBlock = nextBlocks.find((b) => b.strokeIds.some((id) => newIds.has(id)))
        if (!newBlock) return
        const input = manualExpression(latex, false)
        const entries = nextBlocks.flatMap((b) => {
          if (b.key === newBlock.key) return [{ key: newBlock.key, latex: input }]
          const row = resultsRef.current.get(b.key)
          if (!row || !canEvaluateRecognition(row)) return []
          return [{ key: b.key, latex: row.edited ?? row.recognized }]
        })
        const evaluation = await evaluateEntriesNow(entries)
        if (!evaluation || pageRef.current?.id !== editingPage) return
        const result = evaluation.results[newBlock.key] ?? (await engine.compute(newBlock.key, input, { angleMode, variables: evaluation.variables }))
        strokesRef.current = allStrokes
        pushAction({ type: 'add', strokes: newStrokes })
        resultsRef.current.set(newBlock.key, { key: newBlock.key, recognized: input, edited: input, result })
        for (const entry of entries) {
          if (entry.key === newBlock.key) continue
          const old = resultsRef.current.get(entry.key)
          const next = evaluation.results[entry.key]
          if (old && next) resultsRef.current.set(entry.key, { ...old, result: next })
        }
        setCreatingManual(false)
        setManualFallback(null)
        setEditing(null)
        bump()
        markEdited('user')
      } catch (e) {
        toast(e instanceof Error ? e.message : '计算失败')
      } finally {
        setEditBusy(false)
      }
      return
    }
    const original = resultsRef.current.get(key)
    const current = original ?? (manualFallback?.key === key ? manualFallback : undefined)
    if (!current) return
    const editingPage = pageRef.current?.id
    setEditBusy(true)
    try {
      // 画布上写了尾部等号、但编辑时把「=」删了：补回去，答案仍写在等号后
      const blocks = clusterStrokes(strokesRef.current)
      const block = blocks.find((b) => b.key === key)
      const h = estimateCharHeight(strokesRef.current)
      const eq = block ? detectTrailingEquals(strokesRef.current.filter((s) => block.strokeIds.includes(s.id)), h) : null
      const column = block ? columnRows(strokesRef.current.filter((s) => block.strokeIds.includes(s.id)), h) : null
      const input = manualExpression(latex, Boolean(eq || column))
      const entries = blocks.flatMap((b) => {
        if (b.key === key) return [{ key, latex: input }]
        const row = resultsRef.current.get(b.key)
        if (!row || !canEvaluateRecognition(row)) return []
        return [{ key: b.key, latex: row.edited ?? row.recognized }]
      })
      const evaluation = await evaluateEntriesNow(entries)
      if (!evaluation || pageRef.current?.id !== editingPage || !clusterStrokes(strokesRef.current).some(b => b.key === key) || resultsRef.current.get(key) !== original) return
      const result = evaluation.results[key] ?? (await engine.compute(key, input, { angleMode, variables: evaluation.variables }))
      getQueue().retry(key)
      resultsRef.current.set(key, { ...current, edited: input, result })
      for (const entry of entries) {
        if (entry.key === key) continue
        const old = resultsRef.current.get(entry.key)
        const next = evaluation.results[entry.key]
        if (old && next) resultsRef.current.set(entry.key, { ...old, result: next })
      }
      setRevealed(previous => { const next = new Set(previous); next.delete(key); return next })
      graphsRef.current = graphsRef.current.map(graph => graph.sourceKey === key ? { ...graph, expression: input } : graph)
      bump()
      markEdited('user')
      setEditing(null)
    } catch (e) {
      toast(e instanceof Error ? e.message : '计算失败')
    } finally {
      setEditBusy(false)
    }
  }

  const resetEdit = async () => {
    const key = editing
    const engine = engineRef.current
    const current = key ? resultsRef.current.get(key) : null
    if (!key || !engine || !current) return
    const editingPage = pageRef.current?.id
    setEditBusy(true)
    try {
      const blocks = clusterStrokes(strokesRef.current)
      const entries = blocks.flatMap((b) => {
        if (b.key === key) return [{ key, latex: current.recognized }]
        const row = resultsRef.current.get(b.key)
        if (!row || !canEvaluateRecognition(row)) return []
        return [{ key: b.key, latex: row.edited ?? row.recognized }]
      })
      const evaluation = await evaluateEntriesNow(entries)
      if (!evaluation || pageRef.current?.id !== editingPage || !clusterStrokes(strokesRef.current).some(b => b.key === key) || resultsRef.current.get(key) !== current) return
      const result = evaluation.results[key] ?? (await engine.compute(key, current.recognized, { angleMode, variables: evaluation.variables }))
      resultsRef.current.set(key, { key, recognized: current.recognized, result })
      for (const entry of entries) {
        if (entry.key === key) continue
        const old = resultsRef.current.get(entry.key)
        const next = evaluation.results[entry.key]
        if (old && next) resultsRef.current.set(entry.key, { ...old, result: next })
      }
      graphsRef.current = graphsRef.current.map(graph => graph.sourceKey === key ? { ...graph, expression: current.recognized } : graph)
      bump()
      markEdited('user')
      setEditing(null)
    } catch (e) {
      toast(e instanceof Error ? e.message : '计算失败')
    } finally {
      setEditBusy(false)
    }
  }

  /* ---------- 多页 ---------- */

  const pageIndex = pages.findIndex((p) => p.id === pageId)
  const goPage = (delta: number) => {
    const target = pages[pageIndex + delta]
    if (target) openPage(target)
  }
  const addPage = async () => {
    const p = newPage(pages.length + 1)
    await createPage(p)
    openPage(p)
  }
  /** 换到 id 之外的某一页（优先原位置的前一页）；一页不剩就新建 */
  const openNeighbourOf = async (id: string, index: number) => {
    const rest = (await listPages()).filter((p) => p.id !== id)
    if (!rest.length) {
      const p = newPage(1)
      await createPage(p)
      openPage(p)
    } else {
      openPage(rest[Math.max(0, Math.min(rest.length - 1, index - 1))])
    }
  }
  onCurrentDeletedRef.current = () => {
    const id = pageRef.current?.id
    if (!id) return
    toast('这一页已在其他设备上删除')
    sessionRef.current = null
    void openNeighbourOf(id, pageIndex)
  }
  const removePage = async () => {
    const page = pageRef.current
    if (!page) return
    window.clearTimeout(saveTimer.current)
    // 主动删除：本页未保存的改动随之作废，不再写库
    sessionRef.current = null
    pageRef.current = null
    await deletePage(page.id)
    await openNeighbourOf(page.id, pageIndex)
    setDeleteOpen(false)
  }

  const renameCurrentPage = async (nextTitle: string) => {
    const page = pageRef.current
    if (!page || page.title === nextTitle) return
    const updatedAt = Date.now()
    const updated = { ...page, title: nextTitle, updatedAt }
    pageRef.current = updated
    if (sessionRef.current?.id === page.id) {
      sessionRef.current.syncRename(nextTitle, updatedAt)
    }
    await db.mathNotes.update(page.id, { title: nextTitle, updatedAt })
    bump()
    toast(`已重命名为「${nextTitle}」`)
  }

  const copyAllFormulas = () => copyMathPageFormulas(strokesRef.current, resultsRef.current, toast)

  const exportPagePng = () =>
    exportMathPagePng({
      title: pageRef.current?.title || '手写计算',
      strokes: strokesRef.current,
      graphs: graphsRef.current,
      overlay,
      overlayEl: overlayRef.current,
      toast,
    })

  /** 将本页已识别算式、变量与函数图像导出为 Markdown 笔记并存入文档库 */
  const exportPageMarkdown = () =>
    exportMathPageMarkdown({
      title: pageRef.current?.title || '手写计算',
      results: Array.from(resultsRef.current.values()),
      variables: pageVariables,
      graphs: graphsRef.current,
      toast,
      onOpenDoc: (docId) => navigate(`/docs/${docId}`),
    })

  /* ---------- 视图 ---------- */

  const percent = model.phase === 'loading' && model.ratio >= 0 ? Math.round(model.ratio * 100) : null
  const editingGraph = graphsRef.current.find((graph) => graph.id === plotGraphId)
  const varList = Object.entries(pageVariables)

  const previewCompute = useCallback(
    (latex: string) => {
      const engine = engineRef.current
      if (!engine) return Promise.reject(new Error('计算器未就绪'))
      return engine.compute('__preview__', latex, { angleMode, variables: pageVariables })
    },
    [angleMode, engineRef, pageVariables],
  )

  return (
    // AppShell 对本路由开沉浸模式（隐藏全局顶栏 / 底栏，内容区 h-full 不滚动），这里铺满即可。
    // 不用 position: fixed —— 外层路由动画留着 transform，fixed 会相对它而不是视口定位。
    <div
      className="h-full flex flex-col bg-canvas text-on-surface"
      style={{ paddingTop: 'env(safe-area-inset-top, 0px)', paddingBottom: 'env(safe-area-inset-bottom, 0px)' }}
    >
      <MathNotesToolbar
        pages={pages}
        pageIndex={pageIndex}
        pageCount={pages.length}
        canUndo={undoRef.current.length > 0}
        canRedo={redoRef.current.length > 0}
        tool={tool}
        penColor={penColor}
        penWidth={penWidth}
        zoom={zoom}
        angleMode={angleMode}
        penLocked={penLocked}
        showLatex={showLatex}
        onBack={() => navigate('/tools')}
        onGoPage={goPage}
        onSelectPage={openPage}
        onUndo={undo}
        onRedo={redo}
        onSelectTool={(t) => {
          setTool(t)
          setSelected([])
        }}
        onSelectPenColor={setPenColor}
        onSelectPenWidth={setPenWidth}
        onZoomChange={(nextZoom) => zoomAt(nextZoom)}
        onToggleAngleMode={() => {
          const next: AngleMode = angleMode === 'rad' ? 'deg' : 'rad'
          setAngleMode(next)
          void db.settings.put({ key: 'mathNotesAngleMode', value: next })
        }}
        onUnlockFinger={unlockFinger}
        onToggleLatex={() => setShowLatex((v) => !v)}
        onAddPage={() => void addPage()}
        onRenamePage={() => setRenameOpen(true)}
        onClearAll={clearAll}
        onNewFormula={openNewManualFormula}
        onCopyAll={() => void copyAllFormulas()}
        onExportPng={() => void exportPagePng()}
        onExportMarkdown={() => void exportPageMarkdown()}
        onOpenPlot={() => {
          setPlotSource(undefined)
          setPlotGraphId(undefined)
          setPlotInput('y=x^2')
          setPlotOpen(true)
        }}
        onOpenSettings={() => setSettingsOpen(true)}
        onOpenDelete={() => setDeleteOpen(true)}
      />

      <MathCanvasStage
        containerRef={containerRef}
        canvasRef={canvasRef}
        overlayRef={overlayRef}
        strokesRef={strokesRef}
        graphsRef={graphsRef}
        resultsRef={resultsRef}
        graphDrag={graphDrag}
        selectionDrag={selectionDrag}
        pageId={pageId}
        zoom={zoom}
        tool={tool}
        showLatex={showLatex}
        resultMode={resultMode}
        revealed={revealed}
        overlay={overlay}
        selected={selected}
        selectionBox={selectionBox}
        penLocked={penLocked}
        varList={varList}
        model={model}
        percent={percent}
        recognizing={recognizing}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerEnd={onPointerEnd}
        onReveal={(key) => setRevealed((previous) => new Set(previous).add(key))}
        onEditBlock={(key) => setEditing(key)}
        onRetryBlock={retryBlock}
        onManualBlock={openManual}
        onMeasure={onMeasure}
        pushAction={pushAction}
        afterChange={afterChange}
        bump={bump}
        markEdited={markEdited}
        plotFunction={plotFunction}
        onOpenPlot={(graph, expression) => {
          setPlotInput(expression)
          setPlotSource(graph.sourceKey)
          setPlotGraphId(graph.id)
          setPlotOpen(true)
        }}
        onScaleSelection={changeSelection}
        onCopySelection={copySelection}
        onDeleteSelection={deleteSelection}
        onUnlockFinger={unlockFinger}
        onOpenSettings={() => setSettingsOpen(true)}
        onDownloadModel={() => void loadModel()}
        onRetryModel={() => void loadModel({ fresh: true })}
        onNewFormula={openNewManualFormula}
      />

      <MathNotesDialogs
        editingBlock={editingBlock}
        editBusy={editBusy}
        pageVariables={pageVariables}
        previewCompute={previewCompute}
        onCloseEdit={() => {
          setCreatingManual(false)
          setEditing(null)
        }}
        onSubmitEdit={(latex) => void submitEdit(latex)}
        onResetEdit={() => void resetEdit()}
        onPlotFromEdit={(latex) => {
          setPlotSource(editing === '__new_manual__' ? undefined : (editing ?? undefined))
          setPlotGraphId(undefined)
          setCreatingManual(false)
          setEditing(null)
          setPlotInput(latex)
          setPlotOpen(true)
        }}
        plotOpen={plotOpen}
        plotInput={plotInput}
        editingGraph={editingGraph}
        onPlotOpenChange={setPlotOpen}
        plotFunction={plotFunction}
        onInsertGraph={(expression, range, tMin, tMax, centerX, centerY, hiddenCurves) => {
          const source = plotSource ? resultsRef.current.get(plotSource) : undefined
          const sourceKey = source && (source.edited ?? source.recognized) === expression ? plotSource : undefined
          const before = graphsRef.current
          const existing = graphsRef.current.find((graph) => graph.id === plotGraphId)
          if (existing) {
            graphsRef.current = graphsRef.current.map((graph) =>
              graph.id === existing.id ? { ...graph, expression, sourceKey, range, tMin, tMax, centerX, centerY, hiddenCurves } : graph,
            )
          } else {
            const width = Math.min(320, Math.max(200, viewW - 32))
            const height = 250
            const pos = findGraphPlacement(clusterStrokes(strokesRef.current), graphsRef.current, {
              width,
              height,
              viewWidth: viewW > 0 ? viewW / zoom : 0,
              scrollY: scrollYRef.current,
              sourceKey,
            })
            graphsRef.current = [
              ...graphsRef.current,
              {
                id: uid(),
                expression,
                sourceKey,
                x: pos.x,
                y: pos.y,
                width,
                height,
                range,
                tMin,
                tMax,
                centerX,
                centerY,
                hiddenCurves,
              },
            ]
          }
          pushAction({ type: 'graphs', before, after: graphsRef.current })
          setPlotOpen(false)
          bump()
          markEdited('user')
        }}
        renameOpen={renameOpen}
        pageTitle={pageRef.current?.title ?? ''}
        onRenameOpenChange={setRenameOpen}
        onRenamePage={(title) => void renameCurrentPage(title)}
        deleteOpen={deleteOpen}
        onDeleteOpenChange={setDeleteOpen}
        onConfirmDelete={() => void removePage()}
        settingsOpen={settingsOpen}
        onSettingsOpenChange={setSettingsOpen}
        source={source}
        onSourceChange={setSourceState}
        onApplySource={(cfg) => void applySource(cfg)}
        remoteConfig={remoteConfig}
        onRemoteConfigChange={applyRemoteConfig}
        resultMode={resultMode}
        onResultModeChange={(value) => {
          setResultMode(value)
          setRevealed(new Set())
          void db.settings.put({ key: 'mathNotesResultMode', value })
        }}
        angleMode={angleMode}
        onAngleModeChange={(value) => {
          setAngleMode(value)
          void db.settings.put({ key: 'mathNotesAngleMode', value })
        }}
        model={model}
        percent={percent}
        onReloadModel={() => void loadModel({ fresh: true })}
      />
    </div>
  )
}
