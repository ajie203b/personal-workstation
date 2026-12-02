import { httpText } from './http'
import { compactNovelSearchText, novelSearchScore } from './novelSearch'
import type { NovelSearchResult } from './novelSearchService'

const IREADER = 'https://ireader.com.cn'
const WEREAD = 'https://weread.qq.com'

export interface NovelTitleGuess {
  title: string
  author?: string
  sourceName: string
}

const classics = [
  { title: '红楼梦', author: '曹雪芹', aliases: ['石头记', '紅樓夢', '石頭記'], path: '紅樓夢' },
  { title: '三国演义', author: '罗贯中', aliases: ['三国志通俗演义', '三國演義', '三國志通俗演義'], path: '三國演義' },
  { title: '西游记', author: '吴承恩', aliases: ['西遊記'], path: '西遊記' },
  { title: '水浒传', author: '施耐庵', aliases: ['水滸傳'], path: '水滸傳' },
]

/** 仅用于辅助识别公版名著的别称与标准书名，不再作为「去原站」卡片直接展示。 */
export const PUBLIC_CLASSICS: NovelSearchResult[] = classics.map(({ title, author, aliases, path }) => ({
  bookId: 'wikisource:' + path,
  title,
  author,
  aliases,
  external: { name: '维基文库 · 公版', href: 'https://zh.wikisource.org/zh-hans/' + encodeURIComponent(path) },
}))

export function parseIreaderSearch(html: string): NovelSearchResult[] {
  // 模板内容始终保持离线，只提取纯文本与同域书号。
  const template = document.createElement('template')
  template.innerHTML = html
  if (!template.content.querySelector('#search_form')) throw new Error('掌阅未返回公开搜索页')
  const books = new Map<string, NovelSearchResult>()
  for (const row of template.content.querySelectorAll('.bookMess')) {
    const link = row.querySelector('a[href]:has(h3)')
    const title = link?.querySelector('h3')?.textContent?.replace(/\s+/g, ' ').trim()
    const href = link?.getAttribute('href')
    if (!title || !href) continue
    let url: URL
    try { url = new URL(href, IREADER + '/') } catch { continue }
    const id = url.searchParams.get('bid')
    if (url.origin !== IREADER || url.pathname !== '/index.php' || url.searchParams.get('ca') !== 'bookdetail.index'
      || !id || !/^\d{6,16}$/.test(id)) continue
    const author = Array.from(row.querySelector('.author')?.childNodes ?? [])
      .filter(node => node.nodeType === 3).map(node => node.textContent?.trim()).join('')
      .replace(/^作者[:：]\s*/u, '') || undefined
    const bookId = 'ireader:' + id
    books.set(bookId, {
      bookId, title, author,
      external: { name: '掌阅', href: IREADER + '/index.php?' + new URLSearchParams({ ca: 'bookdetail.index', bid: id }) },
    })
  }
  return [...books.values()]
}

const correctionSources = new Set(['baike.so.com', 'book.douban.com', 'read.douban.com', 'book.qq.com',
  'fanqienovel.com', 'ireader.com.cn', 'book.qidian.com'])

export function parseNovelTitleCorrection(html: string, query: string): string | undefined {
  const template = document.createElement('template')
  template.innerHTML = html
  const score = novelSearchScore(query)
  for (const link of Array.from(template.content.querySelectorAll('.res-title a')).slice(0, 12)) {
    const href = link.getAttribute('data-mdurl') ?? link.getAttribute('href') ?? ''
    let url: URL
    try { url = new URL(href) } catch { continue }
    if (url.protocol !== 'https:' || (!correctionSources.has(url.hostname) && !url.hostname.endsWith('.edu.cn'))) continue
    const label = (link.textContent ?? '').normalize('NFKC').trim()
    const title = (/^《([^》]+)》/u.exec(label)?.[1]
      ?? label.split(/[(｜|_]|\s+[-–—]\s+|小说(?:免费|全文|全本|全集)|全文(?:免费|在线)/u, 1)[0]).trim()
    // 索引文字只作为补查词，最终仍由书源书目确认。
    if (score({ title }) === 0.5 && Math.abs(compactNovelSearchText(title).length - compactNovelSearchText(query).length) <= 2) return title
  }
}

export async function suggestNovelTitleCorrection(query: string, signal: AbortSignal): Promise<string | undefined> {
  if (!/^\p{Script=Han}{3,20}$/u.test(query)) return
  const url = 'https://www.so.com/s?' + new URLSearchParams({ q: query + ' 小说' })
  const { body } = await httpText(url, { timeoutMs: 3_000, proxyFallback: true, signal })
  signal.throwIfAborted()
  return parseNovelTitleCorrection(body, query)
}

export async function searchIreaderCatalog(query: string, signal: AbortSignal): Promise<NovelSearchResult[]> {
  const url = IREADER + '/index.php?' + new URLSearchParams({ ca: 'search.index', keyword: query })
  const { body: html } = await httpText(url, { timeoutMs: 5_000, proxyFallback: true, signal })
  signal.throwIfAborted()
  return parseIreaderSearch(html)
}

export async function searchWereadCatalog(query: string, signal: AbortSignal): Promise<NovelSearchResult[]> {
  const url = WEREAD + '/web/search/global?' + new URLSearchParams({ keyword: query })
  const { body } = await httpText(url, { timeoutMs: 5_000, proxyFallback: true, signal })
  signal.throwIfAborted()
  const data = JSON.parse(body)
  if (!Array.isArray(data?.books)) throw new Error('微信读书未返回公开书目')
  const books: NovelSearchResult[] = []
  for (const entry of data.books) {
    const info = entry?.bookInfo
    if (!info || !/^\d{1,20}$/.test(String(info.bookId)) || typeof info.title !== 'string'
      || !info.title.trim() || typeof info.readerLink !== 'string'
      || !/^https:\/\/weread\.qq\.com\/web\/reader\/[a-zA-Z0-9]+$/.test(info.readerLink)) continue
    books.push({
      bookId: 'weread:' + info.bookId, title: info.title.trim(),
      author: typeof info.author === 'string' ? info.author.trim() : undefined,
      abstract: typeof info.intro === 'string' ? info.intro.slice(0, 300) : undefined,
      external: { name: '微信读书', href: info.readerLink },
    })
  }
  return books
}

function cleanCanonicalTitle(raw: string): string {
  return raw
    .replace(/\s*[（(](?:全[一二三四五六七八九十\d]+册|精校版?|完整版?|实体版?|典藏版?|全集|影视原著|电影原著|电视剧原著|出版版?|合集)[^）)]*[）)]\s*$/u, '')
    .trim()
}

/**
 * 仅在用户输入较为模糊、免费书源未精确命中时调用：
 * 借助微信读书 / 掌阅 / 360 纠错与公版名著别名猜测用户想找的标准书名与作者，
 * 返回纯文本候选供免费书源二次检索或前端展示「猜你想找」，绝不产出「去原站」链接卡片。
 */
export async function guessNovelTitlesFromPlatforms(
  query: string,
  signal: AbortSignal,
): Promise<NovelTitleGuess[]> {
  const queryKey = compactNovelSearchText(query)
  if (!queryKey) return []
  const score = novelSearchScore(query)
  const candidates: NovelTitleGuess[] = []

  // 1) 公版名著别名（如「石头记」->「红楼梦」）
  for (const classic of classics) {
    if (score(classic) > 0 && compactNovelSearchText(classic.title) !== queryKey) {
      candidates.push({ title: classic.title, author: classic.author, sourceName: '名著别称' })
    }
  }

  // 2) 并行查微信读书、掌阅、360 纠错（只提取书名与作者）
  const [weread, ireader, correction] = await Promise.allSettled([
    searchWereadCatalog(query, signal),
    searchIreaderCatalog(query, signal),
    suggestNovelTitleCorrection(query, signal),
  ])
  signal.throwIfAborted()

  if (correction.status === 'fulfilled' && correction.value) {
    candidates.push({ title: cleanCanonicalTitle(correction.value), sourceName: '搜索纠错' })
  }
  if (weread.status === 'fulfilled') {
    for (const item of weread.value.slice(0, 6)) {
      const title = cleanCanonicalTitle(item.title)
      if (title) candidates.push({ title, author: item.author, sourceName: '微信读书' })
    }
  }
  if (ireader.status === 'fulfilled') {
    for (const item of ireader.value.slice(0, 6)) {
      const title = cleanCanonicalTitle(item.title)
      if (title) candidates.push({ title, author: item.author, sourceName: '掌阅' })
    }
  }

  const deduped = new Map<string, NovelTitleGuess & { rank: number }>()
  for (const entry of candidates) {
    const key = compactNovelSearchText(entry.title)
    if (!key) continue
    const rank = score({ title: entry.title, author: entry.author }) + (entry.sourceName === '搜索纠错' ? 0.6 : 0)
    // 平台接口自带相关性排序；即使字面编辑距离较大（例如只记了主角/副标题），微信读书/掌阅首位候选也保留为弱猜测
    const effectiveRank = rank > 0 ? rank : 0.2
    const prev = deduped.get(key)
    if (!prev || effectiveRank > prev.rank || (!prev.author && entry.author)) {
      deduped.set(key, {
        title: entry.title,
        author: entry.author || prev?.author,
        sourceName: entry.sourceName,
        rank: Math.max(effectiveRank, prev?.rank ?? 0),
      })
    }
  }

  return [...deduped.values()]
    .sort((a, b) => b.rank - a.rank)
    .slice(0, 5)
    .map(({ title, author, sourceName }) => ({ title, author, sourceName }))
}
