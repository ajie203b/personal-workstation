import { lazy, Suspense, useEffect, useRef, useState, type ReactNode } from 'react'
import { Navigate, Route, Routes, useLocation, useNavigate, useParams, useSearchParams } from 'react-router'
import { liveQuery } from 'dexie'
import { AppShell } from './app/AppShell'
import { ToastHost } from '@/shared/ui/Toast'
import { GlobalHotkeys } from './GlobalHotkeys'
import { db } from '@/db/db'
import { PageSkeleton } from '@/shared/ui/Skeleton'
import { useUi } from '@/stores/ui'
import { useTasksUi } from '@/stores/tasks'
import { FocusGlobalSettlement } from '@/shared/FocusMiniBar'
import { isMainWindow, isNative, isTauri } from '@/lib/native'
import { guardNavigation } from '@/lib/unsavedGuard'
import { privateTools } from '@private-tools'

// 重资源页面按路由分包：今日页/任务多视图/文档渲染库/编辑器/工具页与低频弹窗仅在访问时加载
const TodayPage = lazy(() => import('@/modules/today/TodayPage').then((m) => ({ default: m.TodayPage })))
const KeyboardShortcutsDialog = lazy(() => import('@/shared/KeyboardShortcuts').then((m) => ({ default: m.KeyboardShortcutsDialog })))
const TasksPage = lazy(() => import('@/modules/tasks/TasksPage').then((m) => ({ default: m.TasksPage })))
const TaskDetail = lazy(() => import('@/modules/tasks/TaskDetail').then((m) => ({ default: m.TaskDetail })))
const CommandPalette = lazy(() => import('@/shared/CommandPalette').then((m) => ({ default: m.CommandPalette })))
const AddTaskSheet = lazy(() => import('@/modules/tasks/AddTaskSheet').then(m => ({ default: m.AddTaskSheet })))
const ShareInbound = lazy(() => import('@/shared/ShareInbound').then(m => ({ default: m.ShareInbound })))
const AppUpdateHost = lazy(() => import('@/shared/AppUpdate').then(m => ({ default: m.AppUpdateHost })))
const DocsPage = lazy(() => import('@/modules/docs/DocsPage').then((m) => ({ default: m.DocsPage })))
const DocReaderPage = lazy(() => import('@/modules/docs/DocReaderPage').then((m) => ({ default: m.DocReaderPage })))
const MdEditorPage = lazy(() => import('@/modules/docs/MdEditorPage').then((m) => ({ default: m.MdEditorPage })))
const LocalMarkdownPage = lazy(() => import('@/modules/docs/LocalMarkdownPage').then(m => ({ default: m.LocalMarkdownPage })))
const SettingsPage = lazy(() => import('@/modules/settings/SettingsPage').then((m) => ({ default: m.SettingsPage })))
const StatsPage = lazy(() => import('@/modules/stats/StatsPage').then((m) => ({ default: m.StatsPage })))
const ToolsPage = lazy(() => import('@/modules/tools/ToolsPage').then((m) => ({ default: m.ToolsPage })))
const QrPage = lazy(() => import('@/modules/tools/qr/QrPage').then((m) => ({ default: m.QrPage })))
const IpLookupPage = lazy(() => import('@/modules/tools/ip/IpLookupPage').then((m) => ({ default: m.IpLookupPage })))
const PdfToolPage = lazy(() => import('@/modules/tools/pdf/PdfToolPage').then((m) => ({ default: m.PdfToolPage })))
const ArticleToolPage = lazy(() => import('@/modules/tools/article/ArticleToolPage').then((m) => ({ default: m.ArticleToolPage })))

function DownloadToolsRoute({ legacy = false }: { legacy?: boolean }) {
  const [params] = useSearchParams()
  const MediaPage = privateTools.MediaParsePage
  if (!MediaPage) {
    if (legacy || params.get('mode') === 'article') return <ArticleToolPage />
    return <Navigate replace to="/tools" />
  }
  if (legacy) {
    const next = new URLSearchParams(params)
    next.set('mode', 'article')
    return <Navigate replace to={`/tools/media?${next}`} />
  }
  return params.get('mode') === 'article' ? <ArticleToolPage /> : <MediaPage />
}
const IdPhotoPage = lazy(() => import('@/modules/tools/idphoto/IdPhotoPage').then((m) => ({ default: m.IdPhotoPage })))
const OcrPage = lazy(() => import('@/modules/tools/ocr/OcrPage').then((m) => ({ default: m.OcrPage })))
const MathNotesPage = lazy(() => import('@/modules/tools/mathnotes/MathNotesPage').then((m) => ({ default: m.MathNotesPage })))
const NjustReportPage = lazy(() => import('@/modules/tools/njust/NjustReportPage').then((m) => ({ default: m.NjustReportPage })))
const SubscriptionsManagePage = lazy(() => import('@/modules/tools/subscriptions/SubscriptionsManagePage').then((m) => ({ default: m.SubscriptionsManagePage })))
const SubscriptionViewPage = lazy(() => import('@/modules/tools/subscriptions/SubscriptionViewPage').then((m) => ({ default: m.SubscriptionViewPage })))
const SubscriptionMarketPage = lazy(() => import('@/modules/tools/subscriptions/SubscriptionMarketPage').then((m) => ({ default: m.SubscriptionMarketPage })))
const GlobalSubscriptionImportHost = lazy(() => import('@/modules/tools/subscriptions/GlobalSubscriptionImportHost').then((m) => ({ default: m.GlobalSubscriptionImportHost })))

const RouteLoader = <PageSkeleton />

function LinkedDocRoute({ id, children }: { id: string; children: ReactNode }) {
  const { search } = useLocation()
  const [target, setTarget] = useState<string | null>()
  const [error, setError] = useState('')
  useEffect(() => {
    let active = true
    void import('@/modules/docs/localMarkdownLibrary').then(m => m.linkedReadingTarget(id)).then(source => {
      if (!active) return
      const params = new URLSearchParams(search)
      if (source) { params.set('file', source.file); params.set('linked', source.linked) }
      if (!source && id.startsWith('md-local-position-')) setError('原文件尚未关联，请在文档工作站重新选择文件夹。')
      else setTarget(source ? '/local-markdown?' + params : null)
    }).catch(e => { if (active) setError(String(e)) })
    return () => { active = false }
  }, [id, search])
  if (error) return <p role="alert" className="p-5">{error} <a className="text-primary" href="#/docs">返回文档工作站</a></p>
  return target === undefined ? RouteLoader : target ? <Navigate to={target} replace /> : children
}

/**
 * 按文档重挂载阅读器 / 编辑器。
 * 同一路由换 :docId 时 React 会复用组件实例，而 PdfReader 的 numPages / ratios / center /
 * restoredRef 和滚动容器的 scrollTop 都是「这一篇」的状态 —— 复用就会拿上一篇的版面先画一帧
 * （实测：打开 300 页时首帧总高还是上一篇的 7178、scrollTop 停在 4182，1.4s 后才重排成 153494），
 * 这就是连续开文件时那下抖动。给 key 让每篇从干净状态挂载，顺带把排版设置、目录、进度一起归零。
 */
function DocReaderRoute() {
  const { docId } = useParams()
  const reader = <DocReaderPage key={docId} />
  return docId && isTauri() ? <LinkedDocRoute key={docId} id={docId}>{reader}</LinkedDocRoute> : reader
}

function MdEditorRoute() {
  const { docId } = useParams()
  const { state } = useLocation()
  const sessionKey = state?.createdDocId === docId ? 'new' : docId ?? 'new'
  const editor = <MdEditorPage key={sessionKey} />
  return docId && state?.createdDocId !== docId && isTauri() ? <LinkedDocRoute key={docId} id={docId}>{editor}</LinkedDocRoute> : editor
}

/**
 * 全局「添加任务」抽屉：手机悬浮按钮、任务页快捷键 N、桌面快捷方式深链共用同一个实例，
 * 省掉每个页面各自挂一份 sheet（以前看板/日历/四象限根本没有入口）。
 */
function GlobalAddSheet() {
  const { open, tier, todayContext } = useUi((s) => s.addSheet)
  const close = useUi((s) => s.closeAddSheet)
  const [opened, setOpened] = useState(false)
  useEffect(() => { if (open && !opened) setOpened(true) }, [open, opened])
  if (!open && !opened) return null
  return <Suspense fallback={null}>
    <AddTaskSheet open={open} onOpenChange={(v) => { if (!v) close() }} defaultTier={tier} todayContext={todayContext} />
  </Suspense>
}

async function maybeAutoSync() {
  try { await (await import('@/lib/sync')).maybeAutoSync() } catch { /* 下次回前台时重试 */ }
}

/**
 * 无 UI 的任务同步桥接：通过 Dexie liveQuery 直接驱动桌面小组件与首次通知重排，
 * 避免在 <App> 根组件订阅全表而在每次勾选/编辑任务时触发整棵路由树重渲染。
 */
function NativeSyncBridge() {
  useEffect(() => {
    if (!isNative()) return
    let timer: number | undefined
    let notificationSynced = false
    const sub = liveQuery(() => db.tasks.orderBy('updatedAt').reverse().toArray()).subscribe({
      next(rows) {
        if (!notificationSynced) {
          notificationSynced = true
          void import('@/lib/notify').then((m) => m.syncAllTaskNotifications(rows)).catch(() => undefined)
        }
        window.clearTimeout(timer)
        timer = window.setTimeout(() => {
          void import('@/lib/taskWidget').then((m) => m.syncTaskWidget(rows)).catch(() => undefined)
        }, 400)
      },
    })
    return () => {
      window.clearTimeout(timer)
      sub.unsubscribe()
    }
  }, [])
  return null
}

function TaskDetailHost() {
  const detailId = useTasksUi((s) => s.detailId)
  if (!detailId) return null
  return (
    <Suspense fallback={null}>
      <TaskDetail />
    </Suspense>
  )
}

function CommandPaletteHost() {
  const open = useUi((s) => s.paletteOpen)
  if (!open) return null
  return (
    <Suspense fallback={null}>
      <CommandPalette />
    </Suspense>
  )
}

function KeyboardShortcutsHost() {
  const open = useUi((s) => s.shortcutsOpen)
  if (!open) return null
  return (
    <Suspense fallback={null}>
      <KeyboardShortcutsDialog />
    </Suspense>
  )
}

export default function App() {
  const navigate = useNavigate()
  const location = useLocation()
  const currentRoute = useRef({ location, navigate })
  currentRoute.current = { location, navigate }
  const lastToolPath = useRef('')
  useEffect(() => {
    const path = location.pathname
    if (lastToolPath.current === path) return
    lastToolPath.current = path
    if (path.startsWith('/tools/') && isMainWindow()) {
      void import('@/modules/tools/toolOrder').then(({ recordToolVisit }) => recordToolVisit(path)).catch(() => undefined)
    }
  }, [location.pathname])
  useEffect(() => {
    if (!isTauri()) return
    let alive = true
    if (isMainWindow()) {
      const listener = import('@tauri-apps/api/window').then(({ getCurrentWindow }) =>
        getCurrentWindow().listen<string>('kairos-navigate', ({ payload }) => {
          if (!alive || typeof payload !== 'string' || !payload.startsWith('/')) return
          const { navigate } = currentRoute.current
          guardNavigation(() => navigate(payload))
        })).catch(() => undefined)
      return () => { alive = false; void listener.then(stop => stop?.()) }
    }
    const listener = import('@tauri-apps/api/window').then(async ({ getCurrentWindow }) => {
      const win = getCurrentWindow()
      const unlistenFile = await win.listen<string>('kairos-open-original', ({ payload }) => {
        if (!alive || typeof payload !== 'string') return
        const { location, navigate } = currentRoute.current
        if (location.pathname === '/local-markdown' && new URLSearchParams(location.search).get('file') === payload) return
        guardNavigation(() => navigate('/local-markdown?' + new URLSearchParams({ file: payload }), { replace: true }))
      })
      const unlistenFolder = await win.listen<string>('kairos-open-folder', ({ payload }) => {
        if (!alive || typeof payload !== 'string') return
        const { location, navigate } = currentRoute.current
        if (location.pathname === '/local-markdown' && new URLSearchParams(location.search).get('folder') === payload) return
        guardNavigation(() => navigate('/local-markdown?' + new URLSearchParams({ folder: payload }), { replace: true }))
      })
      return () => { unlistenFile(); unlistenFolder() }
    }).catch(() => undefined)
    return () => { alive = false; void listener.then(stop => stop?.()) }
  }, [])
  // 桌面快捷方式 / 通知点击 / 小组件勾选 / 冷启动深链（原生壳内才有）
  // 独立文档窗口不跑这些全局副作用，避免和主窗口重复同步、抢深链
  useEffect(() => {
    if (!isMainWindow()) return
    let alive = true
    let dispose: (() => void) | undefined
    if (isNative()) {
      void import('@/lib/appActions').then(({ initAppActions }) =>
        initAppActions(
          (route) => navigate(route),
          (action) => {
            if (action.type === 'complete') {
              void import('@/modules/tasks/taskActions').then((m) => m.completeById(action.id))
            }
          },
        ),
      ).then((d) => {
        if (alive) dispose = d
        else d?.()
      }).catch(() => undefined)
    }
    void import('@/lib/tombstones').then((m) => m.pruneTombstones()).catch(() => undefined)
    void maybeAutoSync()
    return () => { alive = false; dispose?.() }
  }, [navigate])
  useEffect(() => {
    if (!isMainWindow()) return
    const check = () => { if (document.visibilityState === 'visible') void maybeAutoSync() }
    document.addEventListener('visibilitychange', check)
    window.addEventListener('online', check)
    const timer = window.setInterval(check, 10 * 60 * 1000)
    return () => {
      document.removeEventListener('visibilitychange', check)
      window.removeEventListener('online', check)
      window.clearInterval(timer)
    }
  }, [])
  // 小组件内的原生添加/完成先落在本地队列，启动和回前台时并进 IndexedDB
  useEffect(() => {
    if (!isMainWindow() || !isNative()) return
    let alive = true
    let dispose: (() => void) | undefined
    void import('@/lib/taskWidget')
      .then((m) => m.initTaskWidgetActions())
      .then((d) => {
        if (alive) dispose = d
        else d?.()
      })
      .catch(() => undefined)
    return () => { alive = false; dispose?.() }
  }, [])

  return (
    <>
      <NativeSyncBridge />
      <GlobalHotkeys />
      <Suspense fallback={RouteLoader}>
        <Routes>
          <Route path="local-markdown" element={<LocalMarkdownPage />} />
          <Route element={<AppShell />}>
            <Route index element={<Navigate to="/today" replace />} />
            <Route path="today" element={<TodayPage />} />
            <Route path="tasks" element={<TasksPage />} />
            <Route path="stats" element={<StatsPage />} />
            <Route path="tools" element={<ToolsPage />} />
            <Route path="tools/fanqie" element={privateTools.FanqiePage ? <privateTools.FanqiePage /> : <Navigate to="/tools" replace />} />
            <Route path="tools/archive" element={privateTools.ArchivePage ? <privateTools.ArchivePage /> : <Navigate to="/tools" replace />} />
            <Route path="tools/media" element={<DownloadToolsRoute />} />
            <Route path="tools/qrcode" element={<QrPage />} />
            <Route path="tools/ip" element={<IpLookupPage />} />
            <Route path="tools/pdf" element={<PdfToolPage />} />
            <Route path="tools/article" element={<DownloadToolsRoute legacy />} />
            <Route path="tools/idphoto" element={<IdPhotoPage />} />
            <Route path="tools/ocr" element={<OcrPage />} />
            <Route path="tools/math-notes" element={<MathNotesPage />} />
            <Route path="tools/njust-report" element={<NjustReportPage />} />
            <Route path="tools/subscriptions" element={privateTools.SubscriptionsManagePage ? <privateTools.SubscriptionsManagePage /> : <SubscriptionsManagePage />} />
            <Route path="tools/subscriptions/market" element={<SubscriptionMarketPage />} />
            <Route path="tools/subscriptions/view/:id" element={privateTools.SubscriptionViewPage ? <privateTools.SubscriptionViewPage /> : <SubscriptionViewPage />} />
            <Route path="review" element={<Navigate to="/docs" replace />} />
            <Route path="docs" element={<DocsPage />} />
            <Route path="docs/new" element={<MdEditorRoute />} />
            <Route path="docs/edit/:docId" element={<MdEditorRoute />} />
            <Route path="docs/:docId" element={<DocReaderRoute />} />
            {/* AI 助手已移除：旧链接跳设置（资产仍在设置的「AI 资产」页） */}
            <Route path="ai" element={<Navigate to="/settings" replace />} />
            <Route path="settings" element={<SettingsPage />} />
            <Route path="share" element={<ShareInbound />} />
            <Route path="*" element={<Navigate to="/today" replace />} />
          </Route>
        </Routes>
      </Suspense>
      {/* 详情面板按需加载：未打开任务详情时不挂载、不拉取全表/子分包 */}
      <TaskDetailHost />
      <GlobalAddSheet />
      <CommandPaletteHost />
      <ToastHost />
      <KeyboardShortcutsHost />
      {/* 应用内更新与全局番茄结算：仅安卓 App / 桌面主窗口，独立文档窗口不重复触发 */}
      {isMainWindow() && <FocusGlobalSettlement />}
      {isMainWindow() && (isNative() || isTauri()) && <Suspense fallback={null}><GlobalSubscriptionImportHost /></Suspense>}
      {isMainWindow() && (isNative() || isTauri()) && <Suspense fallback={null}><AppUpdateHost /></Suspense>}
    </>
  )
}
