import { Extension } from '@tiptap/core'
import type { Node } from '@tiptap/pm/model'
import { Plugin, PluginKey } from '@tiptap/pm/state'
import { Decoration, DecorationSet } from '@tiptap/pm/view'
import type { Annotation } from '@/db/db'
import { findMatchesInDoc } from './editorFind'

const readerHighlights = new PluginKey<DecorationSet>('readerHighlights')

export interface ResolvedHighlightRange {
  annotationId: string
  color: Annotation['color']
  from: number
  to: number
}

function blockStartPosition(doc: Node, blockIdx: number): number {
  let pos = 0
  for (let i = 0; i < blockIdx; i++) pos += doc.child(i).nodeSize
  return pos
}

function mapBlockSlice(doc: Node, blockIdx: number, sliceStart: number, sliceEnd: number): { from: number; to: number }[] | undefined {
  if (blockIdx < 0 || blockIdx >= doc.childCount) return
  const block = doc.child(blockIdx)
  const blockPos = blockStartPosition(doc, blockIdx)
  const pieces: { from: number; to: number }[] = []
  let textOffset = 0
  block.descendants((node, position) => {
    if (!node.isText || !node.text) return
    const start = Math.max(0, sliceStart - textOffset)
    const end = Math.min(node.text.length, sliceEnd - textOffset)
    const base = blockPos + 1 + position
    if (end > start) pieces.push({ from: base + start, to: base + end })
    textOffset += node.text.length
  })
  return pieces.length ? pieces : undefined
}

function resolveBlock(doc: Node, anchor: { blockIdx: number; start: number; end: number; text: string }) {
  if (anchor.blockIdx < 0 || anchor.blockIdx >= doc.childCount) return
  const block = doc.child(anchor.blockIdx)
  if (block.textContent.slice(anchor.start, anchor.end) !== anchor.text) return
  return mapBlockSlice(doc, anchor.blockIdx, anchor.start, anchor.end)
}

function findInBlock(doc: Node, blockIdx: number, text: string): { from: number; to: number }[][] {
  if (blockIdx < 0 || blockIdx >= doc.childCount || !text) return []
  const content = doc.child(blockIdx).textContent
  const hits: { from: number; to: number }[][] = []
  let offset = 0
  while (offset <= content.length - text.length) {
    const idx = content.indexOf(text, offset)
    if (idx === -1) break
    const pieces = mapBlockSlice(doc, blockIdx, idx, idx + text.length)
    if (pieces) hits.push(pieces)
    offset = idx + Math.max(1, text.length)
  }
  return hits
}

function rangeSignature(pieces: readonly { from: number; to: number }[]): string {
  return pieces.map(p => `${p.from}:${p.to}`).join(',')
}

/**
 * 解析文档内所有应展示的阅读高亮范围（支持新精确锚点与旧批注的逐级消歧）：
 * 1. 新批注 `textAnchors` 精确匹配 `blockIdx + start..end`；
 * 2. 旧批注带 `blockIdx` 时，优先在对应块内定位（支持块内唯一匹配及多批注顺序消歧），
 *    块序号因插删段落轻微漂移时在邻近块（±2）内唯一匹配；
 * 3. 无位置信息的旧批注在全文唯一匹配时直接定位；全文重复出现时，按时间顺序为尚无占用的命中分配，
 *    避免旧批注在编辑模式下完全消失或全部叠在同一处。
 */
export function resolveHighlightRanges(doc: Node, annotations: Annotation[]): ResolvedHighlightRange[] {
  const ranges: ResolvedHighlightRange[] = []
  const claimedByText = new Map<string, Set<string>>()

  const claim = (ann: Annotation, text: string, pieces: readonly { from: number; to: number }[]) => {
    const sig = rangeSignature(pieces)
    let claimed = claimedByText.get(text)
    if (!claimed) {
      claimed = new Set()
      claimedByText.set(text, claimed)
    }
    claimed.add(sig)
    for (const p of pieces) {
      ranges.push({ annotationId: ann.id, color: ann.color, from: p.from, to: p.to })
    }
  }

  const pickUnclaimed = (text: string, candidates: { from: number; to: number }[][]): { from: number; to: number }[] | undefined => {
    if (!candidates.length) return undefined
    const claimed = claimedByText.get(text)
    if (!claimed) return candidates[0]
    return candidates.find(c => !claimed.has(rangeSignature(c)))
  }

  const sorted = [...annotations].sort((a, b) => (a.createdAt ?? 0) - (b.createdAt ?? 0))

  for (const ann of sorted) {
    if (ann.kind === 'shot' || !ann.text) continue
    if (ann.textAnchors?.length) {
      for (const anchor of ann.textAnchors) {
        const exact = resolveBlock(doc, anchor)
        if (exact) {
          claim(ann, anchor.text, exact)
          continue
        }
        // 锚点偏移因编辑轻微漂移时，先在原块内查找，再回退全篇
        const sameBlock = findInBlock(doc, anchor.blockIdx, anchor.text)
        const chosen = sameBlock.length === 1 ? sameBlock[0] : pickUnclaimed(anchor.text, sameBlock)
        if (chosen) {
          claim(ann, anchor.text, chosen)
          continue
        }
        const matches = findMatchesInDoc(doc, anchor.text, true)
        if (matches.length === 1) claim(ann, anchor.text, [matches[0]])
      }
      continue
    }

    // 旧批注路径：优先利用 blockIdx 缩小范围，解决全文重复文本的消歧问题
    if (typeof ann.blockIdx === 'number' && Number.isInteger(ann.blockIdx)) {
      const exactBlockHits = findInBlock(doc, ann.blockIdx, ann.text)
      const chosenInBlock = pickUnclaimed(ann.text, exactBlockHits)
      if (chosenInBlock) {
        claim(ann, ann.text, chosenInBlock)
        continue
      }
      // 块号轻微漂移（±2 块内唯一命中）
      const nearbyHits: { from: number; to: number }[][] = []
      for (const delta of [-1, 1, -2, 2]) {
        nearbyHits.push(...findInBlock(doc, ann.blockIdx + delta, ann.text))
      }
      if (nearbyHits.length === 1) {
        claim(ann, ann.text, nearbyHits[0])
        continue
      }
    }

    const matches = findMatchesInDoc(doc, ann.text, true)
    if (matches.length === 1) {
      claim(ann, ann.text, [matches[0]])
    } else if (matches.length > 1) {
      // 全文存在多处相同文本且旧批注无块号：仅当同文本旧批注数与出现次数相当，按时间顺序分配首个未占用处
      const sameTextLegacyCount = sorted.filter(item => item.kind !== 'shot' && !item.textAnchors?.length && item.text === ann.text).length
      if (sameTextLegacyCount >= matches.length) {
        const chosen = pickUnclaimed(ann.text, matches.map(m => [m]))
        if (chosen) claim(ann, ann.text, chosen)
      }
    }
  }

  return ranges
}

function buildHighlights(doc: Node, annotations: Annotation[]): DecorationSet {
  const resolved = resolveHighlightRanges(doc, annotations)
  const decorations = resolved.map(item =>
    Decoration.inline(item.from, item.to, { class: `hl-${item.color}`, 'data-reader-highlight': item.annotationId }),
  )
  return DecorationSet.create(doc, decorations)
}

declare module '@tiptap/core' {
  interface Commands<ReturnType> {
    readerHighlights: {
      setReaderHighlights: (annotations: Annotation[]) => ReturnType
    }
  }
}

export const ReaderHighlights = Extension.create({
  name: 'readerHighlights',
  addCommands() {
    return {
      setReaderHighlights: annotations => ({ dispatch, tr }) => {
        if (dispatch) tr.setMeta(readerHighlights, annotations)
        return true
      },
    }
  },
  addProseMirrorPlugins() {
    return [new Plugin<DecorationSet>({
      key: readerHighlights,
      state: {
        init: () => DecorationSet.empty,
        apply: (tr, previous) => {
          const annotations = tr.getMeta(readerHighlights) as Annotation[] | undefined
          return annotations ? buildHighlights(tr.doc, annotations) : previous.map(tr.mapping, tr.doc)
        },
      },
      props: { decorations: state => readerHighlights.getState(state) },
    })]
  },
})
