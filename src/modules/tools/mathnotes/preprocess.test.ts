import { describe, expect, it } from 'vitest'
import { rasterizeStrokes, rgbaToGrayImage, smoothStrokePoints } from './preprocess'
import type { Stroke } from './types'

function lineStroke(id: string, x0: number, y0: number, x1: number, y1: number): Stroke {
  return {
    id,
    width: 2.6,
    points: [
      { x: x0, y: y0, p: 0.5, t: 0 },
      { x: (x0 + x1) / 2, y: (y0 + y1) / 2, p: 0.5, t: 16 },
      { x: x1, y: y1, p: 0.5, t: 32 },
    ],
  }
}

describe('mathnotes preprocess', () => {
  it('极扁单行算式（如 12+35=）自动补齐纵向留白，宽高比受限于 maxAspectRatio 防拉伸畸变', () => {
    const wideStrokes: Stroke[] = [
      lineStroke('s1', 0, 10, 0, 46),
      lineStroke('s2', 30, 10, 260, 46),
    ]
    const img = rasterizeStrokes(wideStrokes, 36)
    expect(img.width / img.height).toBeLessThanOrEqual(2.55)

    const tight = rasterizeStrokes(wideStrokes, 36, { maxAspectRatio: 1.6, lineScale: 0.8 })
    expect(tight.width / tight.height).toBeLessThanOrEqual(1.75)
  })

  it('smoothStrokePoints 保留起终点并柔化鼠标抖动折角', () => {
    const pts = [
      { x: 0, y: 0, p: 0.5, t: 0 },
      { x: 10, y: 12, p: 0.5, t: 16 },
      { x: 20, y: 0, p: 0.5, t: 32 },
    ]
    const smoothed = smoothStrokePoints(pts)
    expect(smoothed[0]).toEqual(pts[0])
    expect(smoothed[smoothed.length - 1]).toEqual(pts[2])
    expect(smoothed[1].y).toBeLessThan(12)
  })

  it('rgbaToGrayImage 自动反转深色背景截图为白底黑字并补齐白边', () => {
    const w = 10
    const h = 10
    const rgba = new Uint8ClampedArray(w * h * 4)
    // 全部填充深黑背景，中间一个白色像素作为公式墨迹
    for (let i = 0; i < w * h; i++) {
      rgba[i * 4] = 15
      rgba[i * 4 + 1] = 15
      rgba[i * 4 + 2] = 15
      rgba[i * 4 + 3] = 255
    }
    const center = (5 * w + 5) * 4
    rgba[center] = 250
    rgba[center + 1] = 250
    rgba[center + 2] = 250
    const gray = rgbaToGrayImage(rgba, w, h)
    // 边缘应接近纯白（255）
    expect(gray.data[0]).toBe(255)
    // 中心原白字反转为深黑（< 30）
    const cx = Math.floor(gray.width / 2)
    const cy = Math.floor(gray.height / 2)
    expect(gray.data[cy * gray.width + cx]).toBeLessThan(30)
  })
})
