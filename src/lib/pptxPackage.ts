import { parseDocumentXml, xmlElements } from './documentXml'
import { epubDirectory, findZipEntry, resolveZipPath, type EpubZip } from '@/modules/docs/epubPackage'

const REL_NS = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships'

export async function pptxRelationships(zip: EpubZip, part: string, type: 'image' | 'slide'): Promise<Map<string, string>> {
  const directory = epubDirectory(part)
  const file = zip.file(directory + '_rels/' + part.slice(directory.length) + '.rels')
  const xml = file && parseDocumentXml(await file.async('string'))
  const found = new Map<string, string>()
  if (!xml) return found
  for (const rel of xmlElements(xml, 'Relationship')) {
    const id = rel.getAttribute('Id')
    const target = rel.getAttribute('Target')
    if (!id || !target || /^(?:[a-z][\w+.-]*:|\/\/)/i.test(target) || rel.getAttribute('TargetMode')?.toLowerCase() === 'external') continue
    if (!rel.getAttribute('Type')?.endsWith('/' + type)) continue
    const path = findZipEntry(zip, resolveZipPath(directory, target))
    if (path) found.set(id, path)
  }
  return found
}

export async function pptxSlidePaths(zip: EpubZip): Promise<string[]> {
  const file = zip.file('ppt/presentation.xml')
  const xml = file && parseDocumentXml(await file.async('string'))
  if (xml) {
    const relationships = await pptxRelationships(zip, 'ppt/presentation.xml', 'slide')
    const paths = xmlElements(xml, 'sldId').flatMap((slide) => {
      const id = slide.getAttributeNS(REL_NS, 'id') || slide.getAttribute('r:id')
      const path = id && relationships.get(id)
      return path ? [path] : []
    })
    if (paths.length) return paths
  }
  return Object.keys(zip.files)
    .filter((path) => /^ppt\/slides\/slide\d+\.xml$/.test(path))
    .sort((a, b) => Number(a.match(/slide(\d+)\.xml/)![1]) - Number(b.match(/slide(\d+)\.xml/)![1]))
}
