import type { Priority } from '@/lib/nlp'

export type QuickAddTokenKind =
  | 'plain'
  | 'date'
  | 'time'
  | 'repeat'
  | 'priority'
  | 'tag'
  | 'duration'

export interface QuickAddSegment {
  text: string
  kind: QuickAddTokenKind
  /** 优先级 token 附带 P0–P3 等级，便于直接着对应色 */
  priority?: Priority
}

interface Span {
  start: number
  end: number
  kind: Exclude<QuickAddTokenKind, 'plain'>
  priority?: Priority
}

const PERIOD_ALT = '凌晨|半夜|清晨|早晨|早上|上午|中午|下午|傍晚|晚上|今晚|明晚|今早|明早|夜里|夜间'
const NUM = '[0-9零〇一二两三四五六七八九十]+'
const WEEK = '(?:周|星期|礼拜)'
const WD = '[一二三四五六日天0-7]'

interface Rule {
  kind: Exclude<QuickAddTokenKind, 'plain'>
  re: RegExp
  extractPriority?: (match: RegExpExecArray) => Priority | undefined
}

const RULES: Rule[] = [
  // 标签：#工作
  {
    kind: 'tag',
    re: /(?:^|(?<=\s))#[^#\s]+/g,
  },
  // 优先级：P0–P3（排除 p2p / mp3 这类英文数字连写）
  {
    kind: 'priority',
    re: /(?<![a-zA-Z0-9])[pPｐＰ]([0-3０-３])(?=$|\s|[\u4e00-\u9fff])/g,
    extractPriority: (m) => {
      const digit = m[1]?.replace(/[０-９]/g, (c) => String(c.charCodeAt(0) - 0xff10))
      const n = Number(digit)
      return n >= 0 && n <= 3 ? (n as Priority) : undefined
    },
  },
  // 重复与打卡频次
  {
    kind: 'repeat',
    re: new RegExp(
      [
        `(?<![第这每上0-9零〇一二两三四五六七八九十])(?:每(?:个)?|一|1)(?:个)?\\s*${WEEK}(?:之)?内?\\s*${NUM}\\s*(?:次|遍|回|轮)`,
        `(?<![第这每上0-9零〇一二两三四五六七八九十])一天(?:之内)?\\s*${NUM}\\s*(?:次|遍|回|轮)`,
        `(?:每(?:个)?)?${WEEK}\\s*${WD}\\s*(?:到|至|[-~～—])\\s*${WEEK}?\\s*${WD}`,
        `每(?:个)?${WEEK}\\s*${WD}(?![点时:：])(?:(?:\\s*[、,，和及/\\s]\\s*)?${WEEK}?\\s*${WD}(?![点时:：]))*`,
        `(?<![下本这])${WEEK}[一二三四五六日天]{2,6}(?=\\s|$)`,
        `每(?:个)?月[0-9一二两三四五六七八九十]{1,3}[日号]`,
        `每(?:个)?月[底末初](?:之前|以前|前)?`,
        `每(?:个)?周末`,
        `每天|每日|工作日`,
        `每(?:个)?${WEEK}`,
      ].join('|'),
      'g',
    ),
  },
  // 相对时间偏移：半小时后 / 30分钟后
  {
    kind: 'time',
    re: /(?:(?:\d+(?:\.\d+)?|[一二两三四五六七八九十]+)?\s*个?\s*半?\s*(?:分钟|分|小时|钟头))\s*(?:以后|之后|后)/g,
  },
  // 具体钟点（含时段前缀）：下午3点半 / 14:00 / 早8点
  {
    kind: 'time',
    re: new RegExp(
      `(?<![第0-9零〇一二两三四五六七八九十])(?:(?:${PERIOD_ALT}|早|晚)\\s*)?(?:[0-9]{1,2}|[零〇一二两三四五六七八九十]+)(?:[点时](?:半|[一三1-3]刻|${NUM}分?)?|[:：][0-5][0-9])(?:整)?(?![0-9零〇一二两三四五六七八九十])`,
      'g',
    ),
  },
  // 日期词（ISO / 中文日期 / 相对日期 / 星期）
  {
    kind: 'date',
    re: new RegExp(
      [
        `\\d{4}[-/.年]\\d{1,2}[-/.月]\\d{1,2}[日号]?`,
        `\\d{1,2}月\\s*\\d{1,2}\\s*[日号]`,
        `(?:下下|下|这|本)(?:个)?${WEEK}\\s*${WD}(?:之前|以前|前)?`,
        `${WEEK}\\s*${WD}(?:之前|以前|前)?`,
        `[0-9一二两三四五六七八九十]+天[后後]`,
        `[0-9一二两三四五六七八九十]+个?${WEEK}[后後]`,
        `[0-9一二两三四五六七八九十]+个?月[后後]`,
        `半个月[后後]|半年[后後]|一年[后後]`,
        `下(?:个)?月[0-9一二两三四五六七八九十]{1,3}[日号]`,
        `[0-9一二两三四五六七八九十]{1,2}月[底末初](?:之前|以前|前)?`,
        `(?:下个?|本个?)?月[底末初](?:之前|以前|前)?`,
        `下个?月`,
        `(?:今天|明天|现在)开始`,
        `大后天|后天|明天|明日|今天|今日|下周末|周末`,
      ].join('|'),
      'g',
    ),
  },
  // 单独时段词：上午 / 晚上
  {
    kind: 'time',
    re: new RegExp(`(?:${PERIOD_ALT})`, 'g'),
  },
  // 预计用时与次数：30分钟 / 一个半小时 / 8次
  {
    kind: 'duration',
    re: new RegExp(
      [
        `(?:\\d+(?:\\.\\d+)?|[一二两三四五六七八九十]+)?\\s*个?\\s*半?\\s*(?:分钟|分|小时|钟头)`,
        `(?<![第这那每哪几多好0-9零〇一二两三四五六七八九十])${NUM}\\s*(?:次|遍|回|轮)`,
      ].join('|'),
      'g',
    ),
  },
]

/**
 * 将 QuickAdd 原文切分为无重叠片段用于输入框内联高亮。
 * 保证所有片段拼接后与输入原文逐字符一致，避免光标与镜像层错位。
 */
export function segmentQuickAddTokens(raw: string): QuickAddSegment[] {
  if (!raw) return []

  const spans: Span[] = []
  const overlaps = (start: number, end: number) =>
    spans.some((s) => start < s.end && end > s.start)

  for (const rule of RULES) {
    rule.re.lastIndex = 0
    let m: RegExpExecArray | null
    while ((m = rule.re.exec(raw)) !== null) {
      const text = m[0]
      if (!text) {
        rule.re.lastIndex += 1
        continue
      }
      const start = m.index
      const end = start + text.length
      if (overlaps(start, end)) continue
      spans.push({
        start,
        end,
        kind: rule.kind,
        priority: rule.extractPriority?.(m),
      })
    }
  }

  if (spans.length === 0) {
    return [{ text: raw, kind: 'plain' }]
  }

  spans.sort((a, b) => a.start - b.start)
  const out: QuickAddSegment[] = []
  let cursor = 0
  for (const s of spans) {
    if (s.start > cursor) {
      out.push({ text: raw.slice(cursor, s.start), kind: 'plain' })
    }
    out.push({
      text: raw.slice(s.start, s.end),
      kind: s.kind,
      priority: s.priority,
    })
    cursor = s.end
  }
  if (cursor < raw.length) {
    out.push({ text: raw.slice(cursor), kind: 'plain' })
  }
  return out
}
