import type { FlowTocItem } from './flowDoc'
import { parseDocumentXml, xmlChildren, xmlElements } from '@/lib/documentXml'
import type { Element as XmlElement } from '@xmldom/xmldom'

export type EpubZip = Awaited<ReturnType<typeof import('jszip')['loadAsync']>>

export function decodeEpubPath(path: string): string {
  try { return decodeURIComponent(path) } catch { return path }
}

export function epubDirectory(path: string): string {
  return path.slice(0, path.lastIndexOf('/') + 1)
}

export function resolveZipPath(directory: string, href: string): string {
  const path = href.split(/[?#]/, 1)[0]
  const parts: string[] = []
  for (const part of (path.startsWith('/') ? path : directory + path).split('/')) {
    if (part === '..') parts.pop()
    else if (part && part !== '.') parts.push(part)
  }
  return parts.join('/')
}

export function findZipEntry(zip: EpubZip, path: string): string | undefined {
  if (zip.file(path)) return path
  const decoded = decodeEpubPath(path)
  if (zip.file(decoded)) return decoded
  return Object.keys(zip.files).find((key) => !zip.files[key].dir && key.toLowerCase() === decoded.toLowerCase())
}

const child = (root: Element, tag: string) => Array.from(root.children).find((element) => element.localName === tag)

export async function readEpubPackage(zip: EpubZip, includeOutline = true) {
  const readXml = async (path: string | undefined) => {
    const file = path && zip.file(path)
    return file ? parseDocumentXml(await file.async('string')) : undefined
  }
  const container = await readXml('META-INF/container.xml')
  const opfPath = container && xmlElements(container, 'rootfile')[0]?.getAttribute('full-path')
  const opf = await readXml(opfPath ? findZipEntry(zip, opfPath) : undefined)
  const directory = epubDirectory(opfPath ?? '')
  const manifest = new Map<string, { path: string; properties: string; mime: string }>()
  if (opf) {
    for (const item of xmlElements(opf, 'item')) {
      const id = item.getAttribute('id')
      const href = item.getAttribute('href')
      if (id && href) manifest.set(id, {
        path: resolveZipPath(directory, href),
        properties: item.getAttribute('properties') ?? '',
        mime: item.getAttribute('media-type') ?? '',
      })
    }
  }
  const spine = opf && xmlElements(opf, 'spine')[0]
  let paths = spine ? xmlElements(spine, 'itemref').flatMap((item) => {
    const reference = manifest.get(item.getAttribute('idref') ?? '')
    const path = reference && findZipEntry(zip, reference.path)
    return path ? [path] : []
  }) : []
  if (!paths.length) paths = Object.keys(zip.files).filter((path) => /\.x?html?$/i.test(path)).sort()
  const toc: FlowTocItem[] = []
  if (!includeOutline) return { paths, toc }

  const routeByPath = new Map(paths.map((path, i) => [path, i]))
  const addItem = (outlinePath: string, href: string | null, text: string | null, level: number) => {
    const title = text?.replace(/\s+/g, ' ').trim()
    if (!href || !title || /^[a-z][\w+.-]*:|^\/\//i.test(href)) return
    const path = href.split(/[?#]/, 1)[0] ? resolveZipPath(epubDirectory(outlinePath), href) : outlinePath
    const resolved = findZipEntry(zip, path)
    const segIdx = resolved ? routeByPath.get(resolved) : undefined
    if (segIdx === undefined) return
    const hash = href.indexOf('#')
    const target = hash < 0 ? undefined : decodeEpubPath(href.slice(hash + 1)) || undefined
    const anchor = target ? `el:epub-${segIdx}-${encodeURIComponent(target)}` : `f${segIdx}`
    toc.push({ level, title, anchor, segIdx, fragment: target })
  }

  const navPath = [...manifest.values()].find((item) => item.properties.split(/\s+/).includes('nav'))?.path
  const navFile = navPath && zip.file(findZipEntry(zip, navPath) ?? '')
  if (navFile) {
    const raw = await navFile.async('string')
    const navDoc = new DOMParser().parseFromString(raw, 'text/html')
    const nav = Array.from(navDoc.querySelectorAll('nav')).find((el) =>
      (el.getAttribute('epub:type') ?? '').split(/\s+/).includes('toc') || el.getAttribute('role') === 'doc-toc',
    )
    const walk = (list: Element, level: number) => {
      for (const item of Array.from(list.children).filter((el) => el.localName === 'li')) {
        const a = child(item, 'a')
        if (a) addItem(navPath, a.getAttribute('href'), a.textContent, level)
        const nested = child(item, 'ol')
        if (nested) walk(nested, level + 1)
      }
    }
    const list = nav && child(nav, 'ol')
    if (list) walk(list, 0)
  }
  if (!toc.length) {
    const ncxPath = manifest.get(spine?.getAttribute('toc') ?? '')?.path
      ?? [...manifest.values()].find((item) => item.mime === 'application/x-dtbncx+xml')?.path
    const ncx = await readXml(ncxPath && findZipEntry(zip, ncxPath))
    const map = ncx && xmlElements(ncx, 'navMap')[0]
    const walk = (root: XmlElement, level: number) => {
      for (const item of xmlChildren(root, 'navPoint')) {
        addItem(ncxPath!, xmlChildren(item, 'content')[0]?.getAttribute('src') ?? null, xmlChildren(item, 'navLabel')[0]?.textContent ?? null, level)
        walk(item, level + 1)
      }
    }
    if (map) walk(map, 0)
  }
  return { paths, toc }
}
