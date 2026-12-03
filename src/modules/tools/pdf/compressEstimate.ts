import type { CompressionPreset } from './qpdfTypes'

export interface PdfCompressEstimate {
  originalSize: number
  imageCount: number
  jpegCount: number
  /** 估算图片流占原文件体积比例（0–1） */
  imageRatio: number
  /** 是否属于文字/矢量为主（图片占比偏低） */
  textHeavy: boolean
  /** 当前档位预估输出体积区间（字节） */
  minBytes: number
  maxBytes: number
  /** 三档分别的粗估中位体积 */
  byPreset: Record<CompressionPreset, { minBytes: number; maxBytes: number }>
}

const STREAM_SCAN_LIMIT = 8 * 1024 * 1024

/**
 * 在不解包整份 PDF 的前提下，快速扫描 PDF 对象字典估算图片占比与各压缩档位预期体积。
 * 只做保守区间提示，帮助用户事前判断是否值得压缩以及为何各档接近。
 */
export function estimatePdfCompression(
  bytes: Uint8Array,
  preset: CompressionPreset,
): PdfCompressEstimate {
  const originalSize = Math.max(0, bytes.length)
  if (originalSize === 0) {
    const zero = { minBytes: 0, maxBytes: 0 }
    return {
      originalSize: 0,
      imageCount: 0,
      jpegCount: 0,
      imageRatio: 0,
      textHeavy: true,
      minBytes: 0,
      maxBytes: 0,
      byPreset: { lossless: zero, balanced: zero, small: zero },
    }
  }

  // 对超大 PDF 只抽样前后段避免阻塞主线程
  const decoder = new TextDecoder('latin1')
  let text: string
  let scale = 1
  if (bytes.length <= STREAM_SCAN_LIMIT) {
    text = decoder.decode(bytes)
  } else {
    const half = STREAM_SCAN_LIMIT / 2
    text = decoder.decode(bytes.subarray(0, half)) + '\n' + decoder.decode(bytes.subarray(bytes.length - half))
    scale = bytes.length / STREAM_SCAN_LIMIT
  }

  let imageCount = 0
  let jpegCount = 0
  let imageStreamBytes = 0

  // 匹配包含 /Subtype /Image 的对象字典并尽量提取 /Length
  const dictRe = /<<(?:[^<>]|<<[^<>]*>>){0,1200}>>/g
  let m: RegExpExecArray | null
  while ((m = dictRe.exec(text)) !== null) {
    const dict = m[0]
    if (!/\/Subtype\s*\/Image\b/.test(dict)) continue
    imageCount += 1
    if (/\/DCTDecode\b/.test(dict)) jpegCount += 1
    const lenMatch = /\/Length\s+(\d+)\b/.exec(dict)
    if (lenMatch) {
      imageStreamBytes += Number(lenMatch[1]) || 0
    }
  }

  const scaledImageCount = Math.round(imageCount * scale)
  const scaledJpegCount = Math.round(jpegCount * scale)
  const rawRatio = originalSize > 0 ? Math.min(0.95, (imageStreamBytes * scale) / originalSize) : 0
  // 若图片 /Length 使用了间接引用（例如 `/Length 12 0 R`），按图片数量做温和兜底估计
  const imageRatio = rawRatio > 0.02
    ? rawRatio
    : scaledImageCount > 0
      ? Math.min(0.75, scaledImageCount * 0.12)
      : 0

  const textHeavy = imageRatio < 0.15 && scaledImageCount <= 1

  const nonImageBytes = originalSize * (1 - imageRatio)
  const imgBytes = originalSize * imageRatio

  const clampRange = (minRaw: number, maxRaw: number) => {
    const maxBytes = Math.min(originalSize, Math.max(1024, Math.round(maxRaw)))
    const minBytes = Math.min(maxBytes, Math.max(512, Math.round(minRaw)))
    return { minBytes, maxBytes }
  }

  const byPreset: Record<CompressionPreset, { minBytes: number; maxBytes: number }> = {
    lossless: clampRange(originalSize * 0.86, originalSize * 0.99),
    balanced: clampRange(
      nonImageBytes * 0.86 + imgBytes * 0.48,
      nonImageBytes * 0.98 + imgBytes * 0.82,
    ),
    small: clampRange(
      nonImageBytes * 0.84 + imgBytes * 0.22,
      nonImageBytes * 0.97 + imgBytes * 0.56,
    ),
  }

  const chosen = byPreset[preset]
  return {
    originalSize,
    imageCount: scaledImageCount,
    jpegCount: scaledJpegCount,
    imageRatio,
    textHeavy,
    minBytes: chosen.minBytes,
    maxBytes: chosen.maxBytes,
    byPreset,
  }
}
