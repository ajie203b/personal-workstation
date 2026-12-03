import { memo, useCallback } from 'react'
import { ChevronLeft, ChevronRight, X } from 'lucide-react'
import { cn } from '@/lib/cn'
import type { FlowDoc, FlowSegment } from '../flowDoc'
import { domFindText } from './docFind'

export function startsWithTitleHeading(html: string, title: string): boolean {
  if (!title) return false
  let body = html.trimStart()
  // 跳过封面 / 卷扉页外层的 <div class="cover"> 等包装标签后再检视首标题
  for (let i = 0; i < 4; i++) {
    body = body.replace(/^(?:<a\b[^>]*>\s*<\/a>\s*)+/i, '')
    const wrap = /^<(?:div|section|header)\b[^>]*>\s*/i.exec(body)
    if (!wrap) break
    body = body.slice(wrap[0].length)
  }
  const m = /^<h([1-3])\b[^>]*>([\s\S]*?)<\/h\1>/i.exec(body)
  if (!m) return false
  const plain = m[2].replace(/<[^>]+>/g, '').replace(/\s+/g, ' ')
    .replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'").replace(/&nbsp;/g, ' ')
    .trim()
  return plain === title.replace(/\s+/g, ' ').trim()
}

export function showsTitle(unit: FlowDoc['unit'], segment: FlowSegment, html: string) {
  return unit !== 'doc' && segment.title && !startsWithTitleHeading(html, segment.title)
}

export function segmentFindText(unit: FlowDoc['unit'], segment: FlowSegment): string {
  if (segment.searchText) return segment.searchText()
  const html = segment.html
  const title = showsTitle(unit, segment, html) ? segment.title + '\n' : ''
  if (segment.searchBodyText !== undefined) return title + segment.searchBodyText
  const template = document.createElement('template')
  template.innerHTML = html
  const root = template.ownerDocument.createElement('div')
  root.append(template.content)
  return title + domFindText(root)
}

export const FlowSection = memo(function FlowSection({ segment, index, unit, windowed, loading, register }: {
  segment: FlowSegment
  index: number
  unit: FlowDoc['unit']
  windowed: boolean
  loading: boolean
  register: (index: number, el: HTMLElement | null) => void
}) {
  const ref = useCallback((el: HTMLElement | null) => register(index, el), [index, register])
  const html = loading ? '' : segment.html
  return (
    <section
      ref={ref}
      data-seg={index}
      data-flow-loading={loading || undefined}
      data-flow-start-fragment={segment.startFragment}
      className={cn(
        'flow-doc flow-seg',
        unit === 'slide' && 'flow-slide-card',
        index > 0 && !segment.continuation && 'pt-8 border-t border-outline/60',
        !windowed && index > 0 && (segment.continuation ? 'flow-seg-continuation' : 'mt-10'),
      )}
    >
      {showsTitle(unit, segment, html) && <h2 className="flow-seg-title">{segment.title}</h2>}
      {loading
        ? <p role="status" className="text-on-surface-2 text-sm">正在加载正文…</p>
        : <div className="flow-body" dangerouslySetInnerHTML={{ __html: html }} />}
    </section>
  )
})

export function FlowSlideNav({ activeSlide, total, onTurn }: {
  activeSlide: number
  total: number
  onTurn: (delta: number) => void
}) {
  return (
    <nav aria-label="幻灯片翻页" className="sticky top-0 z-10 flex items-center justify-center gap-4 border-b border-outline bg-surface px-3 py-1 print:hidden">
      <button type="button" className="chrome-button rounded-lg p-2 disabled:opacity-30" disabled={activeSlide <= 0} aria-label="上一片" onClick={() => onTurn(-1)}>
        <ChevronLeft size={16} />
      </button>
      <span className="min-w-14 text-center text-xs tabular-nums" aria-live="polite">{activeSlide + 1} / {total}</span>
      <button type="button" className="chrome-button rounded-lg p-2 disabled:opacity-30" disabled={activeSlide >= total - 1} aria-label="下一片" onClick={() => onTurn(1)}>
        <ChevronRight size={16} />
      </button>
    </nav>
  )
}

export function FlowImageLightbox({ preview, onClose }: {
  preview: { src: string; alt: string }
  onClose: () => void
}) {
  return (
    <div
      role="dialog"
      aria-label="查看大图"
      onClick={onClose}
      className="fixed inset-0 z-[70] bg-black/88 flex items-center justify-center p-3 md:p-8"
      style={{ animation: 'overlay-fade var(--dur-1) var(--ease-standard)' }}
    >
      <img
        src={preview.src}
        alt={preview.alt}
        className="max-w-full max-h-full object-contain rounded-sm border border-white/15"
      />
      <button
        type="button"
        aria-label="关闭大图"
        onClick={onClose}
        className="absolute top-[calc(env(safe-area-inset-top)+12px)] right-3 grid place-items-center w-10 h-10 rounded-full bg-white/12 text-white hover:bg-white/20 transition-colors cursor-pointer"
      >
        <X size={20} />
      </button>
    </div>
  )
}
