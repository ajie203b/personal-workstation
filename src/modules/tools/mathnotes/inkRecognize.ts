import { flattenColumnArithmetic, normalizeLatex } from './latexNormalize'
import { columnRows, systemRows, detectTrailingEquals } from './geometry'
import { recoverTrailingEquals } from './mathText'
import type { RecognizeOutput } from './recognizer'
import type { Stroke } from './types'

/** 分行后只接受明确的数字与运算符；缺失操作符时交还用户纠错。 */
export function columnExpression(rawRows: string[]): string | null {
  if (rawRows.length < 2 || rawRows.length > 4) return null
  const lines = rawRows.map(row => normalizeLatex(row).replace(/\s+/g, ''))
  for (let i = 1; i < lines.length; i++) {
    lines[i] = lines[i].replace(/^[xX](?=\d)/, '\\times')
  }
  if (!lines.slice(1).some((line) => /^(?:[+-]|\\times|\\div|\\cdot)/.test(line))) return null
  const flat = flattenColumnArithmetic(lines)
  return flat ? `${flat}=` : null
}

/** 竖式优先识别两行；解析不确定或分行失败时保留完整笔迹的识别结果。 */
export type InkRecognition = RecognizeOutput & { issue?: 'system' | 'column' }

export async function recognizeInk(strokes: Stroke[], charHeight: number, recognize: (ink: Stroke[]) => Promise<RecognizeOutput>): Promise<InkRecognition> {
  const system = systemRows(strokes, charHeight)
  const partialRows: string[] = []
  if (system) {
    try {
      const rows: RecognizeOutput[] = []
      for (const row of system.rows) {
        const recognized = await recognize(row)
        rows.push(recognized)
        partialRows.push(recognized.latex)
      }
      if (rows.every(row => (row.latex.match(/[=＝]/g) ?? []).length === 1 && !/[=＝]\s*$/.test(row.latex))) {
        return { latex: rows.map(row => row.latex).join('\n'), confidence: Math.min(...rows.map(row => row.confidence)), ms: rows.reduce((sum, row) => sum + row.ms, 0) }
      }
    } catch {
      // 单行识别失败时回退为整块识别。
    }
  }
  const column = system ? null : columnRows(strokes, charHeight)
  if (column) {
    try {
      const recognizedRows: RecognizeOutput[] = []
      for (const row of column.rows) {
        recognizedRows.push(await recognize(row))
      }
      const latex = columnExpression(recognizedRows.map((r) => r.latex))
      if (latex) {
        return {
          latex,
          confidence: Math.min(...recognizedRows.map((r) => r.confidence)),
          ms: recognizedRows.reduce((sum, r) => sum + r.ms, 0),
        }
      }
    } catch {
      // 单行识别失败仍可尝试整块。
    }
  }
  const out = await recognize(strokes)
  if (system) {
    const completeEnvironment = /\\begin\{(?:cases|array|aligned|gathered)\}/.test(out.latex) && (out.latex.match(/\\\\/g) ?? []).length >= system.rows.length - 1
    if (!completeEnvironment) return { ...out, latex: partialRows.length === system.rows.length ? partialRows.join('\n') : out.latex, issue: 'system' }
    return out
  }
  if (column) {
    const compact = normalizeLatex(out.latex).replace(/\s+/g, '').replace(/=$/, '')
    const rows = compact.split(/(?<!^)(?=[+-]|\\(?:times|div|cdot))/)
    const latex = rows.length === column.rows.length ? columnExpression(rows) : null
    return latex ? { ...out, latex } : { ...out, issue: 'column' }
  }
  return { ...out, latex: recoverTrailingEquals(out.latex, Boolean(detectTrailingEquals(strokes, charHeight))) }
}
