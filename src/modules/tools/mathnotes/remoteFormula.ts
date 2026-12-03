/**
 * 可选高精度云端公式识别后端（应对潦草鼠标笔迹、复杂矩阵与多行方程组）：
 * - SimpleTex API（国内直连，专攻手写与印刷公式 OCR）
 * - OpenAI 兼容视觉接口（支持 Gemini / GPT-4o-mini / Qwen-VL 等任意兼容 /chat/completions 服务）
 *
 * 所有 API Token / Key 仅存本机 localStorage，绝对不进备份文件或 WebDAV 同步。
 */
import { bytesToBase64 } from '@/lib/http'
import type { GrayImage } from './preprocess'
import type { RecognizeOutput } from './recognizer'

export type FormulaBackendMode = 'local' | 'hybrid' | 'cloud'
export type RemoteFormulaProvider = 'simpletex' | 'openai-vision'

export interface RemoteFormulaConfig {
  mode: FormulaBackendMode
  provider: RemoteFormulaProvider
  /** SimpleTex UAT Token，或 OpenAI 兼容 API Key */
  apiKey: string
  /** OpenAI 兼容 API Base URL（默认 https://api.openai.com/v1） */
  endpoint: string
  /** 视觉模型名称（默认 gpt-4o-mini，可填 gemini-2.5-flash / qwen-vl-max 等） */
  model: string
}

const STORAGE_KEY = 'kairos:mathnotes-remote-formula'
export const DEFAULT_REMOTE_FORMULA_CONFIG: RemoteFormulaConfig = {
  mode: 'local',
  provider: 'simpletex',
  apiKey: '',
  endpoint: 'https://api.openai.com/v1',
  model: 'gpt-4o-mini',
}

export function loadRemoteFormulaConfig(): RemoteFormulaConfig {
  try {
    const raw = localStorage.getItem(STORAGE_KEY)
    if (!raw) return { ...DEFAULT_REMOTE_FORMULA_CONFIG }
    const parsed = JSON.parse(raw) as Partial<RemoteFormulaConfig>
    const mode: FormulaBackendMode = parsed.mode === 'hybrid' || parsed.mode === 'cloud' ? parsed.mode : 'local'
    const provider: RemoteFormulaProvider = parsed.provider === 'openai-vision' ? 'openai-vision' : 'simpletex'
    return {
      mode,
      provider,
      apiKey: typeof parsed.apiKey === 'string' ? parsed.apiKey.trim() : '',
      endpoint: typeof parsed.endpoint === 'string' && parsed.endpoint.trim() ? parsed.endpoint.trim() : DEFAULT_REMOTE_FORMULA_CONFIG.endpoint,
      model: typeof parsed.model === 'string' && parsed.model.trim() ? parsed.model.trim() : DEFAULT_REMOTE_FORMULA_CONFIG.model,
    }
  } catch {
    return { ...DEFAULT_REMOTE_FORMULA_CONFIG }
  }
}

export function saveRemoteFormulaConfig(cfg: RemoteFormulaConfig): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify({
      mode: cfg.mode,
      provider: cfg.provider,
      apiKey: cfg.apiKey.trim(),
      endpoint: cfg.endpoint.trim() || DEFAULT_REMOTE_FORMULA_CONFIG.endpoint,
      model: cfg.model.trim() || DEFAULT_REMOTE_FORMULA_CONFIG.model,
    }))
  } catch {
    /* 隐私模式不可写时忽略 */
  }
}

export function isRemoteFormulaReady(cfg: RemoteFormulaConfig): boolean {
  return cfg.mode !== 'local' && cfg.apiKey.trim().length > 0
}

/** 从视觉模型或公式 API 的返回文本中清洗出纯净 LaTeX */
export function extractPureLatex(raw: string): string {
  let s = raw.trim()
  if (!s) return ''
  // 剥离 markdown 代码块
  const fenced = /```(?:latex|tex|math)?\s*([\s\S]*?)```/i.exec(s)
  if (fenced) s = fenced[1].trim()
  // 剥离外层 $$ ... $$ / \[ ... \] / \( ... \) / $ ... $
  if ((s.startsWith('$$') && s.endsWith('$$')) || (s.startsWith('\\[') && s.endsWith('\\]'))) {
    s = s.slice(2, -2).trim()
  } else if (s.startsWith('\\(') && s.endsWith('\\)')) {
    s = s.slice(2, -2).trim()
  } else if (s.startsWith('$') && s.endsWith('$') && s.length > 2) {
    s = s.slice(1, -1).trim()
  }
  return s.replace(/^latex:\s*/i, '').trim()
}

/** 白底黑字灰度图 → PNG Blob（仅在浏览器 Canvas 环境运行） */
export async function grayImageToPngBlob(img: GrayImage): Promise<Blob> {
  const canvas = document.createElement('canvas')
  canvas.width = img.width
  canvas.height = img.height
  const ctx = canvas.getContext('2d')
  if (!ctx) throw new Error('画布上下文不可用')
  const rgba = new Uint8ClampedArray(img.width * img.height * 4)
  for (let i = 0; i < img.data.length; i++) {
    const v = img.data[i]
    rgba[i * 4] = v
    rgba[i * 4 + 1] = v
    rgba[i * 4 + 2] = v
    rgba[i * 4 + 3] = 255
  }
  ctx.putImageData(new ImageData(rgba, img.width, img.height), 0, 0)
  const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/png'))
  if (!blob) throw new Error('无法编码公式图像')
  return blob
}

async function blobToBase64(blob: Blob): Promise<string> {
  return bytesToBase64(new Uint8Array(await blob.arrayBuffer()))
}

const VISION_SYSTEM_PROMPT =
  'You are a strict handwritten math formula OCR engine. Return ONLY the exact LaTeX expression visible in the image (keep trailing "=" if written, preserve matrices using \\begin{pmatrix}...\\end{pmatrix} or \\begin{bmatrix}...\\end{bmatrix}). Do NOT solve the formula, do NOT add explanations, do NOT wrap in markdown or dollar signs.'

export async function recognizeFormulaRemotely(
  img: GrayImage,
  cfg: RemoteFormulaConfig,
  opts: { fetchImpl?: typeof fetch; blobEncoder?: (image: GrayImage) => Promise<Blob>; timeoutMs?: number } = {},
): Promise<RecognizeOutput> {
  if (!cfg.apiKey.trim()) throw new Error('尚未配置云端公式识别密钥')
  const fetchFn = opts.fetchImpl ?? fetch
  const encodeBlob = opts.blobEncoder ?? grayImageToPngBlob
  const startedAt = Date.now()
  const pngBlob = await encodeBlob(img)
  const ctrl = new AbortController()
  const timer = setTimeout(() => ctrl.abort(new Error('云端识别超时')), opts.timeoutMs ?? 15_000)

  try {
    if (cfg.provider === 'simpletex') {
      const form = new FormData()
      form.append('file', pngBlob, 'formula.png')
      const res = await fetchFn('https://server.simpletex.net/api/latex_ocr', {
        method: 'POST',
        headers: { token: cfg.apiKey.trim() },
        body: form,
        signal: ctrl.signal,
      })
      if (!res.ok) throw new Error(`SimpleTex 请求失败（HTTP ${res.status}）`)
      const data = await res.json() as { status?: boolean; res?: { latex?: string; conf?: number }; err_info?: { err_msg?: string } }
      if (!data.status || !data.res?.latex) {
        throw new Error(data.err_info?.err_msg || 'SimpleTex 未识别到有效公式')
      }
      return {
        latex: extractPureLatex(data.res.latex),
        confidence: typeof data.res.conf === 'number' ? Math.max(0, Math.min(1, data.res.conf)) : 0.95,
        ms: Date.now() - startedAt,
      }
    }

    const base = cfg.endpoint.trim().replace(/\/+$/, '')
    const url = /\/chat\/completions$/i.test(base) ? base : `${base}/chat/completions`
    const b64 = await blobToBase64(pngBlob)
    const res = await fetchFn(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${cfg.apiKey.trim()}`,
      },
      body: JSON.stringify({
        model: cfg.model.trim() || DEFAULT_REMOTE_FORMULA_CONFIG.model,
        temperature: 0,
        max_tokens: 256,
        messages: [
          { role: 'system', content: VISION_SYSTEM_PROMPT },
          {
            role: 'user',
            content: [
              { type: 'text', text: 'Transcribe this handwritten math expression into LaTeX.' },
              { type: 'image_url', image_url: { url: `data:image/png;base64,${b64}` } },
            ],
          },
        ],
      }),
      signal: ctrl.signal,
    })
    if (!res.ok) throw new Error(`视觉识别接口失败（HTTP ${res.status}）`)
    const data = await res.json() as { choices?: Array<{ message?: { content?: string } }> }
    const content = data.choices?.[0]?.message?.content ?? ''
    const latex = extractPureLatex(content)
    if (!latex) throw new Error('云端模型未返回有效公式')
    return { latex, confidence: 0.96, ms: Date.now() - startedAt }
  } finally {
    clearTimeout(timer)
  }
}
