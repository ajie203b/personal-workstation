import { describe, expect, it } from 'vitest'
import { estimatePdfCompression } from './compressEstimate'

function toBytes(str: string): Uint8Array {
  return new TextEncoder().encode(str)
}

describe('estimatePdfCompression', () => {
  it('纯文字 PDF 识别为 textHeavy 且三档预估区间接近', () => {
    const fakeTextPdf = toBytes(
      '%PDF-1.7\n1 0 obj << /Type /Page /Contents 2 0 R >> endobj\n' + 'BT (Hello world) Tj ET\n'.repeat(200),
    )
    const lossless = estimatePdfCompression(fakeTextPdf, 'lossless')
    const small = estimatePdfCompression(fakeTextPdf, 'small')
    expect(lossless.textHeavy).toBe(true)
    expect(lossless.imageCount).toBe(0)
    expect(small.maxBytes).toBeLessThanOrEqual(fakeTextPdf.length)
    expect(small.minBytes).toBeGreaterThan(fakeTextPdf.length * 0.75)
  })

  it('含高占比 JPEG 图片流时预测更小体积档可显著缩小', () => {
    const imgPayload = 'A'.repeat(80_000)
    const fakeImgPdf = toBytes(
      `%PDF-1.7\n1 0 obj << /Type /XObject /Subtype /Image /Filter /DCTDecode /Length ${imgPayload.length} >>\nstream\n${imgPayload}\nendstream\nendobj`,
    )
    const est = estimatePdfCompression(fakeImgPdf, 'small')
    expect(est.textHeavy).toBe(false)
    expect(est.imageCount).toBe(1)
    expect(est.jpegCount).toBe(1)
    expect(est.imageRatio).toBeGreaterThan(0.7)
    expect(est.byPreset.small.maxBytes).toBeLessThan(est.byPreset.lossless.minBytes)
  })
})
