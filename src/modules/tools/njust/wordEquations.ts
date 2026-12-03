import JSZip from 'jszip'
import { uid } from '@/lib/id'
import type { Block, Inline } from './types'

const MATH = 'http://schemas.openxmlformats.org/officeDocument/2006/math'
const WORD = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main'
const XML = 'http://www.w3.org/XML/1998/namespace'
const DOC_XML = 'word/document.xml'
const WORD_FORMAT = new Set(['rPr', 'rFonts', 'b', 'bCs', 'i', 'iCs', 'color', 'sz', 'szCs', 'lang', 'u'])

function copyMath(element: Element, document: Document): Element {
  const namespace = element.namespaceURI === WORD ? WORD : MATH
  const copy = document.createElementNS(namespace, `${namespace === WORD ? 'w' : 'm'}:${element.localName}`)
  for (const attr of Array.from(element.attributes)) {
    if (attr.namespaceURI === namespace) {
      copy.setAttributeNS(namespace, `${namespace === WORD ? 'w' : 'm'}:${attr.localName}`, attr.value)
    } else if (attr.namespaceURI === XML && attr.localName === 'space') {
      copy.setAttributeNS(XML, 'xml:space', attr.value)
    }
  }
  for (const child of Array.from(element.childNodes)) {
    if (child.nodeType === Node.TEXT_NODE) copy.appendChild(document.createTextNode(child.textContent ?? ''))
    if (child.nodeType !== Node.ELEMENT_NODE) continue
    const nested = child as Element
    if (nested.namespaceURI === MATH || (nested.namespaceURI === WORD && WORD_FORMAT.has(nested.localName))) {
      copy.appendChild(copyMath(nested, document))
    }
  }
  return copy
}

type WordEquation = { latex: string; omml: string }

export async function markWordEquations(zip: JSZip, source: string) {
  const equations = new Map<string, WordEquation>()
  if (!source.includes(MATH)) return { equations, marker: '', buffer: undefined }
  const doc = new DOMParser().parseFromString(source, 'application/xml')
  const marker = `KAIROSMATH${uid().replace(/[^a-z0-9]/gi, '')}X`
  const mathNodes = Array.from(doc.getElementsByTagNameNS(MATH, 'oMath'))
  for (const [index, math] of mathNodes.entries()) {
    const key = `${marker}${index}END`
    const safe = copyMath(math, doc)
    equations.set(key, { latex: Array.from(safe.getElementsByTagNameNS(MATH, 't')).map(t => t.textContent).join(''), omml: new XMLSerializer().serializeToString(safe) })
    const parent = math.parentElement
    const run = doc.createElementNS(WORD, 'w:r')
    const text = doc.createElementNS(WORD, 'w:t')
    text.textContent = key
    run.append(text)
    if (parent?.namespaceURI === MATH && parent.localName === 'oMathPara') {
      parent.before(run)
      math.remove()
      if (!parent.getElementsByTagNameNS(MATH, 'oMath').length) parent.remove()
    } else math.replaceWith(run)
  }
  if (!equations.size) return { equations, marker, buffer: undefined }
  zip.file(DOC_XML, new XMLSerializer().serializeToString(doc))
  return { equations, marker, buffer: await zip.generateAsync({ type: 'arraybuffer' }) }
}

export function restoreEquationInlines(blocks: Block[], marker: string, equations: Map<string, WordEquation>): void {
  if (!equations.size) return
  const pattern = new RegExp(`(${marker}\\d+END)`, 'g')
  const restore = (inlines: Inline[]): Inline[] => inlines.flatMap((item): Inline[] => {
    if (item.type !== 'text') return [item]
    return item.text.split(pattern).filter(Boolean).map(text => {
      const equation = equations.get(text)
      return equation ? { type: 'math', ...equation } : { ...item, text }
    })
  })
  for (const block of blocks) {
    if (block.type === 'paragraph') block.inlines = restore(block.inlines)
    if (block.type === 'list') for (const item of block.items) item.inlines = restore(item.inlines)
    if (block.type === 'table') {
      block.headers = block.headers.map(restore)
      block.rows = block.rows.map(row => row.map(restore))
    }
  }
}

export async function writeWordEquations(blob: Blob, equations: Map<string, string>): Promise<Blob> {
  if (!equations.size) return blob
  const zip = await JSZip.loadAsync(await blob.arrayBuffer())
  const documentPart = await zip.file(DOC_XML)?.async('string')
  if (!documentPart) throw new Error('生成的 Word 文件缺少正文')
  const doc = new DOMParser().parseFromString(documentPart, 'application/xml')
  for (const text of Array.from(doc.getElementsByTagNameNS(WORD, 't'))) {
    const formula = equations.get(text.textContent ?? '')
    if (!formula || text.parentElement?.localName !== 'r') continue
    const math = new DOMParser().parseFromString(formula, 'application/xml').documentElement
    if (math.namespaceURI === MATH && math.localName === 'oMath') text.parentElement.replaceWith(doc.importNode(math, true))
  }
  zip.file(DOC_XML, new XMLSerializer().serializeToString(doc))
  const bytes = await zip.generateAsync({ type: 'arraybuffer', compression: 'DEFLATE' })
  return new Blob([bytes], { type: blob.type })
}
