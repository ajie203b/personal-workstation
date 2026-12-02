import { Readability, isProbablyReaderable } from '@mozilla/readability'
import { sanitizeSubtree } from '@/lib/sanitizeHtml'
import type { FlowDoc, FlowTocItem } from './flowDoc'

interface HtmlReaderDocument {
  article: FlowDoc | null
  preferOriginal: boolean
}

const interactiveSurface = '[role="application"],canvas,[contenteditable]:not([contenteditable="false"])'
const controls = 'form,input:not([type="hidden"]),select,textarea'
const inlineActions = '[onclick],[oninput],[onchange],[onsubmit],[onkeydown]'

function isInteractivePage(fragment: DocumentFragment): boolean {
  const main = fragment.querySelector('main,[role="main"]') ?? fragment.querySelector('article') ?? fragment
  const hasArticle = Boolean(main.querySelector('article') || main instanceof Element && main.matches('article'))
  if (main.querySelector(interactiveSurface) || main instanceof Element && main.matches(interactiveSurface)) return true
  if (main.querySelector(inlineActions) || main instanceof Element && main.matches(inlineActions)) return true
  const hasScript = [...fragment.querySelectorAll('script')].some((script) => {
    const type = (script.getAttribute('type') ?? '').trim().toLowerCase()
    return (!type || /^(module|(?:text|application)\/(?:java|ecma)script)$/.test(type)) &&
      Boolean(script.getAttribute('src') || script.textContent?.trim())
  })
  if (hasScript && (main.querySelector(controls) || !hasArticle && main.querySelector('button'))) return true
  // A small app often builds its controls in an initially empty mount element.
  return hasScript && !hasArticle &&
    Boolean(main.querySelector('#app,#root') || main instanceof Element && main.matches('#app,#root'))
}

export function prepareHtmlReader(source: string): HtmlReaderDocument {
  const page = document.implementation.createHTMLDocument('')
  const template = page.createElement('template')
  template.innerHTML = source
  const preferOriginal = isInteractivePage(template.content)
  // Keep imported pages offline in reading mode, including when Readability examines images.
  template.content.querySelectorAll('link,base,iframe,frame,object,embed').forEach((el) => el.remove())
  template.content.querySelectorAll('img,source').forEach((el) => {
    el.removeAttribute('srcset')
    if (!/^data:image\//i.test(el.getAttribute('src') ?? '')) el.removeAttribute('src')
  })
  page.body.append(template.content)
  const fallback = page.querySelector('article,main')
  const article = page.getElementsByTagName('*').length <= 30_000 && isProbablyReaderable(page)
    ? new Readability<Node>(page, { disableJSONLD: true, serializer: (node) => node }).parse()
    : null
  const body = article?.content ?? fallback
  if (!body || body.nodeType !== Node.ELEMENT_NODE) return { article: null, preferOriginal }
  const root = body as HTMLElement
  sanitizeSubtree(root)
  const text = root.textContent?.trim() ?? ''
  if (!text && !root.querySelector('img[src]')) return { article: null, preferOriginal }
  const used = new Set(Array.from(root.querySelectorAll('[id]'), (el) => el.id))
  const toc: FlowTocItem[] = []
  for (const heading of root.querySelectorAll<HTMLElement>('h1,h2,h3,h4,h5,h6')) {
    const title = heading.textContent?.replace(/\s+/g, ' ').trim()
    if (!title) continue
    if (!heading.id || toc.some((item) => item.anchor === 'el:' + heading.id)) {
      let id = 'html-heading-' + toc.length
      while (used.has(id)) id += '-'
      heading.id = id
      used.add(id)
    }
    toc.push({ title, level: Number(heading.tagName[1]) - 1, anchor: 'el:' + heading.id, segIdx: 0 })
  }
  return { article: { unit: 'doc', segments: [{ html: root.innerHTML, text }], text, toc }, preferOriginal }
}
