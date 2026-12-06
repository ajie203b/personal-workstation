import { useEffect, useId, useRef, useState, type ReactNode } from 'react'
import * as RadixMenu from '@radix-ui/react-dropdown-menu'
import { ArrowRight, ChevronDown, Download, FolderOpen, Library, Loader2, Upload } from 'lucide-react'
import { Button } from '@/shared/ui/Button'
import { InfoTip } from '@/shared/ui/InfoTip'
import { LibraryDocPickerDialog } from '@/shared/ui/LibraryDocPickerDialog'
import { ToolResultCard } from '@/shared/ui/ToolResultCard'
import { TopProgressLine } from '@/shared/ui/TopProgressLine'
import { cn } from '@/lib/cn'
import { isSaveCancelled } from '@/lib/saveFile'
import { toUserError } from '@/lib/userError'
import { useUi } from '@/stores/ui'
import { HANDOFF_TARGETS, usePdfHandoffContext, type PdfToolTab } from './handoff'
import { exportToDownloads, exportToLibrary, isBigFile, type ToolOutput } from './output'
import { safeOutputName } from './outputName'
import { usePdfImport } from './usePdfImport'

/** 面板内各 `Field` 单行文本输入框统一样式 */
export const FIELD_INPUT =
  'w-44 sm:w-52 max-w-full h-9 rounded-sm border border-outline bg-surface-2 px-3 text-caption text-on-surface outline-none focus:border-primary/60'

const EXT_FALLBACK_MIME: Record<string, string> = {
  pdf: 'application/pdf',
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  webp: 'image/webp',
  gif: 'image/gif',
  svg: 'image/svg+xml',
  bmp: 'image/bmp',
  avif: 'image/avif',
  heic: 'image/heic',
  heif: 'image/heif',
}

/** 校验拖拽或选择的文件是否符合 `accept` 规则（MIME 为空时回退到扩展名）。 */
export function matchesFileAccept(file: Pick<File, 'type' | 'name'>, accept: string): boolean {
  const rules = accept.split(',').map((s) => s.trim().toLowerCase()).filter(Boolean)
  if (!rules.length) return true
  const ext = /\.([a-z0-9]+)$/i.exec(file.name)?.[1]?.toLowerCase() ?? ''
  const mime = (file.type.trim().toLowerCase() || (ext ? EXT_FALLBACK_MIME[ext] ?? '' : ''))
  return rules.some((rule) => {
    if (rule === '*/*') return true
    if (rule.startsWith('.')) return ext ? `.${ext}` === rule : false
    if (rule.endsWith('/*')) return mime.startsWith(rule.slice(0, -1))
    return mime === rule
  })
}

/** 面板统一卡片容器 */
export function Panel({
  title,
  desc,
  busy,
  progress,
  progressLabel,
  children,
}: {
  title: string
  desc?: string
  busy?: boolean
  progress?: number | null
  progressLabel?: string
  children: ReactNode
}) {
  return (
    <section className="card relative overflow-hidden p-4 flex flex-col gap-3">
      <TopProgressLine active={Boolean(busy)} progress={progress} label={progressLabel ?? `${title}进度`} />
      <div>
        <h2 className="text-base font-semibold leading-6 inline-flex items-center gap-1.5">
          {title}
          {desc && <InfoTip label={`${title}说明`}>{desc}</InfoTip>}
        </h2>
      </div>
      {children}
    </section>
  )
}

/** 行内「标签 + 控件」 */
export function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex items-center justify-between gap-3 min-h-9">
      <span className="text-caption text-on-surface-2 shrink-0">{label}</span>
      <div className="min-w-0 flex justify-end">{children}</div>
    </div>
  )
}

/** 选文件入口（支持点击与拖放；超过 100MB 的文件给出警告但不拦） */
export function FilePicker({
  accept,
  multiple,
  onPick,
  label = '选择文件',
  hint,
  unlockPdf = true,
}: {
  accept: string
  multiple?: boolean
  onPick: (files: File[]) => void
  label?: string
  hint?: string
  unlockPdf?: boolean
}) {
  const toast = useUi((s) => s.toast)
  const id = useId()
  const pdfImport = usePdfImport(onPick, unlockPdf)
  const [dragging, setDragging] = useState(false)
  const [libOpen, setLibOpen] = useState(false)
  const isPdfPicker = accept.includes('pdf')

  const handleFiles = (rawList: File[], fromDrop = false) => {
    if (!rawList.length || pdfImport.busy) return
    let list = rawList
    if (fromDrop) {
      const valid = rawList.filter((f) => matchesFileAccept(f, accept))
      const rejected = rawList.length - valid.length
      if (!valid.length) {
        toast('不支持该文件格式')
        return
      }
      if (rejected > 0) toast(`已跳过 ${rejected} 个不支持的文件`)
      list = multiple ? valid : [valid[0]]
    }
    const big = list.find((f) => isBigFile(f.size))
    if (big) toast(`「${big.name}」超过 100MB，处理可能较慢、占内存`)
    if (isPdfPicker) void pdfImport.importFiles(list)
    else onPick(list)
  }

  return (
    <>
    <label
      htmlFor={id}
      onDragOver={(e) => {
        if (pdfImport.busy) return
        e.preventDefault()
        e.dataTransfer.dropEffect = 'copy'
        if (!dragging) setDragging(true)
      }}
      onDragLeave={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDragging(false)
      }}
      onDrop={(e) => {
        e.preventDefault()
        setDragging(false)
        handleFiles(Array.from(e.dataTransfer.files ?? []), true)
      }}
      className={cn(
        'flex flex-col items-center justify-center gap-1 border border-dashed rounded-md py-5 px-3 text-center cursor-pointer transition-colors',
        dragging
          ? 'border-primary bg-primary-soft/45 ring-2 ring-primary/25'
          : 'border-outline hover:border-primary/50 hover:bg-surface-2/60',
      )}
    >
      <input
        id={id}
        type="file"
        accept={accept}
        multiple={multiple}
        disabled={pdfImport.busy}
        className="sr-only"
        onChange={(e) => {
          const list = Array.from(e.target.files ?? [])
          e.target.value = ''
          handleFiles(list)
        }}
      />
      <span className="pointer-events-none grid place-items-center w-9 h-9 rounded-full bg-primary-soft text-primary">
        <Upload size={16} />
      </span>
      <span className="pointer-events-none text-caption font-medium">
        {pdfImport.busy ? '正在读取 PDF…' : dragging ? '松开即可导入文件' : label}
      </span>
      {hint && <span className="pointer-events-none text-xs text-on-surface-2">{hint}</span>}
    </label>
    {isPdfPicker && (
      <div className="flex items-center justify-end">
        <Button
          variant="outline"
          size="sm"
          disabled={pdfImport.busy}
          onClick={() => setLibOpen(true)}
        >
          <Library size={16} /> 从文档库选取 PDF
        </Button>
      </div>
    )}
    {pdfImport.busy && <Button size="sm" onClick={pdfImport.cancel}>取消读取</Button>}
    {pdfImport.error && <p role="alert" className="text-xs text-danger break-words">{pdfImport.error}</p>}
    {pdfImport.dialog}
    {isPdfPicker && (
      <LibraryDocPickerDialog
        open={libOpen}
        onOpenChange={setLibOpen}
        kinds={['pdf']}
        multiple={Boolean(multiple)}
        title="从文档库选取 PDF"
        onSelect={(items) => handleFiles(items.map((item) => item.file))}
      />
    )}
    </>
  )
}

/** 输出出口：存到「下载/个人工作站」、进文档库、或内存交接至其他 PDF 工具继续处理 */
export function OutputBar({
  make,
  action = '导出',
  disabled,
  allowLibrary = true,
  allowHandoff = true,
  downloadLabel = '存到下载',
  showProgress = true,
  resultKey,
}: {
  make: () => Promise<ToolOutput>
  action?: string
  disabled?: boolean
  allowLibrary?: boolean
  allowHandoff?: boolean
  downloadLabel?: string
  showProgress?: boolean
  /** 有值时，先保存产物，再为这个输入版本显示入库和继续处理操作。 */
  resultKey?: string
}) {
  const toast = useUi((s) => s.toast)
  const handoffCtx = usePdfHandoffContext()
  const [busy, setBusy] = useState<'save' | 'lib' | 'handoff' | ''>('')
  const [lastDone, setLastDone] = useState<{ filename: string; bytes: number; dest: 'save' | 'lib' } | null>(null)
  const [savedOutput, setSavedOutput] = useState<{ key: string; file: ToolOutput } | null>(null)
  const locked = useRef(false)
  const mounted = useRef(true)
  useEffect(() => { mounted.current = true; return () => { mounted.current = false } }, [])

  const targets = handoffCtx
    ? HANDOFF_TARGETS.filter((t) => t.value !== handoffCtx.currentTab)
    : []
  const resultFile = savedOutput?.key === resultKey ? savedOutput?.file : undefined

  const run = async (dest: 'save' | 'lib') => {
    if (locked.current) return
    locked.current = true
    setBusy(dest)
    try {
      const out = resultFile ?? await make()
      if (!mounted.current) return
      if (dest === 'save') await exportToDownloads(out, toast)
      else await exportToLibrary(out, toast)
      if (mounted.current && dest === 'save' && resultKey !== undefined) setSavedOutput({ key: resultKey, file: out })
      if (mounted.current && showProgress) {
        setLastDone({ filename: safeOutputName(out.filename), bytes: out.blob.size, dest })
      }
    } catch (e) {
      if (!isSaveCancelled(e)) toast(toUserError(e, `${action}失败。请检查源文件后重试。`))
    } finally {
      locked.current = false
      if (mounted.current) setBusy('')
    }
  }

  const runHandoff = async (targetTab: PdfToolTab) => {
    if (!handoffCtx || locked.current) return
    locked.current = true
    setBusy('handoff')
    try {
      const out = resultFile ?? await make()
      if (!mounted.current) return
      if (!out.isPdf) {
        toast('只有 PDF 结果可继续处理')
        return
      }
      const file = new File([out.blob], safeOutputName(out.filename), { type: 'application/pdf' })
      handoffCtx.handoff(file, targetTab)
    } catch (e) {
      toast(toUserError(e, `${action}失败。请检查源文件后重试。`))
    } finally {
      locked.current = false
      if (mounted.current) setBusy('')
    }
  }

  const moreActions = (
    <>
      {allowLibrary && <Button onClick={() => void run('lib')} disabled={disabled || Boolean(busy)} className="h-9 px-4">
        {busy === 'lib' ? <Loader2 size={16} className="animate-spin" /> : <FolderOpen size={16} />}
        进文档库
      </Button>}
      {allowHandoff && handoffCtx && targets.length > 0 && (
        <RadixMenu.Root>
          <RadixMenu.Trigger asChild>
            <Button variant="outline" disabled={disabled || Boolean(busy)} className="h-9 px-3.5">
              {busy === 'handoff' ? <Loader2 size={16} className="animate-spin" /> : <ArrowRight size={16} />}
              继续处理
              <ChevronDown size={16} className="opacity-70" />
            </Button>
          </RadixMenu.Trigger>
          <RadixMenu.Portal>
            <RadixMenu.Content
              side="bottom"
              sideOffset={6}
              align="start"
              collisionPadding={12}
              className="select-menu pop z-50 p-1.5 min-w-[176px] max-h-[60dvh] overflow-y-auto"
            >
              {targets.map((t) => (
                <RadixMenu.Item
                  key={t.value}
                  onSelect={() => void runHandoff(t.value)}
                  className="flex items-center gap-2 px-3 h-10 rounded-sm text-caption cursor-pointer outline-none select-none transition-colors data-[highlighted]:bg-surface-3"
                >
                  <ArrowRight size={16} className="text-primary shrink-0" />
                  <span>{t.label}</span>
                </RadixMenu.Item>
              ))}
            </RadixMenu.Content>
          </RadixMenu.Portal>
        </RadixMenu.Root>
      )}
    </>
  )

  return (
    <div className="flex items-center gap-2 flex-wrap">
      {showProgress && busy && <div role="status" className="relative w-full overflow-hidden rounded-lg bg-surface-2 px-3 py-2 text-xs">
        <TopProgressLine active label={action + '进度'} />
        {busy === 'lib' ? '正在存入文档库…' : busy === 'handoff' && resultFile ? '正在打开下一项工具…' : `正在${action}，请稍候…`}
      </div>}
      <Button
        variant="primary"
        onClick={() => void run('save')}
        disabled={disabled || Boolean(busy)}
        className={cn('px-4', resultKey === undefined ? 'h-9' : 'h-11 w-full sm:w-fit')}
      >
        {busy === 'save' ? <Loader2 size={16} className="animate-spin" /> : <Download size={16} />}
        {resultFile ? '再次保存' : downloadLabel}
      </Button>
      {resultKey === undefined && moreActions}
      {showProgress && lastDone && (resultKey === undefined ? !busy : resultFile) && (
        <ToolResultCard
          tone="neutral"
          className="w-full mt-1"
          title={lastDone.filename}
          outputBytes={lastDone.bytes}
          summary={lastDone.dest === 'save' ? `${action}完成并已触发保存到下载目录。` : `${action}完成并已存入文档库。`}
          actions={resultFile && <div className="flex flex-wrap gap-2">{moreActions}</div>}
        />
      )}
    </div>
  )
}

/** Uint8Array → PDF Blob（各面板出 PDF 都走这） */
export function pdfBlob(bytes: Uint8Array): Blob {
  return new Blob([bytes as unknown as BlobPart], { type: 'application/pdf' })
}

/** 读文件字节 */
export async function fileBytes(file: File): Promise<Uint8Array> {
  return new Uint8Array(await file.arrayBuffer())
}
