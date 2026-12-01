import { httpPostJson } from './http'
import { mediaExtension, mediaKind, mediaUrlExtension, type MediaExtension } from './mediaFormats'
import { MEDIA_PLATFORM_NAMES, mediaUrl, type MediaPlatform } from './mediaPlatforms'
import { isNative, isTauri } from './native'
import type { ParsedAsset, ParsedMedia } from './mediaParse'

export interface CobaltConfig {
  endpoint: string
  apiKey?: string
}

const LOOPBACK = new Set(['localhost', '127.0.0.1', '[::1]'])

export function cobaltEndpoint(value: string): string {
  const url = mediaUrl(value.trim())
  if (!url || url.search || url.hash || (url.protocol !== 'https:' && !LOOPBACK.has(url.hostname))) {
    throw new Error('请输入 Cobalt API 的 HTTPS 地址，本机实例可用 HTTP')
  }
  return url.href
}

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' ? value as Record<string, unknown> : {}
}

function string(value: unknown): string {
  return typeof value === 'string' ? value : ''
}

function downloadUrl(value: unknown, endpoint: string): URL | null {
  const url = mediaUrl(string(value))
  if (!url || /\.(?:m3u8|mpd)$/i.test(url.pathname)) return null
  return url.origin === new URL(endpoint).origin || (url.protocol === 'https:' && !LOOPBACK.has(url.hostname)) ? url : null
}

function readAsset(value: unknown, endpoint: string, filename: string, fallback: MediaExtension, animated = false): ParsedAsset | null {
  const url = downloadUrl(value, endpoint)
  if (!url) return null
  const format = mediaExtension(filename) ?? mediaUrlExtension(url) ?? fallback
  const kind = mediaKind(format)
  if (kind === 'document') return null
  const label = animated && kind === 'video' ? '动图（视频格式）'
    : animated || format === 'gif' ? '动图'
      : { image: '图片', video: '视频', audio: '音频' }[kind]
  return { kind, label, url: url.href, filename: '', extension: format }
}

function cobaltError(code: string, status: number): string {
  if (status === 401 || /auth.*(?:missing|invalid)/.test(code)) return 'Cobalt 需要有效的 API 密钥，请检查解析服务设置'
  if (status === 403) return 'Cobalt 拒绝了请求，请检查实例权限和 API 密钥'
  if (status === 429) return 'Cobalt 请求过于频繁，请稍后再试'
  if (/content.*(?:private|unavailable|age)/.test(code)) return '该帖子无法公开访问，或已被删除'
  if (/unsupported|disabled|not-supported/.test(code)) return '此 Cobalt 实例暂不支持该平台或链接形式'
  return `Cobalt 解析失败${/^[a-z][a-z0-9._-]{0,100}$/i.test(code) ? `（${code}）` : `（HTTP ${status}）`}`
}

export async function parseWithCobalt(
  source: string, platform: MediaPlatform, config: CobaltConfig | undefined, audioOnly = false, signal?: AbortSignal,
): Promise<ParsedMedia> {
  if (!config?.endpoint.trim()) throw new Error(`解析 ${MEDIA_PLATFORM_NAMES[platform]} 需要在「扩展解析服务」中配置 Cobalt API 地址`)
  const endpoint = cobaltEndpoint(config.endpoint)
  const apiKey = config.apiKey?.trim()
  const { status, data } = await httpPostJson(endpoint, {
    url: source, downloadMode: audioOnly ? 'audio' : 'auto', localProcessing: 'disabled',
  }, { headers: apiKey ? { Authorization: `Api-Key ${apiKey}` } : undefined, signal }).catch(error => {
    if (signal?.aborted) throw error
    throw new Error(isNative() || isTauri()
      ? '无法连接 Cobalt，请检查实例地址和网络'
      : '无法连接 Cobalt，请检查实例地址和网页版跨域设置')
  })
  const result = record(data)
  if (status < 200 || status >= 300 || result.status === 'error') {
    throw new Error(cobaltError(string(record(result.error).code), status))
  }
  const assets: ParsedAsset[] = []
  const filename = string(result.filename)
  const fallback = audioOnly || platform === 'soundcloud' ? 'mp3' : 'mp4'
  if (result.status === 'tunnel' || result.status === 'redirect') {
    const asset = readAsset(result.url, endpoint, filename, fallback)
    if (asset) assets.push(asset)
  } else if (result.status === 'picker' && Array.isArray(result.picker)) {
    for (const entry of result.picker) {
      const item = record(entry)
      const format = item.type === 'photo' ? 'jpg' : item.type === 'video' ? 'mp4' : item.type === 'gif' ? 'gif' : null
      if (!format) continue
      const asset = readAsset(item.url, endpoint, '', format, item.type === 'gif')
      if (asset && !assets.some(existing => existing.url === asset.url)) assets.push(asset)
    }
    const labels = new Map<string, number>()
    for (const asset of assets) {
      const number = (labels.get(asset.label) ?? 0) + 1
      labels.set(asset.label, number)
      asset.label = `${asset.label} ${number}`
    }
    const audio = readAsset(result.audio, endpoint, string(result.audioFilename), 'mp3')
    if (audio?.kind === 'audio' && !assets.some(asset => asset.url === audio.url)) assets.push({ ...audio, label: '背景音乐' })
  } else if (result.status === 'local-processing') {
    throw new Error('此 Cobalt 实例要求在客户端合流，请改用支持服务端处理的实例')
  }
  if (!assets.length) throw new Error('Cobalt 没有返回可下载的素材')
  return {
    platform, title: filename.replace(/\.[a-z0-9]+$/i, '').trim() || `${MEDIA_PLATFORM_NAMES[platform]} 帖子`,
    author: '', assets, cover: assets.find(asset => asset.kind === 'image')?.url,
    note: '由已配置的 Cobalt 实例解析，下载链接可能会过期',
  }
}
