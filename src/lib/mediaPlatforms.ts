const PLATFORM_DOMAINS = {
  douyin: ['douyin.com', 'iesdouyin.com', 'amemv.com', 'douyinvod.com'],
  bilibili: ['bilibili.com', 'b23.tv', 'bili2233.cn', 'acg.tv', 'bili22.cn', 'bili23.cn', 'bili33.cn'],
  x: ['x.com', 'twitter.com'],
  telegram: ['t.me', 'telegram.me', 'telegram.dog'],
  youtube: ['youtube.com', 'youtu.be'],
  tiktok: ['tiktok.com'],
  instagram: ['instagram.com'],
  facebook: ['facebook.com', 'fb.watch'],
  reddit: ['reddit.com', 'redd.it'],
  bluesky: ['bsky.app'],
  pinterest: ['pinterest.com', 'pin.it'],
  twitch: ['twitch.tv'],
  vimeo: ['vimeo.com'],
  soundcloud: ['soundcloud.com'],
  dailymotion: ['dailymotion.com', 'dai.ly'],
  tumblr: ['tumblr.com'],
  streamable: ['streamable.com'],
} as const

export type MediaPlatform = keyof typeof PLATFORM_DOMAINS | 'web'

export const MEDIA_PLATFORM_NAMES: Record<MediaPlatform, string> = {
  douyin: '抖音', bilibili: 'B站', x: 'X', telegram: 'Telegram', youtube: 'YouTube',
  tiktok: 'TikTok', instagram: 'Instagram', facebook: 'Facebook', reddit: 'Reddit',
  bluesky: 'Bluesky', pinterest: 'Pinterest', twitch: 'Twitch', vimeo: 'Vimeo',
  soundcloud: 'SoundCloud', dailymotion: 'Dailymotion', tumblr: 'Tumblr',
  streamable: 'Streamable', web: '网页',
}

export function mediaUrl(value: string, base?: string): URL | null {
  if (!value.trim()) return null
  try {
    const url = new URL(value, base)
    return /^(https?):$/.test(url.protocol) && !url.username && !url.password ? url : null
  } catch {
    return null
  }
}

export function telegramPostPath(url: URL): string | undefined {
  const match = /^\/(?:s\/)?([a-zA-Z][a-zA-Z0-9_]{0,31})\/(\d+)(?:\/(\d+))?\/?$/.exec(url.pathname)
  if (match && !/^(c|joinchat|addlist)$/i.test(match[1])) return `${match[1]}/${match[3] ?? match[2]}`
}

export function xStatusId(url: URL): string | undefined {
  return /^\/(?:[\w]+|i\/web)\/status\/(\d{1,25})(?:\/|$)/i.exec(url.pathname)?.[1]
}

export function detectPlatform(value: string): MediaPlatform | null {
  const url = mediaUrl(value)
  if (!url) return null
  const platform = mediaPlatformByHost(url)
  if (platform === 'telegram' && !telegramPostPath(url)) return null
  if (platform === 'x' && !xStatusId(url) && !/^\/i\/article\/\d+\/?$/.test(url.pathname)) return null
  return platform
}

export function mediaPlatformByHost(url: URL): MediaPlatform | null {
  for (const [platform, domains] of Object.entries(PLATFORM_DOMAINS)) {
    if (domains.some(domain => url.hostname === domain || url.hostname.endsWith(`.${domain}`))) return platform as MediaPlatform
  }
  return null
}

const bareDomains = Object.values(PLATFORM_DOMAINS).flat().map(domain => domain.replace('.', '\\.')).join('|')
const bareUrlPattern = new RegExp(`(?:^|[\\s，。；！？、：（(【])((?:[\\w-]+\\.)*(?:${bareDomains})(?::\\d+)?/[^\\s<>"'，。；！？、）)】]+)`, 'i')

export function extractBareMediaUrl(text: string): string | null {
  const match = bareUrlPattern.exec(text)
  return match ? `https://${match[1].replace(/[,.;!?\]》」』]+$/, '')}` : null
}
