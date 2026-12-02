export interface TxtSlice {
  start: number
  end: number
  lines: number
  title?: string
  level?: number
  headingEnd?: number
  continuation?: boolean
}

const number = '[零〇一二三四五六七八九十百千万两壹贰叁肆伍陆柒捌玖拾佰仟0-9０-９]+'
const volume = new RegExp(`^(?:第${number}[卷集部篇]|卷${number})(?=$|[^，。！？；])`, 'u')
const chapter = new RegExp(`^第${number}[章节回](?=$|[^，。！？；])`, 'u')
const named = /^(序章|楔子|引子|前言|番外|尾声|后记|终章)(?=$|[\s:：、.．\-（(\d])/u
const numbered = /^(\d{1,6})([.．、:：]|\s)\s*(?!\d)\S/u
const proseEnd = /[。；;，,]$/u

function headingLevel(line: string): number | undefined {
  if (!line || line.length > 45) return
  const prefix = volume.exec(line) ?? chapter.exec(line)
  if (prefix) {
    const rest = line.slice(prefix[0].length)
    if (rest && proseEnd.test(rest) && !/^[\s:：、.．-]/u.test(rest)) return
    return volume.test(line) ? 0 : 1
  }
  if (/^part\s+(?:\d+|[ivxlcdm]+)\b/i.test(line)) return 0
  if (named.test(line) || /^chapter\s+(?:\d+|[ivxlcdm]+)\b/i.test(line)) return 1
}

export function indexTxt(raw: string): TxtSlice[] {
  type Heading = { start: number; end: number; title: string; level: number }
  const candidates: (Heading & { ordinal?: number; body: boolean; separated: boolean })[] = []
  const slices: TxtSlice[] = []
  const maxChars = 8000
  const maxLines = 180
  let previous: typeof candidates[number] | undefined
  let previousLineEnd = 0
  for (const line of raw.matchAll(/[^\r\n]+/g)) {
    const title = line[0].length <= 85 ? line[0].trim() : ''
    const level = headingLevel(title)
    const numeric = level === undefined && title.length <= 45 && !proseEnd.test(title) ? numbered.exec(title) : null
    const end = line.index + line[0].length
    if (level !== undefined || numeric) {
      const separated = /(?:\r\n|\r(?!\n)|\n)[\t \u3000]*(?:\r\n|\r(?!\n)|\n)/u.test(raw.slice(previousLineEnd, line.index))
      previous = { start: line.index, end, title, level: level ?? 1, ordinal: numeric ? Number(numeric[1]) : undefined, body: false, separated }
      candidates.push(previous)
    } else if (previous && (title || line[0].length > 85 && /\S/.test(line[0]))) {
      previous.body = true
    }
    if (title || line[0].length > 85 && /\S/.test(line[0])) previousLineEnd = end
  }
  const acceptedNumbers = new Set<Heading>()
  for (let i = 0; i < candidates.length;) {
    const first = candidates[i]
    let end = i + 1
    if (first.ordinal !== undefined && first.body) {
      while (candidates[end]?.body && candidates[end].ordinal === first.ordinal + end - i) end++
      if (end - i >= 3) for (let j = i; j < end; j++) acceptedNumbers.add(candidates[j])
    }
    i = end
  }
  const eligible = candidates.filter((item) => item.ordinal === undefined || acceptedNumbers.has(item))
  const headings: Heading[] = []
  let emptyRun = 0
  eligible.forEach((item, i) => {
    const next = eligible[i + 1]
    const hasBody = item.body || /\S/.test(raw.slice(item.end, next?.start ?? raw.length))
    if (hasBody || !next && named.test(item.title)) {
      const volumeHeading = eligible[i - 1]
      if (emptyRun > 0 && volumeHeading?.level === 0 && item.level === 1 &&
          (emptyRun === 1 || volumeHeading.separated)) headings.push(volumeHeading)
      headings.push(item)
      emptyRun = 0
    } else emptyRun++
  })

  function append(start: number, end: number, heading?: typeof headings[number]) {
    const newline = /\r\n?|\n/g
    newline.lastIndex = start
    let from = start
    let lines = 0
    let boundary = start
    const push = (to: number) => {
      const first = from === start ? heading : undefined
      slices.push({ start: from, end: to, lines, title: first?.title, level: first?.level, headingEnd: first?.end, continuation: from > start })
      from = to
      lines = 0
    }
    const splitLongLine = (to: number) => {
      while (to - from > maxChars) {
        let cut = from + maxChars
        const code = raw.charCodeAt(cut - 1)
        if (code >= 0xd800 && code <= 0xdbff) cut--
        push(cut)
      }
    }
    for (let match = newline.exec(raw); match && match.index < end; match = newline.exec(raw)) {
      const next = Math.min(end, newline.lastIndex)
      if (next - from > maxChars && boundary > from) push(boundary)
      splitLongLine(next)
      lines++
      boundary = next
      if (lines >= maxLines && next < end) push(next)
    }
    if (end - from > maxChars && boundary > from) push(boundary)
    splitLongLine(end)
    if (from < end) push(end)
  }

  if (headings.length && headings[0].start > 0) append(0, headings[0].start)
  if (!headings.length) append(0, raw.length)
  headings.forEach((heading, i) => append(heading.start, headings[i + 1]?.start ?? raw.length, heading))
  return slices.length ? slices : [{ start: 0, end: 0, lines: 0 }]
}
