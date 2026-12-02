import type { Element } from '@xmldom/xmldom'
import { parseDocumentXml, xmlChildren, xmlElements } from './documentXml'

const DRAWINGML_NS = 'http://schemas.openxmlformats.org/drawingml/2006/main'
const REL_NS = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships'

function isDrawingNode(el: Element, name: string): boolean {
  return el.localName === name && (!el.namespaceURI || el.namespaceURI === DRAWINGML_NS || el.tagName.startsWith('a:'))
}

function readParagraphText(paragraph: Element): string {
  let out = ''
  const walk = (el: Element) => {
    if (isDrawingNode(el, 't')) out += el.textContent ?? ''
    else if (isDrawingNode(el, 'br')) out += '\n'
    else if (isDrawingNode(el, 'tab')) out += ' '
    else for (const child of xmlChildren(el)) walk(child)
  }
  walk(paragraph)
  return out.replace(/[ \t]+/g, ' ').replace(/\s*\n\s*/g, '\n').trim()
}

export type SlideBlock =
  | { kind: 'paragraph'; text: string }
  | { kind: 'image'; relationId: string; alt: string }
  | { kind: 'table'; rows: SlideCell[][] }

interface SlideCell { paragraphs: string[]; colSpan: number; rowSpan: number }

export function parsePptxSlide(xml: string): SlideBlock[] {
  const root = parseDocumentXml(xml)?.documentElement
  if (!root) return []
  const blocks: SlideBlock[] = []
  const walk = (el: Element) => {
    if (isDrawingNode(el, 'p') || isDrawingNode(el, 't')) {
      const text = isDrawingNode(el, 'p') ? readParagraphText(el) : (el.textContent ?? '').trim()
      if (text) blocks.push({ kind: 'paragraph', text })
      return
    }
    if (isDrawingNode(el, 'tbl')) {
      const span = (cell: Element, name: string) => Math.min(100, Math.max(1, Math.trunc(Number(cell.getAttribute(name))) || 1))
      const rows = xmlChildren(el, 'tr').map((row) => xmlChildren(row, 'tc')
        .filter((cell) => !/^(1|true)$/i.test(cell.getAttribute('hMerge') ?? '') && !/^(1|true)$/i.test(cell.getAttribute('vMerge') ?? ''))
        .map((cell) => ({
          paragraphs: xmlElements(cell, 'p').filter((p) => isDrawingNode(p, 'p')).map(readParagraphText).filter(Boolean),
          colSpan: span(cell, 'gridSpan'), rowSpan: span(cell, 'rowSpan'),
        })))
      if (rows.length) blocks.push({ kind: 'table', rows })
      return
    }
    if (el.localName === 'pic') {
      const blip = xmlElements(el, 'blip')[0]
      const relationId = blip?.getAttributeNS(REL_NS, 'embed') || blip?.getAttribute('r:embed')
      const metadata = xmlElements(el, 'cNvPr')[0]
      if (relationId) blocks.push({ kind: 'image', relationId, alt: metadata?.getAttribute('descr') || metadata?.getAttribute('name') || '幻灯片图片' })
      return
    }
    for (const child of xmlChildren(el)) walk(child)
  }
  walk(root)
  return blocks
}

export function slideBlockParagraphs(blocks: readonly SlideBlock[]): string[] {
  const paragraphs: string[] = []
  for (const block of blocks) {
    if (block.kind === 'paragraph') paragraphs.push(block.text)
    if (block.kind === 'table') {
      for (const row of block.rows) for (const cell of row) paragraphs.push(...cell.paragraphs)
    }
  }
  return paragraphs
}

export function parsePptxSlideParagraphs(xml: string): string[] {
  return slideBlockParagraphs(parsePptxSlide(xml))
}
