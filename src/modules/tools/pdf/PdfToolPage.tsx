import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useNavigate, useSearchParams } from 'react-router'
import * as DropdownMenu from '@radix-ui/react-dropdown-menu'
import {
  Check,
  ChevronDown,
  Combine,
  FileImage,
  FileStack,
  ImagePlus,
  PenLine,
  Scissors,
  Stamp,
  LockKeyhole,
  Minimize2,
} from 'lucide-react'
import { IconToolPdf } from '@/shared/icons'
import { ToolIconTile } from '@/shared/ui/ToolIconTile'
import { InfoTip } from '@/shared/ui/InfoTip'
import { BackButton } from '@/shared/ui/BackButton'
import { Button } from '@/shared/ui/Button'
import { Skeleton } from '@/shared/ui/Skeleton'
import type { SegmentOption } from '@/shared/ui/Segmented'
import { cn } from '@/lib/cn'
import { db } from '@/db/db'
import { docToFile } from '@/shared/ui/LibraryDocPickerDialog'
import { useUi } from '@/stores/ui'
import { PdfHandoffContext, type PdfToolTab, type PendingPdfHandoff } from './handoff'
import { MergePanel } from './MergePanel'

const PANELS = {
  merge: MergePanel,
  split: lazy(() => import('./SplitPanel').then(m => ({ default: m.SplitPanel }))),
  pages: lazy(() => import('./PagesPanel').then(m => ({ default: m.PagesPanel }))),
  img2pdf: lazy(() => import('./ImagesToPdfPanel').then(m => ({ default: m.ImagesToPdfPanel }))),
  pdf2img: lazy(() => import('./PdfToImagesPanel').then(m => ({ default: m.PdfToImagesPanel }))),
  watermark: lazy(() => import('./WatermarkPanel').then(m => ({ default: m.WatermarkPanel }))),
  sign: lazy(() => import('./SignaturePanel').then(m => ({ default: m.SignaturePanel }))),
  compress: lazy(() => import('./CompressPanel').then(m => ({ default: m.CompressPanel }))),
  security: lazy(() => import('./SecurityPanel').then(m => ({ default: m.SecurityPanel }))),
}

const TABS: SegmentOption<PdfToolTab>[] = [
  { value: 'merge', label: '合并', icon: Combine },
  { value: 'split', label: '拆分提取', icon: Scissors },
  { value: 'pages', label: '页面整理', icon: FileStack },
  { value: 'img2pdf', label: '图转PDF', icon: ImagePlus },
  { value: 'pdf2img', label: 'PDF转图', icon: FileImage },
  { value: 'watermark', label: '水印页码', icon: Stamp },
  { value: 'sign', label: '手写签名', icon: PenLine },
  { value: 'compress', label: '压缩', icon: Minimize2 },
  { value: 'security', label: '加密解密', icon: LockKeyhole },
]

/**
 * PDF 工具箱（v3.3）：合并 / 拆分 / 删页旋转 / 图转 PDF / PDF 转图 / 水印页码 / 手写签名。
 * 全部本地处理（pdf-lib + pdf.js），每个功能两个出口：存「下载/个人工作站」或进文档库。
 */
export function PdfToolPage() {
  const navigate = useNavigate()
  const [params, setParams] = useSearchParams()
  const requested = params.get('tool')
  const tab = TABS.some(item => item.value === requested) ? requested as PdfToolTab : 'merge'
  const ActivePanel = PANELS[tab]

  const tablistRef = useRef<HTMLDivElement>(null)
  const hasMounted = useRef(false)
  const seqRef = useRef(0)
  const [pending, setPending] = useState<PendingPdfHandoff | null>(null)
  const [scrollFade, setScrollFade] = useState({ left: false, right: false })

  const updateScrollFade = useCallback(() => {
    const el = tablistRef.current
    if (!el) return
    setScrollFade({
      left: el.scrollLeft > 4,
      right: el.scrollLeft + el.clientWidth < el.scrollWidth - 4,
    })
  }, [])

  useEffect(() => {
    const el = document.getElementById(`pdf-tool-${tab}`)
    el?.scrollIntoView?.({
      behavior: hasMounted.current ? 'smooth' : 'auto',
      inline: 'center',
      block: 'nearest',
    })
    hasMounted.current = true
  }, [tab])

  useEffect(() => {
    updateScrollFade()
    const el = tablistRef.current
    if (!el || typeof ResizeObserver === 'undefined') return
    const ro = new ResizeObserver(updateScrollFade)
    ro.observe(el)
    return () => ro.disconnect()
  }, [updateScrollFade])

  const handoff = useCallback((file: File, targetTab: PdfToolTab) => {
    setPending({ tab: targetTab, file, seq: ++seqRef.current })
    setParams({ tool: targetTab }, { replace: true })
  }, [setParams])

  const clearHandoff = useCallback((seq: number) => {
    setPending(prev => (prev && prev.seq === seq ? null : prev))
  }, [])

  // ?docId=<id>：从文档库或阅读器直达 PDF 工具箱时，自动读取库内 PDF 交接给目标面板
  const docIdParam = params.get('docId') ?? ''
  useEffect(() => {
    if (!docIdParam) return
    let alive = true
    void (async () => {
      const doc = await db.docs.get(docIdParam)
      if (!alive) return
      if (!doc || doc.deletedAt || doc.kind !== 'pdf') {
        useUi.getState().toast('未找到对应的 PDF 文档')
        return
      }
      const file = await docToFile(doc)
      if (!alive) return
      if (!file) {
        useUi.getState().toast('未找到该 PDF 本地本体')
        return
      }
      const targetTab: PdfToolTab = TABS.some((item) => item.value === requested) ? (requested as PdfToolTab) : 'compress'
      handoff(file, targetTab)
    })().catch(() => {
      if (alive) useUi.getState().toast('无法读取文档库中的 PDF，请重试')
    })
    return () => { alive = false }
  }, [docIdParam, requested, handoff])

  const handoffValue = useMemo(
    () => ({ currentTab: tab, pending, handoff, clearHandoff }),
    [tab, pending, handoff, clearHandoff],
  )

  return (
    <div className="mx-auto w-full max-w-5xl px-3.5 md:px-8 pt-3 md:pt-4 pb-10 md:pb-14 flex flex-col gap-3.5 md:gap-4 enter">
      <BackButton text="工具" label="返回工具" onClick={() => navigate('/tools')} className="hidden md:inline-flex -mt-1 w-fit" />

      <header className="flex items-center md:items-start gap-3 md:gap-3.5">
        <ToolIconTile icon={IconToolPdf} className="hidden md:grid" />
        <div className="min-w-0 flex items-center gap-1.5">
          <h1 className="hidden md:block text-2xl font-bold tracking-[-0.02em] leading-7">PDF 工具箱</h1>
          <span className="text-xs text-on-surface-2 md:hidden">文件仅在本机处理</span>
          <InfoTip label="PDF 本地处理说明">全程本地处理，文件不出设备。</InfoTip>
        </div>
      </header>

      <div className="flex min-w-0 items-center gap-2">
        <div className="relative min-w-0 flex-1 rounded-md">
          <div
            ref={tablistRef}
            role="tablist"
            aria-label="PDF 工具"
            onScroll={updateScrollFade}
            className="flex gap-1 overflow-x-auto rounded-md md:rounded-md bg-surface-3/75 ring-1 ring-inset ring-outline/80 p-1 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
          >
            {TABS.map(item => <button key={item.value} type="button" role="tab" aria-selected={tab === item.value} tabIndex={tab === item.value ? 0 : -1}
              aria-controls="pdf-tool-panel" id={`pdf-tool-${item.value}`}
              onClick={() => setParams({ tool: item.value }, { replace: true })}
              onKeyDown={e => {
                if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(e.key)) return
                e.preventDefault()
                const index = TABS.findIndex(t => t.value === item.value)
                const next = e.key === 'Home' ? TABS[0] : e.key === 'End' ? TABS[TABS.length - 1] : TABS[(index + (e.key === 'ArrowRight' ? 1 : -1) + TABS.length) % TABS.length]
                setParams({ tool: next.value }, { replace: true })
                document.getElementById(`pdf-tool-${next.value}`)?.focus()
              }}
              className={cn(
                'flex flex-1 shrink-0 items-center justify-center gap-1.5 min-h-9 md:min-h-10 px-2.5 md:px-3 rounded-sm md:rounded-md text-xs whitespace-nowrap cursor-pointer transition-[background-color,color,box-shadow]',
                tab === item.value
                  ? 'bg-surface text-primary font-semibold shadow-[0_2px_8px_-3px_rgba(15,23,42,0.18),0_0_0_1px_var(--outline)]'
                  : 'text-on-surface-2 hover:text-on-surface hover:bg-surface/60',
              )}>
              {item.icon && <item.icon size={16} aria-hidden />}<span>{item.label}</span>
            </button>)}
          </div>
          {scrollFade.left && (
            <span aria-hidden className="md:hidden pointer-events-none absolute left-0 inset-y-1 w-6 rounded-l-md bg-gradient-to-r from-surface-3/90 to-transparent" />
          )}
          {scrollFade.right && (
            <span aria-hidden className="md:hidden pointer-events-none absolute right-0 inset-y-1 w-6 rounded-r-md bg-gradient-to-l from-surface-3/90 to-transparent" />
          )}
        </div>
        <DropdownMenu.Root>
          <DropdownMenu.Trigger asChild>
            <Button size="sm" variant="outline" className="h-11 shrink-0 whitespace-nowrap px-2.5">
              全部工具 <ChevronDown size={14} aria-hidden />
            </Button>
          </DropdownMenu.Trigger>
          <DropdownMenu.Portal>
            <DropdownMenu.Content align="end" sideOffset={6} collisionPadding={12}
              className="select-menu pop z-50 min-w-40 max-h-[var(--radix-dropdown-menu-content-available-height)] overflow-y-auto p-1">
              <DropdownMenu.RadioGroup value={tab} onValueChange={value => setParams({ tool: value }, { replace: true })}>
                {TABS.map(item => (
                  <DropdownMenu.RadioItem key={item.value} value={item.value}
                    className="flex min-h-11 items-center gap-2 px-3 rounded-sm text-sm cursor-pointer outline-none data-[state=checked]:text-primary data-[highlighted]:bg-surface-3">
                    {item.icon && <item.icon size={16} aria-hidden />}
                    {item.label}
                    <DropdownMenu.ItemIndicator className="ml-auto"><Check size={14} aria-hidden /></DropdownMenu.ItemIndicator>
                  </DropdownMenu.RadioItem>
                ))}
              </DropdownMenu.RadioGroup>
            </DropdownMenu.Content>
          </DropdownMenu.Portal>
        </DropdownMenu.Root>
      </div>

      <PdfHandoffContext.Provider value={handoffValue}>
        <div role="tabpanel" id="pdf-tool-panel" aria-labelledby={`pdf-tool-${tab}`} className="flex flex-col gap-4">
          <Suspense key={tab} fallback={<Skeleton className="h-36 w-full rounded-md" />}>
            <ActivePanel />
          </Suspense>
        </div>
      </PdfHandoffContext.Provider>

      <p className="text-xs text-on-surface-2 leading-relaxed px-1">
        超大 PDF 处理较慢、占内存；压缩、解密会生成新副本，请保存并核对页面。
      </p>
    </div>
  )
}
