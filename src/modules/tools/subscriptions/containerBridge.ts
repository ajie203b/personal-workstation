import { registerPlugin, type PluginListenerHandle } from '@capacitor/core'
import { isNative, isTauri } from '@/lib/native'
import { useUi } from '@/stores/ui'
import { parseSafeHeaders } from './legadoParser'

export interface ContainerBounds {
  x: number
  y: number
  width: number
  height: number
}

export interface CapturedContainerImage {
  src: string
  alt: string
  width?: number
  height?: number
}

export interface CapturedContainerVideo {
  src: string
  poster?: string
  kind: 'direct' | 'hls' | 'embed'
}

export interface CapturedContainerPage {
  url: string
  title: string
  html: string
  images: CapturedContainerImage[]
  videos: CapturedContainerVideo[]
}

export interface FetchUrlResponse {
  status: number
  finalUrl: string
  contentType: string
  body: string
}

export interface LegadoImportEvent {
  src: string
  rawLink: string
}

export interface ContainerBlockedEvent {
  reason: string
  url: string
}

interface NativeWebContainerPlugin {
  open(options: {
    url: string
    dark?: boolean
    title?: string
    userAgent?: string
    enableJs?: boolean
    injectJs?: string
  }): Promise<void>
  close(): Promise<void>
  clearData(): Promise<void>
  fetchUrl(options: {
    url: string
    headers?: Record<string, string>
    method?: 'GET' | 'POST'
    body?: string
  }): Promise<FetchUrlResponse>
  fetchImage(options: { url: string; referer?: string }): Promise<{ dataUrl: string }>
  addListener(eventName: 'legadoImport', fn: (event: LegadoImportEvent) => void): Promise<PluginListenerHandle>
  addListener(eventName: 'nav', fn: (event: { url: string }) => void): Promise<PluginListenerHandle>
  addListener(eventName: 'closed', fn: () => void): Promise<PluginListenerHandle>
}

const NativeWebContainer = registerPlugin<NativeWebContainerPlugin>('WebContainer')

async function tauriInvoke<T>(cmd: string, args?: Record<string, unknown>): Promise<T> {
  const { invoke } = await import('@tauri-apps/api/core')
  return invoke<T>(cmd, args)
}

// WebView2 creation is asynchronous. Apply layout, visibility and teardown in UI order.
let containerCommands: Promise<unknown> = Promise.resolve()
function controlContainer<T = void>(input: Record<string, unknown>): Promise<T> {
  const result = containerCommands.then(() => tauriInvoke<T>('web_container_control', { input }))
  containerCommands = result.catch(() => undefined)
  return result
}

export function supportsEmbeddedContainer(): boolean {
  return isTauri()
}

export function supportsNativeContainer(): boolean {
  return isNative()
}

export async function openEmbeddedContainer(options: {
  url: string
  title?: string
  bounds: ContainerBounds
  userAgent?: string
  injectJs?: string
}): Promise<void> {
  if (!isTauri()) return
  await controlContainer({
    action: 'open',
    url: options.url,
    title: options.title,
    bounds: options.bounds,
    userAgent: options.userAgent,
    injectJs: options.injectJs,
  })
}

export async function resizeEmbeddedContainer(bounds: ContainerBounds): Promise<void> {
  if (!isTauri()) return
  await controlContainer({ action: 'resize', bounds })
}

export async function hideEmbeddedContainer(): Promise<void> {
  if (!isTauri()) return
  await controlContainer({ action: 'hide' })
}

export async function showEmbeddedContainer(bounds?: ContainerBounds): Promise<void> {
  if (!isTauri()) return
  await controlContainer({ action: 'show', bounds })
}

export async function closeEmbeddedContainer(): Promise<void> {
  if (!isTauri()) return
  await controlContainer({ action: 'close' })
}

export async function navigateEmbeddedContainer(action: 'back' | 'forward' | 'reload'): Promise<void> {
  if (!isTauri()) return
  await controlContainer({ action })
}

export async function captureEmbeddedContainer(): Promise<CapturedContainerPage | null> {
  if (!isTauri()) return null
  const raw = await controlContainer<string | null>({ action: 'capture' })
  if (!raw) return null
  const parsed = JSON.parse(raw) as Partial<CapturedContainerPage>
  return {
    url: typeof parsed.url === 'string' ? parsed.url : '',
    title: typeof parsed.title === 'string' ? parsed.title : '',
    html: typeof parsed.html === 'string' ? parsed.html : '',
    images: Array.isArray(parsed.images) ? parsed.images : [],
    videos: Array.isArray(parsed.videos) ? parsed.videos : [],
  }
}

export async function detachEmbeddedContainer(options?: {
  url?: string
  title?: string
  userAgent?: string
  injectJs?: string
}): Promise<string | null> {
  if (!isTauri()) return null
  return controlContainer<string | null>({
    action: 'detach',
    url: options?.url,
    title: options?.title,
    userAgent: options?.userAgent,
    injectJs: options?.injectJs,
  })
}

export async function openDetachedWindow(options: {
  url: string
  title?: string
  userAgent?: string
  injectJs?: string
}): Promise<void> {
  if (isTauri()) {
    await tauriInvoke('web_container_open_window', {
      url: options.url,
      title: options.title,
      userAgent: options.userAgent,
      injectJs: options.injectJs,
    })
    return
  }
  if (isNative()) {
    await NativeWebContainer.open({
      url: options.url,
      title: options.title,
      userAgent: options.userAgent,
      enableJs: true,
      injectJs: options.injectJs,
    })
    return
  }
  window.open(options.url, '_blank', 'noopener,noreferrer')
}

export async function openNativeContainer(options: {
  url: string
  title?: string
  userAgent?: string
  enableJs?: boolean
  injectJs?: string
}): Promise<void> {
  if (isNative()) {
    await NativeWebContainer.open({ ...options, dark: useUi.getState().theme === 'dark' })
    return
  }
  window.open(options.url, '_blank', 'noopener,noreferrer')
}

export async function clearContainerBrowsingData(): Promise<void> {
  if (isTauri()) {
    await tauriInvoke('web_container_clear_data')
    return
  }
  if (isNative()) {
    await NativeWebContainer.clearData()
  }
}

export interface FetchSubscriptionOptions {
  headerJson?: string
  headers?: Record<string, string>
  method?: 'GET' | 'POST'
  body?: string
  binary?: boolean
}

export async function fetchSubscriptionUrl(
  url: string,
  headerOrOptions?: string | FetchSubscriptionOptions,
): Promise<FetchUrlResponse> {
  const opts: FetchSubscriptionOptions = typeof headerOrOptions === 'string'
    ? { headerJson: headerOrOptions }
    : (headerOrOptions ?? {})
  const headers: Record<string, string> = {
    ...parseSafeHeaders(opts.headerJson),
    ...(opts.headers ?? {}),
  }
  const method = opts.method ?? 'GET'
  const body = opts.body
  const binary = Boolean(opts.binary)

  if (isTauri()) {
    return tauriInvoke<FetchUrlResponse>('rss_fetch_url', { url, headers, method, body, binary })
  }
  if (isNative()) {
    return NativeWebContainer.fetchUrl({ url, headers, method, body })
  }
  const resp = await fetch(url, {
    mode: 'cors',
    headers,
    method,
    body: method === 'POST' ? body : undefined,
  })
  const text = await resp.text()
  return {
    status: resp.status,
    finalUrl: resp.url || url,
    contentType: resp.headers.get('content-type') ?? '',
    body: text,
  }
}

const IMAGE_CACHE = new Map<string, string>()

/** 防盗链图片原生代理回退（带源站 Referer + 自定义请求头 + 系统代理 + 内存缓存） */
export async function fetchSubscriptionImage(
  url: string,
  referer?: string,
  headers?: Record<string, string>,
): Promise<string | null> {
  const headerSig = headers ? JSON.stringify(headers) : ''
  const key = `${url}|${referer ?? ''}|${headerSig}`
  const cached = IMAGE_CACHE.get(key)
  if (cached) return cached

  try {
    let dataUrl: string | null = null
    if (isTauri()) {
      dataUrl = await tauriInvoke<string>('rss_fetch_image', { url, referer, headers })
    } else if (isNative()) {
      const res = await NativeWebContainer.fetchImage({ url, referer })
      dataUrl = res?.dataUrl ?? null
    }
    if (dataUrl) {
      if (IMAGE_CACHE.size >= 160) {
        const first = IMAGE_CACHE.keys().next().value
        if (first) IMAGE_CACHE.delete(first)
      }
      IMAGE_CACHE.set(key, dataUrl)
    }
    return dataUrl
  } catch {
    return null
  }
}

export interface ContainerLoadingEvent {
  loading: boolean
  url: string
}

export async function subscribeContainerEvents(handlers: {
  onLegadoImport?: (event: LegadoImportEvent) => void
  onNav?: (url: string) => void
  onLoading?: (event: ContainerLoadingEvent) => void
  onBlocked?: (event: ContainerBlockedEvent) => void
  onDownload?: (message: string) => void
  onClosed?: () => void
}): Promise<() => void> {
  const cleanups: Array<() => void> = []

  if (isTauri()) {
    const { getCurrentWebview } = await import('@tauri-apps/api/webview')
    const view = getCurrentWebview()
    if (handlers.onLegadoImport) {
      const stop = await view.listen<LegadoImportEvent>('web-container-legado-import', (e) => {
        handlers.onLegadoImport?.(e.payload)
      })
      cleanups.push(stop)
    }
    if (handlers.onNav) {
      const stop = await view.listen<{ url: string }>('web-container-nav', (e) => {
        if (typeof e.payload?.url === 'string') handlers.onNav?.(e.payload.url)
      })
      cleanups.push(stop)
    }
    if (handlers.onLoading) {
      const stop = await view.listen<ContainerLoadingEvent>('web-container-loading', (e) => {
        if (typeof e.payload?.loading === 'boolean') handlers.onLoading?.(e.payload)
      })
      cleanups.push(stop)
    }
    if (handlers.onDownload) {
      const stop = await view.listen<string>('web-container-download', e => handlers.onDownload?.(e.payload))
      cleanups.push(stop)
    }
    if (handlers.onBlocked) {
      const stop = await view.listen<ContainerBlockedEvent>('web-container-blocked', (e) => {
        handlers.onBlocked?.(e.payload)
      })
      cleanups.push(stop)
    }
  } else if (isNative()) {
    if (handlers.onLegadoImport) {
      const handle = await NativeWebContainer.addListener('legadoImport', (e) => handlers.onLegadoImport?.(e))
      cleanups.push(() => { void handle.remove() })
    }
    if (handlers.onNav) {
      const handle = await NativeWebContainer.addListener('nav', (e) => {
        if (typeof e?.url === 'string') handlers.onNav?.(e.url)
      })
      cleanups.push(() => { void handle.remove() })
    }
    if (handlers.onClosed) {
      const handle = await NativeWebContainer.addListener('closed', () => handlers.onClosed?.())
      cleanups.push(() => { void handle.remove() })
    }
  }

  return () => {
    for (const fn of cleanups) {
      try { fn() } catch { /* ignore */ }
    }
  }
}
