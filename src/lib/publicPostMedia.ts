import { absolutizeUris, extractArticle } from '@/modules/tools/article/articleParse'
import { buildArticleMarkdown } from '@/modules/tools/article/articleMarkdown'
import { sanitizeHtml } from './sanitizeHtml'
import { mediaUrlExtension, mediaKind } from './mediaFormats'
import { mediaUrl, telegramPostPath } from './mediaPlatforms'
import type { ParsedAsset, ParsedMedia } from './mediaParse'

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' ? value as Record<string, unknown> : {}
}

function list(value: unknown): Record<string, unknown>[] {
  return Array.isArray(value) ? value.map(record) : []
}

function string(value: unknown): string {
  return typeof value === 'string' ? value : ''
}

function addAsset(assets: ParsedAsset[], asset: Omit<ParsedAsset, 'filename'>): void {
  if (assets.some(existing => existing.url === asset.url && existing.kind === asset.kind)) return
  const number = assets.filter(existing => existing.kind === asset.kind && existing.label.startsWith(asset.label)).length + 1
  const label = asset.kind === 'image' && asset.label === '图片' ? `图 ${assets.filter(a => a.kind === 'image').length + 1}`
    : number > 1 ? `${asset.label} ${number}` : asset.label
  assets.push({ ...asset, label, filename: '' })
}

function addDocument(media: ParsedMedia, sourceUrl: string, contentHtml: string) {
  if (!contentHtml.trim()) return
  addAsset(media.assets, {
    kind: 'document', url: sourceUrl, label: '正文（Markdown）',
    content: buildArticleMarkdown({
      title: media.title, byline: media.author, sourceUrl,
      capturedAt: Date.now(), contentHtml,
    }),
  })
}

function shortTitle(text: string, fallback: string): string {
  const line = text.trim().split(/\r?\n/, 1)[0].trim()
  return Array.from(line).slice(0, 75).join('') || fallback
}

function xCdnUrl(raw: unknown, host: string): URL | null {
  const url = mediaUrl(string(raw))
  return url?.protocol === 'https:' && url.host === host ? url : null
}

export function xMediaFromEmbed(data: unknown, source: string, id: string): { media: ParsedMedia; missingAttachments: boolean } {
  const post = record(data)
  if (post.id_str !== id) throw new Error('X 帖子无法公开访问，或已被删除')
  const note = record(post.note_tweet)
  const text = string(note.text) || string(post.full_text) || string(post.text)
  const media: ParsedMedia = {
    platform: 'x', title: shortTitle(text, `X 帖子 ${id}`),
    author: string(record(post.user).name), assets: [],
  }
  const addPhoto = (raw: unknown) => {
    const url = xCdnUrl(raw, 'pbs.twimg.com')
    if (!url || !url.pathname.startsWith('/media/')) return
    url.searchParams.set('name', 'orig')
    const extension = mediaUrlExtension(url)
    addAsset(media.assets, { kind: 'image', url: url.href, label: extension === 'gif' ? '动图' : '图片', extension })
  }
  const addVideo = (variants: Record<string, unknown>[], animated: boolean) => {
    const best = variants
      .filter(v => v.content_type === 'video/mp4' || v.type === 'video/mp4')
      .map(v => ({ url: xCdnUrl(v.url ?? v.src, 'video.twimg.com'), bitrate: Number(v.bitrate) || 0 }))
      .filter(v => v.url)
      .sort((a, b) => b.bitrate - a.bitrate)[0]?.url
    if (best) addAsset(media.assets, { kind: 'video', url: best.href, label: animated ? '动图（MP4）' : '视频', extension: 'mp4' })
  }
  const entries = list(post.mediaDetails)
  if (entries.length) {
    for (const item of entries) {
      if (item.type === 'photo') addPhoto(item.media_url_https)
      if (item.type === 'video' || item.type === 'animated_gif') {
        addVideo(list(record(item.video_info).variants), item.type === 'animated_gif')
      }
    }
  } else {
    for (const photo of list(post.photos)) addPhoto(photo.url)
  }
  if (!media.assets.some(asset => asset.kind === 'video')) {
    addVideo(list(record(post.video).variants), record(record(post.video).videoId).type === 'animated_gif')
  }
  media.cover = media.assets.find(asset => asset.kind === 'image')?.url
    ?? xCdnUrl(record(post.video).poster, 'pbs.twimg.com')?.href
  const missingAttachments = media.assets.length < entries.length
    || Boolean(post.video && !media.assets.some(asset => asset.kind === 'video'))
  const caption = document.createElement('div')
  for (const line of text.trim().split(/\r?\n/)) {
    const paragraph = document.createElement('p')
    paragraph.textContent = line
    caption.append(paragraph)
  }
  if (text.trim()) addDocument(media, source, caption.innerHTML)
  if (post.note_tweet && !note.text && !post.full_text) {
    media.note = 'X 的公开嵌入接口仅提供这条长帖的摘要，完整内容请查看原帖'
  }
  return { media, missingAttachments }
}

function telegramCdnUrl(raw: string, source: string): URL | null {
  const url = mediaUrl(raw, source)
  const host = url?.hostname ?? ''
  return url?.protocol === 'https:' && (host.endsWith('.telesco.pe') || host.endsWith('.cdn-telegram.org')) ? url : null
}

export function telegramMediaFromWidget(html: string, source: URL): ParsedMedia {
  const path = telegramPostPath(source)
  const doc = new DOMParser().parseFromString(html, 'text/html')
  const matchesPost = (value?: string | null) => value?.toLowerCase() === path?.toLowerCase()
  const posts = Array.from(doc.querySelectorAll('.tgme_widget_message[data-post]'))
  const post = posts.find(el => matchesPost(el.getAttribute('data-post'))) ?? posts.find(el =>
    Array.from(el.querySelectorAll('.tgme_widget_message_grouped_wrap a[href]')).some(link => {
      const url = mediaUrl(link.getAttribute('href') ?? '', source.href)
      return url?.origin === source.origin && matchesPost(telegramPostPath(url))
    }),
  )
  if (!post) throw new Error('Telegram 消息无法公开访问。请检查频道、群组和消息链接')
  const caption = post.querySelector('.tgme_widget_message_text')
  const media: ParsedMedia = {
    platform: 'telegram', title: shortTitle(caption?.textContent ?? '', `Telegram ${path}`),
    author: post.querySelector('.tgme_widget_message_owner_name')?.textContent?.trim() ?? '',
    assets: [],
  }
  for (const node of post.querySelectorAll('.tgme_widget_message_photo_wrap, video, audio')) {
    const tag = node.tagName.toLowerCase()
    const raw = node.classList.contains('tgme_widget_message_photo_wrap')
      ? /url\(\s*(['"]?)(.*?)\1\s*\)/i.exec(node.getAttribute('style') ?? '')?.[2]
      : node.getAttribute('src') ?? node.querySelector('source[src]')?.getAttribute('src')
    const url = telegramCdnUrl(raw ?? '', source.href)
    if (!url || /\.(?:m3u8|mpd)$/i.test(url.pathname)) continue
    const kind = tag === 'audio' ? 'audio' : tag === 'video' ? 'video' : 'image'
    const extension = mediaUrlExtension(url)
    const animated = extension === 'gif' || Boolean(node.closest('.tgme_widget_message_gif_player'))
    addAsset(media.assets, {
      kind, url: url.href, label: animated ? (kind === 'video' ? '动图（MP4）' : '动图') : { image: '图片', video: '视频', audio: '音频' }[kind],
      extension: extension && mediaKind(extension) === kind ? extension : undefined,
      referer: source.origin,
    })
  }
  media.cover = media.assets.find(asset => asset.kind === 'image')?.url
  if (caption?.textContent?.trim()) {
    absolutizeUris(caption, source.href)
    addDocument(media, source.href, sanitizeHtml(caption.innerHTML))
  }
  if (!media.assets.length) throw new Error('Telegram 公开预览没有提供可下载的正文或附件')
  return media
}

export function directFileMedia(url: URL): ParsedMedia | null {
  const extension = mediaUrlExtension(url)
  if (!extension || extension === 'md') return null
  const kind = mediaKind(extension)
  if (kind === 'document') return null
  let filename = url.pathname.split('/').pop() ?? ''
  try { filename = decodeURIComponent(filename) } catch { /* 保留原路径名 */ }
  return {
    platform: 'web', title: filename.replace(/\.[^.]+$/, '') || url.hostname, author: '',
    assets: [{ kind, url: url.href, filename: '', extension,
      label: extension === 'gif' ? '动图' : { image: '图片', video: '视频', audio: '音频' }[kind] }],
  }
}

export function webArticleMedia(html: string, source: URL, platform: 'web' | 'x'): ParsedMedia {
  const article = extractArticle(html, source.href)
  if (!article.contentHtml) throw new Error(article.hint || '网页没有提供可下载的公开正文')
  const media: ParsedMedia = { platform, title: article.title, author: article.byline, assets: [] }
  const clean = sanitizeHtml(article.contentHtml)
  const doc = new DOMParser().parseFromString(clean, 'text/html')
  for (const img of doc.querySelectorAll('img[src]')) {
    if (/^(?:#|data:)/i.test(img.getAttribute('src') ?? '')) continue
    const url = mediaUrl(img.getAttribute('src') ?? '', source.href)
    if (url) {
      const extension = mediaUrlExtension(url)
      addAsset(media.assets, { kind: 'image', url: url.href, label: extension === 'gif' ? '动图' : '图片', referer: source.origin })
    }
  }
  media.cover = media.assets[0]?.url
  addDocument(media, source.href, clean)
  return media
}
