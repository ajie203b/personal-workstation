/**
 * 本地 OCR 实况文本实体抽取（对标 iOS Live Text / Google Lens）：
 * 从识别出的纯文本中抽取可操作的日期时间、电话号码、电子邮箱和网址，
 * 供界面高亮点击：点日期直接转任务（走 NLP），点电话/邮箱一键复制，点网址直接打开。
 */

export type OcrEntityKind = 'date' | 'phone' | 'email' | 'url'

export interface OcrEntityMatch {
  kind: OcrEntityKind
  text: string
  start: number
  end: number
}

export type OcrTextSegment =
  | { kind: 'text'; text: string }
  | { kind: OcrEntityKind; text: string }

interface PatternSpec {
  kind: OcrEntityKind
  regex: RegExp
  priority: number
}

const PATTERNS: readonly PatternSpec[] = [
  {
    kind: 'url',
    regex: /https?:\/\/[^\s"'<>，。；！？）】》」』]+/gi,
    priority: 4,
  },
  {
    kind: 'email',
    regex: /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g,
    priority: 4,
  },
  {
    kind: 'date',
    regex: new RegExp(
      [
        // 2026年12月10日 / 2026-12-10 / 2026/12/10（要求数字前后边界，避免截断座机号如 025-84315000 中的 5-8）
        String.raw`(?<!\d)(?:20\d{2}\s*[-/.年]\s*)?(?:1[0-2]|0?[1-9])\s*[-/.月]\s*(?:3[01]|[12]\d|0?[1-9])(?:\s*[日号])?(?!\d)(?:\s*(?:上午|下午|中午|晚上|今晚|明晚|早上|凌晨)?\s*(?:[01]?\d|2[0-3])\s*[:：点时]\s*(?:[0-5]\d|半)?)?`,
        // 本周五下午 14:00 / 下周一 9:30 / 周三前 / 明天上午 10 点
        String.raw`(?:(?:本|这|下)?(?:周|星期)[一二三四五六日天]|今天|明天|后天|大后天|今晚|明晚|明早)(?:\s*(?:上午|下午|中午|晚上|早上|凌晨)?\s*(?:[01]?\d|2[0-3])\s*[:：点时]\s*(?:[0-5]\d|半)?)?(?:前|之前|截止)?`,
      ].join('|'),
      'g',
    ),
    priority: 3,
  },
  {
    kind: 'phone',
    regex: /(?<!\d)(?:(?:\+?86[\s-]?)?1[3-9]\d[\s-]?\d{4}[\s-]?\d{4}|(?:0\d{2,3}[-\s]?)?[2-9]\d{6,7}|(?:400|800)[-\s]?\d{3}[-\s]?\d{4})(?!\d)/g,
    priority: 2,
  },
]

function isValidDateMatch(raw: string): boolean {
  const s = raw.trim()
  if (s.length < 2) return false
  // 排除纯小数或版本号（如 1.2 / 3.14），要求数字日期带分隔符且合理或含中文时间词
  if (/^\d{1,2}\.\d{1,2}$/.test(s)) return false
  return true
}

function isValidPhoneMatch(raw: string): boolean {
  const digits = raw.replace(/\D/g, '')
  if (digits.length < 7 || digits.length > 13) return false
  // 排除纯 8 位日期如 20261210
  if (/^20\d{2}(?:0[1-9]|1[0-2])(?:0[1-9]|[12]\d|3[01])$/.test(digits)) return false
  return true
}

/** 扫描文本中所有不重叠的可操作实体，按出现位置排序 */
export function scanOcrEntities(text: string): OcrEntityMatch[] {
  if (!text) return []
  const candidates: Array<OcrEntityMatch & { priority: number }> = []
  for (const spec of PATTERNS) {
    const re = new RegExp(spec.regex.source, spec.regex.flags)
    let m: RegExpExecArray | null
    while ((m = re.exec(text)) !== null) {
      const value = m[0].trim()
      if (!value) continue
      if (spec.kind === 'date' && !isValidDateMatch(value)) continue
      if (spec.kind === 'phone' && !isValidPhoneMatch(value)) continue
      const leading = m[0].indexOf(value)
      const start = m.index + Math.max(0, leading)
      candidates.push({
        kind: spec.kind,
        text: value,
        start,
        end: start + value.length,
        priority: spec.priority,
      })
    }
  }
  // 高优先级、更长、靠前的实体优先占位，解决重叠冲突（例如 URL 里的日期/数字串不被拆成日期或电话）
  candidates.sort((a, b) => b.priority - a.priority || (b.end - b.start) - (a.end - a.start) || a.start - b.start)
  const accepted: OcrEntityMatch[] = []
  for (const item of candidates) {
    const overlap = accepted.some((other) => item.start < other.end && item.end > other.start)
    if (!overlap) {
      accepted.push({ kind: item.kind, text: item.text, start: item.start, end: item.end })
    }
  }
  return accepted.sort((a, b) => a.start - b.start)
}

/** 去重汇总实体列表（用于识别结果上方的快捷操作芯片栏） */
export function extractOcrEntities(text: string): Array<{ kind: OcrEntityKind; text: string }> {
  const seen = new Set<string>()
  const out: Array<{ kind: OcrEntityKind; text: string }> = []
  for (const m of scanOcrEntities(text)) {
    const key = `${m.kind}:${m.text.replace(/\s+/g, '')}`
    if (seen.has(key)) continue
    seen.add(key)
    out.push({ kind: m.kind, text: m.text })
  }
  return out
}

/** 将文本切分为普通文本与可点击实体的交替片段 */
export function splitOcrEntitySegments(text: string): OcrTextSegment[] {
  const matches = scanOcrEntities(text)
  if (!matches.length) return text ? [{ kind: 'text', text }] : []
  const segments: OcrTextSegment[] = []
  let cursor = 0
  for (const m of matches) {
    if (m.start > cursor) segments.push({ kind: 'text', text: text.slice(cursor, m.start) })
    segments.push({ kind: m.kind, text: m.text })
    cursor = m.end
  }
  if (cursor < text.length) segments.push({ kind: 'text', text: text.slice(cursor) })
  return segments
}
