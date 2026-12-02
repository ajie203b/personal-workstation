import type { DocKind, DocText } from '@/db/db'
import { readDocumentText } from './readDocumentText'
import { parsePptxSlideParagraphs } from './pptxXml'
import { pptxSlidePaths } from './pptxPackage'
import { readEpubPackage } from '@/modules/docs/epubPackage'
import { indexWikiLinks } from '@/modules/docs/wikiLinks'
import type { RootContent } from 'hast'

export type BackgroundDocKind = Exclude<DocKind, 'pdf'>
export type ExtractedDocText = Pick<DocText, 'text' | 'segments' | 'segmentUnit'>
export type IndexedDocText = ExtractedDocText & { outlinks: string[] }

const MAX_INDEX_CHARS = 2_000_000

const skipHtmlText = new Set(['head', 'title', 'script', 'style', 'noscript', 'template'])

function htmlText(children: RootContent[]): string {
  const parts: string[] = []
  const walk = (node: RootContent) => {
    if (node.type === 'text') parts.push(node.value)
    if (node.type === 'element' && !skipHtmlText.has(node.tagName)) node.children.forEach(walk)
  }
  children.forEach(walk)
  return parts.join('').replace(/\s+/g, ' ').trim()
}

export async function extractBackgroundDocText(kind: BackgroundDocKind, blob: Blob): Promise<ExtractedDocText> {
  if (kind === 'docx') {
    const mammoth = await import('mammoth')
    return { text: (await mammoth.extractRawText({ arrayBuffer: await blob.arrayBuffer() })).value }
  }
  if (kind === 'epub' || kind === 'pptx') {
    const JSZip = (await import('jszip')).default
    const zip = await JSZip.loadAsync(await blob.arrayBuffer())
    const paths = kind === 'epub' ? (await readEpubPackage(zip, false)).paths : await pptxSlidePaths(zip)
    const fromHtml = kind === 'epub' ? (await import('hast-util-from-html')).fromHtml : undefined
    const segments: string[] = []
    for (const path of paths) {
      const source = await zip.file(path)!.async('string')
      segments.push(fromHtml
        ? htmlText(fromHtml(source).children)
        : parsePptxSlideParagraphs(source).join(' ').replace(/\s+/g, ' ').trim())
    }
    return { text: segments.join('\n'), segments, segmentUnit: kind === 'epub' ? 'chapter' : 'slide' }
  }
  const source = await readDocumentText(blob)
  if (kind === 'html') {
    const { fromHtml } = await import('hast-util-from-html')
    return { text: htmlText(fromHtml(source, { fragment: true }).children).slice(0, MAX_INDEX_CHARS) }
  }
  return { text: source.replace(/!\[[^\]]*\]\(data:[^)]+\)/g, '').slice(0, MAX_INDEX_CHARS) }
}

export function prepareDocTextIndex(data: ExtractedDocText): IndexedDocText {
  const text = data.text.slice(0, MAX_INDEX_CHARS)
  return { ...data, text, outlinks: indexWikiLinks(text) }
}
