import { PDFDocument, PDFName, PDFNumber, PDFRawStream } from 'pdf-lib'

const name = PDFName.of
const MAX_SIDE = 1600
const MAX_PIXELS = 32_000_000
const EXCLUDED_FIELDS = ['DecodeParms', 'Decode', 'Mask', 'SMask', 'ImageMask', 'Alternates', 'Metadata'].map(name)

/** 只替换可独立重编码的 RGB JPEG，页面坐标、矢量与文字仍留在原内容流。 */
export async function downsamplePdfJpegs(bytes: Uint8Array): Promise<Uint8Array> {
  if (typeof OffscreenCanvas === 'undefined' || typeof createImageBitmap !== 'function' || bytes.length > 80 * 1024 * 1024) return bytes
  const pdf = await PDFDocument.load(bytes, { updateMetadata: false })
  let changed = false
  for (const [ref, stream] of pdf.context.enumerateIndirectObjects()) {
    if (!(stream instanceof PDFRawStream)) continue
    const dict = stream.dict
    if (dict.get(name('Subtype')) !== name('Image') || dict.get(name('Filter')) !== name('DCTDecode')
      || dict.get(name('ColorSpace')) !== name('DeviceRGB') || EXCLUDED_FIELDS.some(field => dict.has(field))
      || dict.get(name('BitsPerComponent'))?.toString() !== '8') continue
    const width = dict.lookupMaybe(name('Width'), PDFNumber)?.asNumber() ?? 0
    const height = dict.lookupMaybe(name('Height'), PDFNumber)?.asNumber() ?? 0
    if (width < 1 || height < 1 || width * height > MAX_PIXELS || Math.max(width, height) <= MAX_SIDE) continue
    const contents = stream.getContents()
    try {
      const bitmap = await createImageBitmap(new Blob([contents as BlobPart], { type: 'image/jpeg' }), { imageOrientation: 'none' })
      try {
        if (bitmap.width !== width || bitmap.height !== height) continue
        const ratio = MAX_SIDE / Math.max(width, height)
        const canvas = new OffscreenCanvas(Math.max(1, Math.round(width * ratio)), Math.max(1, Math.round(height * ratio)))
        const ctx = canvas.getContext('2d')
        if (!ctx) break
        ctx.imageSmoothingQuality = 'high'
        ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height)
        const jpeg = await canvas.convertToBlob({ type: 'image/jpeg', quality: 0.7 })
        if (jpeg.type !== 'image/jpeg' || jpeg.size >= contents.length) continue
        const resized = new Uint8Array(await jpeg.arrayBuffer())
        const replacement = dict.clone()
        replacement.set(name('Width'), PDFNumber.of(canvas.width))
        replacement.set(name('Height'), PDFNumber.of(canvas.height))
        replacement.set(name('Length'), PDFNumber.of(resized.length))
        pdf.context.assign(ref, PDFRawStream.of(replacement, resized))
        changed = true
      } finally {
        bitmap.close()
      }
    } catch {
      // 个别 JPEG 无法重编码时按原流保留。
    }
  }
  if (!changed) return bytes
  const result = await pdf.save()
  return result.length < bytes.length ? result : bytes
}
