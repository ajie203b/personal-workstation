import { useEffect, useMemo, useRef, useState } from 'react'
import { useLiveQuery } from 'dexie-react-hooks'
import {
  BookOpen,
  Check,
  Download,
  FileText,
  Film,
  FolderOpen,
  Images,
  Loader2,
  Sparkles,
} from 'lucide-react'
import { db, type Doc, type Folder } from '@/db/db'
import { cn } from '@/lib/cn'
import { mapWithConcurrency } from '@/lib/concurrency'
import { isSaveCancelled, openSavedAction, saveBlob } from '@/lib/saveFile'
import { Button } from '@/shared/ui/Button'
import { Segmented } from '@/shared/ui/Segmented'
import { Dialog } from '@/shared/ui/Sheet'
import { useUi } from '@/stores/ui'
import type { CapturedContainerImage, CapturedContainerVideo } from './containerBridge'
import { SmartSubscriptionImage } from './SmartSubscriptionImage'
import {
  buildImageGalleryMarkdown,
  buildMultiChapterEpub,
  buildNovelMarkdown,
  buildSingleArticleArtifact,
  buildVideoDocMarkdown,
  ensureSourceArchiveFolder,
  findExistingDocBySourceUrl,
  localizeHtmlImagesForSource,
  persistSavedDoc,
  safeDocFileName,
  type NovelChapterContent,
  type SaveContentMode,
} from './saveToDocs'
import type { RssArticleItem, RssSource } from './types'

export interface SaveCaptureContext {
  title: string
  url: string
  referer: string
  headers?: Record<string, string>
  html: string
  description?: string
  images: CapturedContainerImage[]
  videos: CapturedContainerVideo[]
  chapters?: RssArticleItem[]
}

interface Props {
  open: boolean
  onOpenChange: (open: boolean) => void
  source: RssSource
  capturing: boolean
  captureError?: string
  context: SaveCaptureContext | null
  fetchChapterHtml?: (chapter: RssArticleItem) => Promise<{ html: string; baseUrl: string }>
  onSaved: (doc: Doc, updated: boolean) => void
}

const AUTO_FOLDER = '__auto__'

const MODE_TAG: Record<SaveContentMode, string> = {
  article: '文章',
  novel: '小说',
  images: '图集',
  video: '视频',
}

function visibleTextLength(html: string): number {
  if (!html) return 0
  return html
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim().length
}

function looksLikeVisualChapters(ctx: SaveCaptureContext | null): boolean {
  if (!ctx?.chapters?.length) return false
  if (/\/(?:photo|amateur|comic|manga|pic|gallery)\b/i.test(ctx.url)) return true
  const sample = ctx.chapters.slice(0, 5).map((c) => c.title)
  return sample.some((t) => /^第\s*\d+\s*(?:页|话|卷|图)/i.test(t.trim()))
}

function defaultModeFor(ctx: SaveCaptureContext | null): SaveContentMode {
  if (!ctx) return 'article'
  if (ctx.chapters && ctx.chapters.length > 0) return 'novel'
  const textLen = visibleTextLength(ctx.html)
  if (ctx.videos.length > 0 && textLen < 320) return 'video'
  if (ctx.images.length >= 3 && textLen < 240) return 'images'
  if (ctx.html.trim()) return 'article'
  if (ctx.videos.length > 0) return 'video'
  if (ctx.images.length > 0) return 'images'
  return 'article'
}

function parseTags(raw: string): string[] {
  return [...new Set(raw.split(/[,，\s]+/).map((s) => s.trim()).filter(Boolean))]
}

export function SaveToDocsDialog({
  open,
  onOpenChange,
  source,
  capturing,
  captureError,
  context,
  fetchChapterHtml,
  onSaved,
}: Props) {
  const toast = useUi((s) => s.toast)
  const folders = useLiveQuery(() => db.folders.toArray(), [], [] as Folder[])

  const [mode, setMode] = useState<SaveContentMode>('article')
  const [title, setTitle] = useState('')
  const [articleFormat, setArticleFormat] = useState<'md' | 'epub'>('md')
  const [novelFormat, setNovelFormat] = useState<'epub' | 'md'>('epub')
  const [embedImages, setEmbedImages] = useState(true)
  const [novelEmbedImages, setNovelEmbedImages] = useState(false)
  const [chapterStart, setChapterStart] = useState(1)
  const [chapterEnd, setChapterEnd] = useState(1)
  const [selectedImages, setSelectedImages] = useState<Set<string>>(new Set())
  const [selectedVideos, setSelectedVideos] = useState<Set<string>>(new Set())
  const [folderId, setFolderId] = useState<string>(AUTO_FOLDER)
  const [tagsText, setTagsText] = useState('')
  const [existingDoc, setExistingDoc] = useState<Doc | null>(null)
  const [updateExisting, setUpdateExisting] = useState(true)
  const [saving, setSaving] = useState(false)
  const [progress, setProgress] = useState<number | null>(null)
  const [statusText, setStatusText] = useState('')
  const [downloadingVideoUrl, setDownloadingVideoUrl] = useState('')
  const cancelRef = useRef(false)

  const availableModes = useMemo(() => {
    const modes: Array<{ id: SaveContentMode; label: string; icon: typeof FileText }> = []
    if (context?.chapters && context.chapters.length > 0) {
      modes.push({ id: 'novel', label: `小说打包 (${context.chapters.length}章)`, icon: BookOpen })
    }
    if (context?.html.trim() || (!context?.chapters?.length && !context?.images.length && !context?.videos.length)) {
      modes.push({ id: 'article', label: '文章 / 章节', icon: FileText })
    }
    if (context && context.images.length > 0) {
      modes.push({ id: 'images', label: `图片集 (${context.images.length})`, icon: Images })
    }
    if (context && context.videos.length > 0) {
      modes.push({ id: 'video', label: `视频 (${context.videos.length})`, icon: Film })
    }
    return modes
  }, [context])

  useEffect(() => {
    if (!open) {
      cancelRef.current = true
      setSaving(false)
      setProgress(null)
      setStatusText('')
      return
    }
    cancelRef.current = false
    const nextMode = defaultModeFor(context)
    setMode(nextMode)
    setTitle(context?.title || source.name)
    setArticleFormat('md')
    setNovelFormat('epub')
    setEmbedImages(true)
    setNovelEmbedImages(looksLikeVisualChapters(context))
    const totalChapters = context?.chapters?.length ?? 0
    setChapterStart(1)
    setChapterEnd(totalChapters || 1)
    setSelectedImages(new Set((context?.images ?? []).map((i) => i.src)))
    setSelectedVideos(new Set((context?.videos ?? []).map((v) => v.src)))
    setFolderId(AUTO_FOLDER)
    const defaultTags = ['源收藏', source.name, MODE_TAG[nextMode]]
    setTagsText([...new Set(defaultTags.filter(Boolean))].join(', '))
    setExistingDoc(null)
    setUpdateExisting(true)
    if (context?.url) {
      let alive = true
      void findExistingDocBySourceUrl(context.url).then((found) => {
        if (alive) setExistingDoc(found)
      })
      return () => { alive = false }
    }
  }, [open, context, source.name])

  const switchMode = (next: SaveContentMode) => {
    setMode(next)
    const cur = parseTags(tagsText).filter((t) => !Object.values(MODE_TAG).includes(t))
    cur.push(MODE_TAG[next])
    setTagsText([...new Set(cur)].join(', '))
  }

  const toggleImage = (src: string) => {
    setSelectedImages((prev) => {
      const next = new Set(prev)
      if (next.has(src)) next.delete(src)
      else next.add(src)
      return next
    })
  }

  const toggleVideo = (src: string) => {
    setSelectedVideos((prev) => {
      const next = new Set(prev)
      if (next.has(src)) next.delete(src)
      else next.add(src)
      return next
    })
  }

  const downloadDirectVideo = async (video: CapturedContainerVideo) => {
    if (downloadingVideoUrl) return
    setDownloadingVideoUrl(video.src)
    try {
      const resp = await fetch(video.src, { credentials: 'omit' })
      if (!resp.ok) throw new Error(`HTTP ${resp.status}`)
      const blob = await resp.blob()
      const extMatch = /\.(mp4|webm|mov|m4v)(?:[?#]|$)/i.exec(video.src)
      const ext = extMatch?.[1]?.toLowerCase() || 'mp4'
      const where = await saveBlob(blob, `${safeDocFileName(title || source.name, '视频')}.${ext}`)
      toast(`视频已下载 → ${where}`, openSavedAction())
    } catch (e) {
      if (!isSaveCancelled(e)) toast('直链下载受站方限制，建议先存入文档工作站或在原网页下载')
    } finally {
      setDownloadingVideoUrl('')
    }
  }

  const handleSave = async () => {
    if (!context || saving) return
    const finalTitle = title.trim() || context.title || source.name
    const tags = parseTags(tagsText)
    const capturedAt = Date.now()

    cancelRef.current = false
    setSaving(true)
    setProgress(null)
    setStatusText('正在准备保存…')

    try {
      const targetFolderId = folderId === AUTO_FOLDER
        ? await ensureSourceArchiveFolder(source.name)
        : (folderId || undefined)

      if (mode === 'novel') {
        const allChapters = context.chapters ?? []
        if (!allChapters.length || !fetchChapterHtml) throw new Error('没有可抓取的章节')
        const start = Math.max(1, Math.min(allChapters.length, Math.floor(chapterStart)))
        const end = Math.max(start, Math.min(allChapters.length, Math.floor(chapterEnd)))
        const picked = allChapters.slice(start - 1, end)
        const results = new Array<NovelChapterContent>(picked.length)
        let done = 0
        let failedCount = 0

        await mapWithConcurrency(
          picked.map((ch, idx) => ({ ch, idx })),
          3,
          async ({ ch, idx }) => {
            if (cancelRef.current) return
            try {
              const fetched = await fetchChapterHtml(ch)
              let html = fetched.html
              if (novelEmbedImages && html) {
                const localized = await localizeHtmlImagesForSource(html, fetched.baseUrl || context.referer, undefined, context.headers)
                html = localized.html
              }
              results[idx] = { title: ch.title, contentHtml: html }
            } catch {
              failedCount++
              results[idx] = { title: ch.title, contentHtml: '<p>（本章抓取失败，可回订阅源查看）</p>' }
            } finally {
              done++
              if (!cancelRef.current) {
                setStatusText(`正在抓取章节 ${done}/${picked.length}…`)
                setProgress(done / picked.length)
              }
            }
          },
        )
        if (cancelRef.current) return

        setStatusText(novelFormat === 'epub' ? '正在打包 EPUB 电子书…' : '正在生成 Markdown 合集…')
        setProgress(null)
        const saved = novelFormat === 'epub'
          ? await persistSavedDoc({
              title: finalTitle,
              kind: 'epub',
              blob: await buildMultiChapterEpub({
                title: finalTitle,
                sourceUrl: context.url,
                sourceName: source.name,
                capturedAt,
                chapters: results,
              }),
              sourceUrl: context.url,
              sourceName: source.name,
              folderId: targetFolderId,
              tags,
            })
          : await persistSavedDoc({
              title: finalTitle,
              kind: 'md',
              markdown: buildNovelMarkdown({
                title: finalTitle,
                sourceUrl: context.url,
                sourceName: source.name,
                capturedAt,
                chapters: results,
              }),
              sourceUrl: context.url,
              sourceName: source.name,
              folderId: targetFolderId,
              tags,
              updateExisting: updateExisting ? existingDoc : null,
            })
        if (failedCount > 0) toast(`已保存，其中 ${failedCount} 章抓取失败`)
        onSaved(saved.doc, saved.updated)
        onOpenChange(false)
        return
      }

      if (mode === 'images') {
        const picked = context.images.filter((img) => selectedImages.has(img.src))
        if (!picked.length) {
          toast('请至少选择 1 张图片')
          return
        }
        setStatusText(embedImages ? `正在离线拉取图片 0/${picked.length}…` : '正在生成图集文档…')
        const built = await buildImageGalleryMarkdown({
          title: finalTitle,
          sourceUrl: context.url,
          sourceName: source.name,
          referer: context.referer,
          headers: context.headers,
          capturedAt,
          images: picked,
          embedOffline: embedImages,
          onProgress: (done, total) => {
            if (!cancelRef.current) {
              setStatusText(`正在离线拉取图片 ${done}/${total}…`)
              setProgress(total > 0 ? done / total : null)
            }
          },
        })
        if (cancelRef.current) return
        setStatusText('正在写入文档工作站…')
        const saved = await persistSavedDoc({
          title: finalTitle,
          kind: 'md',
          markdown: built.markdown,
          sourceUrl: context.url,
          sourceName: source.name,
          folderId: targetFolderId,
          tags,
          updateExisting: updateExisting ? existingDoc : null,
        })
        if (built.failed > 0) toast(`图集已保存（${built.failed} 张防盗链图片已保留原链）`)
        onSaved(saved.doc, saved.updated)
        onOpenChange(false)
        return
      }

      if (mode === 'video') {
        const picked = context.videos.filter((v) => selectedVideos.has(v.src))
        if (!picked.length) {
          toast('请至少选择 1 个视频')
          return
        }
        setStatusText('正在生成视频收藏文档…')
        const markdown = await buildVideoDocMarkdown({
          title: finalTitle,
          description: context.description,
          sourceUrl: context.url,
          sourceId: source.id,
          sourceName: source.name,
          referer: context.referer,
          headers: context.headers,
          capturedAt,
          videos: picked,
        })
        if (cancelRef.current) return
        const saved = await persistSavedDoc({
          title: finalTitle,
          kind: 'md',
          markdown,
          sourceUrl: context.url,
          sourceName: source.name,
          folderId: targetFolderId,
          tags,
          updateExisting: updateExisting ? existingDoc : null,
        })
        onSaved(saved.doc, saved.updated)
        onOpenChange(false)
        return
      }

      // 默认：文章 / 章节
      if (!context.html.trim()) throw new Error('当前页面未提取到可保存的正文内容')
      const artifact = await buildSingleArticleArtifact({
        title: finalTitle,
        sourceUrl: context.url,
        sourceName: source.name,
        referer: context.referer,
        headers: context.headers,
        capturedAt,
        contentHtml: context.html,
        format: articleFormat,
        embedImages,
        onImageProgress: (done, total) => {
          if (!cancelRef.current) {
            setStatusText(`正在本地化图片 ${done}/${total}…`)
            setProgress(total > 0 ? done / total : null)
          }
        },
      })
      if (cancelRef.current) return
      setStatusText('正在写入文档工作站…')
      const saved = artifact.kind === 'md'
        ? await persistSavedDoc({
            title: finalTitle,
            kind: 'md',
            markdown: artifact.markdown,
            sourceUrl: context.url,
            sourceName: source.name,
            folderId: targetFolderId,
            tags,
            updateExisting: updateExisting ? existingDoc : null,
          })
        : await persistSavedDoc({
            title: finalTitle,
            kind: 'epub',
            blob: artifact.blob,
            sourceUrl: context.url,
            sourceName: source.name,
            folderId: targetFolderId,
            tags,
          })
      if (artifact.failedImages > 0) toast(`已保存（${artifact.failedImages} 张图片未下载，已保留原链）`)
      onSaved(saved.doc, saved.updated)
      onOpenChange(false)
    } catch (e) {
      if (!cancelRef.current) {
        toast(e instanceof Error ? e.message : '保存到文档工作站失败')
      }
    } finally {
      setSaving(false)
      setProgress(null)
      setStatusText('')
    }
  }

  const chapterCount = context?.chapters?.length ?? 0
  const canUpdateExisting = Boolean(
    existingDoc
      && existingDoc.kind === 'md'
      && (mode === 'images' || mode === 'video' || (mode === 'article' && articleFormat === 'md') || (mode === 'novel' && novelFormat === 'md')),
  )

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next && saving) cancelRef.current = true
        onOpenChange(next)
      }}
      title="保存到文档工作站"
      description={`来源：${source.name}`}
      widthClass="w-[min(640px,94vw)]"
      mobileSheet
    >
      <div className="flex flex-col gap-3.5">
        {capturing ? (
          <div className="flex flex-col items-center justify-center gap-2 py-10 text-sm text-on-surface-2">
            <Loader2 size={20} className="animate-spin text-primary" />
            <span>正在提取当前页面的正文、图片与视频…</span>
          </div>
        ) : captureError && !context ? (
          <div className="rounded-lg border border-danger/25 bg-danger/10 p-4 text-sm text-danger">
            {captureError}
          </div>
        ) : context ? (
          <>
            {/* 内容类型切换 */}
            {availableModes.length > 1 && (
              <div className="flex flex-wrap gap-1.5" role="tablist" aria-label="保存内容类型">
                {availableModes.map((item) => {
                  const Icon = item.icon
                  const active = mode === item.id
                  return (
                    <button
                      key={item.id}
                      type="button"
                      role="tab"
                      aria-selected={active}
                      disabled={saving}
                      onClick={() => switchMode(item.id)}
                      className={cn(
                        'inline-flex items-center gap-1.5 h-8 px-3 rounded-full border text-xs font-medium transition-colors cursor-pointer',
                        active
                          ? 'bg-primary-soft border-primary/45 text-primary'
                          : 'bg-surface-2 border-outline text-on-surface-2 hover:text-on-surface',
                      )}
                    >
                      <Icon size={14} />
                      {item.label}
                    </button>
                  )
                })}
              </div>
            )}

            {/* 标题 */}
            <label className="block">
              <span className="block text-xs font-medium text-on-surface-2 mb-1">文档标题</span>
              <input
                type="text"
                value={title}
                disabled={saving}
                onChange={(e) => setTitle(e.target.value)}
                placeholder="输入保存后的标题"
                className="w-full h-10 px-3 rounded-md border border-outline bg-surface-2 text-sm text-on-surface outline-none focus:border-primary/60"
              />
            </label>

            {/* 小说批量打包选项 */}
            {mode === 'novel' && chapterCount > 0 && (
              <div className="rounded-lg border border-outline bg-surface-2/60 p-3 flex flex-col gap-2.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-xs font-medium text-on-surface">
                    选择章节范围（共 {chapterCount} 章）
                  </span>
                  <div className="flex flex-wrap gap-1">
                    <button type="button" disabled={saving} onClick={() => { setChapterStart(1); setChapterEnd(chapterCount) }} className="px-2 py-0.5 rounded-full border border-outline bg-surface text-xs text-on-surface-2 hover:text-primary cursor-pointer">全部</button>
                    {chapterCount > 20 && <button type="button" disabled={saving} onClick={() => { setChapterStart(1); setChapterEnd(20) }} className="px-2 py-0.5 rounded-full border border-outline bg-surface text-xs text-on-surface-2 hover:text-primary cursor-pointer">前 20 章</button>}
                    {chapterCount > 50 && <button type="button" disabled={saving} onClick={() => { setChapterStart(1); setChapterEnd(50) }} className="px-2 py-0.5 rounded-full border border-outline bg-surface text-xs text-on-surface-2 hover:text-primary cursor-pointer">前 50 章</button>}
                    {chapterCount > 20 && <button type="button" disabled={saving} onClick={() => { setChapterStart(Math.max(1, chapterCount - 19)); setChapterEnd(chapterCount) }} className="px-2 py-0.5 rounded-full border border-outline bg-surface text-xs text-on-surface-2 hover:text-primary cursor-pointer">最新 20 章</button>}
                  </div>
                </div>
                <div className="grid grid-cols-2 gap-2">
                  <label className="block">
                    <span className="block text-xs text-on-surface-2 mb-1">起始章</span>
                    <input
                      type="number"
                      min={1}
                      max={chapterCount}
                      disabled={saving}
                      value={chapterStart}
                      onChange={(e) => setChapterStart(Math.max(1, Math.min(chapterCount, Number(e.target.value) || 1)))}
                      className="w-full h-9 px-2.5 rounded-sm border border-outline bg-surface text-xs tabular-nums"
                    />
                  </label>
                  <label className="block">
                    <span className="block text-xs text-on-surface-2 mb-1">结束章</span>
                    <input
                      type="number"
                      min={chapterStart}
                      max={chapterCount}
                      disabled={saving}
                      value={chapterEnd}
                      onChange={(e) => setChapterEnd(Math.max(chapterStart, Math.min(chapterCount, Number(e.target.value) || chapterCount)))}
                      className="w-full h-9 px-2.5 rounded-sm border border-outline bg-surface text-xs tabular-nums"
                    />
                  </label>
                </div>
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <Segmented
                    size="sm"
                    value={novelFormat}
                    onChange={(v) => setNovelFormat(v as 'epub' | 'md')}
                    options={[
                      { value: 'epub', label: 'EPUB 电子书（带目录）' },
                      { value: 'md', label: 'Markdown 合集' },
                    ]}
                  />
                  <label className="inline-flex items-center gap-1.5 text-xs text-on-surface-2 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={novelEmbedImages}
                      disabled={saving}
                      onChange={(e) => setNovelEmbedImages(e.target.checked)}
                      className="app-checkbox"
                    />
                    离线内嵌插图
                  </label>
                </div>
              </div>
            )}

            {/* 单篇文章 / 章节选项 */}
            {mode === 'article' && (
              <div className="rounded-lg border border-outline bg-surface-2/60 p-3 flex flex-col gap-2.5">
                <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-on-surface-2">
                  <span>已识别正文约 {visibleTextLength(context.html)} 字{context.images.length > 0 ? ` · ${context.images.length} 张图片` : ''}</span>
                </div>
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <Segmented
                    size="sm"
                    value={articleFormat}
                    onChange={(v) => setArticleFormat(v as 'md' | 'epub')}
                    options={[
                      { value: 'md', label: 'Markdown（可编辑批注）' },
                      { value: 'epub', label: 'EPUB 电子书' },
                    ]}
                  />
                  {context.images.length > 0 && (
                    <label className="inline-flex items-center gap-1.5 text-xs text-on-surface-2 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={embedImages}
                        disabled={saving}
                        onChange={(e) => setEmbedImages(e.target.checked)}
                        className="app-checkbox"
                      />
                      图片离线内嵌
                    </label>
                  )}
                </div>
              </div>
            )}

            {/* 图片集勾选网格 */}
            {mode === 'images' && (
              <div className="rounded-lg border border-outline bg-surface-2/60 p-3 flex flex-col gap-2">
                <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                  <span className="text-on-surface-2">已选 <b className="text-on-surface">{selectedImages.size}</b> / {context.images.length} 张</span>
                  <div className="flex items-center gap-2">
                    <button type="button" disabled={saving} onClick={() => setSelectedImages(new Set(context.images.map((i) => i.src)))} className="text-primary hover:underline cursor-pointer">全选</button>
                    <button type="button" disabled={saving} onClick={() => setSelectedImages(new Set())} className="text-on-surface-2 hover:text-on-surface cursor-pointer">全不选</button>
                    <label className="inline-flex items-center gap-1 text-on-surface-2 cursor-pointer ml-1">
                      <input
                        type="checkbox"
                        checked={embedImages}
                        disabled={saving}
                        onChange={(e) => setEmbedImages(e.target.checked)}
                        className="app-checkbox"
                      />
                      离线内嵌
                    </label>
                  </div>
                </div>
                <div className="grid grid-cols-3 sm:grid-cols-4 gap-2 max-h-56 overflow-y-auto pr-1">
                  {context.images.map((img, idx) => {
                    const checked = selectedImages.has(img.src)
                    return (
                      <button
                        key={img.src}
                        type="button"
                        disabled={saving}
                        onClick={() => toggleImage(img.src)}
                        className={cn(
                          'relative aspect-square rounded-md overflow-hidden border bg-surface transition-all cursor-pointer',
                          checked ? 'border-primary ring-2 ring-primary/40' : 'border-outline opacity-60 hover:opacity-100',
                        )}
                      >
                        <SmartSubscriptionImage
                          src={img.src}
                          referer={context.referer}
                          headers={context.headers}
                          alt={img.alt || `图片 ${idx + 1}`}
                          className="w-full h-full object-cover"
                        />
                        <span className={cn(
                          'absolute right-1.5 top-1.5 grid size-5 place-items-center rounded-full text-white',
                          checked ? 'bg-primary' : 'bg-black/45',
                        )}>
                          {checked && <Check size={12} />}
                        </span>
                      </button>
                    )
                  })}
                </div>
              </div>
            )}

            {/* 视频列表 */}
            {mode === 'video' && (
              <div className="rounded-lg border border-outline bg-surface-2/60 p-3 flex flex-col gap-2">
                <p className="text-xs text-on-surface-2">
                  保存后可在文档工作站内直接播放（支持 MP4 / WebM / HLS `.m3u8`），并支持随时回原订阅源或记录观后笔记。
                </p>
                <div className="flex flex-col gap-1.5 max-h-52 overflow-y-auto">
                  {context.videos.map((v, idx) => {
                    const checked = selectedVideos.has(v.src)
                    const kindLabel = v.kind === 'hls' ? 'HLS 流' : v.kind === 'direct' ? '直链视频' : '网页视频'
                    return (
                      <div
                        key={v.src}
                        className={cn(
                          'flex items-center gap-2 rounded-md border px-2.5 py-2 bg-surface',
                          checked ? 'border-primary/50' : 'border-outline opacity-70',
                        )}
                      >
                        <input
                          type="checkbox"
                          checked={checked}
                          disabled={saving}
                          onChange={() => toggleVideo(v.src)}
                          className="app-checkbox shrink-0"
                        />
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center gap-1.5 text-xs font-medium text-on-surface">
                            <span className="rounded bg-primary-soft px-1.5 py-0.5 text-xs text-primary">{kindLabel}</span>
                            <span className="truncate">视频 {idx + 1}</span>
                          </div>
                          <div className="truncate text-xs text-on-surface-2 mt-0.5" title={v.src}>{v.src}</div>
                        </div>
                        {v.kind === 'direct' && (
                          <Button
                            size="sm"
                            variant="outline"
                            disabled={saving || Boolean(downloadingVideoUrl)}
                            onClick={() => void downloadDirectVideo(v)}
                          >
                            <Download size={14} />
                            {downloadingVideoUrl === v.src ? '下载中…' : '下载本地'}
                          </Button>
                        )}
                      </div>
                    )
                  })}
                </div>
              </div>
            )}

            {/* 归档文件夹 & 标签 */}
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
              <label className="block">
                <span className="flex items-center gap-1 text-xs font-medium text-on-surface-2 mb-1">
                  <FolderOpen size={13} /> 目标文件夹
                </span>
                <select
                  value={folderId}
                  disabled={saving}
                  onChange={(e) => setFolderId(e.target.value)}
                  className="w-full h-9 px-2.5 rounded-md border border-outline bg-surface-2 text-xs text-on-surface outline-none focus:border-primary/60"
                >
                  <option value={AUTO_FOLDER}>自动归档：源收藏 / {source.name}</option>
                  <option value="">文档工作站根目录</option>
                  {folders.map((f) => (
                    <option key={f.id} value={f.id}>{f.name}</option>
                  ))}
                </select>
              </label>
              <label className="block">
                <span className="flex items-center gap-1 text-xs font-medium text-on-surface-2 mb-1">
                  <Sparkles size={13} /> 标签（逗号分隔）
                </span>
                <input
                  type="text"
                  value={tagsText}
                  disabled={saving}
                  onChange={(e) => setTagsText(e.target.value)}
                  placeholder="如：源收藏, 小说"
                  className="w-full h-9 px-2.5 rounded-md border border-outline bg-surface-2 text-xs text-on-surface outline-none focus:border-primary/60"
                />
              </label>
            </div>

            {existingDoc && (
              <div className="rounded-md border border-primary/30 bg-primary-soft/40 px-3 py-2 text-xs flex flex-wrap items-center justify-between gap-2">
                <span className="text-on-surface">
                  文档工作站已有同来源文档「<b>{existingDoc.title}</b>」
                </span>
                {canUpdateExisting && (
                  <label className="inline-flex items-center gap-1.5 text-on-surface-2 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={updateExisting}
                      disabled={saving}
                      onChange={(e) => setUpdateExisting(e.target.checked)}
                      className="app-checkbox"
                    />
                    覆盖更新（保留批注与阅读进度）
                  </label>
                )}
              </div>
            )}

            {saving && (
              <div role="status" className="rounded-lg border border-primary/25 bg-primary-soft/35 px-3 py-2.5 flex flex-col gap-1.5">
                <div className="flex items-center justify-between gap-2 text-xs text-primary">
                  <span className="flex items-center gap-1.5 min-w-0 truncate">
                    <Loader2 size={14} className="animate-spin shrink-0" />
                    <span className="truncate">{statusText || '正在保存…'}</span>
                  </span>
                  {typeof progress === 'number' && Number.isFinite(progress) && (
                    <span className="shrink-0 tabular-nums font-medium">{Math.round(Math.max(0, Math.min(1, progress)) * 100)}%</span>
                  )}
                </div>
                <div className="h-1.5 w-full overflow-hidden rounded-full bg-surface-2">
                  {typeof progress === 'number' && Number.isFinite(progress) ? (
                    <div
                      className="h-full rounded-full bg-primary transition-[width] duration-200 ease-out"
                      style={{ width: `${Math.max(4, Math.min(100, progress * 100))}%` }}
                    />
                  ) : (
                    <div className="h-full w-1/3 rounded-full bg-primary animate-pulse" />
                  )}
                </div>
              </div>
            )}

            <div className="flex justify-end gap-2 pt-1">
              <Button
                variant="outline"
                onClick={() => {
                  if (saving) cancelRef.current = true
                  onOpenChange(false)
                }}
              >
                {saving ? '取消抓取' : '取消'}
              </Button>
              <Button
                variant="primary"
                disabled={saving || capturing || !title.trim()}
                onClick={() => void handleSave()}
              >
                {saving ? '保存中…' : '保存到文档工作站'}
              </Button>
            </div>
          </>
        ) : null}
      </div>
    </Dialog>
  )
}
