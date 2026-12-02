import { pinyin } from 'pinyin-pro'

type SearchableNovel = { title: string; author?: string; aliases?: string[]; topics?: string[] }

export const compactNovelSearchText = (text: string) =>
  text.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]/gu, '')

export function normalizeNovelSearchQuery(query: string): string {
  const text = query.normalize('NFKC').trim().replace(/\s+/g, ' ')
  const prefix = /^(?:(?:我想|想|我要|帮我|求|有没有|有)\s*)?(?:(?:找|搜|看)\s*)?(?:一本|本)?\s*(?:小说|书)?\s*(?:书名(?:大概|好像)?(?:是|叫)?|(?:好像|大概)?叫(?:做|作)?)[\s:：]*/u.exec(text)
  const request = prefix ?? /^(?:(?:我想|想|我要|帮我|有没有)\s*)?(?:找|搜|看)\s*(?:一本|本)\s*/u.exec(text)
  const named = request ? text.slice(request[0].length) : text
  if (request) {
    const quoted = /^(?:《([^》]+)》|「([^」]+)」|"([^"]+)")/u.exec(named)
    if (quoted) return (quoted[1] ?? quoted[2] ?? quoted[3]).trim().slice(0, 96)
  }
  return named.replace(/^(?:《(.+)》|「(.+)」)$/u, '$1$2')
    .replace(request ? /(?:的(?:那)?(?:本)?(?:书|小说)[?？!！。]*|[?？!！。]+)$/u : /[?？]+$/u, '')
    .trim().slice(0, 96)
}

const queryParts = (query: string) =>
  query.split(/[\s….*，,、:：?？·|]+/u).map(compactNovelSearchText).filter(Boolean)

/** 只在初次检索没有明确题名命中时使用。每次检索至多补查两个可区分的片段。 */
export function novelQueryClues(query: string): string[] {
  const key = compactNovelSearchText(query)
  const parts = queryParts(query).filter(part => part.length >= 2 && part !== key)
  if (parts.length >= 2) return [...new Set(parts)].slice(0, 2)
  if (key.length < 3 || !/\p{Script=Han}/u.test(key)) return parts
  const span = key.length <= 5 ? key.length - 1 : Math.min(12, Math.ceil(key.length * 0.65))
  return [...new Set([...parts, key.slice(0, span), key.slice(-span)])].slice(0, 2)
}

function oneTitleEdit(a: string, b: string): boolean {
  if (Math.abs(a.length - b.length) > 1) return false
  let diff = 0
  while (diff < a.length && a[diff] === b[diff]) diff++
  if (a.length === b.length) {
    return a.slice(diff + 1) === b.slice(diff + 1) ||
      (a[diff] === b[diff + 1] && a[diff + 1] === b[diff] && a.slice(diff + 2) === b.slice(diff + 2))
  }
  return a.length > b.length ? a.slice(diff + 1) === b.slice(diff) : a.slice(diff) === b.slice(diff + 1)
}

function nearNovelTitle(key: string, name: string): boolean {
  if (oneTitleEdit(key, name)) return true
  if (key.length >= 4 && name.length > key.length && name[key.length - 1] === key.at(-1)
    && oneTitleEdit(key, name.slice(0, key.length))) return true
  if (key.length < 4 || name.length <= key.length || name.length - key.length > Math.min(4, Math.floor(key.length / 2))) return false
  let offset = 0
  for (const ch of name) if (ch === key[offset]) offset++
  return offset === key.length
}
const titlePinyin = (title: string) => compactNovelSearchText(pinyin(title, { toneType: 'none' }))

export function declaredNovelAliases(title: string, abstract: string): string[] | undefined {
  // 只读简介开头明确声明的书名，避免把简介中提到的其他作品当成别名。
  const intro = abstract.trimStart()
  const declaration = intro.startsWith(title)
    ? intro.slice(title.length).replace(/^[，,：:\s]+/u, '')
    : intro
  const label = /^(?:[（(]\s*)?(?:本书\s*)?(?:原名|曾用名|旧名|又名)\s*([：:]|为)?\s*/u.exec(declaration)
  if (!label) return
  const value = declaration.slice(label[0].length)
  const quoted = /^《([^》]+)》/u.exec(value)?.[1]
  const plain = label[1] ? /^[^。！？!?；;\r\n）)]+/u.exec(value)?.[0] : /^[^，,。！？!?；;\r\n）)]+/u.exec(value)?.[0]
  const alias = (quoted ?? plain ?? '').trim()
  if (alias.length >= 2 && alias.length <= 80 && compactNovelSearchText(alias) !== compactNovelSearchText(title)) return [alias]
}

export function novelSearchScore(query: string): (item: SearchableNovel) => number {
  const key = compactNovelSearchText(query)
  const terms = queryParts(query)
  const canApproximate = key.length <= 40 && (/\p{Script=Han}/u.test(key) ? key.length >= 3 : key.length >= 5)
  const phoneticKey = canApproximate && /[a-z]{2,}/i.test(key) && !/\d/.test(key) ? titlePinyin(query) : ''
  return ({ title, aliases = [], author = '', topics = [] }) => {
    if (!key || !title) return 0
    const name = compactNovelSearchText(title)
    const alternateTitles = aliases.map(compactNovelSearchText)
    if (name === key || alternateTitles.includes(key)) return 5
    const authorKey = compactNovelSearchText(author)
    if (authorKey === key) return 4.75
    const edition = title.replace(/\s*[（(][^）)]*[）)]\s*$/u, '')
    if (compactNovelSearchText(edition) === key) return 4.5
    if (name.startsWith(key)) return 4
    if (name.includes(key)) return 3
    const otherNames = [...alternateTitles, authorKey]
    if (otherNames.some((other) => other.includes(key))) return 2
    const related = [...otherNames, ...topics.map(compactNovelSearchText)]
    if (terms.length > 1 && terms.every(term => name.includes(term))) return 2.5
    if (terms.every((term) => name.includes(term) || related.some((other) => other.includes(term)))) return 1
    if (canApproximate) {
      const editionTitle = title.replace(/\s*[（(][^）)]*[）)](?:\s*[（(][^）)]*[）)])*\s*$/u, '')
      const titles = [compactNovelSearchText(editionTitle), ...alternateTitles]
      if (titles.some(candidate => candidate && nearNovelTitle(key, candidate))) return 0.5
      if (terms.length > 1 && terms.some(term => term.length >= 2 && authorKey.includes(term))) {
        const titleHint = terms.filter(term => !authorKey.includes(term)).join('')
        if (titleHint.length >= 3 && titles.some(candidate => candidate && nearNovelTitle(titleHint, candidate))) return 0.8
      }
      if (phoneticKey && titles.some(candidate => candidate.length <= phoneticKey.length && candidate.length * 6 >= phoneticKey.length
        && /\p{Script=Han}/u.test(candidate) && titlePinyin(candidate) === phoneticKey)) return 0.5
    }
    return 0
  }
}

export function rankNovelSearchItems<T extends SearchableNovel>(query: string, items: T[]): T[] {
  const score = novelSearchScore(query)
  return items.map((item) => ({ item, score: score(item) }))
    .filter((entry) => entry.score > 0)
    .sort((a, b) => b.score - a.score)
    .map(({ item }) => item)
}

export function novelPlatformSearchLinks(query: string): { name: string; href: string }[] {
  const q = normalizeNovelSearchQuery(query)
  return [
    { name: '起点', href: 'https://www.qidian.com/search?' + new URLSearchParams({ kw: q }) },
    { name: '掌阅', href: 'https://ireader.com.cn/index.php?' + new URLSearchParams({ ca: 'search.index', keyword: q }) },
    { name: '17K', href: 'https://search.17k.com/search.xhtml?' + new URLSearchParams({ 'c.st': '0', 'c.q': q }) },
    { name: '维基文库', href: 'https://zh.wikisource.org/wiki/Special:Search?' + new URLSearchParams({ search: q }) },
  ]
}
