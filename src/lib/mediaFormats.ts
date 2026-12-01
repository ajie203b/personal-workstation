export const MEDIA_FORMATS = {
  jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', gif: 'image/gif',
  webp: 'image/webp', avif: 'image/avif', bmp: 'image/bmp',
  mp4: 'video/mp4', m4v: 'video/mp4', webm: 'video/webm', mov: 'video/quicktime', mkv: 'video/x-matroska',
  mp3: 'audio/mpeg', m4a: 'audio/mp4', wav: 'audio/wav', ogg: 'audio/ogg',
  opus: 'audio/ogg', flac: 'audio/flac', aac: 'audio/aac',
  md: 'text/markdown',
} as const

export type MediaExtension = keyof typeof MEDIA_FORMATS

export function mediaExtension(value: string): MediaExtension | undefined {
  const ext = /\.([a-z0-9]+)$/i.exec(value)?.[1].toLowerCase()
  if (ext && Object.hasOwn(MEDIA_FORMATS, ext)) return (ext === 'jpeg' ? 'jpg' : ext) as MediaExtension
}

export function mediaUrlExtension(url: URL): MediaExtension | undefined {
  return mediaExtension(url.pathname)
    ?? (url.hostname === 'pbs.twimg.com' ? mediaExtension(`.${url.searchParams.get('format') ?? ''}`) : undefined)
}

export function mediaKind(ext: MediaExtension): 'image' | 'audio' | 'video' | 'document' {
  if (ext === 'md') return 'document'
  if (MEDIA_FORMATS[ext].startsWith('image/')) return 'image'
  return MEDIA_FORMATS[ext].startsWith('audio/') ? 'audio' : 'video'
}
