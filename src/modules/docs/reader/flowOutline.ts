import type { FlowTocItem } from '../flowDoc'

function firstElementsById(root: Element) {
  const ids = new Map<string, HTMLElement>()
  for (const node of root.querySelectorAll<HTMLElement>('[id]')) {
    if (node.id && !ids.has(node.id)) ids.set(node.id, node)
  }
  return ids
}

export function ensureOutlineHeadingIds(root: Element, selector: string, prefix: string) {
  const ids = firstElementsById(root)
  const headings = Array.from(root.querySelectorAll<HTMLElement>(selector)).filter((heading) => heading.textContent?.trim())
  headings.forEach((heading, index) => {
    if (heading.id && ids.get(heading.id) === heading) return
    let id = prefix + index
    while (ids.has(id)) id += '-'
    heading.id = id
    ids.set(id, heading)
  })
  return headings
}

export type OutlineTarget = { anchor: string; node: HTMLElement }

function normalizeTitle(text: string) {
  return text.normalize('NFKC').replace(/\s+/g, ' ').trim()
}

export function resolveOutlineTargets(root: HTMLElement, items: readonly FlowTocItem[]): OutlineTarget[] {
  const ids = firstElementsById(root)
  const names = new Map<string, HTMLElement>()
  for (const node of root.querySelectorAll<HTMLAnchorElement>('a[name]')) {
    if (node.name && !names.has(node.name)) names.set(node.name, node)
  }
  let headingsByTitle: Map<string, HTMLElement | null> | undefined
  const targets: OutlineTarget[] = []
  for (const item of items) {
    const id = item.fragment ?? item.anchor.slice(3)
    let node = !item.anchor.startsWith('el:') || root.dataset.flowStartFragment === id ? root : ids.get(id)
    if (!node && item.fragment) {
      node = names.get(id)
      if (!node) {
        if (!headingsByTitle) {
          headingsByTitle = new Map()
          for (const heading of root.querySelectorAll<HTMLElement>('.flow-body :is(h1,h2,h3,h4,h5,h6)')) {
            const title = normalizeTitle(heading.textContent ?? '')
            headingsByTitle.set(title, headingsByTitle.has(title) ? null : heading)
          }
        }
        node = headingsByTitle.get(normalizeTitle(item.title)) ?? (items.length === 1 ? root : undefined)
      }
    }
    if (node) targets.push({ anchor: item.anchor, node })
  }
  return targets.sort((a, b) => {
    if (a.node === b.node) return 0
    return a.node.compareDocumentPosition(b.node) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1
  })
}
