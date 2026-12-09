import { lazy, Suspense, useCallback, useEffect, useLayoutEffect, useMemo, useState, type RefObject, type MutableRefObject } from 'react'
import { RotateCcw, ZoomIn, ZoomOut } from 'lucide-react'
import type { DocKind } from '@/db/db'
import { sanitizeHtml } from '@/lib/sanitizeHtml'
import { HtmlPreview } from './HtmlPreview'
import { prepareHtmlReader } from './htmlArticle'
import { fileName, localFileKind, type LocalDocument } from '@/lib/localMarkdown'
import { mdContentHash } from '@/db/docs'
import { parseFlowDoc, parseTxtSource, type FlowDoc, type FlowTocItem } from './flowDoc'
import { FlowReader } from './FlowReader'
import { DEFAULT_SETTINGS, useReadingPosition, type JumpTarget } from './reader/useReadingPosition'
import { ReaderSettingsPanel } from './reader/ReaderSettingsPanel'
import { MarkdownWordCount } from './MarkdownWordCount'
import { TopProgressLine } from '@/shared/ui/TopProgressLine'
import { restoreLocalPosition, type LocalScrollPosition } from './localScrollPosition'

const noop = () => {}
const PdfReader = lazy(() => import('./PdfReader').then(module => ({ default: module.PdfReader })))
const CODE_STYLE_EXT = /\.(?:json|yaml|yml|toml|xml|ini|cfg|conf|log|tex|bib|py|js|jsx|ts|tsx|mjs|cjs|rs|c|h|cpp|hpp|cc|java|go|css|scss|sql|sh|m|r|vue|svelte|csv|tsv)$/i

function LocalImageViewer({ blob, name }: { blob?: Blob; name: string }) {
  const [url, setUrl] = useState('')
  const [scale, setScale] = useState(1)
  useEffect(() => {
    if (!blob) { setUrl(''); return }
    const next = URL.createObjectURL(blob)
    setUrl(next)
    setScale(1)
    return () => { URL.revokeObjectURL(next) }
  }, [blob])
  if (!url) return <p role="status" className="p-6 text-on-surface-2">正在加载图片…</p>
  return (
    <div className="flex-1 min-h-0 flex flex-col">
      <div className="shrink-0 flex items-center justify-center gap-2 border-b border-outline/60 px-3 py-1.5 text-xs text-on-surface-2">
        <button
          type="button"
          aria-label="缩小图片"
          onClick={() => setScale(s => Math.max(0.25, Number((s - 0.25).toFixed(2))))}
          className="grid size-7 place-items-center rounded-md hover:bg-surface-3 text-on-surface cursor-pointer"
        >
          <ZoomOut size={15} />
        </button>
        <span className="min-w-12 text-center tabular-nums">{Math.round(scale * 100)}%</span>
        <button
          type="button"
          aria-label="放大图片"
          onClick={() => setScale(s => Math.min(4, Number((s + 0.25).toFixed(2))))}
          className="grid size-7 place-items-center rounded-md hover:bg-surface-3 text-on-surface cursor-pointer"
        >
          <ZoomIn size={15} />
        </button>
        <button
          type="button"
          aria-label="重置缩放"
          onClick={() => setScale(1)}
          className="inline-flex items-center gap-1 rounded-md px-2 py-1 hover:bg-surface-3 text-on-surface cursor-pointer"
        >
          <RotateCcw size={13} />重置
        </button>
      </div>
      <div className="flex-1 min-h-0 overflow-auto p-6 flex items-center justify-center bg-surface-2/40">
        <img
          src={url}
          alt={name}
          style={{ transform: `scale(${scale})`, transformOrigin: 'center center' }}
          className="max-w-full max-h-full object-contain rounded-md shadow-sm transition-transform duration-150"
        />
      </div>
    </div>
  )
}

export function LocalFilePreview({ doc, scrollRef, onLink, position, jump = null, settingsOpen = false, onCloseSettings, onOutline, onActiveAnchor }: {
  doc: LocalDocument
  scrollRef: RefObject<HTMLDivElement>
  onLink: (href: string) => void
  position?: LocalScrollPosition
  jump?: JumpTarget | null
  settingsOpen?: boolean
  onCloseSettings?: () => void
  onOutline?: (items: FlowTocItem[]) => void
  onActiveAnchor?: (anchor: string) => void
}) {
  const kind = localFileKind(doc.path)
  const txt = /\.txt$/i.test(doc.path)
  const codeLike = CODE_STYLE_EXT.test(doc.path)
  const settingsKind: DocKind = kind === 'pdf' || kind === 'docx' || kind === 'pptx' || kind === 'epub' ? kind : 'txt'
  const blob = useMemo(() => {
    const mime = doc.mime ?? (kind === 'pdf' ? 'application/pdf' : undefined)
    if (doc.bytes) return new Blob([doc.bytes], { type: mime })
    if (doc.base64 !== undefined) return new Blob([Uint8Array.from(atob(doc.base64), c => c.charCodeAt(0))], { type: mime })
    return undefined
  }, [doc.bytes, doc.base64, doc.mime, kind])
  const hash = mdContentHash('local-position', doc.path)
  const reading = useReadingPosition({ docHash: hash, paramP: null, paramHl: undefined })
  const [flow, setFlow] = useState<FlowDoc>()
  const [error, setError] = useState('')
  const [showOriginal, setShowOriginal] = useState<boolean>()
  const htmlReader = useMemo(() => kind === 'html' ? prepareHtmlReader(doc.markdown) : null, [kind, doc.markdown])
  const interactive = showOriginal ?? htmlReader?.preferOriginal ?? false
  const { setProgressPct } = reading
  const onProgress = useCallback((_index: number, pct: number) => setProgressPct(pct), [setProgressPct])
  const progressLine = <TopProgressLine active={!interactive} progress={reading.progressPct} minFill={0} label="阅读进度" />
  const articleFlow = htmlReader?.article
  const html = useMemo(() => kind === 'html' && !articleFlow ? sanitizeHtml(doc.markdown) : '', [kind, doc.markdown, articleFlow])
  const readerFlow = flow ?? articleFlow
  useEffect(() => {
    if (kind === 'html' && jump?.anchor.startsWith('el:')) setShowOriginal(false)
  }, [jump, kind])
  useEffect(() => {
    const parse = txt ? parseTxtSource(doc.markdown)
      : blob && (kind === 'docx' || kind === 'pptx' || kind === 'epub') ? parseFlowDoc(kind, blob) : null
    if (!parse) return
    let disposed = false
    let parsed: FlowDoc | undefined
    void parse.then(value => {
      if (disposed) value.dispose?.()
      else { parsed = value; setFlow(value) }
    }).catch(() => { if (!disposed) setError('无法预览此文件，请用其他应用打开。') })
    return () => { disposed = true; parsed?.dispose?.() }
  }, [blob, kind, txt, doc.markdown])
  useEffect(() => {
    if (onOutline && readerFlow) onOutline(readerFlow.toc ?? [])
  }, [readerFlow, onOutline])
  useEffect(() => {
    if (interactive) onActiveAnchor?.('')
  }, [interactive, onActiveAnchor])
  useLayoutEffect(() => {
    if (!readerFlow || !position || interactive) return
    const frame = requestAnimationFrame(() => { if (scrollRef.current) restoreLocalPosition(scrollRef.current, position) })
    return () => cancelAnimationFrame(frame)
  }, [readerFlow, position, interactive, scrollRef])

  const settingsModal = settingsOpen && onCloseSettings ? (
    <ReaderSettingsPanel
      doc={{ kind: settingsKind }}
      settings={reading.settings}
      updateSettings={reading.updateSettings}
      placement="center"
      onClose={onCloseSettings}
      onResetLayout={() => reading.updateSettings({ ...DEFAULT_SETTINGS, theme: reading.settings.theme })}
    />
  ) : null
  const htmlToggle = kind === 'html' && <button type="button" aria-pressed={interactive}
    className="self-end mx-3 my-1 rounded-lg px-3 py-2 text-sm text-primary chrome-button"
    onClick={() => { setShowOriginal(!interactive); setProgressPct(0) }}>{interactive ? '阅读视图' : '原始网页'}</button>

  if (error) return <p role="alert" className="p-6 text-danger">{error}</p>
  if (kind === 'image') return <LocalImageViewer blob={blob} name={fileName(doc.path)} />
  if (kind === 'html' && interactive) return <>
    {htmlToggle}
    <HtmlPreview source={doc.markdown} title={doc.path.split(/[\\/]/).pop() || 'HTML'} />
  </>
  if (kind === 'pdf') return <>
    {progressLine}
    <Suspense fallback={<p role="status" className="p-6 text-on-surface-2">正在打开 PDF…</p>}>
      <PdfReader
        hash={hash}
        localBlob={blob}
        localScrollProgress={position?.progress}
        settings={reading.settings}
        annotations={[]}
        jump={jump ?? reading.jump}
        onSelection={noop}
        onProgress={onProgress}
        onRestored={noop}
        onLoaded={noop}
        scrollRef={scrollRef}
        initialTarget={!position && !jump && reading.initialTarget && 'page' in reading.initialTarget ? reading.initialTarget : null}
        onZoom={(z) => reading.updateSettings({ zoom: z })}
      />
    </Suspense>
    {settingsModal}
  </>
  if (articleFlow || txt || kind === 'docx' || kind === 'pptx' || kind === 'epub') {
    return <>
      {htmlToggle}
      {readerFlow && progressLine}
      {readerFlow ? (
        <FlowReader
          hash={hash}
          flow={readerFlow}
          settings={reading.settings}
          annotations={[]}
          jump={jump ?? reading.jump}
          onSelection={noop}
          onProgress={onProgress}
          onRestored={noop}
          onLoaded={noop}
          onActiveAnchor={onActiveAnchor}
          scrollRef={scrollRef}
          onLink={onLink}
          initialTarget={!position && !jump && reading.initialTarget && 'segIdx' in reading.initialTarget ? reading.initialTarget : null}
          onFontSizeChange={(px) => reading.updateSettings({ fontSize: px })}
        />
      ) : (
        <p role="status" className="p-6 text-on-surface-2">正在生成预览…</p>
      )}
      {settingsModal}
    </>
  }
  return <>
    {progressLine}
    {htmlToggle}
    <div ref={scrollRef} className={`flex-1 min-h-0 overflow-auto theme-${reading.settings.theme}`} onScroll={event => {
      const { scrollTop, scrollHeight, clientHeight } = event.currentTarget
      setProgressPct(Math.max(0, scrollTop) / Math.max(1, scrollHeight - clientHeight))
    }}>
      <div
        className="reader-prose mx-auto py-8 min-w-0"
        style={{
          ['--reader-width' as string]: `${reading.settings.widthPct}%`,
          fontSize: reading.settings.fontSize,
          ['--md-leading' as string]: String(reading.settings.leading),
        }}
      >
        {kind === 'html' ? <div className="md-body" onClick={e => {
          const link = (e.target as HTMLElement).closest('a[href]')
          if (link) { e.preventDefault(); onLink(link.getAttribute('href') ?? '') }
        }} dangerouslySetInnerHTML={{ __html: html }} /> : (
          <pre className={`whitespace-pre-wrap break-words ${codeLike ? 'font-mono text-[0.9em]' : 'font-sans'}`} style={{ lineHeight: reading.settings.leading }}>{doc.markdown}</pre>
        )}
      </div>
    </div>
    {settingsModal}
  </>
}

export function LocalTextEditor({ text, onChange, scrollRef, position }: {
  text: string
  onChange: (text: string) => void
  scrollRef: MutableRefObject<HTMLElement | null>
  position?: LocalScrollPosition
}) {
  useLayoutEffect(() => {
    if (position && scrollRef.current) restoreLocalPosition(scrollRef.current, position)
  }, [position, scrollRef])
  return <>
    <textarea ref={el => { scrollRef.current = el }} aria-label="编辑文件原文" value={text} onChange={e => onChange(e.target.value)}
      className="flex-1 min-h-0 resize-none bg-surface p-6 font-mono text-sm leading-7 outline-none" spellCheck={false} />
    <MarkdownWordCount markdown={text} />
  </>
}
