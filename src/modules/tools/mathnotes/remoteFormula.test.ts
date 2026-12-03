import { describe, expect, it, vi } from 'vitest'
import {
  DEFAULT_REMOTE_FORMULA_CONFIG,
  extractPureLatex,
  recognizeFormulaRemotely,
} from './remoteFormula'
import type { GrayImage } from './preprocess'

const sampleImg: GrayImage = { data: new Uint8ClampedArray([255, 0, 255, 0]), width: 2, height: 2 }

describe('remoteFormula（可选云端公式识别后端）', () => {
  it('清洗各种 Markdown 代码块和美元符号外壳，保留纯净 LaTeX', () => {
    expect(extractPureLatex('```latex\n12 + 35 =\n```')).toBe('12 + 35 =')
    expect(extractPureLatex('$$\\begin{pmatrix}1 & 2 \\\\ 3 & 4\\end{pmatrix}$$')).toBe('\\begin{pmatrix}1 & 2 \\\\ 3 & 4\\end{pmatrix}')
    expect(extractPureLatex('\\[x^2 + 1 = 0\\]')).toBe('x^2 + 1 = 0')
    expect(extractPureLatex('$\\frac{1}{2}$')).toBe('\\frac{1}{2}')
  })

  it('调用 SimpleTex 接口解析公式与置信度', async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({
      status: true,
      res: { latex: '12 + 35 =', conf: 0.98 },
    }), { status: 200 }))
    const out = await recognizeFormulaRemotely(
      sampleImg,
      { ...DEFAULT_REMOTE_FORMULA_CONFIG, mode: 'cloud', provider: 'simpletex', apiKey: 'test-token' },
      { fetchImpl: fetchMock as unknown as typeof fetch, blobEncoder: async () => new Blob(['png'], { type: 'image/png' }) },
    )
    expect(out.latex).toBe('12 + 35 =')
    expect(out.confidence).toBe(0.98)
    expect(fetchMock).toHaveBeenCalledWith(
      'https://server.simpletex.net/api/latex_ocr',
      expect.objectContaining({ method: 'POST', headers: { token: 'test-token' } }),
    )
  })

  it('调用 OpenAI 兼容视觉模型并剥离 Markdown 外壳', async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({
      choices: [{ message: { content: '```latex\n\\begin{pmatrix}1&2\\\\3&4\\end{pmatrix}\\begin{pmatrix}5&6\\\\7&8\\end{pmatrix}=\n```' } }],
    }), { status: 200 }))
    const out = await recognizeFormulaRemotely(
      sampleImg,
      {
        mode: 'hybrid',
        provider: 'openai-vision',
        apiKey: 'sk-test',
        endpoint: 'https://example.api/v1',
        model: 'gemini-2.5-flash',
      },
      { fetchImpl: fetchMock as unknown as typeof fetch, blobEncoder: async () => new Blob(['png'], { type: 'image/png' }) },
    )
    expect(out.latex).toBe('\\begin{pmatrix}1&2\\\\3&4\\end{pmatrix}\\begin{pmatrix}5&6\\\\7&8\\end{pmatrix}=')
    expect(fetchMock).toHaveBeenCalledWith(
      'https://example.api/v1/chat/completions',
      expect.objectContaining({ method: 'POST' }),
    )
  })
})
