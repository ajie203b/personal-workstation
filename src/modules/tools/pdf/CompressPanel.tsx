import { useEffect, useMemo, useState } from 'react'
import { Minimize2, Sparkles, X } from 'lucide-react'
import { Button } from '@/shared/ui/Button'
import { Segmented } from '@/shared/ui/Segmented'
import { formatBytes } from '@/lib/format'
import { usePdfHandoff } from './handoff'
import { FIELD_INPUT, Field, FilePicker, Panel, fileBytes, pdfBlob } from './parts'
import { PdfResultPreview, ResultCard } from './ResultCard'
import { usePdfJob } from './usePdfJob'
import { JobFeedback } from './JobFeedback'
import { estimatePdfCompression, type PdfCompressEstimate } from './compressEstimate'
import type { CompressionPreset } from './qpdfTypes'

const PRESET_LABEL: Record<CompressionPreset, string> = {
  lossless: '无损',
  balanced: '均衡',
  small: '更小体积',
}

export function CompressPanel() {
  const [file, setFile] = useState<File | null>(null)
  const [preset, setPreset] = useState<CompressionPreset>('balanced')
  const [name, setName] = useState('')
  const [nameEdited, setNameEdited] = useState(false)
  const [rawBytes, setRawBytes] = useState<Uint8Array | null>(null)
  const job = usePdfJob()
  const result = job.result
  const resultBlob = useMemo(() => result ? pdfBlob(result.bytes) : null, [result])

  const defaultName = `${file?.name.replace(/\.pdf$/i, '') || '文档'}-压缩`

  useEffect(() => {
    if (!nameEdited) setName(file ? defaultName : '')
  }, [file, nameEdited, defaultName])

  useEffect(() => {
    let alive = true
    if (!file) {
      setRawBytes(null)
      return
    }
    void fileBytes(file)
      .then((bytes) => { if (alive) setRawBytes(bytes) })
      .catch(() => { if (alive) setRawBytes(null) })
    return () => { alive = false }
  }, [file])

  const estimate: PdfCompressEstimate | null = useMemo(
    () => (rawBytes ? estimatePdfCompression(rawBytes, preset) : null),
    [rawBytes, preset],
  )

  usePdfHandoff('compress', (incoming) => {
    job.reset()
    setNameEdited(false)
    setFile(incoming)
  })

  return (
    <div className={file ? 'grid items-start gap-4 lg:grid-cols-[minmax(0,2fr)_minmax(0,3fr)]' : undefined}>
      <Panel title="压缩 PDF" desc="保留可搜索文字、矢量图与页面结构。根据用途选择质量，处理完成后再保存。">
        {file ? (
          <div className="flex items-center gap-2 rounded-md bg-surface-2 border border-outline p-3">
            <div className="flex-1 min-w-0">
              <p className="text-caption truncate">{file.name}</p>
              <p className="text-xs text-on-surface-2 tabular-nums">{formatBytes(file.size)}</p>
            </div>
            <Button size="icon" aria-label="移除 PDF" onClick={() => { job.reset(); setNameEdited(false); setFile(null) }}>
              <X size={16} />
            </Button>
          </div>
        ) : (
          <FilePicker
            accept="application/pdf,.pdf"
            label="选择要压缩的 PDF"
            onPick={(files) => { job.reset(); setNameEdited(false); setFile(files[0]) }}
          />
        )}

        <Segmented
          asRadio
          ariaLabel="压缩模式"
          value={preset}
          onChange={(v) => { job.reset(); setPreset(v) }}
          options={[
            { value: 'lossless', label: '无损' },
            { value: 'balanced', label: '均衡' },
            { value: 'small', label: '更小体积' },
          ]}
        />

        <p className="text-xs text-on-surface-2 leading-relaxed">
          {preset === 'lossless'
            ? '只优化文件结构与数据流，不重新编码图片，适合图纸与高质量文档。'
            : preset === 'balanced'
              ? '优化结构并适度压缩图片，适合阅读与分享。文字保持清晰可选中。'
              : '降低可重新编码的高分辨率 JPEG 的像素尺寸，适合体积优先的分享。保存前请检查图像细节。'}
        </p>

        {estimate && (
          <div className="rounded-sm border border-outline/80 bg-surface-2/80 px-3 py-2.5 flex flex-col gap-1.5 text-xs">
            <div className="flex items-center justify-between gap-2">
              <span className="inline-flex items-center gap-1 font-medium text-on-surface">
                <Sparkles size={16} className="text-primary shrink-0" aria-hidden />
                {PRESET_LABEL[preset]}预估体积
              </span>
              <span className="tabular-nums font-medium text-primary">
                约 {formatBytes(estimate.minBytes)} – {formatBytes(estimate.maxBytes)}
              </span>
            </div>
            <p className="text-on-surface-2 leading-relaxed">
              {estimate.textHeavy
                ? '检测到该文件以文字或矢量为主（图片较少），各档位压缩空间有限，结果可能相近。'
                : `检测到约 ${estimate.imageCount} 处图片对象${estimate.jpegCount ? `（含 ${estimate.jpegCount} 处 JPEG）` : ''}，图片占比约 ${Math.round(estimate.imageRatio * 100)}%，选择「均衡」或「更小体积」收益更明显。`}
            </p>
          </div>
        )}

        <Field label="文件名">
          <input
            value={name}
            onChange={(e) => { setNameEdited(true); setName(e.target.value) }}
            placeholder={defaultName}
            className={FIELD_INPUT}
          />
        </Field>

        <Button
          variant="primary"
          disabled={!file || job.busy}
          onClick={() => { if (file) void job.run(file, { kind: 'compress', preset }) }}
        >
          <Minimize2 size={16} />开始压缩
        </Button>
        <JobFeedback {...job} onCancel={job.reset} />
      </Panel>

      {result && file && resultBlob ? (
        <ResultCard
          output={{ blob: resultBlob, filename: (name.trim() || defaultName) + '.pdf', isPdf: true }}
          original={file}
          originalSize={result.originalSize}
          summary={
            (result.usedOriginal
              ? '已保留原文件，本次压缩未能缩小体积。'
              : '压缩完成，节省 ' + ((1 - result.outputSize / result.originalSize) * 100).toFixed(1) + '%。')
            + (result.warnings ? ' 源文件存在结构问题，请核对预览。' : '')
          }
        />
      ) : file ? (
        <section aria-label="压缩前预览" className="card p-4 flex flex-col gap-3">
          <div className="flex items-center justify-between gap-2">
            <h3 className="text-sm font-semibold">源文件首页与档位参考</h3>
            <span className="text-xs text-on-surface-2 tabular-nums">原体积 {formatBytes(file.size)}</span>
          </div>
          <PdfResultPreview blob={file} label="待压缩源文件" />
          {estimate && (
            <div className="grid grid-cols-3 gap-2 pt-1">
              {(['lossless', 'balanced', 'small'] as CompressionPreset[]).map((p) => (
                <button
                  key={p}
                  type="button"
                  onClick={() => { job.reset(); setPreset(p) }}
                  className={
                    p === preset
                      ? 'rounded-sm border border-primary/50 bg-primary-soft/50 px-2.5 py-2 text-left cursor-pointer transition-colors'
                      : 'rounded-sm border border-outline bg-surface-2/70 px-2.5 py-2 text-left hover:border-primary/40 cursor-pointer transition-colors'
                  }
                >
                  <p className="text-xs font-medium text-on-surface">{PRESET_LABEL[p]}</p>
                  <p className="text-xs text-on-surface-2 tabular-nums mt-0.5">
                    ≈ {formatBytes(Math.round((estimate.byPreset[p].minBytes + estimate.byPreset[p].maxBytes) / 2))}
                  </p>
                </button>
              ))}
            </div>
          )}
        </section>
      ) : null}
    </div>
  )
}
