import { Capacitor, registerPlugin } from '@capacitor/core'
import { invoke } from '@tauri-apps/api/core'
import { base64ToBytes } from './http'
import { isTauri } from './native'

const PAGE_LIMIT = 3 * 1024 * 1024

interface NativeSourceResponse {
  bytes: string
  contentType?: string | null
  finalUrl?: string | null
}

const android = registerPlugin<{
  request(options: { url: string; body?: string; headers?: Record<string, string> }): Promise<NativeSourceResponse>
}>('ReadingSource')

export interface SourcePageRequest {
  url: string
  body?: string
  charset?: string
  headers?: Record<string, string>
  httpFallback?: boolean
}

export interface SourcePageResponse {
  body: string
  finalUrl: string
  contentType: string
}

export async function readLimitedResponse(response: Response, limit: number): Promise<Uint8Array<ArrayBuffer>> {
  if (Number(response.headers.get('content-length')) > limit) throw new Error('网络响应过大')
  const reader = response.body?.getReader()
  if (!reader) throw new Error('没有收到网络数据')
  let total = 0
  const parts: Uint8Array[] = []
  try {
    while (true) {
      const chunk = await reader.read()
      if (chunk.done) break
      total += chunk.value.length
      if (total > limit) throw new Error('网络响应过大')
      parts.push(chunk.value)
    }
  } finally {
    void reader.cancel().catch(() => undefined)
    reader.releaseLock()
  }
  const bytes = new Uint8Array(total)
  let offset = 0
  for (const part of parts) {
    bytes.set(part, offset)
    offset += part.length
  }
  return bytes
}

export async function withReadingTimeout<T>(
  signal: AbortSignal | undefined, ms: number, run: (signal: AbortSignal) => Promise<T>,
): Promise<T> {
  signal?.throwIfAborted()
  const controller = new AbortController()
  const abort = () => controller.abort(signal?.reason)
  signal?.addEventListener('abort', abort, { once: true })
  const timer = setTimeout(() => controller.abort(new Error('书源请求超时')), ms)
  const cancelled = new Promise<never>((_, reject) => {
    controller.signal.addEventListener('abort', () => reject(controller.signal.reason), { once: true })
  })
  try {
    // 原生插件的请求本身未必响应 AbortSignal；先结束界面等待，避免一个死请求占住整轮搜索。
    return await Promise.race([run(controller.signal), cancelled])
  } finally {
    clearTimeout(timer)
    signal?.removeEventListener('abort', abort)
  }
}

async function fetchRawPage(
  { url, body, headers }: SourcePageRequest,
  signal?: AbortSignal,
): Promise<{ bytes: Uint8Array; contentType: string; finalUrl: string }> {
  signal?.throwIfAborted()
  if (Capacitor.isNativePlatform() || isTauri()) {
    try {
      const result = await withReadingTimeout(signal, 12_000, async () => isTauri()
        ? await invoke<NativeSourceResponse>('reading_source_request', { url, body, headers })
        : await android.request({ url, body, headers }))
      return {
        bytes: base64ToBytes(result.bytes),
        contentType: result.contentType ?? '',
        finalUrl: result.finalUrl || url,
      }
    } catch (error) {
      throw error instanceof Error ? error : new Error(String(error))
    }
  }
  try {
    return await withReadingTimeout(signal, 10_000, async requestSignal => {
      const fetchHeaders: Record<string, string> = {}
      if (headers) {
        for (const [key, value] of Object.entries(headers)) {
          const lower = key.toLowerCase()
          if (lower === 'accept' || lower === 'accept-language' || lower === 'content-type' || lower === 'x-requested-with') {
            fetchHeaders[lower] = value
          }
        }
      }
      if (body && !fetchHeaders['content-type']) {
        fetchHeaders['content-type'] = 'application/x-www-form-urlencoded'
      }
      const response = await fetch(url, {
        method: body ? 'POST' : 'GET',
        body,
        headers: Object.keys(fetchHeaders).length ? fetchHeaders : undefined,
        signal: requestSignal,
        credentials: 'omit',
        referrerPolicy: 'no-referrer',
        redirect: 'follow',
      })
      if (!response.ok) throw new Error('书源请求失败（HTTP ' + response.status + '）')
      const contentType = response.headers.get('content-type') ?? ''
      const bytes = await readLimitedResponse(response, PAGE_LIMIT)
      return { bytes, contentType, finalUrl: response.url || url }
    })
  } catch (error) {
    if (error instanceof TypeError && !signal?.aborted) {
      // Node 的实时筛选会保留底层 DNS/TLS 原因；浏览器通常没有 cause，只能提示跨域限制。
      if (error.cause) throw new Error(`书源连接失败：${String(error.cause)}`, { cause: error })
      throw new Error('书源网页无法直连，可尝试桌面版或安卓版')
    }
    throw error
  }
}

function decodePageBytes(bytes: Uint8Array, contentType: string, charset?: string): string {
  const head = new TextDecoder().decode(bytes.subarray(0, 2048))
  const encoding = /charset\s*=\s*["']?([\w-]+)/i.exec(contentType)?.[1]
    || /<meta[^>]+charset\s*=\s*["']?([\w-]+)/i.exec(head)?.[1]
    || /charset\s*=\s*["']?([\w-]+)/i.exec(head)?.[1]
    || charset
    || 'utf-8'
  try { return new TextDecoder(encoding).decode(bytes) }
  catch { return new TextDecoder().decode(bytes) }
}

function isTlsOrConnectFailure(error: unknown): boolean {
  const text = String(error instanceof Error ? error.message : error).toLowerCase()
  return /tls|ssl|cert|handshake|安全连接|connection|connect|reset|refused|eof|socket|书源连接失败/.test(text)
}

export async function readSourcePageWithMeta(
  req: SourcePageRequest,
  signal?: AbortSignal,
): Promise<SourcePageResponse> {
  try {
    const raw = await fetchRawPage(req, signal)
    signal?.throwIfAborted()
    return {
      body: decodePageBytes(raw.bytes, raw.contentType, req.charset),
      finalUrl: raw.finalUrl,
      contentType: raw.contentType,
    }
  } catch (error) {
    signal?.throwIfAborted()
    if (req.httpFallback && req.url.startsWith('https://') && isTlsOrConnectFailure(error)) {
      const httpReq = { ...req, url: 'http://' + req.url.slice('https://'.length), httpFallback: false }
      const raw = await fetchRawPage(httpReq, signal)
      signal?.throwIfAborted()
      return {
        body: decodePageBytes(raw.bytes, raw.contentType, req.charset),
        finalUrl: raw.finalUrl,
        contentType: raw.contentType,
      }
    }
    throw error
  }
}

export async function readSourcePage(
  req: SourcePageRequest,
  signal?: AbortSignal,
): Promise<string> {
  return (await readSourcePageWithMeta(req, signal)).body
}
