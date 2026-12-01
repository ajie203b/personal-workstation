type SearchableNovel = { title: string; author?: string; aliases?: string[]; topics?: string[] }

export const compactNovelSearchText = (text: string) =>
  text.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]/gu, '')

export function normalizeNovelSearchQuery(query: string): string {
  return query.normalize('NFKC').trim().replace(/^《(.*)》$/u, '$1').trim().replace(/\s+/g, ' ')
}

export function novelSearchScore(query: string): (item: SearchableNovel) => number {
  const key = compactNovelSearchText(query)
  const terms = query.split(/\s+/).map(compactNovelSearchText).filter(Boolean)
  return ({ title, aliases = [], author = '', topics = [] }) => {
    if (!key || !title) return 0
    const name = compactNovelSearchText(title)
    const alternateTitles = aliases.map(compactNovelSearchText)
    if (name === key || alternateTitles.includes(key)) return 5
    if (name.startsWith(key)) return 4
    if (name.includes(key)) return 3
    const otherNames = [...alternateTitles, compactNovelSearchText(author)]
    if (otherNames.some((other) => other.includes(key))) return 2
    const related = [...otherNames, ...topics.map(compactNovelSearchText)]
    if (terms.every((term) => name.includes(term) || related.some((other) => other.includes(term)))) return 1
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
