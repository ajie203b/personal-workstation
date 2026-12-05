import { useCallback, useEffect, useRef, useState } from 'react'
import * as Dialog from '@radix-ui/react-dialog'
import { X } from 'lucide-react'
import type { Doc, DocSettings } from '@/db/db'
import { Segmented } from '@/shared/ui/Segmented'
import { InfoTip } from '@/shared/ui/InfoTip'
import { Stepper } from './ReaderPanels'

interface Props {
  doc: Pick<Doc, 'kind'>
  placement?: 'top' | 'center'
  settings: DocSettings
  updateSettings: (patch: Partial<DocSettings>, persist?: boolean) => void
  onClose: () => void
  onResetLayout: () => void
}

const WIDTH_PRESETS = [
  { label: '专注', value: 62 },
  { label: '标准', value: 80 },
  { label: '宽敞', value: 92 },
  { label: '铺满', value: 100 },
] as const

/**
 * 排版弹层（从 DocReaderPage 表头抽出）：主题、字号/行距（PDF 为缩放）、正文宽度、重置布局。
 *
 * 正文宽度是「拖动实时预览、松手落库」：Range 的每次 input 都写 IndexedDB 会卡，
 * 拖动中走 rAF 实时预览（PDF 由 PdfReader 用 CSS scale 预览、停手 160ms 再重栅格化），松手持久化。
 */
export function ReaderSettingsPanel({ doc, settings, updateSettings, onClose, onResetLayout, placement = 'top' }: Props) {
  const isPdf = doc.kind === 'pdf'
  const [widthDraft, setWidthDraft] = useState(settings.widthPct)
  const [draggingWidth, setDraggingWidth] = useState(false)
  const widthDraftRef = useRef(settings.widthPct)
  const widthRaf = useRef(0)
  // 字号/行距：连点时先更新面板数字，停手 140ms 再落库，避免每点一下整篇重排
  const [fontDraft, setFontDraft] = useState(settings.fontSize)
  const [leadingDraft, setLeadingDraft] = useState(settings.leading)
  const fontTimer = useRef(0)
  const leadingTimer = useRef(0)

  useEffect(() => {
    setWidthDraft(settings.widthPct)
    widthDraftRef.current = settings.widthPct
  }, [settings.widthPct])

  useEffect(() => { setFontDraft(settings.fontSize) }, [settings.fontSize])
  useEffect(() => { setLeadingDraft(settings.leading) }, [settings.leading])

  const previewFont = (v: number) => {
    const next = Math.min(32, Math.max(14, v))
    setFontDraft(next)
    window.clearTimeout(fontTimer.current)
    fontTimer.current = window.setTimeout(() => updateSettings({ fontSize: next }), 140)
  }
  const previewLeading = (v: number) => {
    const next = Math.min(2.2, Math.max(1.6, Math.round(v * 10) / 10))
    setLeadingDraft(next)
    window.clearTimeout(leadingTimer.current)
    leadingTimer.current = window.setTimeout(() => updateSettings({ leading: next }), 140)
  }

  useEffect(() => () => cancelAnimationFrame(widthRaf.current), [])

  const previewWidth = (v: number) => {
    widthDraftRef.current = v
    setWidthDraft(v)
    cancelAnimationFrame(widthRaf.current)
    widthRaf.current = requestAnimationFrame(() => updateSettings({ widthPct: v }, false))
  }

  const commitWidth = useCallback((v: number) => {
    cancelAnimationFrame(widthRaf.current)
    widthDraftRef.current = v
    setWidthDraft(v)
    updateSettings({ widthPct: v }, true)
  }, [updateSettings])

  // 指针可能拖出滑块再松开，监听 window 的 pointerup 兜底提交
  useEffect(() => {
    if (!draggingWidth) return
    const up = () => {
      setDraggingWidth(false)
      commitWidth(widthDraftRef.current)
    }
    window.addEventListener('pointerup', up, true)
    return () => window.removeEventListener('pointerup', up, true)
  }, [draggingWidth, commitWidth])

  return (
    <Dialog.Root open onOpenChange={(open) => { if (!open) onClose() }}>
    <Dialog.Portal>
      <Dialog.Overlay className="fixed inset-0 z-40" />
      <Dialog.Content
        id="reader-settings"
        aria-label="排版设置"
        aria-describedby={undefined}
        onCloseAutoFocus={(event) => {
          event.preventDefault()
          document.querySelector<HTMLElement>('[aria-controls="reader-settings"]')?.focus()
        }}
        className="pop z-50 w-[min(300px,calc(100vw-24px))] p-4 flex flex-col gap-3.5 fixed max-h-[calc(100dvh-90px)] overflow-y-auto"
        style={placement === 'center' ? { left: '50%', top: '50%', transform: 'translate(-50%, -50%)' } : { right: 12, top: 'calc(env(safe-area-inset-top, 0px) + 60px)' }}
      >
        <div className="flex items-center justify-between">
          <Dialog.Title className="text-sm font-semibold">排版设置</Dialog.Title>
          <Dialog.Close aria-label="关闭排版设置" className="grid place-items-center w-8 h-8 rounded-lg text-on-surface-2 hover:bg-surface-3 cursor-pointer"><X size={16} /></Dialog.Close>
        </div>
        <div>
          <p className="text-xs font-medium text-on-surface-2 mb-1.5">阅读主题</p>
          <Segmented
            size="sm"
            value={settings.theme}
            onChange={(v) => updateSettings({ theme: v as DocSettings['theme'] })}
            options={[
              { value: 'day', label: '日间' },
              { value: 'night', label: '夜间' },
              { value: 'sepia', label: '羊皮纸' },
              { value: 'dusk', label: '暮色' },
            ]}
          />
        </div>
        {isPdf ? (
          <>
            <Stepper
              label="缩放"
              value={`${Math.round((settings.zoom ?? 1) * 100)}%`}
              onMinus={() => updateSettings({ zoom: Math.max(0.5, Math.round(((settings.zoom ?? 1) - 0.1) * 10) / 10) })}
              onPlus={() => updateSettings({ zoom: Math.min(3, Math.round(((settings.zoom ?? 1) + 0.1) * 10) / 10) })}
            />
            <div className="hidden md:block">
              <p className="text-xs font-medium text-on-surface-2 mb-1.5 flex items-center justify-between">
                <span>页面排版</span>
                <span className="text-xs font-normal">宽屏 ≥960px 生效</span>
              </p>
              <Segmented
                size="sm"
                value={settings.pdfSpread ? 'spread' : 'single'}
                onChange={(v) => updateSettings({ pdfSpread: v === 'spread' })}
                options={[
                  { value: 'single', label: '单页' },
                  { value: 'spread', label: '双页' },
                ]}
              />
            </div>
            <div>
              <p className="text-xs font-medium text-on-surface-2 mb-1.5">白边裁切</p>
              <Segmented
                size="sm"
                value={settings.pdfTrimMargins ? 'trim' : 'normal'}
                onChange={(v) => updateSettings({ pdfTrimMargins: v === 'trim' })}
                options={[
                  { value: 'normal', label: '标准边距' },
                  { value: 'trim', label: '裁切白边' },
                ]}
              />
            </div>
          </>
        ) : (
          <>
            <Stepper label="字号" value={`${fontDraft}px`} onMinus={() => previewFont(fontDraft - 1)} onPlus={() => previewFont(fontDraft + 1)} />
            <Stepper label="行距" value={leadingDraft.toFixed(2)} onMinus={() => previewLeading(leadingDraft - 0.1)} onPlus={() => previewLeading(leadingDraft + 0.1)} />
          </>
        )}
        {/* 手机端固定按屏幕宽度排版，宽度滑块只在桌面出现 */}
        <div className="hidden md:block">
          <div className="flex items-center justify-between mb-1.5">
            <span className="text-xs font-medium text-on-surface-2">正文宽度</span>
            <span className="text-xs font-medium text-on-surface tabular-nums">{widthDraft}%</span>
          </div>
          <div className="grid grid-cols-4 gap-1 mb-2" role="group" aria-label="正文宽度预设">
            {WIDTH_PRESETS.map((preset) => {
              const active = Math.abs(widthDraft - preset.value) <= 1
              return (
                <button
                  key={preset.value}
                  type="button"
                  onClick={() => commitWidth(preset.value)}
                  aria-pressed={active}
                  className={`h-7 rounded-sm text-xs font-medium transition-colors cursor-pointer ${
                    active
                      ? 'bg-primary-soft text-primary'
                      : 'bg-surface-2 text-on-surface-2 hover:bg-surface-3 hover:text-on-surface'
                  }`}
                >
                  {preset.label}
                </button>
              )
            })}
          </div>
          <input
            type="range"
            min={50}
            max={100}
            step={2}
            value={widthDraft}
            onPointerDown={() => setDraggingWidth(true)}
            onPointerUp={() => { setDraggingWidth(false); commitWidth(widthDraftRef.current) }}
            onPointerCancel={() => { setDraggingWidth(false); commitWidth(widthDraftRef.current) }}
            onChange={(e) => previewWidth(Number(e.target.value))}
            onKeyUp={(e) => commitWidth(Number(e.currentTarget.value))}
            onBlur={(e) => commitWidth(Number(e.currentTarget.value))}
            aria-label="正文宽度"
            aria-valuetext={`${widthDraft}%`}
            className="reader-range w-full cursor-pointer"
            style={{ ['--range-pct' as string]: `${((widthDraft - 50) / 50) * 100}%` } as React.CSSProperties}
          />
          <div className="flex justify-between text-xs text-on-surface-2 mt-0.5">
            <span>窄</span>
            <span>拖动实时预览</span>
            <span>宽</span>
          </div>
        </div>
        <div className="flex items-center justify-between gap-2">
          <p className="text-xs text-on-surface-2">
            <span className="md:hidden">手机端按屏幕宽度排版</span>
            <span className="hidden md:inline-flex"><InfoTip label="排版记忆规则">排版按文档记忆，栏宽按设备记忆。</InfoTip></span>
          </p>
          <button
            type="button"
            onClick={() => {
              window.clearTimeout(fontTimer.current)
              window.clearTimeout(leadingTimer.current)
              onResetLayout()
            }}
            className="shrink-0 text-xs font-medium text-primary hover:underline cursor-pointer"
          >
            重置布局
          </button>
        </div>
      </Dialog.Content>
    </Dialog.Portal>
    </Dialog.Root>
  )
}
