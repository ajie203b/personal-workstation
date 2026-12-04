import { useCallback, useEffect, useRef, useState } from 'react'
import { useNavigate, useParams } from 'react-router'
import { useLiveQuery } from 'dexie-react-hooks'
import {
  ArrowLeft,
  ArrowRight,
  ExternalLink,
  Globe,
  PictureInPicture2,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
  Trash2,
  X,
} from 'lucide-react'
import { db } from '@/db/db'
import { Button } from '@/shared/ui/Button'
import { Sheet } from '@/shared/ui/Sheet'
import { TopProgressLine } from '@/shared/ui/TopProgressLine'
import { cn } from '@/lib/cn'
import { isNative, isTauri } from '@/lib/native'
import { useUi } from '@/stores/ui'
import {
  clearContainerBrowsingData,
  closeEmbeddedContainer,
  detachEmbeddedContainer,
  fetchSubscriptionImage,
  fetchSubscriptionUrl,
  navigateEmbeddedContainer,
  openDetachedWindow,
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
  resolveSortCategoriesAsync,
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
  const source = useLiveQuery(() => (id ? db.rssSources.get(id) : undefined), [id])
  const cached = useLiveQuery(() => (id ? db.rssArticlesCache.get(id) : undefined), [id])

  // 规则源与 RSS 默认优先走无广告的规则阅读视图；单页轻应用默认走隔离 WebView 容器
  const [viewModeOverride, setViewModeOverride] = useState<'webview' | 'reader' | null>(null)
  const [webviewTargetUrl, setWebviewTargetUrl] = useState<string | null>(null)
  const [currentUrl, setCurrentUrl] = useState('')
  const [containerLoading, setContainerLoading] = useState(false)
  const [detaching, setDetaching] = useState(false)
  const [containerError, setContainerError] = useState('')
  const [detachedNotice, setDetachedNotice] = useState(false)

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
  const [activeArticle, setActiveArticle] = useState<RssArticleItem | null>(null)
  const [articleHtml, setArticleHtml] = useState('')
  const [articleRenderMode, setArticleRenderMode] = useState<'clean' | 'rich'>('clean')
  const [loadingArticle, setLoadingArticle] = useState(false)

  const stageRef = useRef<HTMLDivElement>(null)
  const articleRef = useRef<HTMLElement>(null)
  const openedKeyRef = useRef('')
  const runtimeRef = useRef<RuleRuntimeContext | null>(null)

  const defaultWebview = Boolean(source && source.kind === 'webview')
  const isWebviewMode = viewModeOverride === 'webview'
    ? true
    : viewModeOverride === 'reader'
      ? false
      : defaultWebview

  const activeCategory = categories[activeCategoryIdx]
  const rawCategorySpec = activeCategory?.rawUrl ?? source?.url ?? ''

  const topBusy = containerLoading || detaching || loadingFeed
  const topProg = useSmoothProgress(topBusy, loadingFeed ? feedStage : undefined)
  const articleProg = useSmoothProgress(loadingArticle)

  useEffect(() => {
    if (!source) return
    setCurrentUrl(source.url)
    setWebviewTargetUrl(null)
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
    window.addEventListener('resize', syncBounds)

    return () => {
      cancelled = true
      observer.disconnect()
      window.removeEventListener('resize', syncBounds)
      openedKeyRef.current = ''
      setContainerLoading(false)
      void closeEmbeddedContainer()
    }
  }, [source?.id, source?.url, webviewTargetUrl, source?.customUa, source?.allowInjectJs, source?.injectJs, isWebviewMode, detachedNotice])

  // Android Capacitor：进入 WebView 轻应用页时自动打开原生全屏隔离容器
  const androidLaunchedRef = useRef('')
  useEffect(() => {
    if (!isNative() || !source || !isWebviewMode) return
    if (androidLaunchedRef.current === source.id) return
    androidLaunchedRef.current = source.id
    void openNativeContainer({
      url: source.url,
      title: source.name,
      userAgent: source.customUa,
      enableJs: source.enableJs,
      injectJs: source.allowInjectJs ? source.injectJs : undefined,
    }).catch((err) => {
      useUi.getState().toast(typeof err === 'string' ? err : err instanceof Error ? err.message : '无法打开原生容器')
    })
  }, [source, isWebviewMode])

  // RSS / 规则源抓取（完整支持 POST、请求体、分页与受控 Legado JS 规则沙箱）
  const loadFeed = useCallback(async (
    src: RssSource,
    rawSpec: string,
    page: number,
    append: boolean,
    catName?: string,
  ) => {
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

      const parsed = src.kind === 'rss'
        ? parseFeedText(bodyText, base)
        : await parseRuleArticlesAsync(bodyText, base, src.rules, runtime)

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
          await saveArticlesCache(src.id, parsed, catName)
        } else {
          setFeedDebug(debugLine)
          setFeedError('规则未解析到条目，可展开下方详情或切换分类查看')
        }
      }
    } catch (e) {
      const msg = typeof e === 'string' ? e : e instanceof Error ? e.message : ''
      setFeedError(msg || '拉取失败（网页端可能受目标站跨域限制）')
    } finally {
      setLoadingFeed(false)
      setFeedStage(undefined)
    }
  }, [])

  useEffect(() => {
    if (!source || isWebviewMode || !categoriesReady || !rawCategorySpec) return
    if (pageNum === 1 && cached?.items?.length && articles.length === 0) {
      setArticles(cached.items)
    }
    void loadFeed(source, rawCategorySpec, pageNum, pageNum > 1, activeCategory?.name)
  }, [source?.id, categoriesReady, rawCategorySpec, pageNum, isWebviewMode])

  const openArticleDetail = async (item: RssArticleItem) => {
    if (!source) return
    void markArticleRead(source.id, item.link)

    // 若源本身无 ruleContent（例如 AI风月 / AI女友 线路列表或纯导航源），点击直接进入隔离容器打开目标链接
    if (!item.content && !source.rules?.content && source.kind === 'rule') {
      const targetUrl = parseLegadoRequestSpec(item.link, source.url, 1)?.url ?? item.link
      if (isTauri()) {
        setWebviewTargetUrl(targetUrl)
        setCurrentUrl(targetUrl)
        setViewModeOverride('webview')
      } else {
        void openNativeContainer({
          url: targetUrl,
          title: item.title,
          userAgent: source.customUa,
          enableJs: source.enableJs,
          injectJs: source.allowInjectJs ? source.injectJs : undefined,
        })
      }
      return
    }

    setActiveArticle(item)
    if (item.content) {
      setArticleRenderMode('clean')
      setArticleHtml(item.content)
      return
    }
    setArticleHtml('')
    setArticleRenderMode('clean')
    setLoadingArticle(true)
    try {
      const spec = parseLegadoRequestSpec(item.link, source.url, 1) ?? {
        url: item.link,
        method: 'GET' as const,
      }
      const resp = await fetchSubscriptionUrl(spec.url, {
        headerJson: source.headerJson,
        headers: spec.headers,
        method: spec.method,
        body: spec.body,
      })
      const base = resp.finalUrl || spec.url
      const runtime = runtimeRef.current ?? createRuleRuntimeContext(source, base, 1)
      runtime.baseUrl = base
      const parsed = await parseRuleContentAsync(resp.body, base, source.rules?.content, runtime)
      setArticleRenderMode(parsed.mode)
      setArticleHtml(parsed.html || '<p>未能自动提取正文，请点击上方按钮在隔离窗口查看原网页。</p>')
    } catch (e) {
      const msg = typeof e === 'string' ? e : e instanceof Error ? e.message : '加载失败'
      setArticleRenderMode('clean')
      setArticleHtml(`<p>正文加载失败（${msg}），请点击上方按钮在隔离窗口查看原网页。</p>`)
    } finally {
      setLoadingArticle(false)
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
        openedKeyRef.current = ''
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
    const referer = activeArticle?.link || source.url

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
    const hlsTargets = videos
      .map((v) => ({
        video: v,
        src: v.getAttribute('src') || v.querySelector('source')?.getAttribute('src') || '',
      }))
      .filter(({ src }) => /\.m3u8(?:\?|$)/i.test(src))

    if (hlsTargets.length > 0) {
      void import('hls.js').then(({ default: Hls }) => {
        if (disposed || !Hls.isSupported()) return
        for (const { video, src } of hlsTargets) {
          if (video.canPlayType('application/vnd.apple.mpegurl')) continue
          const hls = new Hls({ enableWorker: true })
          hls.loadSource(src)
          hls.attachMedia(video)
          cleanups.push(() => hls.destroy())
        }
      }).catch(() => undefined)
    }

    return () => {
      disposed = true
      for (const fn of cleanups) fn()
    }
  }, [articleHtml, articleRenderMode, activeArticle?.link, source?.url])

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

  return (
    <div className="relative flex h-full min-h-0 flex-col bg-canvas">
      <TopProgressLine active={topProg.visible} progress={topProg.progress} label="页面加载进度" />
      <header className="flex shrink-0 items-center gap-1.5 border-b border-outline bg-surface px-2.5 py-2 md:px-4">
        <button
          type="button"
          onClick={() => navigate('/tools')}
          aria-label="返回工具页"
          className="grid size-8 shrink-0 place-items-center rounded-md text-on-surface-2 hover:bg-surface-2 hover:text-on-surface"
        >
          <ArrowLeft size={16} />
        </button>

        {isWebviewMode && isTauri() && !detachedNotice && (
          <div className="flex items-center gap-0.5">
            <button
              type="button"
              onClick={() => void navigateEmbeddedContainer('back')}
              aria-label="后退"
              className="grid size-8 place-items-center rounded-md text-on-surface-2 hover:bg-surface-2 hover:text-on-surface"
            >
              <ArrowLeft size={15} />
            </button>
            <button
              type="button"
              onClick={() => void navigateEmbeddedContainer('forward')}
              aria-label="前进"
              className="grid size-8 place-items-center rounded-md text-on-surface-2 hover:bg-surface-2 hover:text-on-surface"
            >
              <ArrowRight size={15} />
            </button>
            <button
              type="button"
              onClick={() => void navigateEmbeddedContainer('reload')}
              aria-label="刷新"
              className="grid size-8 place-items-center rounded-md text-on-surface-2 hover:bg-surface-2 hover:text-on-surface"
            >
              <RefreshCw size={14} />
            </button>
          </div>
        )}

        <SubscriptionIcon name={source.name} icon={source.icon} kind={source.kind} size="sm" className="size-7 rounded-lg" />
        <div className="min-w-0 flex-1">
          <div className="truncate text-sm font-semibold text-on-surface leading-tight">{source.name}</div>
          <div className="truncate text-[11px] text-on-surface-2">{hostOf(currentUrl || source.url)}</div>
        </div>

        <div className="flex items-center gap-1">
          {source.injectJs && (
            <button
              type="button"
              onClick={() => void handleToggleScript()}
              title={source.allowInjectJs ? '已允许自定义脚本（点击关闭）' : '已拦截自定义脚本（点击允许）'}
              className={cn(
                'inline-flex items-center gap-1 rounded-full px-2 py-1 text-[11px] font-medium border transition-colors',
                source.allowInjectJs
                  ? 'border-amber-500/40 bg-amber-500/12 text-amber-700 dark:text-amber-300'
                  : 'border-ok/30 bg-ok/10 text-ok',
              )}
            >
              {source.allowInjectJs ? <ShieldAlert size={12} /> : <ShieldCheck size={12} />}
              <span className="hidden sm:inline">{source.allowInjectJs ? '脚本已开' : '脚本已关'}</span>
            </button>
          )}

          {source.kind !== 'webview' && (
            <Button
              size="sm"
              variant="ghost"
              onClick={() => setViewModeOverride(isWebviewMode ? 'reader' : 'webview')}
            >
              {isWebviewMode ? '规则视图' : '原网页'}
            </Button>
          )}

          {isWebviewMode && isTauri() && !detachedNotice && (
            <Button
              size="sm"
              variant="outline"
              disabled={detaching}
              onClick={() => void handleDetach()}
              title="拆出独立轻应用窗口（支持多开）"
            >
              <PictureInPicture2 size={14} />
              <span className="hidden sm:inline">{detaching ? '拆出中…' : '拆出独立窗'}</span>
            </Button>
          )}

          {(isTauri() || isNative()) && (
            <button
              type="button"
              onClick={() => void handleClearCookies()}
              title="清理隔离容器 Cookie 与缓存"
              aria-label="清理容器缓存"
              className="grid size-8 place-items-center rounded-md text-on-surface-2 hover:bg-surface-2 hover:text-on-surface"
            >
              <Trash2 size={14} />
            </button>
          )}

          <button
            type="button"
            onClick={() => navigate('/tools')}
            aria-label="关闭"
            className="grid size-8 place-items-center rounded-md text-on-surface-2 hover:bg-surface-2 hover:text-on-surface"
          >
            <X size={15} />
          </button>
        </div>
      </header>

      {isWebviewMode ? (
        isTauri() ? (
          detachedNotice ? (
            <div className="flex flex-1 flex-col items-center justify-center gap-3 p-6 text-center">
              <PictureInPicture2 size={32} className="text-primary" />
              <div className="text-sm font-medium text-on-surface">「{source.name}」已在独立轻量窗口中运行</div>
              <p className="text-xs text-on-surface-2 max-w-sm">
                你可以在独立窗口继续浏览，同时切回工作站处理任务或再打开其他轻应用。
              </p>
              <div className="flex gap-2">
                <Button variant="outline" onClick={() => setDetachedNotice(false)}>重新内嵌打开</Button>
                <Button variant="primary" onClick={() => navigate('/tools')}>返回工具页</Button>
              </div>
            </div>
          ) : (
            <div ref={stageRef} className="relative flex-1 min-h-[360px] bg-surface-2/40">
              {containerError ? (
                <div className="flex h-full flex-col items-center justify-center gap-3 p-6 text-center">
                  <p className="text-sm text-danger">{containerError}</p>
                  <Button variant="outline" onClick={() => window.open(source.url, '_blank', 'noopener,noreferrer')}>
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
            <div className="text-base font-semibold text-on-surface">{source.name}</div>
            <p className="text-xs text-on-surface-2 max-w-xs">
              将在独立隔离的 Android 原生 WebView 中秒开，不共享工作站本地文件与凭证权限。
            </p>
            <div className="flex gap-2">
              <Button
                variant="primary"
                onClick={() => void openNativeContainer({
                  url: source.url,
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
              网页版受浏览器跨域与 X-Frame-Options 安全策略限制，无法在页内嵌入任意第三方站点。桌面版（Windows）与 Android 客户端支持完整内置隔离容器与一键导入。
            </p>
            <div className="flex gap-2">
              <Button
                variant="primary"
                onClick={() => window.open(source.url, '_blank', 'noopener,noreferrer')}
              >
                <ExternalLink size={15} />
                在新标签页打开
              </Button>
              <Button variant="outline" onClick={() => navigate('/tools')}>返回工具页</Button>
            </div>
          </div>
        )
      ) : (
        <div className="flex-1 overflow-y-auto px-3.5 py-4 md:px-6">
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
              <button
                type="button"
                disabled={loadingFeed}
                onClick={() => {
                  setPageNum(1)
                  void loadFeed(source, rawCategorySpec, 1, false, activeCategory?.name)
                }}
                className="ml-auto inline-flex items-center gap-1 rounded-full border border-outline bg-surface px-2.5 py-1 text-xs text-on-surface-2 hover:text-on-surface"
              >
                <RefreshCw size={12} className={loadingFeed ? 'animate-spin' : ''} />
                {loadingFeed ? '加载中…' : '刷新'}
              </button>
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
                    <Button size="sm" variant="outline" onClick={() => setViewModeOverride('webview')}>备用：原网页</Button>
                  </div>
                </div>
                {feedDebug && (
                  <details className="text-[11px] text-on-surface-2">
                    <summary className="cursor-pointer select-none hover:text-on-surface">查看请求与规则诊断</summary>
                    <pre className="mt-1.5 whitespace-pre-wrap break-all rounded bg-surface p-2 font-mono text-[10px] text-on-surface">{feedDebug}</pre>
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
                    onClick={() => void openArticleDetail(art)}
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
                        <div className="mt-1 text-[11px] text-on-surface-2/80">{art.pubDate}</div>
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

      <Sheet
        open={Boolean(activeArticle)}
        onOpenChange={(open) => { if (!open) setActiveArticle(null) }}
        title={activeArticle?.title ?? '阅读正文'}
      >
        {activeArticle && (
          <div className="relative flex flex-col gap-3 p-5 overflow-y-auto flex-1">
            <TopProgressLine active={articleProg.visible} progress={articleProg.progress} label="正在提取正文" />
            <div className="flex flex-wrap items-center gap-2 pb-2 border-b border-outline">
              <Button
                size="sm"
                variant="outline"
                onClick={() => {
                  const cleanUrl = parseLegadoRequestSpec(activeArticle.link, source.url, 1)?.url ?? activeArticle.link
                  void openDetachedWindow({ url: cleanUrl, title: activeArticle.title, userAgent: source.customUa })
                }}
              >
                <ExternalLink size={13} />
                隔离窗看此页
              </Button>
              <Button
                size="sm"
                variant="ghost"
                onClick={() => {
                  setActiveArticle(null)
                  setWebviewTargetUrl(source.url)
                  setCurrentUrl(source.url)
                  setViewModeOverride('webview')
                }}
              >
                <Globe size={13} />
                内嵌打开源首页
              </Button>
              {activeArticle.pubDate && (
                <span className="text-xs text-on-surface-2 ml-auto">{activeArticle.pubDate}</span>
              )}
            </div>
            {loadingArticle ? (
              <div className="py-10 text-center text-xs text-on-surface-2">正在解析无广告正文…</div>
            ) : articleRenderMode === 'rich' ? (
              <RichHtmlSandboxFrame
                title={activeArticle.title}
                html={articleHtml}
                baseUrl={parseLegadoRequestSpec(activeArticle.link, source.url, 1)?.url ?? source.url}
                headerJson={source.headerJson}
                onNavigateLink={(nextUrl) => {
                  void openArticleDetail({ ...activeArticle, link: nextUrl, content: undefined })
                }}
              />
            ) : (
              <article
                ref={articleRef}
                className="prose prose-sm dark:prose-invert max-w-none break-words [&_img]:rounded-lg [&_img]:max-w-full [&_img]:my-2 [&_video]:w-full [&_video]:rounded-lg [&_video]:bg-black [&_iframe]:w-full [&_iframe]:aspect-video [&_iframe]:rounded-lg [&_iframe]:border-0 [&_iframe]:bg-black"
                dangerouslySetInnerHTML={{ __html: articleHtml }}
              />
            )}
          </div>
        )}
      </Sheet>
    </div>
  )
}
