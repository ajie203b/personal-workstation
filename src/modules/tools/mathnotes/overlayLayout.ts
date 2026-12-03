import { FAIL_MARK_WIDTH, MARK_WIDTH, plainOf, type OverlayItem } from './canvasDraw'
import { clusterStrokes, columnRows, detectTrailingEquals, estimateAnswerWidth, estimateCharHeight, fitAnswer, layoutOverlayItems } from './geometry'
import { normalizeLatex } from './latexNormalize'
import type { BlockResult, Stroke } from './types'

/** 根据当前画布笔迹、识别结果与实测尺寸计算不重叠的答案浮层布局 */
export function computeOverlayItems(params: {
  strokes: Stroke[]
  results: Map<string, BlockResult>
  failureOf?: (key: string) => string | undefined
  viewW: number
  zoom: number
  showLatex: boolean
  answerSizes: Map<string, { width: number; height: number }>
}): OverlayItem[] {
  const { strokes, results, failureOf, viewW, zoom, showLatex, answerSizes } = params
  if (!strokes.length) return []
  const h = estimateCharHeight(strokes)
  const blocks = clusterStrokes(strokes, { charHeight: h })
  const worldViewW = viewW > 0 ? viewW / zoom : 0
  const items: OverlayItem[] = []
  const widths: number[] = []

  for (const block of blocks) {
    const res = results.get(block.key) ?? null
    const failed = res ? undefined : failureOf?.(block.key)
    const pending = !res && !failed
    const blockStrokes = strokes.filter((s) => block.strokeIds.includes(s.id))
    const blockHeight = estimateCharHeight(blockStrokes, h)
    const column = columnRows(blockStrokes, blockHeight)
    const eq = column ? null : detectTrailingEquals(blockStrokes, blockHeight)
    const r = res?.result
    const isAssigned = r?.kind === 'none' && Boolean(r.assigned)
    const canCorrect = r?.kind === 'none' && !isAssigned && Boolean(eq || column)
    const isMark = !r || r.kind === 'error' || canCorrect || isAssigned
    const inline = r?.kind === 'inline' || (isMark && eq)
    // 横向求值结果即使手写等号略有倾斜未被几何检出，也优先贴在算式最右端同一基线上
    const fallbackInlineAnchor = { box: block.box, midY: (block.box.minY + block.box.maxY) / 2 }
    const anchorEq = inline
      ? (eq ?? (column ? null : fallbackInlineAnchor))
      : isMark
        ? { box: { ...block.box, maxX: block.box.maxX + 10 - h * 0.3 }, midY: (block.box.minY + block.box.maxY) / 2 }
        : null
    const fontSize = Math.round(Math.min(96, Math.max(18, blockHeight * 0.95)))
    const measured = answerSizes.get(block.key)?.width
    const width = !r
      ? failed
        ? FAIL_MARK_WIDTH
        : 92
      : r.kind === 'error'
        ? MARK_WIDTH
        : isAssigned
          ? Math.max(68, (r.assigned!.value.length + 4) * 9)
          : (measured ?? estimateAnswerWidth(plainOf(r.text || r.latex), anchorEq ? fontSize : Math.round(fontSize * 0.75), r.alt))
    const a = fitAnswer(block, anchorEq, blockHeight, {
      answerWidth: width,
      viewWidth: worldViewW,
      alignRight: Boolean(column) && !isMark,
    })
    const blockPenWidth = blockStrokes.reduce((sum, stroke) => sum + stroke.width, 0) / Math.max(1, blockStrokes.length)
    const fontWeight = Math.max(400, Math.min(600, Math.round((blockPenWidth / blockHeight) * 3000 / 100) * 100 + 300))
    widths.push(width)
    items.push({
      key: block.key,
      block,
      res,
      failed,
      pending,
      x: a.x,
      y: a.y,
      fontSize: a.fontSize,
      fontWeight,
      canCorrect,
      placement: a.placement,
      maxWidth: a.maxWidth,
    })
  }

  const laidOut = layoutOverlayItems(
    items.map((it, idx) => ({
      key: it.key,
      block: it.block,
      x: it.x,
      y: it.y,
      fontSize: it.fontSize,
      placement: it.placement,
      answerWidth: widths[idx],
      answerHeight: answerSizes.get(it.key)?.height,
      hasChip: showLatex && Boolean(it.res),
      chipWidth: it.res ? Math.min(280, Math.max(64, plainOf(normalizeLatex(it.res.edited ?? it.res.recognized)).length * 8 + 20)) : 0,
    })),
    worldViewW,
  )

  return items.map((it) => {
    const pos = laidOut.get(it.key)
    return pos ? { ...it, x: pos.x, y: pos.y, chipPos: pos.chipPos } : it
  })
}
