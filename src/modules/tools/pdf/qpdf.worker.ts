/// <reference lib="webworker" />
import wasmUrl from '@neslinesli93/qpdf-wasm/dist/qpdf.wasm?url'
import { executeQpdf } from './qpdfRuntime'
import type { PdfJob } from './qpdfTypes'

// 上游 Emscripten 直接写 console；拦截为内存诊断，避免文件/密码出现在开发者日志中。
let diagnostics = ''
const capture = (...args: unknown[]) => {
  const line = args.map(String).join(' ')
  diagnostics = (diagnostics + line + '\n').slice(-16000)
  const progress = /progress:\s*(\d+)%/.exec(line)
  if (progress) self.postMessage({ type: 'progress', percent: 35 + Math.round(Number(progress[1]) * 0.6), label: '写入结果' })
}
console.log = capture
console.error = capture
console.warn = capture

self.onmessage = async (event: MessageEvent<{ bytes: Uint8Array; job: PdfJob }>) => {
  try {
    self.postMessage({ type: 'progress', percent: 10, label: '加载本地 PDF 引擎' })
    const { bytes, job } = event.data
    let input = bytes
    if (job.kind === 'compress' && job.preset === 'small' && !job.password) {
      self.postMessage({ type: 'progress', percent: 15, label: '正在缩小高分辨率图片' })
      try {
        const { downsamplePdfJpegs } = await import('./downsamplePdf')
        input = await downsamplePdfJpegs(bytes)
      } catch {
        // 特殊文件仍可交由 qpdf 优化结构。
      }
    }
    const result = await executeQpdf(input, job, {
      wasmUrl, diagnostics: () => diagnostics,
      onReady: () => self.postMessage({ type: 'progress', percent: 35, label: '正在处理 PDF' }),
    })
    if (input !== bytes) {
      result.originalSize = bytes.length
      result.usedOriginal = false
    }
    self.postMessage({ type: 'result', result }, { transfer: [result.bytes.buffer] })
  } catch (error) {
    self.postMessage({ type: 'error', message: error instanceof Error ? error.message : 'PDF 处理失败' })
  } finally {
    diagnostics = ''
  }
}
