import type { TextContent } from 'pdfjs-dist/types/src/display/api'

/** Match PDF.js's text layer, including line breaks and adjacent spans. */
export function pdfPageText(content: TextContent): string {
  return content.items.map((item) => 'str' in item ? item.str + (item.hasEOL ? '\n' : '') : '').join('')
}
