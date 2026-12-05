import { StrictMode, Suspense } from 'react'
import { createRoot } from 'react-dom/client'
import { createHashRouter, RouterProvider } from 'react-router'
import App from './App'
import './styles/index.css'
import { isNative, initAndroidBackButton } from './lib/native'
import { ErrorBoundary } from './shared/ErrorBoundary'
import { initWebVitals } from './lib/webVitals'

// 原生安卓壳内资源已内嵌 APK，接管系统返回键；桌面与开发预览无需额外初始化。
if (isNative()) void initAndroidBackButton()

// 申请持久化存储（防止浏览器磁盘压力下驱逐 IndexedDB）
void navigator.storage?.persist?.().catch(() => undefined)
initWebVitals()

// 阅读位置由应用自己的双坐标机制管理，禁用浏览器的刷新滚动恢复
if ('scrollRestoration' in history) history.scrollRestoration = 'manual'

const PageLoader = (
  <div className="h-full grid place-items-center text-on-surface-2 text-caption">
    <div role="status" className="flex flex-col items-center gap-2">
      <span aria-hidden className="w-6 h-6 rounded-full border-2 border-primary border-t-transparent animate-spin" />
      载入中…
    </div>
  </div>
)

const router = createHashRouter([{
  path: '*',
  element: <Suspense fallback={PageLoader}><App /></Suspense>,
}])

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <ErrorBoundary>
      <RouterProvider router={router} />
    </ErrorBoundary>
  </StrictMode>,
)
