import { useEffect, useState } from 'react'
import { Eye } from 'lucide-react'
import { Button } from '@/shared/ui/Button'
import { ToolResultCard } from '@/shared/ui/ToolResultCard'
import type { ToolOutput } from './output'
import { OutputBar } from './parts'
import { openPdfDocument, renderPageThumb } from './pdfRender'

export function ResultCard({ output, originalSize, original, summary, allowLibrary, allowHandoff }: {
  output: ToolOutput
  originalSize?: number
  original?: Blob
  summary: string
  allowLibrary?: boolean
  allowHandoff?: boolean
}) {
  const [preview, setPreview] = useState(false)
  const canPreview = Boolean(original || (output.isPdf && allowLibrary !== false))

  return (
    <ToolResultCard
      title={output.filename}
      outputBytes={output.blob.size}
      originalBytes={originalSize}
      summary={summary}
      preview={canPreview ? (
        <>
          <Button size="sm" variant="outline" className="self-start" aria-expanded={preview} onClick={() => setPreview(!preview)}>
            <Eye size={16} />{preview ? '收起预览' : '预览首页'}
          </Button>
          {preview && (
            <div className={original ? 'grid grid-cols-2 gap-2' : ''}>
              {original && <PdfResultPreview blob={original} label="处理前" />}
              <PdfResultPreview blob={output.blob} label="处理后" />
            </div>
          )}
        </>
      ) : undefined}
      actions={
        <OutputBar make={async () => output} allowLibrary={allowLibrary} allowHandoff={allowHandoff} showProgress={false} />
      }
    />
  )
}

export function PdfResultPreview({ blob, label }: { blob: Blob; label: string }) {
  const [state, setState] = useState<{ blob: Blob; url?: string }>()
  useEffect(() => {
    let active = true
    const render = async () => {
      const pdf = await openPdfDocument(new Uint8Array(await blob.arrayBuffer()))
      try {
        if (!active) return
        const page = await pdf.getPage(1)
        const url = await renderPageThumb(page, 0.55)
        if (active) setState({ blob, url })
      } finally {
        await pdf.destroy()
      }
    }
    void render().catch(() => { if (active) setState({ blob }) })
    return () => { active = false }
  }, [blob])
  return (
    <figure className="min-w-0 space-y-1">
      <figcaption className="text-xs text-on-surface-2">{label}</figcaption>
      {state?.blob !== blob ? (
        <div className="skeleton h-32 rounded-sm" role="status" aria-label="正在生成预览" />
      ) : state.url ? (
        <img
          src={state.url}
          alt={label + '的 PDF 首页'}
          className="enter max-h-72 w-full rounded-xs border border-outline/60 bg-white object-contain object-left-top"
        />
      ) : (
        <p className="text-xs text-on-surface-2">无法生成首页预览，可下载后查看。</p>
      )}
    </figure>
  )
}
