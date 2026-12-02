import type { DocKind } from '@/db/db'
import { sanitizeHtmlBody } from '@/lib/sanitizeHtml'
import { readDocumentText } from '@/lib/readDocumentText'
import { domFindText } from './reader/docFind'
import { parsePptxSlide, slideBlockParagraphs } from '@/lib/pptxXml'
import { pptxRelationships, pptxSlidePaths } from '@/lib/pptxPackage'
import { indexTxt, type TxtSlice } from './txtChapters'
import { epubDirectory, findZipEntry, readEpubPackage, resolveZipPath, type EpubZip } from './epubPackage'

/**
 * 流式文档解析（v1.3）：EPUB / DOCX / PPTX / TXT → 统一段落模型，
 * 供 FlowReader 渲染与全文索引共用。段落 = 章（epub）/ 片（pptx）/ 篇（docx/txt）。
 *
 * segments.html 一律经 sanitizeHtmlBody 白名单清洗后才交给 dangerouslySetInnerHTML，
 * 外来文档（EPUB/DOCX）不再能把 onerror 之类的属性带进 DOM。
 */

export interface FlowSegment {
  /** 章节标题（目录用），可缺省 */
  title?: string
  /** 已消毒的 HTML 片段（渲染用） */
  html: string
  /** 纯文本（搜索索引用） */
  text: string
  charCount?: number
  continuation?: boolean
  lineCount?: number
  /** Fragment on the source EPUB body, whose wrapper is omitted in the reader. */
  startFragment?: string
  /** Lazily decoded chapters are loaded by the reader or by in-document search. */
  load?: () => Promise<FlowSegment>
  /** Text with the same paragraph breaks and title as the rendered segment. */
  searchText?: () => string
  searchBodyText?: string
}

export interface FlowTocItem {
  level: number
  title: string
  anchor: string
  segIdx?: number
  fragment?: string
}

export interface FlowDoc {
  unit: 'chapter' | 'slide' | 'doc'
  segments: FlowSegment[]
  /** 全文纯文本（= segments.text 拼接） */
  text: string
  /** Parsed and scoped Word CSS, never raw styles from the input document. */
  styles?: string
  format?: 'txt' | 'docx' | 'epub'
  /** Old versions stored a single segment for this format. */
  splitFromSingle?: boolean
  /** Optional intra-document outline (e.g. Word heading hierarchy). */
  toc?: FlowTocItem[]
  /** EPUB 图片按需取：path 来自 data-epub-src，返回 blob URL */
  resolveImage?: (path: string) => Promise<string | null>
  releaseImage?: (path: string) => void
  /** 释放解析过程创建的 blob URL（文档关闭时调用，防内存泄漏） */
  dispose?: () => void
}

function docToText(doc: Document): string {
  doc.querySelectorAll('script,style,head').forEach((el) => el.remove())
  return (doc.body?.textContent ?? '').replace(/[ \t]+/g, ' ').replace(/\s?\n\s?/g, '\n').trim()
}

function esc(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
}

/** 解析为流式文档；pdf/md 走各自专用阅读器，不在此处理 */
export async function parseFlowDoc(kind: DocKind, blob: Blob): Promise<FlowDoc> {
  switch (kind) {
    case 'epub': return parseEpub(blob)
    case 'docx': return parseDocx(blob)
    case 'pptx': return parsePptx(blob)
    case 'txt': return parseTxt(blob)
    default: throw new Error(`unsupported flow kind: ${kind}`)
  }
}

/* ---- EPUB：JSZip 按 spine 解析章节（图片按需加载，打开时不读全部资源） ---- */

/** 1×1 透明 GIF：图片真正进入视口前先占位，避免长按/点击拿到坏图 */
const EPUB_IMG_PLACEHOLDER = 'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw=='

function imageMime(path: string): string {
  if (/\.png$/i.test(path)) return 'image/png'
  if (/\.gif$/i.test(path)) return 'image/gif'
  if (/\.svg$/i.test(path)) return 'image/svg+xml'
  if (/\.webp$/i.test(path)) return 'image/webp'
  if (/\.bmp$/i.test(path)) return 'image/bmp'
  if (/\.avif$/i.test(path)) return 'image/avif'
  return 'image/jpeg'
}

const EPUB_FIXED_LEN_RE = /^(-?\d*\.?\d+)(pt|px|in|cm|mm|pc)$/i

function parseEpubLengthPt(raw: string | null | undefined): number | null {
  if (!raw) return null
  const trimmed = raw.trim()
  if (/^\d+(\.\d+)?$/.test(trimmed)) {
    const px = Number(trimmed)
    return px > 0 ? px * 0.75 : null
  }
  const m = trimmed.match(EPUB_FIXED_LEN_RE)
  if (!m) return null
  const n = Number(m[1])
  if (!Number.isFinite(n) || n <= 0) return null
  switch (m[2].toLowerCase()) {
    case 'pt': return n
    case 'px': return n * 0.75
    case 'in': return n * 72
    case 'cm': return n * (72 / 2.54)
    case 'mm': return n * (72 / 25.4)
    case 'pc': return n * 12
    default: return null
  }
}

/**
 * 归一化 EPUB 章节内的固定像素/磅值布局（如 Calibre / 微信读书 / 出版社排版的固定宽表格与插图框），
 * 确保正文在 50%–100% 任意栏宽下都能居中铺满且不发生右侧溢出裁切。
 */
function normalizeEpubLayout(body: Element): void {
  const doc = body.ownerDocument
  for (const table of Array.from(body.querySelectorAll<HTMLTableElement>('table'))) {
    table.removeAttribute('width')
    for (const prop of ['width', 'min-width', 'max-width']) table.style.removeProperty(prop)

    const colgroup = Array.from(table.children).find((el): el is HTMLTableColElement => el.tagName.toLowerCase() === 'colgroup')
    const cols = colgroup ? Array.from(colgroup.querySelectorAll<HTMLTableColElement>('col')) : []
    const rows = Array.from(table.rows)
    const maxRowCols = rows.reduce((max, row) => {
      const span = Array.from(row.cells).reduce((acc, c) => acc + (c.colSpan || 1), 0)
      return Math.max(max, span)
    }, 0)
    const colCount = Math.max(cols.reduce((acc, c) => acc + (c.span || 1), 0), maxRowCols)

    if (cols.length === 1) {
      cols[0].removeAttribute('width')
      cols[0].style.width = '100%'
    } else if (cols.length > 1) {
      const parsed = cols.map((col) => parseEpubLengthPt(col.style.width) ?? parseEpubLengthPt(col.getAttribute('width')))
      const allValid = parsed.every((v): v is number => v != null && v > 0)
      const total = allValid ? parsed.reduce((a, b) => a + b, 0) : 0
      cols.forEach((col, i) => {
        col.removeAttribute('width')
        if (total > 0 && parsed[i] != null) {
          col.style.width = `${Number(((parsed[i]! / total) * 100).toFixed(2))}%`
        } else if (EPUB_FIXED_LEN_RE.test(col.style.width.trim())) {
          col.style.removeProperty('width')
        }
      })
    }

    for (const cell of Array.from(table.querySelectorAll<HTMLElement>('tr, td, th'))) {
      cell.removeAttribute('width')
      if (EPUB_FIXED_LEN_RE.test(cell.style.width.trim())) cell.style.removeProperty('width')
      if (EPUB_FIXED_LEN_RE.test(cell.style.minWidth.trim())) cell.style.removeProperty('min-width')
    }

    if (colCount >= 4 && !table.parentElement?.closest('table, .flow-table-scroll')) {
      const wrap = doc.createElement('div')
      wrap.className = 'flow-table-scroll'
      table.parentNode?.insertBefore(wrap, table)
      wrap.appendChild(table)
    }
  }

  for (const el of Array.from(body.querySelectorAll<HTMLElement>('div, section, article, aside, blockquote, figure, p'))) {
    if (el.classList.contains('flow-table-scroll')) continue
    if (EPUB_FIXED_LEN_RE.test(el.style.width.trim())) el.style.removeProperty('width')
    if (EPUB_FIXED_LEN_RE.test(el.style.minWidth.trim())) el.style.removeProperty('min-width')
  }

  for (const img of Array.from(body.querySelectorAll<HTMLImageElement>('img'))) {
    img.removeAttribute('height')
    if (EPUB_FIXED_LEN_RE.test(img.style.height.trim())) img.style.removeProperty('height')
  }
}
/**
 * 图片先改写成 data-epub-src 占位，由 FlowReader 用 IntersectionObserver 按需取。
 * 旧实现会在打开时逐张解压整本 EPUB 的图片，图多的书首屏要等所有字节读完。
 */
function prepareEpubImages(doc: Document, chapterPath: string, zip: EpubZip): void {
  const baseDir = epubDirectory(chapterPath)
  for (const el of Array.from(doc.querySelectorAll('img[src]'))) {
    const src = el.getAttribute('src')
    if (!src) continue
    if (/^(data:|https?:|blob:)/i.test(src)) {
      el.setAttribute('loading', 'lazy')
      el.setAttribute('decoding', 'async')
      continue
    }
    const path = findZipEntry(zip, resolveZipPath(baseDir, src))
    if (!path) {
      el.remove()
      continue
    }
    el.setAttribute('data-epub-src', path)
    el.setAttribute('src', EPUB_IMG_PLACEHOLDER)
    el.setAttribute('loading', 'lazy')
    el.setAttribute('decoding', 'async')
  }
}

function parseEpubChapter(parser: DOMParser, raw: string): Document {
  // XHTML 的空锚点 <a id="…"/> 直接交给 HTML 解析会把后面的正文卷入链接元素。
  if (/<a(?=[\s/])(?:[^<>"']|"[^"]*"|'[^']*')*\/>/i.test(raw)) {
    const xhtml = parser.parseFromString(raw, 'application/xhtml+xml')
    if (xhtml.body) {
      // 先让 XHTML 解析保留锚点边界，再统一走原有的 HTML 图片处理和清洗。
      return parser.parseFromString(xhtml.body.outerHTML, 'text/html')
    }
  }
  return parser.parseFromString(raw, 'text/html')
}

async function parseEpub(blob: Blob): Promise<FlowDoc> {
  const JSZip = (await import('jszip')).default
  const zip = await JSZip.loadAsync(await blob.arrayBuffer())
  const { paths, toc } = await readEpubPackage(zip)
  const titleBySegment = new Map<number, string>()
  for (const item of toc) {
    if (item.segIdx !== undefined && !titleBySegment.has(item.segIdx)) titleBySegment.set(item.segIdx, item.title)
  }
  const parser = new DOMParser()
  const loadChapter = async (entry: string, i: number): Promise<FlowSegment> => {
    const raw = await zip.file(entry)!.async('string')
    const doc = parseEpubChapter(parser, raw)
    const startFragment = doc.body.id || doc.body.getAttribute('xml:id') || undefined
    for (const node of doc.body.querySelectorAll('[xml\\:id]')) {
      const id = node.getAttribute('xml:id')
      if (id && !node.id) node.id = id
    }
    const text = docToText(doc)
    const h = doc.querySelector('h1,h2,h3')
    const title = h?.textContent?.trim() || titleBySegment.get(i) || `第 ${i + 1} 章`
    prepareEpubImages(doc, entry, zip)
    normalizeEpubLayout(doc.body)
    const html = sanitizeHtmlBody(doc.body)
    return { title, html, text, startFragment, searchBodyText: domFindText(doc.body) }
  }
  const lazy = paths.length > 8 || blob.size > 2_000_000
  const chapters = new Map<number, Promise<FlowSegment>>()
  const segments = lazy ? paths.map((entry, i): FlowSegment => ({
    title: titleBySegment.get(i) ?? `第 ${i + 1} 章`, html: '', text: '',
    load: () => {
      const chapter = chapters.get(i) ?? loadChapter(entry, i).catch((error: unknown) => { chapters.delete(i); throw error })
      chapters.delete(i)
      chapters.set(i, chapter)
      if (chapters.size > 12) chapters.delete(chapters.keys().next().value!)
      return chapter
    },
  })) : await Promise.all(paths.map(loadChapter))
  if (!segments.length || !lazy && !segments.some((segment) => segment.text || /<img\b/.test(segment.html))) throw new Error('EPUB 解析为空')

  const images = createArchiveImageCache(zip)
  return {
    unit: 'chapter',
    format: 'epub',
    segments,
    text: lazy ? '' : segments.map((s) => s.text).join('\n'),
    toc: toc.length ? toc : undefined,
    ...images,
    dispose: () => { images.dispose(); chapters.clear() },
  }
}

function createArchiveImageCache(zip: EpubZip) {
  let disposed = false
  type CachedImage = { refs: number; url?: string; pending: Promise<string | null> }
  const imageCache = new Map<string, CachedImage>()
  const pruneImages = () => {
    if (imageCache.size <= 48) return
    for (const [path, image] of imageCache) {
      if (image.refs || !image.url) continue
      URL.revokeObjectURL(image.url)
      imageCache.delete(path)
      if (imageCache.size <= 48) break
    }
  }
  const resolveImage = (path: string): Promise<string | null> => {
    const file = zip.file(path)
    if (!file || disposed) return Promise.resolve(null)
    let image = imageCache.get(path)
    if (!image) {
      const entry: CachedImage = {
        refs: 0,
        pending: file.async('arraybuffer').then((bytes) => {
          if (disposed) return null
          entry.url = URL.createObjectURL(new Blob([bytes], { type: imageMime(path) }))
          pruneImages()
          return entry.url
        }).catch(() => { imageCache.delete(path); return null }),
      }
      image = entry
    }
    image.refs++
    imageCache.delete(path)
    imageCache.set(path, image)
    return image.pending
  }

  return {
    resolveImage,
    releaseImage: (path: string) => {
      const image = imageCache.get(path)
      if (image && image.refs > 0) image.refs--
      pruneImages()
    },
    dispose: () => {
      disposed = true
      for (const image of imageCache.values()) if (image.url) URL.revokeObjectURL(image.url)
      imageCache.clear()
    },
  }
}

/* ---- DOCX：保留格式与原生公式的 Word 渲染器 ---- */
async function parseDocx(blob: Blob): Promise<FlowDoc> {
  return (await import('./wordDoc')).parseWordDoc(blob)
}

const SLIDE_RASTER = /\.(?:png|jpe?g|gif|webp|bmp|avif)$/i

async function parsePptx(blob: Blob): Promise<FlowDoc> {
  const JSZip = (await import('jszip')).default
  const zip = await JSZip.loadAsync(await blob.arrayBuffer())
  const slides = await pptxSlidePaths(zip)
  if (!slides.length) throw new Error('PPTX 解析为空')
  const images = createArchiveImageCache(zip)
  const paragraph = (line: string) => `<p>${esc(line).replace(/\n/g, '<br/>')}</p>`
  const attribute = (value: string) => esc(value).replace(/"/g, '&quot;')
  const loadSlide = async (path: string, index: number): Promise<FlowSegment> => {
    const blocks = parsePptxSlide(await zip.file(path)!.async('string'))
    const lines = slideBlockParagraphs(blocks)
    const relations = blocks.some((block) => block.kind === 'image') ? await pptxRelationships(zip, path, 'image') : undefined
    const title = `第 ${index + 1} 片` + (lines[0] ? ` · ${lines[0].replace(/\s+/g, ' ').slice(0, 24)}` : '')
    const rendered = blocks.map((block) => {
      if (block.kind === 'paragraph') return paragraph(block.text)
      if (block.kind === 'image') {
        const target = relations?.get(block.relationId)
        return target && SLIDE_RASTER.test(target) ? `<figure><img src="${EPUB_IMG_PLACEHOLDER}" data-epub-src="${attribute(target)}" alt="${attribute(block.alt)}" loading="lazy" decoding="async"></figure>` : ''
      }
      const rows = block.rows.map((row) => `<tr>${row.map((cell) => `<td colspan="${cell.colSpan}" rowspan="${cell.rowSpan}">${cell.paragraphs.map(paragraph).join('')}</td>`).join('')}</tr>`).join('')
      return `<div class="flow-table-scroll"><table><tbody>${rows}</tbody></table></div>`
    }).join('')
    return { title, html: `<h2 class="ppt-slide-no">${esc(title)}</h2>${rendered}`, text: lines.join(' ').replace(/\s+/g, ' ').trim() }
  }
  const lazy = slides.length > 8 || blob.size > 2_000_000
  const segments = lazy ? slides.map((path, index): FlowSegment => ({
    title: `第 ${index + 1} 片`, html: '', text: '', load: () => loadSlide(path, index),
  })) : await Promise.all(slides.map(loadSlide))
  return { unit: 'slide', segments, text: lazy ? '' : segments.map((s) => s.text).join('\n'), ...images }
}

/* ---- TXT：兼容双空行分段与中文单换行缩进分段 ---- */
export function splitTxtParagraphs(raw: string): string[] {
  const normalized = raw.replace(/\r\n?/g, '\n')
  const blocks = normalized.split(/\n\s*\n/).map((s) => s.replace(/^\n+|\n+$/g, '')).filter((s) => s.trim().length > 0)
  const out: string[] = []
  for (const block of blocks) {
    const lines = block.split('\n').map((l) => l.trimEnd()).filter((l) => l.trim().length > 0)
    if (lines.length <= 1) {
      if (lines[0]) out.push(lines[0].trim())
      continue
    }
    const indentedCount = lines.filter((l) => /^[\u3000\t ]{2,}/.test(l)).length
    const avgLen = lines.reduce((sum, l) => sum + l.trim().length, 0) / lines.length
    // 中文网文/小说/长文 TXT 常以单换行（或段首两格全角空格）自然分段，整篇无空行：
    // 若合成单个 <p><br/>，既丢失段间距，又破坏 content-visibility 虚拟化与段落阅读锚点。
    if (blocks.length <= 2 && lines.length >= 3 || indentedCount >= 2 || avgLen >= 38) {
      for (const line of lines) out.push(line.trim())
    } else {
      out.push(lines.map((l) => l.trim()).join('\n'))
    }
  }
  return out
}

async function parseTxt(blob: Blob): Promise<FlowDoc> {
  return parseTxtSource(await readDocumentText(blob))
}

export async function parseTxtSource(raw: string): Promise<FlowDoc> {
  let slices: TxtSlice[] | undefined
  if (raw.length > 250_000 && typeof Worker !== 'undefined') {
    try {
      const worker = new Worker(new URL('./txtChapters.worker.ts', import.meta.url), { type: 'module' })
      try {
        slices = await new Promise<TxtSlice[]>((resolve, reject) => {
          worker.onmessage = (event: MessageEvent<TxtSlice[]>) => resolve(event.data)
          worker.onerror = reject
          worker.onmessageerror = reject
          worker.postMessage(raw)
        })
      } finally { worker.terminate() }
    } catch { /* fall back to local indexing when workers are unavailable */ }
  }
  slices ??= indexTxt(raw)
  const hasHeadings = slices.some((slice) => slice.title)
  const toc: FlowTocItem[] = []
  const segments = slices.map((slice, i): FlowSegment => {
    const title = slice.title ?? (hasHeadings ? '正文' : `第 ${i + 1} 节`)
    if (slice.title || !hasHeadings && slices.length > 1 || hasHeadings && i === 0) {
      toc.push({ title, level: slice.level ?? 0, anchor: `f${i}` })
    }
    const paragraphs = () => splitTxtParagraphs(raw.slice(slice.headingEnd ?? slice.start, slice.end))
    return {
      title,
      charCount: slice.end - slice.start,
      continuation: slice.continuation,
      lineCount: slice.lines,
      get text() { return raw.slice(slice.start, slice.end) },
      get html() {
        const heading = slice.title ? `<h2>${esc(slice.title)}</h2>` : ''
        return heading + paragraphs().map((p) => `<p>${esc(p).replace(/\n/g, '<br/>')}</p>`).join('')
      },
      searchText: () => [slice.title, ...paragraphs()].filter(Boolean).join('\n'),
    }
  })
  return { unit: 'doc', format: 'txt', splitFromSingle: segments.length > 1, segments, text: raw, toc }
}
