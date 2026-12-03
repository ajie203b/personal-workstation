import { useCallback, useEffect, useRef, useState } from 'react'
import { boxH, boxW, clusterStrokes, detectTrailingEquals, estimateCharHeight } from './geometry'
import { findGraphSource } from './graphLink'
import { acquireSharedMathEngine, releaseSharedMathEngine, type MathEngine } from './mathEngine'
import { isMfrModelCached } from './pix2textMfr'
import { rasterizeStrokes } from './preprocess'
import { RecognitionQueue } from './recognitionQueue'
import { DEFAULT_SOURCE, type ModelSourceConfig } from './recognizer'
import {
  isRemoteFormulaReady,
  loadRemoteFormulaConfig,
  recognizeFormulaRemotely,
  saveRemoteFormulaConfig,
  type RemoteFormulaConfig,
} from './remoteFormula'
import { getSource, setSource } from './store'
import type { EditKind } from './noteSession'
import { IDLE_MS, type ModelState, type RecognizeJob } from './canvasDraw'
import type { AngleMode, BlockResult, MathNotePage, NoteGraph, Stroke } from './types'
import type { PageEntry } from './variables'
import { canEvaluateRecognition, recoverTrailingEquals } from './mathText'

export function useMathRecognition({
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
}: {
  pageId: string
  version: number
  angleMode: AngleMode
  pageRef: React.MutableRefObject<MathNotePage | null>
  strokesRef: React.MutableRefObject<Stroke[]>
  graphsRef: React.MutableRefObject<NoteGraph[]>
  resultsRef: React.MutableRefObject<Map<string, BlockResult>>
  idleTimer: React.MutableRefObject<number | undefined>
  bump: () => void
  markEdited: (kind: EditKind) => void
  setRevealed: React.Dispatch<React.SetStateAction<Set<string>>>
}) {
  const engineRef = useRef<MathEngine | null>(null)
  const queueRef = useRef<RecognitionQueue<RecognizeJob> | null>(null)
  const [model, setModel] = useState<ModelState>({ phase: 'idle' })
  const modelPhaseRef = useRef<ModelState['phase']>('idle')
  modelPhaseRef.current = model.phase
  const [source, setSourceState] = useState<ModelSourceConfig>(DEFAULT_SOURCE)
  const [remoteConfig, setRemoteConfigState] = useState<RemoteFormulaConfig>(() => loadRemoteFormulaConfig())
  const remoteConfigRef = useRef<RemoteFormulaConfig>(remoteConfig)
  remoteConfigRef.current = remoteConfig
  const [recognizing, setRecognizing] = useState(0)
  const [pageVariables, setPageVariables] = useState<Record<string, number>>({})
  const pageVariablesRef = useRef<Record<string, number>>({})
  pageVariablesRef.current = pageVariables
  const angleModeRef = useRef<AngleMode>(angleMode)
  angleModeRef.current = angleMode
  const lastEvaluation = useRef('')

  const plotFunction = useCallback(
    async (latex: string, min: number, max: number, tMin: number, tMax: number, centerX = 0, centerY = 0) => {
      const engine = engineRef.current
      if (!engine) throw new Error('计算器尚未准备好')
      return engine.plot(latex, min, max, 241, tMin, tMax, pageVariables, centerX, centerY)
    },
    [pageVariables],
  )

  const onModelProgress = useCallback((ratio: number, file: string) => {
    setModel({ phase: 'loading', ratio, file })
  }, [])

  /** fresh：用户点了「重试」或在识别设置里点「重新加载模型」——释放会话并清掉未通过校验的缓存文件，只补下缺的 / 坏的 */
  const loadModel = useCallback(
    async (opts: { fresh?: boolean } = {}) => {
      const engine = engineRef.current
      if (!engine) return
      setModel({ phase: 'loading', ratio: 0, file: '' })
      try {
        const backend = await engine.load(onModelProgress, opts)
        setModel({ phase: 'ready', backend })
      } catch (e) {
        if (e instanceof DOMException && e.name === 'AbortError') return
        setModel({ phase: 'error', message: e instanceof Error ? e.message : '模型加载失败' })
      }
    },
    [onModelProgress],
  )

  useEffect(() => {
    const engine = acquireSharedMathEngine()
    engineRef.current = engine
    let alive = true
    void Promise.all([getSource(), isMfrModelCached()]).then(([cfg, cached]) => {
      if (!alive) return
      setSourceState(cfg)
      engine.setSource(cfg)
      // 共享引擎仍保持热会话时瞬间就绪，切走再回无需重载 120MB 模型
      if (engine.backend) {
        setModel({ phase: 'ready', backend: engine.backend })
      } else if (remoteConfigRef.current.mode === 'cloud' && isRemoteFormulaReady(remoteConfigRef.current)) {
        setModel({ phase: 'ready', backend: remoteConfigRef.current.provider })
      } else if (cached) {
        void loadModel()
      } else {
        setModel({ phase: 'prompt' })
      }
    })
    return () => {
      alive = false
      releaseSharedMathEngine()
      engineRef.current = null
    }
  }, [loadModel])

  // 变量按页面阅读顺序重新计算；只接受与当前笔迹快照一致的后台结果。
  useEffect(() => {
    const page = pageRef.current
    const engine = engineRef.current
    if (!page || !engine) return
    const entries = clusterStrokes(strokesRef.current).flatMap((block) => {
      const row = resultsRef.current.get(block.key)
      if (!row || !canEvaluateRecognition(row)) return []
      return [{ key: block.key, latex: row.edited ?? row.recognized }]
    })
    const signature = JSON.stringify([page.id, angleMode, entries])
    if (signature === lastEvaluation.current) return
    let active = true
    const timer = window.setTimeout(() => {
      void engine
        .evaluatePage(entries, angleMode)
        .then((output) => {
          if (!active || pageRef.current?.id !== page.id) return
          lastEvaluation.current = signature
          setPageVariables((previous) => (JSON.stringify(previous) === JSON.stringify(output.variables) ? previous : output.variables))
          let changed = false
          for (const entry of entries) {
            const old = resultsRef.current.get(entry.key)
            const next = output.results[entry.key]
            if (old && next && JSON.stringify(old.result) !== JSON.stringify(next)) {
              resultsRef.current.set(entry.key, { ...old, result: next })
              changed = true
            }
          }
          if (changed) {
            bump()
            markEdited('derived')
          }
        })
        .catch(() => {
          /* 识别结果仍可使用，下次编辑时重试 */
        })
    }, 150)
    return () => {
      active = false
      window.clearTimeout(timer)
    }
  }, [version, pageId, angleMode, pageRef, strokesRef, resultsRef, bump, markEdited])

  const getQueue = useCallback((): RecognitionQueue<RecognizeJob> => {
    if (queueRef.current) return queueRef.current
    const q = new RecognitionQueue<RecognizeJob>(
      async (job) => {
        const engine = engineRef.current
        if (!engine) throw new DOMException('已取消', 'AbortError')
        const computeOpts = {
          angleMode: angleModeRef.current,
          variables: pageVariablesRef.current,
        }
        const remoteCfg = remoteConfigRef.current
        const remoteReady = isRemoteFormulaReady(remoteCfg)
        const hasTrailEq = Boolean(detectTrailingEquals(job.strokes, job.charHeight))
        const tryRemote = async () => {
          const img = rasterizeStrokes(job.strokes, job.charHeight, { maxAspectRatio: 2.2 })
          const out = await recognizeFormulaRemotely(img, remoteCfg)
          const latex = recoverTrailingEquals(out.latex, hasTrailEq)
          const result = await engine.compute(job.key, latex, computeOpts)
          return { key: job.key, latex, confidence: out.confidence, ms: out.ms, result }
        }

        let r: Awaited<ReturnType<MathEngine['recognize']>>
        if (remoteReady && remoteCfg.mode === 'cloud') {
          try {
            r = await tryRemote()
          } catch {
            // 云端网络异常时无缝回退本地离线模型
            r = await engine.recognize(job.key, job.strokes, job.charHeight, onModelProgress, computeOpts)
          }
        } else {
          r = await engine.recognize(job.key, job.strokes, job.charHeight, onModelProgress, computeOpts)
          const shouldEnhance =
            remoteReady &&
            remoteCfg.mode === 'hybrid' &&
            (r.confidence < 0.72 || r.result.kind === 'error' || !r.latex.trim())
          if (shouldEnhance) {
            try {
              const enhanced = await tryRemote()
              if (enhanced.latex.trim() && (r.result.kind === 'error' || enhanced.result.kind !== 'error')) {
                r = enhanced
              }
            } catch {
              /* 混合增强失败时保留本地离线识别结果 */
            }
          }
        }
        // 模型若是在这次识别里顺带加载完的，状态条也要收起来
        setModel((m) => (m.phase === 'ready' ? m : { phase: 'ready', backend: engine.backend ?? remoteCfg.provider }))
        if (pageRef.current?.id !== job.pageId) return
        // 识别期间笔画变了（key 不在了）就丢弃，最新版本已在队列里
        const still = clusterStrokes(strokesRef.current).some((b) => b.key === job.key)
        if (!still) return
        resultsRef.current.set(job.key, { key: job.key, recognized: r.latex, result: r.result })
        setRevealed((previous) => {
          if (!previous.has(job.key)) return previous
          const next = new Set(previous)
          next.delete(job.key)
          return next
        })
        // 原公式局部重写后，保留未改变笔画的关联，并更新图像保存的表达式。
        const blocks = clusterStrokes(strokesRef.current)
        graphsRef.current = graphsRef.current.map((graph) => {
          if (!graph.sourceKey) return graph
          const nextKey = findGraphSource(graph.sourceKey, blocks)
          if (nextKey !== job.key || nextKey === graph.sourceKey) return graph
          return { ...graph, sourceKey: nextKey, expression: r.latex }
        })
        bump()
        markEdited('derived')
      },
      {
        onChange: () => {
          setRecognizing(queueRef.current?.busy ?? 0)
          bump()
        },
        onError: (_job, e) => {
          // 模型下载阶段的失败仍走底部的「换下载源 / 重试」条；块上同时有 ⚠ 标记可单独重试
          const message = e instanceof Error ? e.message : '识别失败'
          setModel((m) => (m.phase === 'loading' ? { phase: 'error', message } : m))
        },
      },
    )
    queueRef.current = q
    return q
  }, [bump, onModelProgress, markEdited, pageRef, strokesRef, resultsRef, graphsRef, setRevealed])

  useEffect(
    () => () => {
      queueRef.current?.dispose()
      queueRef.current = null
    },
    [],
  )

  /** 把当前笔迹下所有未识别的块（最新版本）交给队列；过时的排队请求被替换掉 */
  const runRecognition = useCallback(() => {
    const page = pageRef.current
    if (!engineRef.current || !page) return
    // 模型尚未经用户确认下载时，不偷偷触发 120MB 网络下载
    if (modelPhaseRef.current === 'prompt' || modelPhaseRef.current === 'idle') return
    const strokes = strokesRef.current
    const h = estimateCharHeight(strokes)
    const blocks = clusterStrokes(strokes, { charHeight: h })
    const jobs: RecognizeJob[] = []
    for (const block of blocks) {
      if (resultsRef.current.has(block.key)) continue
      // 忽略孤立误触微点（单笔且尺寸极小），避免弹出无意义的识别错误标记
      if (block.strokeIds.length === 1 && boxW(block.box) < 4 && boxH(block.box) < 4) continue
      const blockStrokes = strokes.filter((s) => block.strokeIds.includes(s.id))
      const blockH = estimateCharHeight(blockStrokes, h)
      jobs.push({ key: block.key, pageId: page.id, strokes: blockStrokes, charHeight: blockH })
    }
    getQueue().submit(jobs)
  }, [getQueue, pageRef, strokesRef, resultsRef])

  const retryBlock = useCallback(
    (key: string) => {
      getQueue().retry(key)
      runRecognition()
    },
    [getQueue, runRecognition],
  )

  const scheduleRecognition = useCallback(
    (immediate: boolean) => {
      window.clearTimeout(idleTimer.current)
      // 写完「=」后留 360ms 缓冲：写完算式几乎立刻出答案，同时在写 2x+3=7 这类方程时不会过早抢跑
      idleTimer.current = window.setTimeout(runRecognition, immediate ? 360 : IDLE_MS)
    },
    [runRecognition, idleTimer],
  )

  useEffect(() => () => window.clearTimeout(idleTimer.current), [idleTimer])

  // 打开页面或模型刚就绪后补识别（例如上次识别到一半退出，或用户先手写后点击下载模型）
  useEffect(() => {
    if (pageId && model.phase === 'ready') scheduleRecognition(false)
  }, [pageId, model.phase, scheduleRecognition])

  const afterChange = useCallback(
    (lastStroke?: Stroke) => {
      bump()
      markEdited('user')
      if (!lastStroke) {
        scheduleRecognition(false)
        return
      }
      const strokes = strokesRef.current
      const h = estimateCharHeight(strokes)
      const block = clusterStrokes(strokes, { charHeight: h }).find((b) => b.strokeIds.includes(lastStroke.id))
      const eq = block ? detectTrailingEquals(strokes.filter((s) => block.strokeIds.includes(s.id)), h) : null
      scheduleRecognition(Boolean(eq))
    },
    [bump, scheduleRecognition, markEdited, strokesRef],
  )

  const applySource = useCallback(async (cfg: ModelSourceConfig) => {
    setSourceState(cfg)
    engineRef.current?.setSource(cfg)
    await setSource(cfg)
  }, [])

  const applyRemoteConfig = useCallback((cfg: RemoteFormulaConfig) => {
    setRemoteConfigState(cfg)
    remoteConfigRef.current = cfg
    saveRemoteFormulaConfig(cfg)
    if (cfg.mode === 'cloud' && isRemoteFormulaReady(cfg) && modelPhaseRef.current === 'prompt') {
      setModel({ phase: 'ready', backend: cfg.provider })
    }
  }, [])

  const resetEvaluation = useCallback(() => {
    lastEvaluation.current = ''
    setPageVariables({})
    queueRef.current?.submit([])
  }, [])

  /** 立即求值整页变量与公式（供手动纠错提交使用，避免 150ms 防抖闪烁） */
  const evaluateEntriesNow = useCallback(
    async (entries: PageEntry[]) => {
      const page = pageRef.current
      const engine = engineRef.current
      if (!page || !engine) return null
      const mode = angleModeRef.current
      const signature = JSON.stringify([page.id, mode, entries])
      const output = await engine.evaluatePage(entries, mode)
      if (pageRef.current?.id !== page.id) return null
      lastEvaluation.current = signature
      setPageVariables((previous) => (JSON.stringify(previous) === JSON.stringify(output.variables) ? previous : output.variables))
      return output
    },
    [pageRef],
  )

  return {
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
  }
}
