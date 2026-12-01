import { CapacitorHttp } from '@capacitor/core'
import { fetch as tauriFetch } from '@tauri-apps/plugin-http'
import { isNative, isTauri } from './native'

export const BROWSER_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36'

/** 网页版跨域兜底：本机小代理（GET http://127.0.0.1:8787/?url=<encodeURIComponent>） */
export const LOCAL_PROXY = 'http://127.0.0.1:8787/?url='

export interface HttpOptions {
  headers?: Record<string, string>
  timeoutMs?: number
  connectTimeoutMs?: number
  cache?: RequestCache
  signal?: AbortSignal
  /** 网页版直连失败后走 LOCAL_PROXY 再试一次（默认关） */
  proxyFallback?: boolean
  /** 状态码前置检查（返回异常前先触发，例如 429 映射） */
  onStatus?: (status: number) => void
  /** 流式下载进度回调（Web / Tauri 生效；total 为 0 表示服务端未返回 Content-Length） */
  onProgress?: (loaded: number, total: number) => void
}

export interface HttpTextResult {
  body: string
  finalUrl: string
  contentType: string
}

export interface HttpBytesResult {
  bytes: ArrayBuffer
  finalUrl: string
  contentType: string
}

export function bytesToBase64(bytes: Uint8Array): string {
  let binary = ''
  const chunk = 0x8000
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk))
  }
  return btoa(binary)
}

export function base64ToBytes(b64: string): Uint8Array {
  const bin = atob(b64)
  const bytes = new Uint8Array(bin.length)
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i)
  return bytes
}

function headerValue(headers: Record<string, string> | undefined, target: string): string {
  if (!headers) return ''
  const hit = Object.keys(headers).find((k) => k.toLowerCase() === target.toLowerCase())
  return hit ? headers[hit] : ''
}

function assertStatus(status: number, ok: boolean, onStatus?: (status: number) => void): void {
  onStatus?.(status)
  if (!ok) throw new Error(`HTTP ${status}`)
}

async function readFetchResponse<T>(
  url: string, opts: HttpOptions, timeoutMs: number, connectTimeoutMs: number,
  read: (response: Response) => Promise<T>,
  postBody?: string,
): Promise<T> {
  opts.signal?.throwIfAborted()
  const tauri = isTauri()
  const ctrl = new AbortController()
  const onAbort = () => ctrl.abort(opts.signal?.reason)
  opts.signal?.addEventListener('abort', onAbort, { once: true })
  const timer = globalThis.setTimeout(() => {
    ctrl.abort(tauri ? undefined : new DOMException('请求超时', 'TimeoutError'))
  }, timeoutMs)
  try {
    const init: RequestInit = postBody === undefined
      ? { headers: opts.headers, signal: ctrl.signal, redirect: 'follow' }
      : { headers: opts.headers, signal: ctrl.signal, method: 'POST', body: postBody, redirect: 'error', credentials: 'omit' }
    const res = tauri
      ? await tauriFetch(url, { ...init, connectTimeout: connectTimeoutMs, maxRedirections: postBody === undefined ? undefined : 0 })
      : await fetch(url, { ...init, cache: opts.cache ?? 'no-store' })
    if (postBody === undefined) assertStatus(res.status, res.ok, opts.onStatus)
    return await read(res)
  } finally {
    globalThis.clearTimeout(timer)
    opts.signal?.removeEventListener('abort', onAbort)
  }
}

async function withProxyFallback<T>(url: string, opts: HttpOptions, run: (target: string) => Promise<T>): Promise<T> {
  try {
    return await run(url)
  } catch (e) {
    opts.signal?.throwIfAborted()
    if (opts.proxyFallback && !isNative() && !isTauri()) {
      try {
        return await run(LOCAL_PROXY + encodeURIComponent(url))
      } catch {
        opts.signal?.throwIfAborted()
        throw e
      }
    }
    throw e
  }
}

export async function httpText(url: string, opts: HttpOptions = {}): Promise<HttpTextResult> {
  const timeoutMs = opts.timeoutMs ?? 20_000
  const connectTimeoutMs = opts.connectTimeoutMs ?? Math.min(timeoutMs, 15_000)
  if (isNative()) {
    opts.signal?.throwIfAborted()
    const res = await CapacitorHttp.get({
      url,
      headers: opts.headers,
      responseType: 'text',
      connectTimeout: connectTimeoutMs,
      readTimeout: timeoutMs,
    })
    opts.signal?.throwIfAborted()
    assertStatus(res.status, res.status < 400, opts.onStatus)
    return {
      body: typeof res.data === 'string' ? res.data : JSON.stringify(res.data ?? ''),
      finalUrl: res.url || url,
      contentType: headerValue(res.headers, 'content-type'),
    }
  }
  return withProxyFallback(url, opts, (target) =>
    readFetchResponse(target, opts, timeoutMs, connectTimeoutMs, async (res) => ({
      body: await res.text(),
      finalUrl: target === url ? res.url || url : url,
      contentType: res.headers.get('content-type') ?? '',
    })),
  )
}

async function readResponseBytes(
  res: Response,
  onProgress?: (loaded: number, total: number) => void,
): Promise<ArrayBuffer> {
  if (!onProgress || !res.body || typeof res.body.getReader !== 'function') {
    const buf = await res.arrayBuffer()
    onProgress?.(buf.byteLength, buf.byteLength)
    return buf
  }
  const contentLen = Number(res.headers.get('content-length'))
  const total = Number.isFinite(contentLen) && contentLen > 0 ? contentLen : 0
  onProgress(0, total)
  const reader = res.body.getReader()
  const chunks: Uint8Array[] = []
  let loaded = 0
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      if (value && value.byteLength > 0) {
        chunks.push(value)
        loaded += value.byteLength
        onProgress(loaded, total)
      }
    }
  } finally {
    reader.releaseLock()
  }
  onProgress(loaded, total || loaded)
  const out = new Uint8Array(loaded)
  let offset = 0
  for (const chunk of chunks) {
    out.set(chunk, offset)
    offset += chunk.byteLength
  }
  return out.buffer
}

export async function httpBytes(url: string, opts: HttpOptions = {}): Promise<HttpBytesResult> {
  const timeoutMs = opts.timeoutMs ?? 60_000
  const connectTimeoutMs = opts.connectTimeoutMs ?? Math.min(timeoutMs, 15_000)
  if (isNative()) {
    opts.signal?.throwIfAborted()
    opts.onProgress?.(0, 0)
    const res = await CapacitorHttp.get({
      url,
      headers: opts.headers,
      responseType: 'arraybuffer',
      connectTimeout: connectTimeoutMs,
      readTimeout: timeoutMs,
    })
    opts.signal?.throwIfAborted()
    assertStatus(res.status, res.status < 400, opts.onStatus)
    const raw = res.data as string | ArrayBuffer
    const bytes = typeof raw === 'string' ? (base64ToBytes(raw).buffer as ArrayBuffer) : raw
    opts.onProgress?.(bytes.byteLength, bytes.byteLength)
    return {
      bytes,
      finalUrl: res.url || url,
      contentType: headerValue(res.headers, 'content-type'),
    }
  }
  return withProxyFallback(url, opts, (target) =>
    readFetchResponse(target, opts, timeoutMs, connectTimeoutMs, async (res) => ({
      bytes: await readResponseBytes(res, opts.onProgress),
      finalUrl: target === url ? res.url || url : url,
      contentType: res.headers.get('content-type') ?? '',
    })),
  )
}

export async function httpJson<T = unknown>(url: string, opts: HttpOptions = {}): Promise<T> {
  const { body } = await httpText(url, opts)
  if (!body.trim()) throw new Error('空响应')
  return JSON.parse(body) as T
}

/** POST 到已配置的服务。不经本地 GET 代理，也不跟随带有密钥的重定向。 */
export async function httpPostJson(url: string, data: object, opts: HttpOptions): Promise<{ status: number; data: unknown }> {
  const headers = { ...opts.headers, 'Content-Type': 'application/json', Accept: 'application/json' }
  const timeoutMs = opts.timeoutMs ?? 30_000
  opts.signal?.throwIfAborted()
  if (isNative()) {
    const res = await CapacitorHttp.post({
      url, headers, data, responseType: 'json', disableRedirects: true,
      connectTimeout: Math.min(timeoutMs, 15_000), readTimeout: timeoutMs,
    })
    opts.signal?.throwIfAborted()
    return { status: res.status, data: res.data }
  }
  return readFetchResponse(url, { ...opts, headers }, timeoutMs, Math.min(timeoutMs, 15_000), async res => ({
    status: res.status,
    data: await res.json().catch(() => null),
  }), JSON.stringify(data))
}
