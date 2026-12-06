import { useEffect, useMemo, useRef, useState } from 'react'
import { useNavigate } from 'react-router'
import { Download, ExternalLink, Film, PlayCircle } from 'lucide-react'
import { openExternal } from '@/lib/links'
import { isSaveCancelled, openSavedAction, saveBlob } from '@/lib/saveFile'
import { Button } from '@/shared/ui/Button'
import { useUi } from '@/stores/ui'
import { safeDocFileName, type VideoBlockPayload } from '@/modules/tools/subscriptions/saveToDocs'

function isHttpUrl(raw?: string): raw is string {
  return Boolean(raw && /^https?:\/\//i.test(raw.trim()))
}

function isSafePoster(raw?: string): raw is string {
  return Boolean(raw && (/^https?:\/\//i.test(raw.trim()) || /^data:image\/(png|jpe?g|gif|webp|avif|bmp);/i.test(raw.trim())))
}

export function parseVideoBlock(raw: string): VideoBlockPayload | null {
  try {
    const parsed = JSON.parse(raw) as Partial<VideoBlockPayload>
    if (!isHttpUrl(parsed.src)) return null
    const kind = parsed.kind === 'hls' || parsed.kind === 'embed' ? parsed.kind : 'direct'
    return {
      src: parsed.src.trim(),
      poster: isSafePoster(parsed.poster) ? parsed.poster.trim() : undefined,
      title: typeof parsed.title === 'string' ? parsed.title.trim().slice(0, 120) : undefined,
      kind,
      pageUrl: isHttpUrl(parsed.pageUrl) ? parsed.pageUrl.trim() : undefined,
      sourceId: typeof parsed.sourceId === 'string' ? parsed.sourceId.trim() : undefined,
      sourceName: typeof parsed.sourceName === 'string' ? parsed.sourceName.trim() : undefined,
      referer: isHttpUrl(parsed.referer) ? parsed.referer.trim() : undefined,
    }
  } catch {
    return null
  }
}

export function VideoMediaBlock({ config }: { config: string }) {
  const navigate = useNavigate()
  const toast = useUi((s) => s.toast)
  const videoRef = useRef<HTMLVideoElement>(null)
  const payload = useMemo(() => parseVideoBlock(config), [config])
  const [playError, setPlayError] = useState(false)
  const [downloading, setDownloading] = useState(false)

  useEffect(() => {
    setPlayError(false)
    const video = videoRef.current
    if (!video || !payload || payload.kind === 'embed') return
    if (payload.kind !== 'hls') return
    if (video.canPlayType('application/vnd.apple.mpegurl')) {
      video.src = payload.src
      return
    }
    let disposed = false
    let destroy: (() => void) | undefined
    void import('hls.js').then(({ default: Hls }) => {
      if (disposed || !videoRef.current) return
      if (!Hls.isSupported()) {
        setPlayError(true)
        return
      }
      const hls = new Hls({
        enableWorker: true,
        enableSoftwareAES: true,
        manifestLoadingMaxRetry: 5,
        fragLoadingMaxRetry: 6,
      })
      hls.on(Hls.Events.ERROR, (_, data) => {
        if (data.fatal && !disposed) setPlayError(true)
      })
      hls.loadSource(payload.src)
      hls.attachMedia(videoRef.current)
      destroy = () => hls.destroy()
    }).catch(() => {
      if (!disposed) setPlayError(true)
    })
    return () => {
      disposed = true
      destroy?.()
    }
  }, [payload])

  if (!payload) {
    return (
      <div className="my-3 rounded-lg border border-outline bg-surface-2 px-4 py-3 text-xs text-on-surface-2">
        视频卡片数据格式无效
      </div>
    )
  }

  const openInSource = () => {
    if (payload.sourceId) {
      navigate(`/tools/subscriptions/view/${payload.sourceId}`, {
        state: { openUrl: payload.pageUrl || payload.src },
      })
      return
    }
    openExternal(payload.pageUrl || payload.src)
  }

  const downloadLocal = async () => {
    if (downloading || payload.kind !== 'direct') return
    setDownloading(true)
    try {
      const resp = await fetch(payload.src, { credentials: 'omit' })
      if (!resp.ok) throw new Error(`HTTP ${resp.status}`)
      const blob = await resp.blob()
      const extMatch = /\.(mp4|webm|mov|m4v)(?:[?#]|$)/i.exec(payload.src)
      const ext = extMatch?.[1]?.toLowerCase() || 'mp4'
      const where = await saveBlob(blob, `${safeDocFileName(payload.title || '视频', '视频')}.${ext}`)
      toast(`视频已下载 → ${where}`, openSavedAction())
    } catch (e) {
      if (!isSaveCancelled(e)) toast('视频直链下载受站方限制，可点击回原源观看或下载')
    } finally {
      setDownloading(false)
    }
  }

  return (
    <div className="my-4 overflow-hidden rounded-xl border border-outline bg-surface-2/60 print:hidden">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-outline/70 px-3.5 py-2 text-xs">
        <div className="flex min-w-0 items-center gap-1.5 font-medium text-on-surface">
          <Film size={15} className="shrink-0 text-primary" />
          <span className="truncate">{payload.title || '收藏视频'}</span>
          <span className="shrink-0 rounded bg-primary-soft px-1.5 py-0.5 text-xs text-primary">
            {payload.kind === 'hls' ? 'HLS' : payload.kind === 'direct' ? '视频' : '原站视频'}
          </span>
        </div>
        <div className="flex items-center gap-1.5">
          {payload.kind === 'direct' && (
            <Button size="sm" variant="outline" disabled={downloading} onClick={() => void downloadLocal()}>
              <Download size={14} />
              {downloading ? '下载中…' : '下载本地'}
            </Button>
          )}
          <Button size="sm" variant="outline" onClick={openInSource}>
            <ExternalLink size={14} />
            {payload.sourceId ? `回${payload.sourceName || '订阅源'}` : '打开原页'}
          </Button>
        </div>
      </div>

      {payload.kind === 'embed' ? (
        <div className="flex flex-col items-center justify-center gap-3 px-4 py-8 text-center">
          {payload.poster && (
            <img src={payload.poster} alt={payload.title || '视频封面'} className="max-h-56 rounded-lg object-contain border border-outline/60" />
          )}
          <p className="text-xs text-on-surface-2">该视频为原站嵌入式播放器，点击下方按钮可一键在隔离容器中播放。</p>
          <Button variant="primary" size="sm" onClick={openInSource}>
            <PlayCircle size={15} />
            {payload.sourceId ? `在「${payload.sourceName || '原订阅源'}」中播放` : '打开原网页播放'}
          </Button>
        </div>
      ) : (
        <div className="bg-black">
          <video
            ref={videoRef}
            controls
            playsInline
            preload="metadata"
            poster={payload.poster}
            src={payload.kind === 'direct' ? payload.src : undefined}
            onError={() => setPlayError(true)}
            onPlaying={() => setPlayError(false)}
            className="block max-h-[65vh] w-full bg-black"
          />
          {playError && (
            <div role="status" className="flex flex-wrap items-center justify-between gap-2 bg-surface px-3.5 py-2.5 text-xs text-on-surface-2 border-t border-outline">
              <span>当前视频流可能已过期或受防盗链限制，无法直接播放。</span>
              <Button size="sm" variant="outline" onClick={openInSource}>
                {payload.sourceId ? '回订阅源播放' : '打开原网页'}
              </Button>
            </div>
          )}
        </div>
      )}
    </div>
  )
}
