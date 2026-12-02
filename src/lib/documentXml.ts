import { DOMParser, type Document, type Element } from '@xmldom/xmldom'

export function parseDocumentXml(source: string): Document | undefined {
  try {
    return new DOMParser({ onError: (level, message) => {
      if (level !== 'warning') throw new Error(message)
    } }).parseFromString(source, 'application/xml')
  } catch { return undefined }
}

export function xmlElements(root: Document | Element, tag: string): Element[] {
  return Array.from(root.getElementsByTagNameNS('*', tag))
}

export function xmlChildren(root: Element, tag?: string): Element[] {
  return Array.from(root.childNodes).filter((node): node is Element =>
    node.nodeType === 1 && (tag === undefined || (node as Element).localName === tag),
  )
}
