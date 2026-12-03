/// <reference lib="webworker" />
/**
 * 手写识别 Worker（纯 ONNX 推理）：模型下载/加载、笔迹识别与 OCR 公式识图都关在这里，
 * 主线程只管画布手感；符号计算与绘图统一收拢在 plot.worker.ts，避免双 Worker 重复打包 ComputeEngine。
 *
 * 所有请求串行执行：同一时刻只跑一个推理，避免两个块同时识别把手机内存顶满。
 */
import { getOnnxRunner, type InlineOnnxRunner } from '@/lib/onnx'
import { Pix2TextMfrRecognizer } from './pix2textMfr'
import { rasterizeStrokes } from './preprocess'
import { recognizeInk } from './inkRecognize'
import type { ModelSourceConfig, RecognizeOutput } from './recognizer'
import type { Stroke } from './types'
import type { WorkerIn, WorkerOut } from './workerProtocol'

const runner = getOnnxRunner() as InlineOnnxRunner
const recognizer = new Pix2TextMfrRecognizer({ runtime: runner })

let queue: Promise<unknown> = Promise.resolve()
function enqueue<T>(job: () => Promise<T>): Promise<T> {
  const next = queue.then(job, job)
  queue = next.catch(() => undefined)
  return next
}

const post = (msg: WorkerOut) => self.postMessage(msg)

const LOW_CONFIDENCE_RETRY_THRESHOLD = 0.74

function hasMeaningfulMath(latex: string): boolean {
  const clean = latex.replace(/\\(?:text|mathrm)\{[^}]*\}/g, '').replace(/\s+/g, '')
  return /[\dA-Za-z+\-*/=^\\]/.test(clean)
}

/**
 * 自适应双视图推理：
 * 首选保比例常规视图；若识别为空或置信度低于 0.74，自动用更近正方形留白 + 略细笔宽重渲再试一次，择优返回。
 */
async function recognizeBlockStrokes(strokes: Stroke[], charHeight: number): Promise<RecognizeOutput> {
  const primary = await recognizer.recognize(rasterizeStrokes(strokes, charHeight))
  if (primary.confidence >= LOW_CONFIDENCE_RETRY_THRESHOLD && hasMeaningfulMath(primary.latex)) {
    return primary
  }
  const alt = await recognizer.recognize(
    rasterizeStrokes(strokes, charHeight, { maxAspectRatio: 1.6, lineScale: 0.82, padScale: 1.2 }),
  )
  const primaryValid = hasMeaningfulMath(primary.latex)
  const altValid = hasMeaningfulMath(alt.latex)
  if (!primaryValid && altValid) return { ...alt, ms: primary.ms + alt.ms }
  if (altValid && alt.confidence > primary.confidence + 0.04) return { ...alt, ms: primary.ms + alt.ms }
  return { ...primary, ms: primary.ms + alt.ms }
}

self.onmessage = (e: MessageEvent<WorkerIn>) => {
  const msg = e.data
  if (msg.type === 'config') {
    recognizer.setSource(msg.source as ModelSourceConfig)
    return
  }
  void enqueue(async () => {
    try {
      if (msg.type === 'load') {
        if (msg.fresh) await recognizer.reset()
        await recognizer.load((p) => post({ type: 'progress', id: msg.id, ratio: p.ratio, file: p.file }))
        post({ type: 'loaded', id: msg.id, backend: recognizer.backend ?? 'wasm' })
        return
      }
      if (msg.type === 'recognize') {
        await recognizer.load((p) => post({ type: 'progress', id: msg.id, ratio: p.ratio, file: p.file }))
        const out = await recognizeInk(msg.strokes, msg.charHeight, (strokes) =>
          recognizeBlockStrokes(strokes, msg.charHeight))
        post({
          type: 'recognizedRaw',
          id: msg.id,
          key: msg.key,
          latex: out.latex,
          confidence: out.confidence,
          ms: out.ms,
          issue: out.issue,
        })
        return
      }
      if (msg.type === 'recognizeImage') {
        await recognizer.load((p) => post({ type: 'progress', id: msg.id, ratio: p.ratio, file: p.file }))
        const out = await recognizer.recognize(msg.image)
        post({
          type: 'recognizedImage',
          id: msg.id,
          latex: out.latex,
          confidence: out.confidence,
          ms: out.ms,
        })
      }
    } catch (err) {
      post({ type: 'error', id: msg.id, message: err instanceof Error ? err.message : String(err) })
    }
  })
}
