import TurndownService from 'turndown'
import { gfm } from 'turndown-plugin-gfm'
import { db, type Doc } from '@/db/db'
import { importDoc, saveMarkdownDoc, updateDocMeta } from '@/db/docs'
import { createFolder, setDocFolder } from '@/db/folders'
import { mapWithConcurrency } from '@/lib/concurrency'
import { fileToDataUrl } from '@/lib/image'
import { isNative, isTauri } from '@/lib/native'
import { sanitizeHtml, sanitizeHtmlBody } from '@/lib/sanitizeHtml'
import { buildArticleEpub, dataUrlToBytes } from '@/modules/tools/article/articleEpub'
import { localizeImages } from '@/modules/tools/article/articleImages'
import { buildArticleMarkdown, formatCapturedAt } from '@/modules/tools/article/articleMarkdown'
import { stripDuplicateLeadingHeading } from '@/modules/tools/article/articleParse'
import { fetchSubscriptionImage, type CapturedContainerImage, type CapturedContainerVideo } from './containerBridge'
import type { RssSource } from './types'

export type SaveContentMode = 'article' | 'novel' | 'images' | 'video'

export interface ExtractedPageMedia {
  images: CapturedContainerImage[]
  videos: CapturedContainerVideo[]
}

export interface NovelChapterContent {
  title: string
  contentHtml: string
}

export interface VideoBlockPayload {
  src: string
  poster?: string
  title?: string
  kind: 'direct' | 'hls' | 'embed'
  pageUrl?: string
  sourceId?: string
  sourceName?: string
  referer?: string
}

const ARCHIVE_ROOT_NAME = '源收藏'
const XHTML_NS = 'http://www.w3.org/1999/xhtml'

export function safeDocFileName(name: string, fallback = '源收藏'): string {
  return name.replace(/[<>:"/\\|?*\u0000-\u001f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 64) || fallback
}

function resolveHttpUrl(raw: string, baseUrl: string): string {
  const trimmed = raw.trim()
  if (!trimmed) return ''
  if (/^data:image\//i.test(trimmed)) return trimmed
  try {
    const resolved = new URL(trimmed, baseUrl || undefined).href
    return /^https?:\/\//i.test(resolved) ? resolved : ''
  } catch {
    return ''
  }
}

const LAZY_IMG_ATTRS = [
  'z-image-loader-url',
  'data-original',
  'data-hi-res-src',
  'data-full-src',
  'data-big-src',
  'data-origin',
  'data-actualsrc',
  'data-src',
  'data-lazy-src',
  'data-lazy',
  'data-echo',
  'data-url',
  'data-img',
  'data-ks-lazyload',
  'lay-src',
]

function isPlaceholderImage(raw: string): boolean {
  const s = raw.trim()
  if (!s) return true
  return /(?:loading|placeholder|blank|spacer|transparent|1x1)\.(?:gif|png|svg|webp)(?:[?#]|$)/i.test(s)
    || /\/images\/loading/i.test(s)
    || /^data:image\/gif;base64,R0lGODlhAQAB/i.test(s)
}

function pickBestSrcset(raw: string | null): string {
  if (!raw?.trim()) return ''
  let bestUrl = ''
  let bestScore = -1
  for (const part of raw.split(',')) {
    const tokens = part.trim().split(/\s+/)
    const url = tokens[0] ?? ''
    if (!url) continue
    const desc = tokens[1] ?? ''
    const num = Number.parseFloat(desc) || 1
    const score = desc.endsWith('w') ? num : desc.endsWith('x') ? num * 1000 : 1
    if (score >= bestScore) {
      bestScore = score
      bestUrl = url
    }
  }
  return bestUrl
}

function getBestImgSrcFromElement(img: Element): string {
  for (const attr of LAZY_IMG_ATTRS) {
    const val = img.getAttribute(attr)?.trim()
    if (val && !isPlaceholderImage(val)) return val
  }
  const fromSrcset = pickBestSrcset(img.getAttribute('data-srcset') || img.getAttribute('srcset'))
  if (fromSrcset && !isPlaceholderImage(fromSrcset)) return fromSrcset
  const fallback = img.getAttribute('src')?.trim() ?? ''
  return isPlaceholderImage(fallback) ? '' : fallback
}

export function classifyVideoUrl(url: string, mimeType = ''): 'direct' | 'hls' | 'embed' {
  const lower = url.toLowerCase()
  const type = mimeType.toLowerCase()
  if (/\.m3u8(?:[?#]|$)/i.test(lower) || type.includes('mpegurl')) return 'hls'
  if (/\.(?:mp4|webm|ogg|mov|m4v)(?:[?#]|$)/i.test(lower) || type.startsWith('video/')) return 'direct'
  return 'embed'
}

/** 从正文/原始 HTML 中深度提取去重后的图片与视频列表（支持懒加载、背景图、HLS/脚本内嵌视频等） */
export function extractMediaFromHtml(html: string, baseUrl: string): ExtractedPageMedia {
  if (!html.trim()) return { images: [], videos: [] }
  const doc = new DOMParser().parseFromString(html, 'text/html')

  const seenImg = new Set<string>()
  const images: CapturedContainerImage[] = []
  const pushImage = (raw: string, alt = '') => {
    const src = resolveHttpUrl(raw, baseUrl)
    if (!src || isPlaceholderImage(src) || seenImg.has(src)) return
    seenImg.add(src)
    images.push({ src, alt: alt.trim().slice(0, 120) })
  }

  for (const img of Array.from(doc.querySelectorAll('img'))) {
    const alt = img.getAttribute('alt') || img.getAttribute('title') || ''
    const parentA = img.closest('a[href]')
    const aHref = parentA?.getAttribute('href')?.trim() ?? ''
    if (aHref && /\.(?:jpe?g|png|webp|avif|gif|bmp)(?:[?#]|$)/i.test(aHref)) {
      pushImage(aHref, alt)
    }
    const raw = getBestImgSrcFromElement(img)
    if (raw) pushImage(raw, alt)
  }

  for (const source of Array.from(doc.querySelectorAll('picture source'))) {
    const best = pickBestSrcset(source.getAttribute('data-srcset') || source.getAttribute('srcset'))
    if (best) pushImage(best)
  }

  for (const el of Array.from(doc.querySelectorAll('[style*="background"], [data-bg], [data-background]'))) {
    const dataBg = el.getAttribute('data-bg') || el.getAttribute('data-background') || ''
    if (dataBg) pushImage(dataBg, el.getAttribute('title') || '')
    const st = el.getAttribute('style') || ''
    const bgMatch = st.match(/url\(\s*['"]?([^'")\s]+)['"]?\s*\)/i)
    if (bgMatch) pushImage(bgMatch[1], el.getAttribute('title') || '')
  }

  for (const link of Array.from(doc.querySelectorAll('a[href]'))) {
    const href = link.getAttribute('href')?.trim() || ''
    if (/\.(?:jpe?g|png|webp|avif|gif|bmp)(?:[?#]|$)/i.test(href)) {
      pushImage(href, link.getAttribute('title') || link.textContent || '')
    }
  }

  let defaultPoster = ''
  const ogImg = doc.querySelector('meta[property="og:image"], meta[name="twitter:image"]')?.getAttribute('content') || ''
  if (ogImg) defaultPoster = resolveHttpUrl(ogImg, baseUrl)

  const seenVid = new Set<string>()
  const videos: CapturedContainerVideo[] = []
  const pushVideo = (rawSrc: string, rawPoster = '', mime = '', forcedKind?: 'direct' | 'hls' | 'embed') => {
    const cleaned = rawSrc.replace(/\\\//g, '/').replace(/\\u0026/gi, '&').replace(/&amp;/g, '&').trim()
    const src = resolveHttpUrl(cleaned, baseUrl)
    if (!src || !/^https?:\/\//i.test(src) || seenVid.has(src)) return
    if (/\.(?:js|css|json|jpe?g|png|webp|gif|svg|woff2?)(?:[?#]|$)/i.test(src)) return
    seenVid.add(src)
    const poster = resolveHttpUrl(rawPoster || defaultPoster, baseUrl)
    videos.push({
      src,
      poster: poster || undefined,
      kind: forcedKind ?? classifyVideoUrl(src, mime),
    })
  }

  for (const video of Array.from(doc.querySelectorAll('video'))) {
    const poster = video.getAttribute('poster') || video.getAttribute('data-poster') || ''
    for (const attr of ['data-src', 'data-url', 'data-fallback', 'data-hls', 'data-video', 'src']) {
      const val = video.getAttribute(attr)
      if (val) pushVideo(val, poster)
    }
    for (const source of Array.from(video.querySelectorAll('source'))) {
      const s = source.getAttribute('data-src') || source.getAttribute('src') || ''
      const t = source.getAttribute('type') || ''
      if (s) pushVideo(s, poster, t)
    }
  }

  for (const el of Array.from(doc.querySelectorAll('#video-player[data-src], [data-video-url], [data-play-url], [data-hls-url], [data-svf-video], [data-inline-videos], [data-src*=".m3u8"], [data-src*=".mp4"]'))) {
    const p = el.getAttribute('data-poster') || ''
    for (const attr of ['data-src', 'data-video-url', 'data-play-url', 'data-hls-url', 'data-fallback']) {
      const val = el.getAttribute(attr)
      if (val) pushVideo(val, p)
    }
    const inlineRaw = el.getAttribute('data-inline-videos')
    if (inlineRaw) {
      try {
        const arr = JSON.parse(inlineRaw) as Array<{ src?: string; poster?: string }>
        if (Array.isArray(arr)) {
          for (const item of arr) {
            if (item?.src) pushVideo(item.src, item.poster || p)
          }
        }
      } catch { /* ignore */ }
    }
  }

  for (const meta of Array.from(doc.querySelectorAll('meta[property^="og:video"], meta[itemprop="contentUrl"]'))) {
    const content = meta.getAttribute('content') || ''
    if (content) pushVideo(content)
  }

  for (const sc of Array.from(doc.querySelectorAll('script'))) {
    const txt = sc.textContent || ''
    if (!txt || txt.length > 400_000) continue
    if (sc.id === 'ai-playback-data') {
      try {
        const parsed = JSON.parse(txt) as { episodes?: string[]; fullUrl?: string }
        const eps = Array.isArray(parsed.episodes) && parsed.episodes.length
          ? parsed.episodes
          : typeof parsed.fullUrl === 'string'
            ? parsed.fullUrl.split('#')
            : []
        for (const ep of eps) if (ep) pushVideo(ep)
      } catch { /* ignore */ }
    }
    if ((sc.getAttribute('type') || '').toLowerCase() === 'application/ld+json') {
      try {
        const parsed = JSON.parse(txt) as unknown
        const items = Array.isArray(parsed) ? parsed : [parsed]
        for (const it of items) {
          if (!it || typeof it !== 'object') continue
          const obj = it as { contentUrl?: unknown; embedUrl?: unknown; thumbnailUrl?: unknown }
          const thumb = typeof obj.thumbnailUrl === 'string' ? obj.thumbnailUrl : ''
          if (typeof obj.contentUrl === 'string') pushVideo(obj.contentUrl, thumb)
          if (typeof obj.embedUrl === 'string') pushVideo(obj.embedUrl, thumb, '', 'embed')
        }
      } catch { /* ignore */ }
    }
    const epsMatch = txt.match(/\bEPS\s*=\s*(\[[\s\S]{1,12000}?\])/)
    if (epsMatch) {
      try {
        const eps = JSON.parse(epsMatch[1]) as unknown[]
        if (Array.isArray(eps)) {
          for (const ep of eps) if (typeof ep === 'string') pushVideo(ep)
        }
      } catch { /* ignore */ }
    }
    const vcMatch = txt.match(/window\.videoConfig\s*=\s*(\{[\s\S]{1,4000}?\})\s*;/)
    if (vcMatch) {
      try {
        const vc = JSON.parse(vcMatch[1]) as { url?: unknown; img?: unknown }
        if (typeof vc.img === 'string' && !defaultPoster) defaultPoster = resolveHttpUrl(vc.img, baseUrl)
        if (typeof vc.url === 'string') pushVideo(vc.url, typeof vc.img === 'string' ? vc.img : '')
      } catch { /* ignore */ }
    }
    const paMatch = txt.match(/player_aaaa\s*=\s*(\{[\s\S]{10,4000}?\})/)
    if (paMatch) {
      try {
        const obj = JSON.parse(paMatch[1]) as { url?: unknown; encrypt?: unknown }
        if (typeof obj.url === 'string' && obj.url.trim()) {
          let u = obj.url.trim()
          if (obj.encrypt === 1 || obj.encrypt === '1') {
            try { u = decodeURIComponent(u) } catch { /* ignore */ }
          } else if (obj.encrypt === 2 || obj.encrypt === '2') {
            try { u = decodeURIComponent(atob(u)) } catch { /* ignore */ }
          }
          pushVideo(u)
        }
      } catch { /* ignore */ }
    }
    const urlRe = /["'](https?:\\?\/\\?\/[^"'\s<>]+\.(?:m3u8|mp4|webm|mov|m4v)(?:\?[^"'\s<>]*)?)["']/gi
    let m: RegExpExecArray | null
    while ((m = urlRe.exec(txt)) !== null) {
      pushVideo(m[1])
      if (videos.length >= 40) break
    }
  }

  for (const frame of Array.from(doc.querySelectorAll('iframe'))) {
    const src = frame.getAttribute('data-src') || frame.getAttribute('src') || ''
    if (/(?:player|video|embed|play|m3u8|mp4|dplayer|artplayer|hls|vod|stream|bilibili|youtube|vimeo|iqiyi|youku)/i.test(src)) {
      pushVideo(src, '', '', 'embed')
    }
  }

  for (const link of Array.from(doc.querySelectorAll('a[href]'))) {
    const href = link.getAttribute('href') || ''
    if (/\.(?:mp4|m3u8|webm|mov|m4v)(?:[?#]|$)/i.test(href)) {
      pushVideo(href)
    }
  }

  if (images.length === 0 && defaultPoster) {
    pushImage(defaultPoster)
  }

  return { images, videos }
}

async function compressDataUrlIfLarge(dataUrl: string): Promise<string> {
  if (dataUrl.length <= 420_000) return dataUrl
  const decoded = dataUrlToBytes(dataUrl)
  if (!decoded || decoded.mime === 'image/gif' || decoded.mime === 'image/svg+xml') return dataUrl
  try {
    const file = new File([decoded.bytes.slice()], 'img', { type: decoded.mime })
    return await fileToDataUrl(file, 1600)
  } catch {
    return dataUrl
  }
}

async function fetchImageAsDataUrl(
  url: string,
  referer: string,
  headers?: Record<string, string>,
): Promise<string | null> {
  if (/^data:image\//i.test(url)) return compressDataUrlIfLarge(url)
  if (isTauri() || isNative()) {
    const proxied = await fetchSubscriptionImage(url, referer, headers)
    if (proxied) return compressDataUrlIfLarge(proxied)
  }
  const single = await localizeImages(`<img src="${url.replace(/"/g, '&quot;')}">`, { referer, concurrency: 1 })
  if (single.ok > 0) {
    const doc = new DOMParser().parseFromString(single.html, 'text/html')
    const dataUrl = doc.querySelector('img')?.getAttribute('src') ?? ''
    if (/^data:image\//i.test(dataUrl)) return dataUrl
  }
  return null
}

/** 将正文 HTML 中的外链图片经订阅源原生代理（带 Referer 与自定义头）离线内嵌 */
export async function localizeHtmlImagesForSource(
  html: string,
  referer: string,
  onProgress?: (done: number, total: number) => void,
  headers?: Record<string, string>,
): Promise<{ html: string; total: number; ok: number; failed: number }> {
  const doc = new DOMParser().parseFromString(html, 'text/html')
  const imgs = Array.from(doc.querySelectorAll('img'))
  const urls = new Set<string>()
  for (const img of imgs) {
    const raw = getBestImgSrcFromElement(img)
    const resolved = resolveHttpUrl(raw, referer)
    if (resolved) {
      img.setAttribute('src', resolved)
      if (/^https?:\/\//i.test(resolved)) urls.add(resolved)
    }
  }
  const list = [...urls]
  if (!list.length) return { html: doc.body.innerHTML, total: 0, ok: 0, failed: 0 }

  const byUrl = new Map<string, string>()
  let done = 0
  let failed = 0
  await mapWithConcurrency(list, 4, async (url) => {
    const dataUrl = await fetchImageAsDataUrl(url, referer, headers)
    if (dataUrl) byUrl.set(url, dataUrl)
    else failed++
    done++
    onProgress?.(done, list.length)
  })

  for (const img of imgs) {
    const src = img.getAttribute('src') ?? ''
    const dataUrl = byUrl.get(src)
    if (dataUrl) {
      img.setAttribute('src', dataUrl)
      img.removeAttribute('srcset')
    }
  }

  return { html: doc.body.innerHTML, total: list.length, ok: byUrl.size, failed }
}

function escapeXml(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;')
}

function extOfMime(mime: string): string {
  const map: Record<string, string> = {
    'image/jpeg': 'jpg',
    'image/png': 'png',
    'image/gif': 'gif',
    'image/webp': 'webp',
    'image/avif': 'avif',
    'image/bmp': 'bmp',
    'image/svg+xml': 'svg',
  }
  return map[mime] ?? 'img'
}

/** 打包多章节小说为标准 EPUB 3（带完整分章目录与内嵌图片） */
export async function buildMultiChapterEpub(input: {
  title: string
  author?: string
  sourceUrl?: string
  sourceName?: string
  capturedAt: number
  chapters: NovelChapterContent[]
}): Promise<Blob> {
  const JSZip = (await import('jszip')).default
  const zip = new JSZip()
  const title = input.title.trim() || '未命名小说'

  zip.file('mimetype', 'application/epub+zip', { compression: 'STORE' })
  zip.file(
    'META-INF/container.xml',
    `<?xml version="1.0" encoding="utf-8"?>
<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">
  <rootfiles>
    <rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/>
  </rootfiles>
</container>`,
  )

  zip.file(
    'OEBPS/style.css',
    `body { font-family: "Noto Serif SC", "Songti SC", Georgia, serif; line-height: 1.9; margin: 1.2em; }
h1 { font-size: 1.45em; line-height: 1.4; margin: 0 0 0.8em; }
h2 { font-size: 1.2em; line-height: 1.45; margin: 1.3em 0 0.5em; }
p { margin: 0.7em 0; text-indent: 2em; }
p.meta { text-indent: 0; opacity: 0.72; font-size: 0.85em; word-break: break-all; }
img { max-width: 100%; height: auto; display: block; margin: 0.85em auto; border-radius: 6px; }
hr { border: 0; border-top: 1px solid #d4d4d8; margin: 1em 0; }`,
  )

  const manifestImages: Array<{ id: string; href: string; mime: string }> = []
  const chapterMeta: Array<{ id: string; href: string; title: string }> = []
  let imgSeq = 0

  for (let i = 0; i < input.chapters.length; i++) {
    const ch = input.chapters[i]
    const chTitle = ch.title.trim() || `第 ${i + 1} 章`
    const scratch = new DOMParser().parseFromString('<html><body></body></html>', 'text/html')
    scratch.body.innerHTML = ch.contentHtml || ''
    sanitizeHtmlBody(scratch.body)
    stripDuplicateLeadingHeading(scratch.body, chTitle)

    for (const img of Array.from(scratch.body.querySelectorAll('img'))) {
      const src = img.getAttribute('src') ?? ''
      const data = dataUrlToBytes(src)
      if (!data) continue
      imgSeq++
      const href = `images/img-${imgSeq}.${extOfMime(data.mime)}`
      zip.file(`OEBPS/${href}`, data.bytes)
      manifestImages.push({ id: `img-${imgSeq}`, href, mime: data.mime })
      img.setAttribute('src', href)
      img.removeAttribute('srcset')
    }

    const xhtml = new DOMParser().parseFromString(
      '<html xmlns="http://www.w3.org/1999/xhtml" xml:lang="zh-CN" lang="zh-CN">'
        + '<head><meta charset="utf-8" /><title></title>'
        + '<link rel="stylesheet" type="text/css" href="style.css" /></head><body></body></html>',
      'application/xhtml+xml',
    )
    const headTitle = xhtml.querySelector('title')
    if (headTitle) headTitle.textContent = chTitle
    const body = xhtml.querySelector('body')!
    const h1 = xhtml.createElementNS(XHTML_NS, 'h1')
    h1.textContent = chTitle
    body.appendChild(h1)

    if (i === 0 && (input.sourceName || input.sourceUrl)) {
      const meta = xhtml.createElementNS(XHTML_NS, 'p')
      meta.setAttribute('class', 'meta')
      const parts = [
        input.sourceName ? `来源：${input.sourceName}` : '',
        input.sourceUrl || '',
        `收藏时间：${formatCapturedAt(input.capturedAt)}`,
      ].filter(Boolean)
      meta.textContent = parts.join(' · ')
      body.appendChild(meta)
      body.appendChild(xhtml.createElementNS(XHTML_NS, 'hr'))
    }

    for (const node of Array.from(scratch.body.childNodes)) {
      body.appendChild(xhtml.importNode(node, true))
    }

    const href = `ch-${i + 1}.xhtml`
    const id = `ch-${i + 1}`
    zip.file(
      `OEBPS/${href}`,
      `<?xml version="1.0" encoding="utf-8"?>\n<!DOCTYPE html>\n${new XMLSerializer().serializeToString(xhtml.documentElement)}`,
    )
    chapterMeta.push({ id, href, title: chTitle })
  }

  zip.file(
    'OEBPS/nav.xhtml',
    `<?xml version="1.0" encoding="utf-8"?>
<!DOCTYPE html>
<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops" xml:lang="zh-CN" lang="zh-CN">
<head><meta charset="utf-8"/><title>目录</title></head>
<body>
  <nav epub:type="toc" id="toc">
    <h1>目录</h1>
    <ol>
${chapterMeta.map((c) => `      <li><a href="${c.href}">${escapeXml(c.title)}</a></li>`).join('\n')}
    </ol>
  </nav>
</body>
</html>`,
  )

  zip.file(
    'OEBPS/toc.ncx',
    `<?xml version="1.0" encoding="utf-8"?>
<ncx xmlns="http://www.daisy.org/z3986/2005/ncx/" version="2005-1">
  <head>
    <meta name="dtb:uid" content="urn:kairos-novel:${escapeXml(String(input.capturedAt))}"/>
    <meta name="dtb:depth" content="1"/>
    <meta name="dtb:totalPageCount" content="0"/>
    <meta name="dtb:maxPageNumber" content="0"/>
  </head>
  <docTitle><text>${escapeXml(title)}</text></docTitle>
  <navMap>
${chapterMeta.map((c, idx) => `    <navPoint id="np-${idx + 1}" playOrder="${idx + 1}">
      <navLabel><text>${escapeXml(c.title)}</text></navLabel>
      <content src="${c.href}"/>
    </navPoint>`).join('\n')}
  </navMap>
</ncx>`,
  )

  const modified = new Date(input.capturedAt).toISOString().replace(/\.\d{3}Z$/, 'Z')
  const creator = input.author ? `    <dc:creator>${escapeXml(input.author)}</dc:creator>\n` : ''
  const sourceTag = input.sourceUrl ? `    <dc:source>${escapeXml(input.sourceUrl)}</dc:source>\n` : ''
  const manifestItems = [
    ...chapterMeta.map((c) => `    <item id="${c.id}" href="${c.href}" media-type="application/xhtml+xml"/>`),
    ...manifestImages.map((im) => `    <item id="${im.id}" href="${im.href}" media-type="${im.mime}"/>`),
  ].join('\n')
  const spineItems = chapterMeta.map((c) => `    <itemref idref="${c.id}"/>`).join('\n')

  zip.file(
    'OEBPS/content.opf',
    `<?xml version="1.0" encoding="utf-8"?>
<package xmlns="http://www.idpf.org/opf" version="3.0" unique-identifier="bookid" xml:lang="zh-CN">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
    <dc:identifier id="bookid">urn:kairos-novel:${escapeXml(String(input.capturedAt))}</dc:identifier>
    <dc:title>${escapeXml(title)}</dc:title>
${creator}${sourceTag}    <dc:language>zh-CN</dc:language>
    <meta property="dcterms:modified">${modified}</meta>
  </metadata>
  <manifest>
    <item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>
    <item id="ncx" href="toc.ncx" media-type="application/x-dtbncx+xml"/>
    <item id="css" href="style.css" media-type="text/css"/>
${manifestItems}
  </manifest>
  <spine toc="ncx">
${spineItems}
  </spine>
</package>`,
  )

  return zip.generateAsync({ type: 'blob', mimeType: 'application/epub+zip', compression: 'DEFLATE' })
}

/** 打包多章节小说为 Markdown 合集 */
export function buildNovelMarkdown(input: {
  title: string
  sourceUrl?: string
  sourceName?: string
  capturedAt: number
  chapters: NovelChapterContent[]
}): string {
  const title = input.title.trim() || '未命名小说'
  const td = new TurndownService({
    headingStyle: 'atx',
    codeBlockStyle: 'fenced',
    bulletListMarker: '-',
    linkStyle: 'inlined',
  })
  td.use(gfm)
  td.remove(['script', 'style', 'iframe', 'noscript', 'button', 'input', 'select', 'textarea'])

  const lines: string[] = [`# ${title}`, '']
  if (input.sourceName) lines.push(`> 订阅源：${input.sourceName}`)
  if (input.sourceUrl) lines.push(`> 来源：${input.sourceUrl}`)
  lines.push(`> 共 ${input.chapters.length} 章 · 收藏时间：${formatCapturedAt(input.capturedAt)}`)
  lines.push('', '---', '')

  for (let i = 0; i < input.chapters.length; i++) {
    const ch = input.chapters[i]
    const chTitle = ch.title.trim() || `第 ${i + 1} 章`
    const cleanHtml = sanitizeHtml(ch.contentHtml || '')
    const doc = new DOMParser().parseFromString(cleanHtml, 'text/html')
    stripDuplicateLeadingHeading(doc.body, chTitle)
    const body = td.turndown(doc.body.innerHTML).trim()
    lines.push(`## ${chTitle}`, '', body || '（本章暂无正文）', '')
  }

  return lines.join('\n')
}

/** 生成离线图集 Markdown 文档（防盗链图片经原生代理内嵌） */
export async function buildImageGalleryMarkdown(input: {
  title: string
  sourceUrl?: string
  sourceName?: string
  referer: string
  headers?: Record<string, string>
  capturedAt: number
  images: CapturedContainerImage[]
  embedOffline?: boolean
  onProgress?: (done: number, total: number) => void
}): Promise<{ markdown: string; ok: number; failed: number }> {
  const title = input.title.trim() || '图集收藏'
  const embedOffline = input.embedOffline !== false
  const results = new Array<{ src: string; alt: string; embedded: boolean }>(input.images.length)
  let done = 0
  let ok = 0
  let failed = 0

  await mapWithConcurrency(
    input.images.map((img, idx) => ({ img, idx })),
    4,
    async ({ img, idx }) => {
      if (embedOffline) {
        const dataUrl = await fetchImageAsDataUrl(img.src, input.referer, input.headers)
        if (dataUrl) {
          results[idx] = { src: dataUrl, alt: img.alt || `图片 ${idx + 1}`, embedded: true }
          ok++
        } else {
          results[idx] = { src: img.src, alt: img.alt || `图片 ${idx + 1}`, embedded: false }
          failed++
        }
      } else {
        results[idx] = { src: img.src, alt: img.alt || `图片 ${idx + 1}`, embedded: false }
        ok++
      }
      done++
      input.onProgress?.(done, input.images.length)
    },
  )

  const lines: string[] = [`# ${title}`, '']
  if (input.sourceName) lines.push(`> 订阅源：${input.sourceName}`)
  if (input.sourceUrl) lines.push(`> 来源：${input.sourceUrl}`)
  lines.push(`> 图片数：${input.images.length} 张 · 收藏时间：${formatCapturedAt(input.capturedAt)}`)
  lines.push('', '---', '')

  for (let i = 0; i < results.length; i++) {
    const item = results[i]
    const alt = item.alt.replace(/[[\]]/g, '') || `图片 ${i + 1}`
    lines.push(`![${alt}](${item.src})`)
    if (!item.embedded && embedOffline) {
      lines.push(`*（离线拉取失败，保留原链）*`)
    }
    lines.push('')
  }

  return { markdown: lines.join('\n'), ok, failed }
}

/** 生成视频收藏 Markdown 文档（含 kairos-video 播放器块与封面离线化） */
export async function buildVideoDocMarkdown(input: {
  title: string
  description?: string
  sourceUrl?: string
  sourceId?: string
  sourceName?: string
  referer: string
  headers?: Record<string, string>
  capturedAt: number
  videos: CapturedContainerVideo[]
}): Promise<string> {
  const title = input.title.trim() || '视频收藏'
  const lines: string[] = [`# ${title}`, '']
  if (input.sourceName) lines.push(`> 订阅源：${input.sourceName}`)
  if (input.sourceUrl) lines.push(`> 来源：${input.sourceUrl}`)
  lines.push(`> 视频数：${input.videos.length} · 收藏时间：${formatCapturedAt(input.capturedAt)}`)
  lines.push('', '---', '')

  for (let i = 0; i < input.videos.length; i++) {
    const v = input.videos[i]
    const poster = v.poster ? ((await fetchImageAsDataUrl(v.poster, input.referer, input.headers)) ?? v.poster) : undefined
    const block: VideoBlockPayload = {
      src: v.src,
      poster,
      title: input.videos.length > 1 ? `${title} · 视频 ${i + 1}` : title,
      kind: v.kind,
      pageUrl: input.sourceUrl,
      sourceId: input.sourceId,
      sourceName: input.sourceName,
      referer: input.referer,
    }
    lines.push('```kairos-video', JSON.stringify(block), '```', '')
  }

  if (input.description?.trim()) {
    lines.push('## 简介', '', input.description.trim(), '')
  }
  lines.push('## 笔记', '', '')
  return lines.join('\n')
}

/** 构建单篇文章（Markdown 或 EPUB） */
export async function buildSingleArticleArtifact(input: {
  title: string
  byline?: string
  sourceUrl?: string
  sourceName?: string
  referer: string
  headers?: Record<string, string>
  capturedAt: number
  contentHtml: string
  format: 'md' | 'epub'
  embedImages: boolean
  onImageProgress?: (done: number, total: number) => void
}): Promise<{ kind: 'md'; markdown: string; failedImages: number } | { kind: 'epub'; blob: Blob; failedImages: number }> {
  let html = input.contentHtml
  let failedImages = 0
  if (input.embedImages) {
    const localized = await localizeHtmlImagesForSource(html, input.referer, input.onImageProgress, input.headers)
    html = localized.html
    failedImages = localized.failed
  }
  const cleanHtml = sanitizeHtml(html)
  const byline = input.byline || input.sourceName || undefined
  if (input.format === 'epub') {
    const blob = await buildArticleEpub({
      title: input.title,
      byline,
      sourceUrl: input.sourceUrl,
      capturedAt: input.capturedAt,
      contentHtml: cleanHtml,
    })
    return { kind: 'epub', blob, failedImages }
  }
  const markdown = buildArticleMarkdown({
    title: input.title,
    byline,
    sourceUrl: input.sourceUrl,
    capturedAt: input.capturedAt,
    contentHtml: cleanHtml,
  })
  return { kind: 'md', markdown, failedImages }
}

/** 自动准备「源收藏 / 源名」归档文件夹 */
export async function ensureSourceArchiveFolder(sourceName: string): Promise<string> {
  const all = await db.folders.toArray()
  let root = all.find((f) => !f.parentId && f.name === ARCHIVE_ROOT_NAME)
  if (!root) root = await createFolder(ARCHIVE_ROOT_NAME)
  const cleanName = sourceName.trim().slice(0, 48)
  if (!cleanName) return root.id
  let child = all.find((f) => f.parentId === root!.id && f.name === cleanName)
  if (!child) child = await createFolder(cleanName, undefined, root.id)
  return child.id
}

export async function findExistingDocBySourceUrl(sourceUrl: string): Promise<Doc | null> {
  const normalized = sourceUrl.trim()
  if (!normalized) return null
  const found = await db.docs.where('sourceUrl').equals(normalized).filter((d) => !d.deletedAt).first()
  return found ?? null
}

/** 统一落库到文档工作站，附带来源网址、归档目录、标签与来源元信息 */
export async function persistSavedDoc(input: {
  title: string
  kind: 'md' | 'epub'
  markdown?: string
  blob?: Blob
  sourceUrl?: string
  sourceName?: string
  folderId?: string
  tags?: string[]
  updateExisting?: Doc | null
}): Promise<{ doc: Doc; updated: boolean }> {
  const title = input.title.trim() || '未命名收藏'
  const cleanTags = [...new Set((input.tags ?? []).map((t) => t.trim()).filter(Boolean))]
  let doc: Doc
  let updated = false

  if (input.updateExisting && input.kind === 'md' && input.updateExisting.kind === 'md' && input.markdown !== undefined) {
    doc = await saveMarkdownDoc({
      doc: input.updateExisting,
      title,
      markdown: input.markdown,
    })
    updated = true
  } else if (input.kind === 'md') {
    const file = new File([input.markdown ?? ''], `${safeDocFileName(title)}.md`, { type: 'text/markdown' })
    const res = await importDoc(file)
    doc = res.doc
  } else {
    if (!input.blob) throw new Error('缺少 EPUB 文件数据')
    const file = new File([input.blob], `${safeDocFileName(title)}.epub`, { type: 'application/epub+zip' })
    const res = await importDoc(file)
    doc = res.doc
  }

  if (input.sourceUrl) {
    await db.docs.update(doc.id, { sourceUrl: input.sourceUrl })
  }
  if (input.folderId !== undefined) {
    await setDocFolder(doc.id, input.folderId || undefined)
  }
  const mergedTags = cleanTags.length
    ? [...new Set([...(doc.tags ?? []), ...cleanTags])]
    : undefined
  await updateDocMeta(doc.id, {
    title,
    tags: mergedTags,
    meta: input.sourceName ? { ...(doc.meta ?? {}), venue: input.sourceName } : undefined,
  })
  const fresh = (await db.docs.get(doc.id)) ?? doc
  return { doc: fresh, updated }
}

/** 按文档 sourceUrl 反向匹配对应的订阅源（供文档工作站一键跳回源站） */
export function findMatchingSubscriptionSource(
  sourceUrl: string | undefined,
  sources: readonly RssSource[],
): RssSource | undefined {
  if (!sourceUrl) return undefined
  let docHost: string
  try {
    docHost = new URL(sourceUrl).hostname.toLowerCase()
  } catch {
    return undefined
  }
  if (!docHost) return undefined

  const normalizeHost = (host: string) => host.replace(/^www\./, '').toLowerCase()
  const normDocHost = normalizeHost(docHost)

  let exactMatch: RssSource | undefined
  let hostMatch: RssSource | undefined
  for (const src of sources) {
    try {
      const u = new URL(src.url)
      if (sourceUrl.startsWith(src.url)) {
        exactMatch = src
        break
      }
      if (normalizeHost(u.hostname) === normDocHost && !hostMatch) {
        hostMatch = src
      }
    } catch {
      continue
    }
  }
  return exactMatch ?? hostMatch
}
