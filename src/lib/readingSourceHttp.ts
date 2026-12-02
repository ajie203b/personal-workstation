import { Capacitor, registerPlugin } from '@capacitor/core'
import { invoke } from '@tauri-apps/api/core'
import { base64ToBytes } from './http'
import { isTauri } from './native'

const PAGE_LIMIT = 3 * 1024 * 1024
interface NativeSourceResponse { bytes: string; contentType?: string | null }
const android = registerPlugin<{
  request(options: { url: string; body?: string }): Promise<NativeSourceResponse>
}>('ReadingSource')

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

export async function readSourcePage(
  { url, body, charset }: { url: string; body?: string; charset?: string },
  signal?: AbortSignal,
): Promise<string> {
  signal?.throwIfAborted()
  let bytes: Uint8Array
  let contentType = ''
  if (Capacitor.isNativePlatform() || isTauri()) {
    try {
      const result = await withReadingTimeout(signal, 12_000, async () => isTauri()
        ? await invoke<NativeSourceResponse>('reading_source_request', { url, body })
        : await android.request({ url, body }))
      bytes = base64ToBytes(result.bytes)
      contentType = result.contentType ?? ''
    } catch (error) {
      throw error instanceof Error ? error : new Error(String(error))
    }
  } else {
    try {
      bytes = await withReadingTimeout(signal, 10_000, async requestSignal => {
        const response = await fetch(url, {
          method: body ? 'POST' : 'GET', body,
          headers: body ? { 'content-type': 'application/x-www-form-urlencoded' } : undefined,
          signal: requestSignal, credentials: 'omit', referrerPolicy: 'no-referrer', redirect: 'error',
        })
        if (!response.ok) throw new Error('书源请求失败（HTTP ' + response.status + '）')
        contentType = response.headers.get('content-type') ?? ''
        return readLimitedResponse(response, PAGE_LIMIT)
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
  signal?.throwIfAborted()
  const head = new TextDecoder().decode(bytes.subarray(0, 2048))
  const encoding = /charset\s*=\s*["']?([\w-]+)/i.exec(contentType)?.[1] ||
    /charset\s*=\s*["']?([\w-]+)/i.exec(head)?.[1] || charset || 'utf-8'
  try { return new TextDecoder(encoding).decode(bytes) }
  catch { return new TextDecoder().decode(bytes) }
}
