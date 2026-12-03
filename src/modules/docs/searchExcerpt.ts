import type { DocKind } from '@/db/db'

export function searchExcerpt(text: string, kind: DocKind, index: number, keyword: string): string {
  const start = Math.max(0, index - 200)
  const end = Math.min(text.length, index + keyword.length + 200)
  let context = text.slice(start, end)
  if (kind === 'md') {
    context = context
      .replace(/^\s{0,3}(?:#{1,6}\s+|(?:>\s*)+|[-*+]\s+(?:\[[ xX]\]\s+)?)|^\s*`{3,}.*$/gm, '')
      .replace(/!?\[([^\]]*)\]\([^\n)]*\)/g, '$1')
      .replace(/<\/?[a-z][^>]*>|\[\[|\]\]|\*\*|__|~~|`/gi, '')
      .replace(/\$\$([\s\S]+?)\$\$|(?<!\w)\$([^\n$]+?)\$|\\\((.*?)\\\)|\\\[([\s\S]*?)\\\]/g, (_, display, inline, paren, bracket) => {
        const formula: string = display ?? inline ?? paren ?? bracket
        return formula
          .replace(/\\frac\s*\{([^{}]*)\}\s*\{([^{}]*)\}/g, '($1)/($2)')
          .replace(/\\(?:begin|end)\{[^{}]*\}/g, '')
          .replace(/\\(times|cdot|div|pm|leq|geq)\b/g, (_, op: string) => ({ times: '×', cdot: '·', div: '÷', pm: '±', leq: '≤', geq: '≥' }[op] ?? op))
          .replace(/\\([a-z]+)|[{}]/gi, '$1')
      })
  }
  context = context.replace(/\s+/g, ' ').trim()
  const hit = context.toLowerCase().indexOf(keyword)
  const from = Math.max(0, hit - 24)
  const to = hit < 0 ? 80 : hit + keyword.length + 56
  return (start > 0 || from > 0 ? '…' : '') + context.slice(from, to).trim() + (end < text.length || to < context.length ? '…' : '')
}
