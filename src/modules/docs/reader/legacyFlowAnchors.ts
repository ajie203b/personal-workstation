import type { Annotation, AnnotationTextAnchor } from '@/db/db'
import type { FlowDoc } from '../flowDoc'
import { offsetIndex } from './useFlowWindow'

function nearestMatch(text: string, needle: string, around: number) {
  const after = text.indexOf(needle, around)
  const before = text.lastIndexOf(needle, around)
  if (before === -1) return after
  return after === -1 || around - before <= after - around ? before : after
}

export async function locateLegacyFlowAnnotations(
  flow: FlowDoc, annotations: readonly Annotation[], alive: () => boolean,
): Promise<Map<string, AnnotationTextAnchor[]>> {
  const parts: string[] = []
  const offsets = [0]
  const compactParts: string[] = []
  const compactOffsets = [0]
  for (let i = 0; i < flow.segments.length; i++) {
    if (i % 32 === 0) await new Promise<void>((resolve) => setTimeout(resolve, 0))
    if (!alive()) return new Map()
    const segment = flow.segments[i]
    const part = flow.format === 'txt' ? (segment.searchText?.() ?? segment.text).replace(/\n/g, '') : segment.text
    const compact = part.replace(/\s/g, '')
    parts.push(part)
    compactParts.push(compact)
    offsets.push(offsets[i] + part.length)
    compactOffsets.push(compactOffsets[i] + compact.length)
  }
  const full = parts.join('')
  const compact = compactParts.join('')
  const mapped = new Map<string, AnnotationTextAnchor[]>()
  for (const ann of annotations) {
    const old = ann.textAnchors?.[0]
    const needle = old?.text || ann.text
    if (!needle.trim()) continue
    const around = Math.min(full.length, Math.max(0, old?.start ?? 0))
    const oldIndex = offsetIndex(offsets, around)
    const compactNeedle = needle.replace(/\s/g, '')
    const exact = nearestMatch(full, needle, around)
    const approximate = exact === -1 || old !== undefined && Math.abs(exact - around) > needle.length
    const compactAround = compactOffsets[oldIndex] + parts[oldIndex].slice(0, around - offsets[oldIndex]).replace(/\s/g, '').length
    const compactMatch = approximate ? nearestMatch(compact, compactNeedle, compactAround) : -1
    const useCompact = compactMatch >= 0
    const start = useCompact ? compactMatch : exact
    if (start < 0) continue
    const end = start + (useCompact ? compactNeedle.length : needle.length)
    const index = useCompact ? compactOffsets : offsets
    const anchors: AnnotationTextAnchor[] = []
    for (let i = offsetIndex(index, start); i < parts.length && index[i] < end; i++) {
      let lo = Math.max(0, start - index[i])
      let hi = Math.min(end, index[i + 1]) - index[i]
      if (useCompact) {
        let n = 0
        let rawStart = -1
        for (let j = 0; j < parts[i].length && n < hi; j++) {
          if (/\s/.test(parts[i][j])) continue
          if (n === lo) rawStart = j
          if (++n === hi) { lo = rawStart; hi = j + 1; break }
        }
      }
      if (lo < hi) anchors.push({ blockIdx: i, start: lo, end: hi, text: parts[i].slice(lo, hi) })
    }
    if (anchors.length) mapped.set(ann.id, anchors)
  }
  return mapped
}
