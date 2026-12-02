const blocks = '.md-body > *, .word-content .docx article > *, .flow-body > *, [data-page]'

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
