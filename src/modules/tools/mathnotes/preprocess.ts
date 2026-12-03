/**
 * 识别前处理（纯 JS，不依赖 canvas，Worker / 单测里都能跑）：
 * 1. 对鼠标/触控原始笔迹做轻度重采样与 Chaikin 平滑，去除鼠标采样稀疏带来的尖锐锯齿；
 * 2. 按字高统一缩放并自动保比例补白（将极扁算式的宽高比钳制在 maxAspectRatio 以内），
 *    避免 `12+35=` 等单行短算式在 384×384 拉伸时被纵向拉成细长面条；
 * 3. 支持不同留白/线宽组合（供低置信度二次重试择优），并提供 RGBA 截图 → 白底黑字灰度图转换（供本地 OCR 公式识别共用）。
 */
import { boxH, boxW, strokeBox, unionBox, EMPTY_BOX } from './geometry'
import type { InkPoint, Stroke } from './types'

export const MFR_INPUT_SIZE = 384
/** 栅格化时把字高统一缩放到多少像素 */
export const RASTER_CHAR_PX = 48
/** 栅格化笔宽（像素） */
export const RASTER_LINE_PX = 4
/** 栅格图最长边上限，防止一整行长算式吃太多内存 */
const MAX_RASTER_SIDE = 4096

export interface GrayImage {
  /** 0=黑 255=白 */
  data: Uint8ClampedArray
  width: number
  height: number
}

export interface RasterizeOptions {
  /** 允许的最大宽高比（默认 2.4；低置信度重试可用 1.6 更接近正方形以减少拉伸变形） */
  maxAspectRatio?: number
  /** 笔宽倍率（默认 1.0；低置信度重试可略降笔宽防止数字内部空洞糊死） */
  lineScale?: number
  /** 留白倍率（默认 1.0） */
  padScale?: number
}

/** 鼠标笔迹去锯齿平滑：保留首尾端点，对过长直线段轻微插值后做单轮 1/4-3/4 切角平滑 */
export function smoothStrokePoints(points: readonly InkPoint[]): InkPoint[] {
  if (points.length < 3) return [...points]
  const out: InkPoint[] = [points[0]]
  for (let i = 1; i < points.length - 1; i++) {
    const prev = points[i - 1]
    const curr = points[i]
    const next = points[i + 1]
    const dPrev = Math.hypot(curr.x - prev.x, curr.y - prev.y)
    const dNext = Math.hypot(next.x - curr.x, next.y - curr.y)
    // 跳过极近抖动点，保留明显转角（如数字 1/2/7/+ 的折角）
    if (dPrev < 0.8 && dNext < 0.8) continue
    out.push({
      x: prev.x * 0.2 + curr.x * 0.6 + next.x * 0.2,
      y: prev.y * 0.2 + curr.y * 0.6 + next.y * 0.2,
      p: curr.p,
      t: curr.t,
    })
  }
  out.push(points[points.length - 1])
  return out
}

/** 笔画 → 白底黑字灰度图 */
export function rasterizeStrokes(strokes: Stroke[], charHeight: number, opts: RasterizeOptions = {}): GrayImage {
  let box = EMPTY_BOX
  for (const s of strokes) if (s.points.length) box = unionBox(box, strokeBox(s))
  if (!Number.isFinite(box.minX)) return { data: new Uint8ClampedArray([255]), width: 1, height: 1 }

  const maxAspect = Math.max(1.2, opts.maxAspectRatio ?? 2.4)
  const lineScale = Math.max(0.55, Math.min(1.5, opts.lineScale ?? 1))
  const padScale = Math.max(0.6, Math.min(2.2, opts.padScale ?? 1))

  // 用较高笔划的中位数防偏小符号（+ / - / =）拉低字高估算，避免数字被放得过大而糊边
  const strokeHeights = strokes
    .map((s) => (s.points.length ? boxH(strokeBox(s)) : 0))
    .filter((v) => v > 4)
    .sort((a, b) => a - b)
  const robustCharH = strokeHeights.length >= 3
    ? Math.max(charHeight, strokeHeights[Math.floor(strokeHeights.length * 0.7)])
    : charHeight

  let scale = RASTER_CHAR_PX / Math.max(1, robustCharH)
  const padX = RASTER_CHAR_PX * 0.42 * padScale
  const padYBase = RASTER_CHAR_PX * 0.42 * padScale
  const contentW = boxW(box) * scale
  const contentH = boxH(box) * scale
  const baseW = contentW + padX * 2
  const baseH = contentH + padYBase * 2

  // 关键修复：钳制最大宽高比（如 12+35= 从 5:1 补白到 ≤2.4:1），避免 384×384 拉伸把数字拉成面条
  const targetMinH = Math.min(baseW / maxAspect, RASTER_CHAR_PX * 5.2)
  const extraPadY = Math.max(0, (targetMinH - baseH) / 2)
  const targetMinW = Math.min(baseH * 0.7, RASTER_CHAR_PX * 2.2)
  const extraPadX = Math.max(0, (targetMinW - baseW) / 2)

  const padY = padYBase + extraPadY
  const finalPadX = padX + extraPadX
  const rawW = contentW + finalPadX * 2
  const rawH = contentH + padY * 2
  const shrink = Math.min(1, MAX_RASTER_SIDE / Math.max(rawW, rawH))
  scale *= shrink
  const padXS = finalPadX * shrink
  const padYS = padY * shrink
  const width = Math.max(8, Math.ceil(boxW(box) * scale + padXS * 2))
  const height = Math.max(8, Math.ceil(boxH(box) * scale + padYS * 2))

  // ink 是覆盖率 0~1，最后再转灰度；长算式横向缩小到 384 时略增笔宽，防止细竖笔（1 / + / /）变淡丢失
  const ink = new Float32Array(width * height)
  const downscaleBoost = width > MFR_INPUT_SIZE ? Math.min(1.45, Math.sqrt(width / MFR_INPUT_SIZE)) : 1
  const r = Math.max(1, (RASTER_LINE_PX * lineScale * Math.max(0.5, shrink) * downscaleBoost) / 2)
  const tx = (x: number) => (x - box.minX) * scale + padXS
  const ty = (y: number) => (y - box.minY) * scale + padYS

  const stampSegment = (x0: number, y0: number, x1: number, y1: number) => {
    const minX = Math.max(0, Math.floor(Math.min(x0, x1) - r - 1))
    const maxX = Math.min(width - 1, Math.ceil(Math.max(x0, x1) + r + 1))
    const minY = Math.max(0, Math.floor(Math.min(y0, y1) - r - 1))
    const maxY = Math.min(height - 1, Math.ceil(Math.max(y0, y1) + r + 1))
    const dx = x1 - x0
    const dy = y1 - y0
    const len2 = dx * dx + dy * dy
    for (let py = minY; py <= maxY; py++) {
      for (let px = minX; px <= maxX; px++) {
        const cx = px + 0.5
        const cy = py + 0.5
        let t = len2 ? ((cx - x0) * dx + (cy - y0) * dy) / len2 : 0
        t = t < 0 ? 0 : t > 1 ? 1 : t
        const d = Math.hypot(cx - (x0 + t * dx), cy - (y0 + t * dy))
        const cov = r + 0.5 - d
        if (cov <= 0) continue
        const i = py * width + px
        const v = cov >= 1 ? 1 : cov
        if (v > ink[i]) ink[i] = v
      }
    }
  }

  for (const s of strokes) {
    const pts = smoothStrokePoints(s.points)
    if (!pts.length) continue
    if (pts.length === 1) {
      stampSegment(tx(pts[0].x), ty(pts[0].y), tx(pts[0].x), ty(pts[0].y))
      continue
    }
    if (pts.length === 2) {
      stampSegment(tx(pts[0].x), ty(pts[0].y), tx(pts[1].x), ty(pts[1].y))
      continue
    }
    // 按与画布一致的中点二次贝塞尔曲线细分栅格化，快速书写时曲线更圆润，提升数字与符号辨识度
    for (let i = 1; i < pts.length; i++) {
      const p0x = tx(pts[i - 1].x)
      const p0y = ty(pts[i - 1].y)
      const p1x = tx(pts[i].x)
      const p1y = ty(pts[i].y)
      const ax = i >= 2 ? (tx(pts[i - 2].x) + p0x) / 2 : p0x
      const ay = i >= 2 ? (ty(pts[i - 2].y) + p0y) / 2 : p0y
      const bx = i === pts.length - 1 ? p1x : (p0x + p1x) / 2
      const by = i === pts.length - 1 ? p1y : (p0y + p1y) / 2
      const span = Math.hypot(bx - ax, by - ay)
      const steps = span > 8 ? 3 : span > 3 ? 2 : 1
      let lx = ax
      let ly = ay
      for (let k = 1; k <= steps; k++) {
        const t = k / steps
        const mt = 1 - t
        const nx = mt * mt * ax + 2 * mt * t * p0x + t * t * bx
        const ny = mt * mt * ay + 2 * mt * t * p0y + t * t * by
        stampSegment(lx, ly, nx, ny)
        lx = nx
        ly = ny
      }
    }
  }

  const data = new Uint8ClampedArray(width * height)
  for (let i = 0; i < data.length; i++) data[i] = Math.round(255 * (1 - ink[i]))
  return { data, width, height }
}

/**
 * 任意 RGBA 图像/截图裁剪区域 → 白底黑字灰度图（供本地 OCR 公式识别直接喂给 MFR 模型）。
 * 自动检测深色背景（边缘像素平均亮度 < 110 时反色）并做适度对比度拉伸与四周白边补齐。
 */
export function rgbaToGrayImage(rgba: Uint8ClampedArray, width: number, height: number): GrayImage {
  if (width <= 0 || height <= 0) return { data: new Uint8ClampedArray([255]), width: 1, height: 1 }
  const raw = new Uint8ClampedArray(width * height)
  let borderSum = 0
  let borderCount = 0
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const idx = (y * width + x) * 4
      const alpha = rgba[idx + 3] / 255
      const lum = Math.round((0.299 * rgba[idx] + 0.587 * rgba[idx + 1] + 0.114 * rgba[idx + 2]) * alpha + 255 * (1 - alpha))
      raw[y * width + x] = lum
      if (x === 0 || y === 0 || x === width - 1 || y === height - 1) {
        borderSum += lum
        borderCount++
      }
    }
  }
  const darkBg = borderCount > 0 && borderSum / borderCount < 110
  if (darkBg) {
    for (let i = 0; i < raw.length; i++) raw[i] = 255 - raw[i]
  }
  // 适度补齐白边并控制极端长宽比，避免公式截图直接拉伸失真
  const padX = Math.max(8, Math.round(height * 0.15))
  const baseW = width + padX * 2
  const minH = Math.min(Math.round(baseW / 2.6), height * 3)
  const padY = Math.max(8, Math.round(height * 0.15), Math.ceil((minH - height) / 2))
  const outW = width + padX * 2
  const outH = height + padY * 2
  const out = new Uint8ClampedArray(outW * outH)
  out.fill(255)
  for (let y = 0; y < height; y++) {
    out.set(raw.subarray(y * width, (y + 1) * width), (y + padY) * outW + padX)
  }
  return { data: out, width: outW, height: outH }
}

/** 灰度图缩放：缩小走面积平均（不丢细笔画），放大走双线性 */
export function resizeGray(src: GrayImage, dw: number, dh: number): Float32Array {
  const out = new Float32Array(dw * dh)
  const { data, width: sw, height: sh } = src
  const sx = sw / dw
  const sy = sh / dh
  for (let y = 0; y < dh; y++) {
    for (let x = 0; x < dw; x++) {
      let v: number
      if (sx > 1 || sy > 1) {
        const x0 = Math.floor(x * sx)
        const x1 = Math.max(x0 + 1, Math.min(sw, Math.ceil((x + 1) * sx)))
        const y0 = Math.floor(y * sy)
        const y1 = Math.max(y0 + 1, Math.min(sh, Math.ceil((y + 1) * sy)))
        let sum = 0
        for (let yy = y0; yy < y1; yy++) {
          const row = yy * sw
          for (let xx = x0; xx < x1; xx++) sum += data[row + xx]
        }
        v = sum / ((x1 - x0) * (y1 - y0))
      } else {
        const fx = Math.min(sw - 1, Math.max(0, (x + 0.5) * sx - 0.5))
        const fy = Math.min(sh - 1, Math.max(0, (y + 0.5) * sy - 0.5))
        const x0 = Math.floor(fx)
        const y0 = Math.floor(fy)
        const x1 = Math.min(sw - 1, x0 + 1)
        const y1 = Math.min(sh - 1, y0 + 1)
        const ax = fx - x0
        const ay = fy - y0
        const top = data[y0 * sw + x0] * (1 - ax) + data[y0 * sw + x1] * ax
        const bot = data[y1 * sw + x0] * (1 - ax) + data[y1 * sw + x1] * ax
        v = top * (1 - ay) + bot * ay
      }
      out[y * dw + x] = v
    }
  }
  return out
}

/** 灰度图 → MFR 输入张量 [1, 3, 384, 384]，值域 [-1, 1] */
export function toPixelValues(img: GrayImage, size = MFR_INPUT_SIZE): Float32Array {
  const resized = resizeGray(img, size, size)
  const plane = size * size
  const out = new Float32Array(plane * 3)
  for (let i = 0; i < plane; i++) {
    const v = (resized[i] / 255 - 0.5) / 0.5
    out[i] = v
    out[plane + i] = v
    out[plane * 2 + i] = v
  }
  return out
}
