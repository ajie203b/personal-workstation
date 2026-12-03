export type FileTool = 'pdf' | 'ocr' | 'idphoto'

let pending: { tool: FileTool; files: File[] } | null = null

export function fileToolFor(files: File[], target?: FileTool): FileTool | undefined {
  if (!files.length) return
  if ((!target || target === 'pdf') && files.every(file => file.type === 'application/pdf' || /\.pdf$/i.test(file.name))) return 'pdf'
  if (!files.every(file => file.type.startsWith('image/') || /\.(avif|bmp|gif|heic|heif|jpe?g|png|webp)$/i.test(file.name))) return
  if (target === 'idphoto') return files.length === 1 ? 'idphoto' : undefined
  if (!target || target === 'ocr') return 'ocr'
}

export function stageToolFiles(tool: FileTool, files: File[]): void {
  pending = { tool, files }
}

export function takeToolFiles(tool: FileTool): File[] {
  if (pending?.tool !== tool) return []
  const { files } = pending
  pending = null
  return files
}
