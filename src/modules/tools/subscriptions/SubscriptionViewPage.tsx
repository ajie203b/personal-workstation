import { useCallback, useEffect, useRef, useState } from 'react'
import { useLocation, useNavigate, useParams } from 'react-router'
import { useLiveQuery } from 'dexie-react-hooks'
import {
  ExternalLink,
  Globe,
  PictureInPicture2,
  List,
  ShieldCheck,
  Monitor,
  Trash2,
} from 'lucide-react'
import { db } from '@/db/db'
import { Button } from '@/shared/ui/Button'
import { InfoTip } from '@/shared/ui/InfoTip'
import { MenuItem } from '@/shared/ui/Menu'
import { SubscriptionBrowserBar } from './SubscriptionBrowserBar'
import { TopProgressLine } from '@/shared/ui/TopProgressLine'
import { cn } from '@/lib/cn'
import { isNative, isTauri } from '@/lib/native'
import { isSaveCancelled, saveBlob } from '@/lib/saveFile'
import { useUi } from '@/stores/ui'
import {
  clearContainerBrowsingData,
  closeEmbeddedContainer,
  detachEmbeddedContainer,
  fetchSubscriptionImage,
  fetchSubscriptionUrl,
  navigateEmbeddedContainer,
  hideEmbeddedContainer,
  openEmbeddedContainer,
  openNativeContainer,
  resizeEmbeddedContainer,
  showEmbeddedContainer,
  subscribeContainerEvents,
} from './containerBridge'
import { SmartSubscriptionImage } from './SmartSubscriptionImage'
import { RichHtmlSandboxFrame } from './RichHtmlSandboxFrame'
import { parseLegadoRequestSpec } from './legadoParser'
import {
  createRuleRuntimeContext,
  parseFeedText,
  parseRuleArticlesAsync,
  parseRuleContentAsync,
  sanitizeArticleHtml,
  resolveSortCategoriesAsync,
  resolveBookTocUrl,
  type RuleRuntimeContext,
} from './ruleEngine'
import { markArticleRead, saveArticlesCache, setRssSourceAllowScript } from './store'
import { SubscriptionIcon } from './SubscriptionIcon'
import { useSmoothProgress } from './useSmoothProgress'
import type { RssArticleItem, RssSource, SortCategory } from './types'

function hostOf(rawUrl: string): string {
  try {
    return new URL(rawUrl).hostname
  } catch {
    return rawUrl
  }
}

export function SubscriptionViewPage() {
  const { id } = useParams<{ id: string }>()
  const navigate = useNavigate()
  const source = useLiveQuery(async () => {
    const stored = id ? await db.rssSources.get(id) : undefined
    return stored ?? null
  }, [id])
  const cached = useLiveQuery(() => (id ? db.rssArticlesCache.get(id) : undefined), [id])

  // 规则源与 RSS 默认优先走无广告的规则阅读视图；单页轻应用默认走隔离 WebView 容器
  const [viewModeOverride, setViewModeOverride] = useState<'webview' | 'reader' | 'auto' | null>(null)
  const [webviewTargetUrl, setWebviewTargetUrl] = useState<string | null>(null)
  const [currentUrl, setCurrentUrl] = useState('')
  const [containerLoading, setContainerLoading] = useState(false)
  const [detaching, setDetaching] = useState(false)
  const [containerError, setContainerError] = useState('')
  const [detachedNotice, setDetachedNotice] = useState(false)
  const [compactOverride, setCompactOverride] = useState<boolean | null>(null)
  const [browserNotice, setBrowserNotice] = useState('')

  // RSS / 规则源状态
  const [categories, setCategories] = useState<SortCategory[]>([])
  const [categoriesReady, setCategoriesReady] = useState(false)
  const [activeCategoryIdx, setActiveCategoryIdx] = useState(0)
  const [pageNum, setPageNum] = useState(1)
  const [loadingFeed, setLoadingFeed] = useState(false)
  const [feedStage, setFeedStage] = useState<number | undefined>(undefined)
  const [feedError, setFeedError] = useState('')
  const [feedDebug, setFeedDebug] = useState('')
  const [articles, setArticles] = useState<RssArticleItem[]>([])
  const location = useLocation()
  const entry = location.state?.subscription as { sourceId: string; item: RssArticleItem; index: number } | undefined
  const activeArticle = entry?.sourceId === id ? entry?.item : undefined
  const readerIndex = activeArticle && entry ? entry.index : 0
  const forwardLimit = useRef(0)
  const [articleRevision, setArticleRevision] = useState(0)
  const [articleBase, setArticleBase] = useState('')
  const [articleError, setArticleError] = useState('')
  const [mediaError, setMediaError] = useState(false)
  const [chapters, setChapters] = useState<RssArticleItem[]>([])
  const [menuOpen, setMenuOpen] = useState(false)
  const [containerRevision, setContainerRevision] = useState(0)
  const [articleHtml, setArticleHtml] = useState('')
  const [articleRenderMode, setArticleRenderMode] = useState<'clean' | 'rich'>('clean')
  const [loadingArticle, setLoadingArticle] = useState(false)

  const stageRef = useRef<HTMLDivElement>(null)
  const articleRef = useRef<HTMLElement>(null)
  const openedKeyRef = useRef('')
  const runtimeRef = useRef<RuleRuntimeContext | null>(null)

  const hasRuleView = source?.kind !== 'webview' || Boolean(source?.rules?.articles || source?.rules?.content)
  const defaultWebview = !hasRuleView
  const compactView = compactOverride ?? (hostOf(currentUrl || source?.url || '') === 'cos.cosplayla.com' || /Android|iPhone|Mobile/i.test(source?.customUa ?? ''))
  const isWebviewMode = viewModeOverride ? viewModeOverride === 'webview' : defaultWebview
  const autoReader = viewModeOverride === 'auto'

  const activeCategory = categories[activeCategoryIdx]
  const rawCategorySpec = activeCategory?.rawUrl ?? source?.url ?? ''

  const topBusy = containerLoading || detaching || loadingFeed
  const topProg = useSmoothProgress(topBusy, loadingFeed ? feedStage : undefined)
  const articleProg = useSmoothProgress(Boolean(activeArticle && loadingArticle))

  useEffect(() => {
    if (!source) return
    forwardLimit.current = 0
    setCurrentUrl(source.url)
    setWebviewTargetUrl(null)
    setCompactOverride(null)
    setBrowserNotice('')
    setDetachedNotice(false)
    setViewModeOverride(null)
    setActiveCategoryIdx(0)
    setPageNum(1)
    setCategories([])
    setCategoriesReady(false)
    setArticles([])
    setFeedError('')
    setFeedDebug('')
    runtimeRef.current = createRuleRuntimeContext(source, source.url, 1)

    let active = true
    void resolveSortCategoriesAsync(source, runtimeRef.current).then((cats) => {
      if (active) {
        setCategories(cats)
        setCategoriesReady(true)
      }
    }).catch(() => {
      if (active) setCategoriesReady(true)
    })
    return () => { active = false }
  }, [source?.id, source?.url, source?.sortUrl])

  useEffect(() => {
    let dispose: (() => void) | undefined
    let active = true
    void subscribeContainerEvents({
      onNav: (url) => { if (active) setCurrentUrl(url) },
      onLoading: (ev) => { if (active) setContainerLoading(ev.loading) },
      onDownload: (message) => { if (active) setBrowserNotice(message) },
      onBlocked: (ev) => { if (active) setBrowserNotice(ev.reason) },
    }).then((stop) => {
      if (active) dispose = stop
      else stop()
    })
    const onImportClosed = () => {
      if (!active || !isTauri() || !stageRef.current || !openedKeyRef.current) return
      const r = stageRef.current.getBoundingClientRect()
      if (r.width > 10 && r.height > 10) {
        void showEmbeddedContainer({ x: r.left, y: r.top, width: r.width, height: r.height })
      }
    }
    window.addEventListener('kairos-subscription-import-closed', onImportClosed)
    return () => {
      active = false
      dispose?.()
      window.removeEventListener('kairos-subscription-import-closed', onImportClosed)
    }
  }, [])

  // Windows Tauri：挂载与同步内嵌子 WebView 区域尺寸
  useEffect(() => {
    if (!isTauri() || !source || !isWebviewMode || detachedNotice) {
      openedKeyRef.current = ''
      setContainerLoading(false)
      void closeEmbeddedContainer()
      return
    }
    const el = stageRef.current
    if (!el) return

    const activeUrl = webviewTargetUrl || source.url
    const activeInject = source.allowInjectJs ? source.injectJs : undefined
    const openKey = `${source.id}|${activeUrl}|${source.customUa ?? ''}|${activeInject ?? ''}`
    let cancelled = false

    const syncBounds = () => {
      if (cancelled) return
      const r = el.getBoundingClientRect()
      if (r.width < 10 || r.height < 10) return
      const bounds = { x: r.left, y: r.top, width: r.width, height: r.height }
      if (openedKeyRef.current !== openKey) {
        openedKeyRef.current = openKey
        setContainerError('')
        setContainerLoading(true)
        void openEmbeddedContainer({
          url: activeUrl,
          title: source.name,
          bounds,
          userAgent: source.customUa,
          injectJs: activeInject,
        }).catch((err) => {
          if (!cancelled) {
            setContainerLoading(false)
            setContainerError(typeof err === 'string' ? err : err instanceof Error ? err.message : String(err))
          }
        })
      } else {
        void resizeEmbeddedContainer(bounds).catch(() => undefined)
      }
    }

    syncBounds()
    const observer = new ResizeObserver(syncBounds)
    observer.observe(el)
    if (el.parentElement) observer.observe(el.parentElement)
    window.addEventListener('resize', syncBounds)

    return () => {
      cancelled = true
      observer.disconnect()
      window.removeEventListener('resize', syncBounds)
      openedKeyRef.current = ''
      setContainerLoading(false)
      void closeEmbeddedContainer()
    }
  }, [source?.id, source?.url, webviewTargetUrl, source?.customUa, source?.allowInjectJs, source?.injectJs, isWebviewMode, detachedNotice, containerRevision])

  // Android Capacitor：进入 WebView 轻应用页时自动打开原生全屏隔离容器
  const androidLaunchedRef = useRef('')
  useEffect(() => {
    if (!isNative() || !source || !isWebviewMode) {
      androidLaunchedRef.current = ''
      return
    }
    const key = source.id + (webviewTargetUrl || source.url)
    if (androidLaunchedRef.current === key) return
    androidLaunchedRef.current = key
    void openNativeContainer({
      url: webviewTargetUrl || source.url,
      title: source.name,
      userAgent: source.customUa,
      enableJs: source.enableJs,
      injectJs: source.allowInjectJs ? source.injectJs : undefined,
    }).catch((err) => {
      useUi.getState().toast(typeof err === 'string' ? err : err instanceof Error ? err.message : '无法打开原生容器')
    })
  }, [source, isWebviewMode, webviewTargetUrl])

  // RSS / 规则源抓取（完整支持 POST、请求体、分页与受控 Legado JS 规则沙箱）
  const feedRequest = useRef(0)
  const loadFeed = useCallback(async (
    src: RssSource,
    rawSpec: string,
    page: number,
    append: boolean,
    catName?: string,
  ) => {
    const request = ++feedRequest.current
    setLoadingFeed(true)
    setFeedStage(0.22)
    setFeedError('')
    setFeedDebug('')
    try {
      const spec = parseLegadoRequestSpec(rawSpec, src.url, page) ?? {
        url: src.url,
        method: 'GET' as const,
      }

      let bodyText: string
      let finalUrl = spec.url
      let status = 200
      if (spec.dataPayload !== undefined) {
        // data:;base64,... 本地数据分类源（如 AI风月 / AI女友 线路表）直接本地解码不发网络请求
        bodyText = spec.dataPayload
        finalUrl = src.url
      } else {
        const resp = await fetchSubscriptionUrl(spec.url, {
          headerJson: src.headerJson,
          headers: spec.headers,
          method: spec.method,
          body: spec.body,
        })
        status = resp.status
        bodyText = resp.body
        finalUrl = resp.finalUrl || spec.url
      }
      if (request !== feedRequest.current) return
      setFeedStage(0.68)
      const preview = bodyText.replace(/\s+/g, ' ').slice(0, 260)
      const debugLine = `${spec.method} ${spec.url} → HTTP ${status}\nruleArticles: ${src.rules?.articles ?? '(未设置)'}\n响应片段: ${preview || '(空)'}`
      if (status >= 400) {
        setFeedDebug(debugLine)
        setFeedError(`目标站点返回 HTTP ${status}（可能是分类规则已失效或需要站点登录）`)
        return
      }
      const base = finalUrl
      const runtime = runtimeRef.current ?? createRuleRuntimeContext(src, base, page)
      runtime.baseUrl = base
      runtime.page = page
      runtimeRef.current = runtime

      let parsed = src.kind === 'rss' ? parseFeedText(bodyText, base) : []
      if (!parsed.length) parsed = await parseRuleArticlesAsync(bodyText, base, autoReader ? undefined : src.rules, runtime)
      if (!parsed.length && (autoReader || !src.rules?.articles) && /<(?:article|main|video|p)\b/i.test(bodyText)) {
        parsed = [{ id: src.id, title: catName || src.name, link: base }]
      }

      if (request !== feedRequest.current) return
      setFeedStage(0.92)
      if (append) {
        setArticles((prev) => {
          const seen = new Set(prev.map((a) => `${a.link}|${a.title}`))
          const merged = [...prev]
          for (const item of parsed) {
            const key = `${item.link}|${item.title}`
            if (!seen.has(key)) {
              seen.add(key)
              merged.push(item)
            }
          }
          return merged
        })
      } else {
        setArticles(parsed)
        if (parsed.length > 0) {
          if (!autoReader) await saveArticlesCache(src.id, parsed, catName)
        } else {
          setFeedDebug(debugLine)
          setFeedError('规则未解析到条目，可展开下方详情或切换分类查看')
        }
      }
    } catch (e) {
      const msg = typeof e === 'string' ? e : e instanceof Error ? e.message : ''
      if (request === feedRequest.current) setFeedError(msg || '拉取失败（网页端可能受目标站跨域限制）')
    } finally {
      if (request === feedRequest.current) {
        setLoadingFeed(false)
        setFeedStage(undefined)
      }
    }
  }, [autoReader])

  useEffect(() => {
    setLoadingFeed(false)
    if (!source || isWebviewMode || !categoriesReady || !rawCategorySpec) return
    if (!autoReader && source.rules?.content && !source.rules.articles && source.kind !== 'rss') {
      setArticles([{ id: source.id, link: rawCategorySpec, title: activeCategory?.name || source.name }])
      return
    }
    if (!autoReader && pageNum === 1 && cached?.category === activeCategory?.name && cached?.items?.length && articles.length === 0) {
      setArticles(cached.items)
    }
    void loadFeed(source, rawCategorySpec, pageNum, pageNum > 1, activeCategory?.name)
    return () => { feedRequest.current++ }
  }, [source?.id, categoriesReady, rawCategorySpec, pageNum, isWebviewMode, autoReader])

  const showOriginal = (url: string) => {
    if (isWebviewMode && url === (webviewTargetUrl || source?.url)) setContainerRevision(n => n + 1)
    setWebviewTargetUrl(url)
    setCurrentUrl(url)
    setDetachedNotice(false)
    setViewModeOverride('webview')
  }

  const openArticleDetail = (item: RssArticleItem) => {
    if (!source) return
    void markArticleRead(source.id, item.link)
    forwardLimit.current = readerIndex + 1
    navigate(location.pathname, { state: { subscription: { sourceId: id, item, index: readerIndex + 1 } } })
  }

  useEffect(() => {
    if (!source || !activeArticle || isWebviewMode) return
    let active = true
    setLoadingArticle(true)
    setArticleError('')
    setMediaError(false)
    setChapters([])
    setArticleHtml('')
    setArticleBase('')
    const load = async () => {
      const spec = parseLegadoRequestSpec(activeArticle.link, source.url)
      if (!spec) throw new Error('文章地址无效')
      let base = spec.url
      let result
      if (activeArticle.content) {
        result = { mode: 'clean' as const, html: sanitizeArticleHtml(activeArticle.content, base) }
      } else if (/\.(mp4|m3u8|webm)$/i.test(new URL(base).pathname)) {
        const video = document.createElement('video')
        video.setAttribute('src', base)
        result = { mode: 'clean' as const, html: sanitizeArticleHtml(video.outerHTML, base) }
      } else {
        const resp = spec.dataPayload === undefined
          ? await fetchSubscriptionUrl(base, { headerJson: source.headerJson, headers: spec.headers, method: spec.method, body: spec.body })
          : { body: spec.dataPayload, status: 200, finalUrl: source.url }
        if (!active) return
        if (resp.status >= 400) throw new Error(`原网页返回 HTTP ${resp.status}`)
        base = resp.finalUrl || base
        const runtime = runtimeRef.current ?? createRuleRuntimeContext(source, base)
        if (activeArticle.bookStage === 'book' && source.rules?.toc) {
          let tocBody = resp.body
          if (source.rules.tocUrl) {
            const target = await resolveBookTocUrl(resp.body, source.rules.tocUrl, { ...runtime, baseUrl: base, bookUrl: spec.url })
            const toc = target && parseLegadoRequestSpec(target, base)
            if (toc && (toc.url !== base || toc.method === 'POST')) {
              const reply = await fetchSubscriptionUrl(toc.url, { headerJson: source.headerJson, headers: toc.headers, method: toc.method, body: toc.body })
              if (reply.status >= 400) throw new Error(`目录返回 HTTP ${reply.status}`)
              tocBody = reply.body
              base = reply.finalUrl || toc.url
            }
          }
          const entries = await parseRuleArticlesAsync(tocBody, base, source.rules.toc, { ...runtime, baseUrl: base })
          if (!active) return
          if (!entries.length) throw new Error('目录规则未找到章节')
          setArticleBase(base)
          setChapters(entries)
          return
        }
        result = await parseRuleContentAsync(resp.body, base, autoReader ? undefined : source.rules?.content, { ...runtime, baseUrl: base })
      }
      if (!active) return
      setArticleBase(base)
      setArticleRenderMode(result.mode)
      setArticleHtml(result.html)
      setMediaError('needsOriginalPlayer' in result && Boolean(result.needsOriginalPlayer))
      if (!result.html) setArticleError('未能提取正文，可在更多菜单中打开原网页。')
    }
    void load().catch(err => {
      if (active) setArticleError(typeof err === 'string' ? err : err instanceof Error ? err.message : '正文加载失败')
    }).finally(() => { if (active) setLoadingArticle(false) })
    return () => { active = false }
  }, [activeArticle, source, isWebviewMode, autoReader, articleRevision])

  useEffect(() => {
    if (!isTauri() || !isWebviewMode || !stageRef.current || detachedNotice || !menuOpen) return
    void hideEmbeddedContainer()
    return () => {
      const el = stageRef.current
      if (!el) return
      const r = el.getBoundingClientRect()
      void showEmbeddedContainer(r.width > 10 && r.height > 10 ? { x: r.left, y: r.top, width: r.width, height: r.height } : undefined)
    }
  }, [menuOpen, isWebviewMode, detachedNotice])

  const downloadAttachment = async (link: HTMLAnchorElement) => {
    const url = new URL(link.href)
    const name = (link.download || url.pathname.split('/').pop() || '附件').replace(/[\\\\/:*?"<>|]/g, '_')
    const blocked = /\.(?:apk|exe|msi|bat|cmd|com|scr|dll|sh|vbs|js|jar|ps1|pif|reg|lnk|hta)$/i
    if (blocked.test(name) || blocked.test(url.pathname)) {
      useUi.getState().toast('已拦截高风险文件下载')
      return
    }
    try {
      const response = await fetch(url, { credentials: 'omit' })
      if (!response.ok) throw new Error('下载失败')
      const path = await saveBlob(await response.blob(), name)
      useUi.getState().toast(`已保存至 ${path}`)
    } catch (error) {
      if (isSaveCancelled(error)) return
      useUi.getState().toast('此附件需从原网页下载')
      showOriginal(articleBase || url.href)
    }
  }

  const handleDetach = async () => {
    if (!source || detaching) return
    setDetaching(true)
    try {
      await detachEmbeddedContainer({
        url: currentUrl || source.url,
        title: source.name,
        userAgent: source.customUa,
        injectJs: source.allowInjectJs ? source.injectJs : undefined,
      })
      setDetachedNotice(true)
      useUi.getState().toast('已拆出为独立轻应用窗口')
    } catch (e) {
      useUi.getState().toast(typeof e === 'string' ? e : e instanceof Error ? e.message : '无法拆出独立窗口')
    } finally {
      setDetaching(false)
    }
  }

  const handleToggleScript = async () => {
    if (!source?.injectJs) return
    const next = !source.allowInjectJs
    await setRssSourceAllowScript(source.id, next)
    useUi.getState().toast(next ? '已为该源启用自定义脚本（重新加载生效）' : '已关闭该源自定义脚本')
  }

  const handleClearCookies = async () => {
    try {
      await clearContainerBrowsingData()
      useUi.getState().toast('已清理订阅源隔离容器 Cookie 与缓存')
      if (isTauri() && isWebviewMode && !detachedNotice) {
        setContainerRevision(n => n + 1)
      }
    } catch {
      useUi.getState().toast('清理缓存失败')
    }
  }

  // 正文区媒体增强：1) 防盗链图片失败自动走原生代理回退；2) .m3u8 视频按需加载 hls.js 播放
  useEffect(() => {
    const container = articleRef.current
    if (!container || articleRenderMode !== 'clean' || !articleHtml || !source) return

    let disposed = false
    const cleanups: Array<() => void> = []
    const referer = articleBase || source.url

    if (isTauri() || isNative()) {
      for (const img of Array.from(container.querySelectorAll('img'))) {
        const rawSrc = img.getAttribute('src') ?? ''
        if (!/^https?:\/\//i.test(rawSrc)) continue
        const onErr = () => {
          if (img.dataset.proxyTried === '1') return
          img.dataset.proxyTried = '1'
          void fetchSubscriptionImage(rawSrc, referer).then((dataUrl) => {
            if (!disposed && dataUrl) img.src = dataUrl
          })
        }
        img.addEventListener('error', onErr)
        cleanups.push(() => img.removeEventListener('error', onErr))
        if (img.complete && img.naturalWidth === 0) onErr()
      }
    }

    const videos = Array.from(container.querySelectorAll('video'))
    const reportMediaError = () => { if (!disposed) setMediaError(true) }
    const clearMediaError = () => { if (!disposed) setMediaError(false) }
    const hlsTargets = videos
      .map((v) => ({
        video: v,
        src: v.getAttribute('src') || v.querySelector('source')?.getAttribute('src') || '',
      }))
      .filter(({ video, src }) => /\.m3u8(?:[?#]|$)/i.test(src) || /mpegurl/i.test(video.querySelector('source')?.type || ''))

    for (const video of videos) {
      video.addEventListener('playing', clearMediaError)
      cleanups.push(() => video.removeEventListener('playing', clearMediaError))
      if (!hlsTargets.some(target => target.video === video) || video.canPlayType('application/vnd.apple.mpegurl')) {
        video.addEventListener('error', reportMediaError)
        cleanups.push(() => video.removeEventListener('error', reportMediaError))
        const sources = Array.from(video.querySelectorAll('source'))
        const lastSource = sources[sources.length - 1]
        if (lastSource) {
          lastSource.addEventListener('error', reportMediaError)
          cleanups.push(() => lastSource.removeEventListener('error', reportMediaError))
        }
        if (video.error || video.networkState === HTMLMediaElement.NETWORK_NO_SOURCE) reportMediaError()
      }
    }

    if (hlsTargets.length > 0) {
      void import('hls.js').then(({ default: Hls }) => {
        if (disposed) return
        for (const { video, src } of hlsTargets) {
          if (video.canPlayType('application/vnd.apple.mpegurl')) continue
          if (!Hls.isSupported()) { reportMediaError(); continue }
          const hls = new Hls({ enableWorker: true })
          hls.on(Hls.Events.ERROR, (_, data) => { if (data.fatal) reportMediaError() })
          hls.loadSource(src)
          hls.attachMedia(video)
          cleanups.push(() => hls.destroy())
        }
      }).catch(reportMediaError)
    }

    return () => {
      disposed = true
      for (const fn of cleanups) fn()
    }
  }, [articleHtml, articleRenderMode, articleBase, loadingArticle, isWebviewMode, source?.url])

  if (source === undefined) {
    return <div className="p-6 text-sm text-on-surface-2">加载订阅源…</div>
  }

  if (!source) {
    return (
      <div className="mx-auto max-w-xl p-6 flex flex-col items-start gap-3">
        <p className="text-sm text-on-surface-2">未找到该订阅源，可能已被删除。</p>
        <Button variant="outline" onClick={() => navigate('/tools')}>返回工具页</Button>
      </div>
    )
  }

  const readSet = new Set(cached?.readLinks ?? [])

  const embedded = isWebviewMode && isTauri() && !detachedNotice
  const detail = !isWebviewMode && activeArticle
  const originalUrl = activeArticle ? parseLegadoRequestSpec(activeArticle.link, source.url)?.url : activeCategory?.url
  const displayedUrl = isWebviewMode ? currentUrl : detail ? articleBase || originalUrl : activeCategory?.url
  const reload = () => {
    if (embedded) void navigateEmbeddedContainer('reload')
    else if (detail) setArticleRevision(n => n + 1)
    else if (pageNum !== 1) setPageNum(1)
    else if (autoReader || !source.rules?.content || source.rules.articles || source.kind === 'rss') void loadFeed(source, rawCategorySpec, 1, false, activeCategory?.name)
  }

  return (
    <div className="relative flex h-full min-h-0 flex-col bg-canvas">
      <TopProgressLine active={topProg.visible} progress={topProg.progress} label="页面加载进度" />
      <SubscriptionBrowserBar
        title={detail ? activeArticle.title : source.name}
        address={displayedUrl || source.url}
        icon={<SubscriptionIcon name={source.name} icon={source.icon} kind={source.kind} size="sm" className="size-7 rounded-lg" />}
        exitLabel="退出小工具"
        onExit={() => navigate('/tools')}
        onBack={embedded ? () => void navigateEmbeddedContainer('back') : !isWebviewMode && readerIndex ? () => navigate(-1) : undefined}
        onForward={embedded ? () => void navigateEmbeddedContainer('forward') : !isWebviewMode && readerIndex < forwardLimit.current ? () => navigate(1) : undefined}
        onReload={(isWebviewMode ? embedded : !loadingFeed && !(detail && loadingArticle)) ? reload : undefined}
        menuOpen={menuOpen}
        onMenuOpenChange={setMenuOpen}
      >
        <MenuItem onSelect={() => {
          if (!isWebviewMode) {
            showOriginal(originalUrl && /^https?:/i.test(originalUrl) ? originalUrl : source.url)
            return
          }
          setViewModeOverride('reader')
          if (!hasRuleView && currentUrl && currentUrl !== source.url && currentUrl !== activeArticle?.link) {
            openArticleDetail({ id: currentUrl, link: currentUrl, title: source.name })
          }
        }}>
          {isWebviewMode ? <List size={15} /> : <Globe size={15} />}
          {isWebviewMode ? hasRuleView ? '规则视图' : '自动阅读视图' : '打开原网页'}
        </MenuItem>
        {embedded && <MenuItem onSelect={() => setCompactOverride(!compactView)}>
          <Monitor size={15} />{compactView ? '使用全宽网页' : '使用窄版网页'}
        </MenuItem>}
        <MenuItem onSelect={() => showOriginal(source.url)}><Globe size={15} />打开源首页</MenuItem>
        {embedded && <MenuItem onSelect={() => void handleDetach()}><PictureInPicture2 size={15} />拆出独立窗口</MenuItem>}
        {source.injectJs && <MenuItem onSelect={() => void handleToggleScript()}>
          <ShieldCheck size={15} />{source.allowInjectJs ? '关闭自定义脚本' : '启用自定义脚本'}
        </MenuItem>}
        {(isTauri() || isNative()) && <MenuItem onSelect={() => void handleClearCookies()}>
          <Trash2 size={15} />清理容器缓存
        </MenuItem>}
      </SubscriptionBrowserBar>
      {embedded && browserNotice && (
        <div role="status" className="flex shrink-0 items-center justify-between gap-2 bg-surface-2 px-4 py-1 text-xs">
          <span className="min-w-0 break-all">{browserNotice}</span>
          <button type="button" onClick={() => setBrowserNotice('')}>关闭</button>
        </div>
      )}

      {isWebviewMode ? (
        isTauri() ? (
          detachedNotice ? (
            <div className="flex flex-1 flex-col items-center justify-center gap-3 p-6 text-center">
              <PictureInPicture2 size={32} className="text-primary" />
              <div className="text-sm font-medium text-on-surface">「{source.name}」已在独立轻量窗口中运行</div>
              <div className="flex gap-2">
                <Button variant="outline" onClick={() => setDetachedNotice(false)}>重新内嵌打开</Button>
                <Button variant="primary" onClick={() => navigate('/tools')}>返回工具页</Button>
              </div>
            </div>
          ) : (
            <div ref={stageRef} className={cn('relative min-h-0 w-full flex-1 self-center bg-surface-2/40', compactView && 'max-w-[540px]')}>
              {containerError ? (
                <div className="flex h-full flex-col items-center justify-center gap-3 p-6 text-center">
                  <p className="text-sm text-danger">{containerError}</p>
                  <Button variant="outline" onClick={() => window.open(webviewTargetUrl || source.url, '_blank', 'noopener,noreferrer')}>
                    用系统浏览器打开
                  </Button>
                </div>
              ) : (
                <div className="flex h-full items-center justify-center text-xs text-on-surface-2">
                  正在安全隔离容器中加载 {hostOf(source.url)} …
                </div>
              )}
            </div>
          )
        ) : isNative() ? (
          <div className="flex flex-1 flex-col items-center justify-center gap-3 p-6 text-center">
            <SubscriptionIcon name={source.name} icon={source.icon} kind={source.kind} size="lg" />
            <div className="flex items-center gap-1 text-base font-semibold text-on-surface">{source.name}
              <InfoTip label="Android 隔离容器说明">在独立 Android WebView 中打开，不共享工作站本地文件与凭证权限。</InfoTip>
            </div>
            <div className="flex gap-2">
              <Button
                variant="primary"
                onClick={() => void openNativeContainer({
                  url: webviewTargetUrl || source.url,
                  title: source.name,
                  userAgent: source.customUa,
                  enableJs: source.enableJs,
                  injectJs: source.allowInjectJs ? source.injectJs : undefined,
                })}
              >
                <Globe size={15} />
                打开隔离容器
              </Button>
              <Button variant="outline" onClick={() => navigate('/tools')}>返回工具页</Button>
            </div>
          </div>
        ) : (
          <div className="flex flex-1 flex-col items-center justify-center gap-3 p-6 text-center">
            <SubscriptionIcon name={source.name} icon={source.icon} kind={source.kind} size="lg" />
            <div className="text-base font-semibold text-on-surface">{source.name}</div>
            <p className="text-xs text-on-surface-2 max-w-sm leading-relaxed">
              开发预览无法嵌入隔离容器，请用新标签页或 Windows / Android 客户端。
            </p>
            <div className="flex gap-2">
              <Button
                variant="primary"
                onClick={() => window.open(webviewTargetUrl || source.url, '_blank', 'noopener,noreferrer')}
              >
                <ExternalLink size={15} />
                在新标签页打开
              </Button>
              <Button variant="outline" onClick={() => navigate('/tools')}>返回工具页</Button>
            </div>
          </div>
        )
      ) : (
        <div hidden={Boolean(detail)} className="min-h-0 flex-1 overflow-y-auto px-3.5 py-4 md:px-6">
          <div className="mx-auto max-w-3xl flex flex-col gap-3">
            <div className="flex flex-wrap items-center gap-1.5">
              {categories.length > 0 && categories.map((cat, idx) => (
                <button
                  key={`${cat.name}-${idx}`}
                  type="button"
                  onClick={() => {
                    setActiveCategoryIdx(idx)
                    setPageNum(1)
                    setArticles([])
                  }}
                  className={cn(
                    'rounded-full px-3 py-1 text-xs font-medium transition-colors',
                    idx === activeCategoryIdx
                      ? 'bg-primary text-on-primary'
                      : 'bg-surface-2 text-on-surface-2 hover:text-on-surface',
                  )}
                >
                  {cat.name}
                </button>
              ))}
            </div>

            {feedError && (
              <div className="rounded-lg border border-danger/25 bg-danger/10 px-3 py-2 text-xs text-danger flex flex-col gap-2">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span>{feedError}</span>
                  <div className="flex items-center gap-1.5">
                    {source.rawJson && (
                      <Button
                        size="sm"
                        variant="outline"
                        onClick={() => void navigator.clipboard.writeText(source.rawJson!).then(() => useUi.getState().toast('已复制此源 JSON'))}
                      >
                        复制源 JSON
                      </Button>
                    )}
                    <Button size="sm" variant="outline" onClick={() => navigate('/tools/subscriptions')}>编辑规则</Button>
                    {source.rules?.articles && !autoReader && <Button size="sm" variant="outline" onClick={() => {
                      setPageNum(1)
                      setArticles([])
                      setViewModeOverride('auto')
                    }}>尝试自动提取</Button>}
                    <Button size="sm" variant="outline" onClick={() => setViewModeOverride('webview')}>备用：原网页</Button>
                  </div>
                </div>
                {feedDebug && (
                  <details className="text-xs text-on-surface-2">
                    <summary className="cursor-pointer select-none hover:text-on-surface">查看请求与规则诊断</summary>
                    <pre className="mt-1.5 whitespace-pre-wrap break-all rounded bg-surface p-2 font-mono text-xs text-on-surface">{feedDebug}</pre>
                  </details>
                )}
              </div>
            )}

            <div className="flex flex-col divide-y divide-outline/70 rounded-xl border border-outline bg-surface overflow-hidden">
              {articles.map((art) => {
                const isRead = readSet.has(art.link)
                return (
                  <button
                    key={art.id}
                    type="button"
                    onClick={() => openArticleDetail(!autoReader && source.rules?.toc ? { ...art, bookStage: 'book' } : art)}
                    className={cn(
                      'flex items-start gap-3 px-4 py-3 text-left transition-colors hover:bg-surface-2/70',
                      isRead && 'opacity-65',
                    )}
                  >
                    <div className="min-w-0 flex-1">
                      <div className="text-sm font-medium text-on-surface leading-snug line-clamp-2">{art.title}</div>
                      {art.description && (
                        <p className="mt-1 text-xs text-on-surface-2 line-clamp-2">{art.description}</p>
                      )}
                      {art.pubDate && (
                        <div className="mt-1 text-xs text-on-surface-2/80">{art.pubDate}</div>
                      )}
                    </div>
                    {art.image && (
                      <SmartSubscriptionImage
                        src={art.image}
                        referer={source.url}
                        className="size-16 shrink-0 rounded-lg object-cover bg-surface-2"
                      />
                    )}
                  </button>
                )
              })}
              {!loadingFeed && articles.length === 0 && !feedError && (
                <div className="p-8 text-center text-xs text-on-surface-2">暂无内容</div>
              )}
            </div>

            {articles.length > 0 && /\{\{\s*page/i.test(rawCategorySpec) && (
              <div className="flex justify-center pt-1">
                <Button
                  size="sm"
                  variant="outline"
                  disabled={loadingFeed}
                  onClick={() => setPageNum((p) => p + 1)}
                >
                  {loadingFeed ? '加载下一页…' : `加载第 ${pageNum + 1} 页`}
                </Button>
              </div>
            )}
          </div>
        </div>
      )}

      {detail && (
        <section key={activeArticle.link} aria-label="阅读正文" className="relative min-h-0 flex-1 overflow-y-auto bg-surface">
          <TopProgressLine active={articleProg.visible} progress={articleProg.progress} label="正在提取正文" />
          <div className={cn('mx-auto flex w-full flex-col gap-3 p-4 md:p-6', articleRenderMode === 'clean' && 'max-w-5xl')}>
            {activeArticle.pubDate && <div className="text-xs text-on-surface-2">{activeArticle.pubDate}</div>}
            {loadingArticle ? (
              <div className="py-10 text-center text-xs text-on-surface-2">正在解析无广告正文…</div>
            ) : articleError ? (
              <div role="status" className="flex items-center gap-2 text-sm text-on-surface-2">
                {articleError}<Button size="sm" variant="outline" onClick={() => showOriginal(originalUrl || source.url)}>打开原网页</Button>
              </div>
            ) : chapters.length ? (
              <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
                {chapters.map(chapter => <Button key={chapter.id} variant="outline" onClick={() => openArticleDetail({ ...chapter, bookStage: 'chapter' })}>{chapter.title}</Button>)}
              </div>
            ) : articleRenderMode === 'rich' ? (
              <RichHtmlSandboxFrame
                title={activeArticle.title}
                html={articleHtml}
                baseUrl={articleBase}
                headerJson={source.headerJson}
                onNavigateLink={(nextUrl) => {
                  void openArticleDetail({ ...activeArticle, link: nextUrl, content: undefined })
                }}
              />
            ) : (
              <article
                ref={articleRef}
                onClick={event => {
                  const link = event.target instanceof Element ? event.target.closest('a[href]') : null
                  if (!(link instanceof HTMLAnchorElement)) return
                  event.preventDefault()
                  if (link.hasAttribute('download')) void downloadAttachment(link)
                  else openArticleDetail({ ...activeArticle, title: link.textContent?.trim() || activeArticle.title, link: link.href, content: undefined })
                }}
                className="prose prose-sm dark:prose-invert max-w-none break-words [&_img]:rounded-lg [&_img]:max-w-full [&_img]:my-2 [&_video]:w-full [&_video]:rounded-lg [&_video]:bg-black [&_iframe]:w-full [&_iframe]:aspect-video [&_iframe]:rounded-lg [&_iframe]:border-0 [&_iframe]:bg-black"
                dangerouslySetInnerHTML={{ __html: articleHtml }}
              />
            )}
            {mediaError && <div role="status" className="flex items-center gap-2 text-sm">
              当前视频需要原站播放器或暂时无法加载。<Button size="sm" variant="outline" onClick={() => showOriginal(articleBase || originalUrl || source.url)}>用原网页播放</Button>
            </div>}
          </div>
        </section>
      )}
    </div>
  )
}
