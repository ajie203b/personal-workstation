const blocks = '.md-body > *, .word-content .docx article > *, .flow-body > *, [data-page]'

// Search ordinary document flow without scanning every paragraph on each scroll.
export function firstVisibleReadingBlock(root: Element, top: number, bottom: number): { node: Element; rect: DOMRect } | null {
  const children = root.children
  let low = 0
  let high = children.length
  while (low < high) {
    const center = (low + high) >>> 1
    let mid = center
    let rect = children[mid].getBoundingClientRect()
    // Hidden elements have no usable coordinates. Find an in-flow sibling to compare.
    while (!rect.height && mid > low) rect = children[--mid].getBoundingClientRect()
    if (!rect.height || rect.bottom <= top) low = center + 1
    else high = mid
  }
  for (let i = low; i < children.length; i++) {
    const child = children[i]
    const rect = child.getBoundingClientRect()
    if (!rect.height || rect.bottom <= top) continue
    if (rect.top >= bottom) break
    if (child.firstElementChild && child.matches('div,section,article,header,footer,main,aside,nav')
      && !Array.from(child.childNodes).some((node) => node.nodeType === Node.TEXT_NODE && node.textContent?.trim())) {
      const inner = firstVisibleReadingBlock(child, top, bottom)
      if (inner) return inner
      continue
    }
    return { node: child, rect }
  }
  return null
}

export function viewportBlock(container: HTMLElement, offset = 8): HTMLElement | null {
  const bounds = container.getBoundingClientRect()
  if (!bounds.height) return null
  const prose = container.querySelector('.reader-prose')?.getBoundingClientRect() ?? bounds
  const x = (Math.max(prose.left, bounds.left) + Math.min(prose.right, bounds.right)) / 2
  for (const gap of [offset, 24, 48, 80, 128]) {
    if (gap >= bounds.height) break
    const hit = document.elementFromPoint?.(x, bounds.top + gap)?.closest<HTMLElement>(blocks)
    if (hit && container.contains(hit)) return hit
  }
  const candidates = container.querySelectorAll<HTMLElement>(`${blocks}, section[data-seg]`)
  let low = 0
  let high = candidates.length
  while (low < high) {
    const mid = (low + high) >>> 1
    if (candidates[mid].getBoundingClientRect().bottom <= bounds.top + offset) low = mid + 1
    else high = mid
  }
  const hit = candidates[low]
  return hit && hit.getBoundingClientRect().top < bounds.bottom ? hit : null
}
