import { computeLatex } from './compute'
import type { ComputeResult } from './types'
import { columnExpression, recognizeInk, type InkRecognition } from './inkRecognize'
import { incompleteRecognition } from './mathText'

export { columnExpression, recognizeInk, type InkRecognition }

/** 大括号存在但方程未识别全时，不能把单行的结果当作整个方程组的解。 */
export function computeRecognized(out: InkRecognition): ComputeResult {
  return out.issue ? incompleteRecognition(out.issue) : computeLatex(out.latex)
}
