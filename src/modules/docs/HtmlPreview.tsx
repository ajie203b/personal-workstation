import { useEffect, useMemo, useState } from 'react'
import { Capacitor, registerPlugin } from '@capacitor/core'
import { ArrowLeft } from 'lucide-react'
const nativePreview = registerPlugin<{
  open(options: { html: string; title: string }): Promise<void>
  begin(): Promise<{ token: string }>
  append(options: { token: string; chunk: string }): Promise<void>
  openStaged(options: { token: string; title: string }): Promise<void>
  discard(options: { token: string }): Promise<void>
}>('HtmlPreview')
const LARGE_PREVIEW = 300_000
const BRIDGE_CHUNK = 96_000
const policy = "default-src 'none'; script-src 'unsafe-inline' 'unsafe-eval' data: blob:; style-src 'unsafe-inline' data: blob:; img-src data: blob:; media-src data: blob:; font-src data: blob:; connect-src 'none'; form-action 'none'"

export function buildPreviewHtml(source: string, android: boolean, blobDocument = false): string {
  // 去掉可触发 iframe 自导航逃逸沙箱的 meta refresh，并避免重复拼接 <!doctype html>
  const stripped = source.replace(/<meta\b[^>]*http-equiv\s*=\s*(?:"refresh"|'refresh'|refresh)[^>]*>/gi, '')
  const base = android || blobDocument ? '' : '<base href="about:srcdoc" target="_self">'
  const headInject = `<meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${policy}; base-uri ${android || blobDocument ? "'none'" : 'about:'}">${base}<meta name="viewport" content="width=device-width, initial-scale=1">`
  const headMatch = /<head\b[^>]*>/i.exec(stripped)
  const bodyIdx = stripped.search(/<(?:body|script)\b/i)
  if (headMatch && (bodyIdx === -1 || headMatch.index < bodyIdx)) {
    const end = headMatch.index + headMatch[0].length
    return `${stripped.slice(0, end)}${headInject}${stripped.slice(end)}`
  }
  if (/^\s*<!doctype\b[^>]*>/i.test(stripped)) {
    return stripped.replace(/^\s*<!doctype\b[^>]*>/i, (m) => `${m}${headInject}`)
  }
  return `<!doctype html>${headInject}${stripped}`
}

export function HtmlPreview({ source, title }: { source: string; title: string }) {
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const android = Capacitor.getPlatform() === 'android'
  const useBlob = !android && source.length >= LARGE_PREVIEW && typeof URL.createObjectURL === 'function'
  const html = useMemo(() => android ? '' : buildPreviewHtml(source, false, useBlob), [android, source, useBlob])
  const [blobPreview, setBlobPreview] = useState<{ html: string; url: string }>()
  useEffect(() => {
    if (!useBlob) return
    const url = URL.createObjectURL(new Blob([html], { type: 'text/html;charset=utf-8' }))
    setBlobPreview({ html, url })
    return () => URL.revokeObjectURL(url)
  }, [html, useBlob])

  const openAndroid = async () => {
    setError('')
    setBusy(true)
    let token: string | undefined
    try {
      const preview = buildPreviewHtml(source, true)
      if (preview.length < LARGE_PREVIEW) await nativePreview.open({ html: preview, title })
      else {
        token = (await nativePreview.begin()).token
        for (let start = 0; start < preview.length;) {
          let end = Math.min(start + BRIDGE_CHUNK, preview.length)
          const last = preview.charCodeAt(end - 1)
          if (end < preview.length && last >= 0xd800 && last <= 0xdbff) end--
          await nativePreview.append({ token, chunk: preview.slice(start, end) })
          start = end
        }
        await nativePreview.openStaged({ token, title })
      }
    } catch {
      setError('未能打开网页预览，请检查安卓客户端是否为最新版。')
    } finally {
      if (token) void nativePreview.discard({ token }).catch(() => {})
      setBusy(false)
    }
  }
  if (android) {
    return <div className="m-auto p-4 text-center">
      <button className="rounded-lg bg-primary-action text-on-primary-action px-4 py-2" disabled={busy} onClick={() => void openAndroid()}>
        {busy ? '正在准备网页…' : '打开交互网页'}
      </button>
      {error && <p role="alert" className="mt-2 text-danger">{error}</p>}
    </div>
  }
  return <iframe title={title} sandbox="allow-scripts" referrerPolicy="no-referrer"
    className="block min-h-0 w-full flex-1 border-0 bg-white" srcDoc={useBlob ? undefined : html}
    src={useBlob && blobPreview?.html === html ? blobPreview.url : undefined} />
}

export function HtmlOriginalPage({ source, title, onBack, onRead }: {
  source: string; title: string; onBack: () => void; onRead?: () => void
}) {
  return <section className="flex h-full min-h-0 flex-col bg-surface pt-[env(safe-area-inset-top)]">
    <header className="flex shrink-0 items-center gap-2 border-b border-outline px-3 py-2">
      <button type="button" aria-label="返回文档库" onClick={onBack} className="chrome-button grid size-10 place-items-center rounded-lg"><ArrowLeft size={18} /></button>
      <h1 className="min-w-0 flex-1 truncate font-semibold">{title}</h1>
      {onRead && <button type="button" className="chrome-button shrink-0 rounded-lg px-3 py-1.5 text-sm" onClick={onRead}>阅读视图</button>}
    </header>
    <HtmlPreview title={title} source={source} />
  </section>
}
