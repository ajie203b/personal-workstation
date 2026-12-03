import { importDoc } from '@/db/docs'
import { fmtDateTime } from '@/lib/date'
import { isSaveCancelled, openSavedAction, saveBlob } from '@/lib/saveFile'
import { GRID, HAND_FONT, cssVar, drawStroke, plainOf, resolveStrokeColor, type OverlayItem } from './canvasDraw'
import { buildMathNoteMarkdown } from './exportMarkdown'
import { clusterStrokes, strokeBox, unionBox } from './geometry'
import { normalizeLatex } from './latexNormalize'
import type { BlockResult, NoteGraph, Stroke } from './types'

type ToastFn = (msg: string, action?: { label: string; run: () => void }) => void

/** 复制本页全部算式与计算结果到剪贴板 */
export async function copyMathPageFormulas(
  strokes: Stroke[],
  results: Map<string, BlockResult>,
  toast: ToastFn,
): Promise<void> {
  const blocks = clusterStrokes(strokes)
  const lines: string[] = []
  for (const block of blocks) {
    const res = results.get(block.key)
    if (!res) continue
    const expr = normalizeLatex(res.edited ?? res.recognized)
    const r = res.result
    if (r.assigned) lines.push(`${r.assigned.name} = ${r.assigned.value}`)
    else if (r.kind === 'error') lines.push(`${expr}  [错误: ${r.message ?? ''}]`)
    else if (r.kind === 'none') lines.push(expr)
    else {
      const val = r.text || r.latex
      const suffix = r.alt ? ` (≈ ${r.alt})` : ''
      if (/=\s*$/.test(expr)) lines.push(`${expr} ${val}${suffix}`)
      else lines.push(`${expr}  →  ${val}${suffix}`)
    }
  }
  if (!lines.length) {
    toast('本页还没有可复制的计算结果')
    return
  }
  try {
    await navigator.clipboard.writeText(lines.join('\n'))
    toast(`已复制 ${lines.length} 条算式与结果`)
  } catch {
    toast('剪贴板写入失败')
  }
}

/** 将画布笔迹、嵌入式函数图像与计算答案渲染为高分 PNG 并保存 */
export async function exportMathPagePng(params: {
  title: string
  strokes: Stroke[]
  graphs: NoteGraph[]
  overlay: OverlayItem[]
  overlayEl: HTMLDivElement | null
  toast: ToastFn
}): Promise<void> {
  const { title, strokes, graphs, overlay, overlayEl, toast } = params
  if (!strokes.length && !graphs.length) {
    toast('当前页面为空，暂无内容可导出')
    return
  }
  let box = strokes.reduce(
    (acc, s) => unionBox(acc, strokeBox(s)),
    { minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity },
  )
  for (const g of graphs) {
    box = unionBox(box, { minX: g.x, minY: g.y, maxX: g.x + g.width, maxY: g.y + g.height })
  }
  if (!Number.isFinite(box.minX)) return

  const pad = 48
  const extraRight = 220
  const extraBottom = 90
  const w = Math.max(480, Math.ceil(box.maxX - box.minX + pad * 2 + extraRight))
  const h = Math.max(360, Math.ceil(box.maxY - box.minY + pad * 2 + extraBottom))
  const scale = Math.min(3, Math.max(2, Math.floor(2800 / Math.max(w, h))))
  const out = document.createElement('canvas')
  out.width = w * scale
  out.height = h * scale
  const ctx = out.getContext('2d')
  if (!ctx) return
  ctx.scale(scale, scale)

  const bg = cssVar('--canvas', '#ffffff')
  const surface = cssVar('--surface', '#ffffff')
  const outline = cssVar('--outline', '#cbd5e1')
  const onSurface = cssVar('--on-surface', '#1d1d1f')
  const onSurface2 = cssVar('--on-surface-2', '#64748b')
  const primary = cssVar('--primary', '#2563eb')

  ctx.fillStyle = bg
  ctx.fillRect(0, 0, w, h)
  ctx.strokeStyle = 'rgba(148, 163, 184, 0.22)'
  ctx.lineWidth = 1
  for (let gx = 0; gx <= w; gx += GRID) {
    ctx.beginPath(); ctx.moveTo(gx, 0); ctx.lineTo(gx, h); ctx.stroke()
  }
  for (let gy = 0; gy <= h; gy += GRID) {
    ctx.beginPath(); ctx.moveTo(0, gy); ctx.lineTo(w, gy); ctx.stroke()
  }

  ctx.save()
  ctx.translate(pad - box.minX, pad - box.minY)
  ctx.lineCap = 'round'
  ctx.lineJoin = 'round'
  for (const s of strokes) {
    const color = resolveStrokeColor(s.color)
    ctx.strokeStyle = color
    ctx.fillStyle = color
    drawStroke(ctx, s)
  }

  for (const g of graphs) {
    ctx.save()
    ctx.fillStyle = surface
    ctx.strokeStyle = outline
    ctx.lineWidth = 1.2
    ctx.beginPath()
    ctx.roundRect(g.x, g.y, g.width, g.height, 12)
    ctx.fill()
    ctx.stroke()
    const headerH = 32
    ctx.fillStyle = onSurface
    ctx.font = '500 12px system-ui, sans-serif'
    ctx.textBaseline = 'middle'
    ctx.fillText(g.expression.slice(0, 32), g.x + 10, g.y + headerH / 2, g.width - 20)
    ctx.strokeStyle = outline
    ctx.beginPath()
    ctx.moveTo(g.x, g.y + headerH)
    ctx.lineTo(g.x + g.width, g.y + headerH)
    ctx.stroke()

    const svgNode = overlayEl?.querySelector<SVGSVGElement>(`[data-graph-id="${g.id}"] svg`)
    if (svgNode) {
      try {
        const rawSvg = new XMLSerializer()
          .serializeToString(svgNode)
          .replaceAll('var(--primary)', primary)
          .replaceAll('var(--outline)', outline)
          .replaceAll('var(--surface)', surface)
          .replaceAll('var(--on-surface-2)', onSurface2)
          .replaceAll('var(--on-surface)', onSurface)
        const img = new Image()
        const svgBlob = new Blob([rawSvg], { type: 'image/svg+xml;charset=utf-8' })
        const svgUrl = URL.createObjectURL(svgBlob)
        await new Promise<void>((resolve) => {
          img.onload = () => {
            ctx.drawImage(img, g.x + 2, g.y + headerH + 2, g.width - 4, g.height - headerH - 4)
            URL.revokeObjectURL(svgUrl)
            resolve()
          }
          img.onerror = () => {
            URL.revokeObjectURL(svgUrl)
            resolve()
          }
          img.src = svgUrl
        })
      } catch {
        /* 图像序列化失败时保留外框 */
      }
    }
    ctx.restore()
  }

  const isDark = document.documentElement.classList.contains('dark')
  const ansColor = cssVar('--answer', isDark ? '#FBBF24' : '#B45309')
  ctx.textBaseline = 'middle'
  for (const it of overlay) {
    const r = it.res?.result
    if (!r || r.kind === 'error' || (r.kind === 'none' && !r.assigned)) continue
    const label = r.assigned ? `✓ = ${r.assigned.value}` : (r.text || plainOf(r.latex)) + (r.alt ? ` ≈ ${r.alt}` : '')
    if (!label) continue
    ctx.font = `${it.fontWeight ?? 500} ${it.fontSize}px ${HAND_FONT}`
    ctx.strokeStyle = bg
    ctx.lineWidth = 4
    ctx.lineJoin = 'round'
    ctx.strokeText(label, it.x, it.y)
    ctx.fillStyle = ansColor
    ctx.fillText(label, it.x, it.y)
  }
  ctx.restore()

  const blob = await new Promise<Blob | null>((resolve) => out.toBlob(resolve, 'image/png'))
  if (!blob) {
    toast('导出图片失败')
    return
  }
  const safeTitle = (title || '手写计算').replace(/[\\/:*?"<>|]/g, '_')
  try {
    const saved = await saveBlob(blob, `${safeTitle}.png`)
    toast(`已导出到${saved}`, openSavedAction())
  } catch (err) {
    if (!isSaveCancelled(err)) toast('导出图片失败')
  }
}

/** 将本页已识别算式、变量与函数图像导出为 Markdown 笔记并存入文档库 */
export async function exportMathPageMarkdown(params: {
  title: string
  results: BlockResult[]
  variables: Record<string, number>
  graphs: NoteGraph[]
  toast: ToastFn
  onOpenDoc: (docId: string) => void
}): Promise<void> {
  const { title, results, variables, graphs, toast, onOpenDoc } = params
  const md = buildMathNoteMarkdown({
    title: title || '手写计算',
    results,
    variables,
    graphs,
    exportedAt: fmtDateTime(new Date()),
  })
  const safeTitle = (title || '手写计算').replace(/[\\/:*?"<>|]/g, '_').trim() || '手写计算'
  try {
    const file = new File([md], `${safeTitle}.md`, { type: 'text/markdown' })
    const { doc, duplicated } = await importDoc(file)
    toast(duplicated ? `文档库已存在相同笔记《${doc.title}》` : `已存入文档库《${doc.title}》`, {
      label: '立即阅读',
      run: () => onOpenDoc(doc.id),
    })
  } catch {
    toast('导出 Markdown 失败，请重试')
  }
}
