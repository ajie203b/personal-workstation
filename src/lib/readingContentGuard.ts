import type { FanqieBookInfo, FanqieChapterMeta } from './fanqie'

/** 商业付费 / 试读 / 外链转码域名黑名单（含常见主域与子域）。 */
const PAID_OR_REDIRECT_HOST_RE = /(?:^|\.)(?:qidian\.com|qdmm\.com|yuewen\.com|zongheng\.com|17k\.com|jjwxc\.net|zhulang\.com|zhuishushenqi\.com|faloo\.com|ciweimao\.com|sfacg\.com|shuqi\.com|ireader\.com\.cn|weread\.qq\.com|book\.qq\.com|yunqi\.qq\.com|chuangshi\.qq\.com|xs\.qq\.com|hongxiu\.com|xxsy\.net|xs8\.cn|readnovel\.com|motie\.com|heiyan\.com|tadu\.com|qimao\.com|hongshu\.com|yuedu\.163\.com|fanqienovel\.com|fqnovel\.com|migu\.cn|cmread\.com|changpei\.com|gongzicp\.com|linovel\.net|po18[a-z0-9-]*\.[a-z]+|haitang\.cc|myhaitang\.cc|douban\.com|wikisource\.org|ximalaya\.com|lrts\.me)$/i

const PAID_SOURCE_NAME_RE = /(?:起点|纵横|晋江|17k|逐浪|追书神器|飞卢|刺猬猫|菠萝包|书旗|掌阅|微信读书|红袖|潇湘|磨铁|黑岩|塔读|七猫|云起书院|创世中文|网易云阅读|咪咕阅读|轻之文库|海棠|po18|长佩|收费|付费|正版试读)/i

export function isBlockedPaidHost(urlOrHost: string): boolean {
  let host = urlOrHost.trim().toLowerCase()
  if (host.includes('://')) {
    try { host = new URL(host).hostname.toLowerCase() } catch { return false }
  }
  return PAID_OR_REDIRECT_HOST_RE.test(host)
}

export function isBlockedPaidReadingSource(base: string, name = '', group = ''): boolean {
  if (isBlockedPaidHost(base)) return true
  if (PAID_SOURCE_NAME_RE.test(name)) return true
  if (/(?:付费|正版|VIP|收费|漫画|听书|音频|视频|有声)/i.test(group)) return true
  return false
}

const PAID_CHAPTER_TITLE_RE = /(?:^|[\s【[(（])(?:vip|付费|收费|订阅|解锁|🔒)(?:[\s】\])）:：]|$)|\bvip\s*卷/i

export function isLockedOrPaidChapter(meta: Pick<FanqieChapterMeta, 'title' | 'locked' | 'paid'>): boolean {
  return Boolean(meta.locked || meta.paid || PAID_CHAPTER_TITLE_RE.test(meta.title))
}

/** 典型付费墙 / 导流原站 / 转码失败 / 反爬占位指纹。 */
const PAYWALL_PATTERNS = [
  /(?:本章|此章|该章|后续章节).{0,16}(?:为\s*vip|需(?:要)?(?:付费|订阅|购买|解锁|开通)|仅(?:限|供)(?:会员|vip|试读))/i,
  /(?:开通|升级)\s*vip.{0,20}(?:阅读|查看|解锁)/i,
  /(?:订阅|购买)(?:本章|后续|全本).{0,16}(?:阅读|解锁|继续)/i,
  /(?:原网页|当前页面)?仅提供试读/i,
  /请(?:下载|打开|前往).{0,16}(?:app|客户端|正版).{0,16}(?:阅读|查看|解锁|继续)/i,
  /完整(?:正文|内容|章节).{0,16}(?:请|需)(?:到|前往|下载|登录)/i,
]

const REDIRECT_OR_TRANSCODE_PATTERNS = [
  /(?:前往|点击|跳转到?)\s*(?:原站|源站|原网页|原文链接)/i,
  /(?:正在|尝试)转码.{0,12}(?:请稍候|原站|查看原文)/i,
  /转码失败.{0,20}(?:原站|原网页|查看原文)/i,
  /此(?:站点|页面|内容).{0,12}(?:不支持转码|请访问原)/i,
]

const ANTICRAWL_OR_STUB_PATTERNS = [
  /^本章节内容为空[，,]?请翻页[。！!]?$/u,
  /(?:内容|章节)(?:正在|还在)(?:手打|加载|同步|获取|更新)中/i,
  /(?:防盗章|防采集|请稍后(?:刷新|再试|重试)|章节内容(?:为空|获取失败|丢失|不存在))/i,
  /(?:检测到异常访问|人机验证|安全验证|cloudflare|verify you are human|access denied)/i,
]

const UNFINISHED_PAGINATION_RE = /(?:本章未完|未完待续|请点击下一页|点击下一页继续阅读|还有下一页)[。！!.\s…]*$/u

export type ChapterContentIssue = 'empty' | 'too_short' | 'paywall' | 'redirect' | 'anticrawl' | 'truncated'

export interface ChapterContentCheck {
  ok: boolean
  issue?: ChapterContentIssue
  reason?: string
  visibleLength: number
}

const SECTION_HEADING_RE = /^(?:[上中下][部卷篇]|第[一二三四五六七八九十百零〇\d]+[部卷篇]|序[章幕言]?|楔子|前言|后记|番外|感言)(?:[\s：:·、—-]|$)/u

/** 常见非正文单章（新书预告、完本感言、请假条、推书等），通常只有几十到一两百字。 */
export const NON_STORY_CHAPTER_RE = /(?:新书|完本感言|完结感言|上架感言|感言|推书|请假|单章|通知|公告|致读者|说明|后记|番外|楔子|序[章言]|致谢|发新书|开新书)/u

export function isSectionHeadingChapter(title: string, content: string): boolean {
  const cleanTitle = title.replace(/\s+/g, '')
  const cleanContent = content.replace(/\s+/g, '')
  return Boolean(cleanTitle && cleanContent === cleanTitle && SECTION_HEADING_RE.test(title.trim()))
}

export function isNonStoryNoticeChapter(title: string): boolean {
  return NON_STORY_CHAPTER_RE.test(title.trim())
}

export function inspectChapterContent(
  content: string,
  title: string,
  options: { minChars?: number; expectedWordCount?: number; allowShortHeading?: boolean } = {},
): ChapterContentCheck {
  const trimmed = content.trim()
  const visible = trimmed.replace(/\s+/g, '')
  const visibleLength = visible.length
  if (!visibleLength) {
    return { ok: false, issue: 'empty', reason: '章节正文为空', visibleLength }
  }
  if (options.allowShortHeading && isSectionHeadingChapter(title, trimmed)) {
    return { ok: true, visibleLength }
  }
  // 付费墙/导流/反爬检测：长篇正文里偶发台词不应误杀，因此短文本严格检查全篇，长文本仅检查首尾 400 字。
  const sample = visibleLength <= 900 ? trimmed : trimmed.slice(0, 400) + '\n' + trimmed.slice(-400)
  for (const pattern of PAYWALL_PATTERNS) {
    if (pattern.test(sample) && visibleLength < 1200) {
      return { ok: false, issue: 'paywall', reason: '正文为付费解锁或试读提示', visibleLength }
    }
  }
  for (const pattern of REDIRECT_OR_TRANSCODE_PATTERNS) {
    if (pattern.test(sample) && visibleLength < 1200) {
      return { ok: false, issue: 'redirect', reason: '正文为原站跳转或转码提示', visibleLength }
    }
  }
  for (const pattern of ANTICRAWL_OR_STUB_PATTERNS) {
    if (pattern.test(sample) && visibleLength < 900) {
      return { ok: false, issue: 'anticrawl', reason: '正文为防盗占位或站点拦截页', visibleLength }
    }
  }
  if (UNFINISHED_PAGINATION_RE.test(trimmed.slice(-120)) && visibleLength < 1500) {
    return { ok: false, issue: 'truncated', reason: '章节分页未完整拉取（正文尾部提示未完待续）', visibleLength }
  }
  const minChars = options.allowShortHeading && isNonStoryNoticeChapter(title)
    ? Math.min(options.minChars ?? 120, 10)
    : (options.minChars ?? 120)
  if (visibleLength < minChars) {
    return { ok: false, issue: 'too_short', reason: `正文过短（仅 ${visibleLength} 字），疑似残缺或试读`, visibleLength }
  }
  if (options.expectedWordCount && options.expectedWordCount > 200 && visibleLength < options.expectedWordCount * 0.45) {
    return { ok: false, issue: 'truncated', reason: `正文疑似截断（仅 ${visibleLength} / 声明 ${options.expectedWordCount} 字）`, visibleLength }
  }
  return { ok: true, visibleLength }
}

export interface CatalogQualityCheck {
  ok: boolean
  reason?: string
  paidCount: number
  paidRatio: number
  inferredMaxOrdinal?: number
}

function extractChapterNumber(title: string): number | undefined {
  const normalized = title.normalize('NFKC')
  const arabic = /第\s*(\d{1,6})\s*[章节回]/.exec(normalized)?.[1]
    ?? /^(?:chapter|chap)?\s*(\d{1,6})(?:[.、\s]|$)/i.exec(normalized)?.[1]
  if (arabic) {
    const n = Number(arabic)
    return Number.isSafeInteger(n) && n > 0 && n < 100_000 ? n : undefined
  }
  return undefined
}

export function inspectCatalogQuality(book: Pick<FanqieBookInfo, 'chapters' | 'chapterCount' | 'catalogComplete'>): CatalogQualityCheck {
  const total = book.chapters.length
  if (!total) return { ok: false, reason: '目录为空', paidCount: 0, paidRatio: 0 }
  const paidCount = book.chapters.filter(isLockedOrPaidChapter).length
  const paidRatio = paidCount / total
  // 零容忍付费章节：只要存在超过 2 章或 5% 以上的锁定/付费章，即判为需付费解锁的书
  if (paidCount > 2 || (total >= 10 && paidRatio >= 0.05) || (total < 10 && paidCount > 0)) {
    return { ok: false, reason: `目录含 ${paidCount} 个付费/锁定章节`, paidCount, paidRatio }
  }
  // 检查目录断层：若末章编号远大于已加载章节数，说明目录分页失败或中间大段缺失
  const tailSlice = book.chapters.slice(-5)
  let maxTailNum = 0
  for (const ch of tailSlice) {
    const num = extractChapterNumber(ch.title)
    if (num && num > maxTailNum) maxTailNum = num
  }
  if (maxTailNum >= 50 && total < maxTailNum * 0.55) {
    return {
      ok: false,
      reason: `目录疑似严重缺章（已加载 ${total} 章，末章编号已达第 ${maxTailNum} 章）`,
      paidCount,
      paidRatio,
      inferredMaxOrdinal: maxTailNum,
    }
  }
  if (book.catalogComplete === false || (book.chapterCount > 0 && total < book.chapterCount * 0.85)) {
    return {
      ok: false,
      reason: `目录不完整（已加载 ${total} / 声明 ${book.chapterCount} 章）`,
      paidCount,
      paidRatio,
      inferredMaxOrdinal: maxTailNum || undefined,
    }
  }
  return { ok: true, paidCount, paidRatio, inferredMaxOrdinal: maxTailNum || undefined }
}

/**
 * 安全校验并执行 Legado 的 `##pattern##replacement##onlyFirst` 正则清洗规则。
 * 拒绝过长或含明显回溯炸弹风险（嵌套量词）的正则。
 */
const NESTED_QUANTIFIER_RE = /\([^)]*[+*][^)]*\)[+*?]|\(\?<=|\(\?<!/

export function isSafeRuleRegex(pattern: string): boolean {
  if (!pattern || pattern.length > 260) return false
  if (NESTED_QUANTIFIER_RE.test(pattern)) return false
  try {
    // 尝试编译验证合法性
    new RegExp(pattern, 'gu')
    return true
  } catch {
    try {
      new RegExp(pattern, 'g')
      return true
    } catch {
      return false
    }
  }
}

export interface ParsedRuleRegex {
  baseRule: string
  pattern?: string
  replacement?: string
  onlyFirst?: boolean
}

export function splitRuleRegex(rawRule: string): ParsedRuleRegex {
  const idx = rawRule.indexOf('##')
  if (idx === -1) return { baseRule: rawRule.trim() }
  const baseRule = rawRule.slice(0, idx).trim()
  const rest = rawRule.slice(idx + 2)
  const parts = rest.split('##')
  const pattern = parts[0] ?? ''
  if (!pattern || !isSafeRuleRegex(pattern)) return { baseRule }
  const replacement = parts[1] ?? ''
  const onlyFirst = parts.length >= 3 && parts[2] === ''
  return { baseRule, pattern, replacement, onlyFirst }
}

export function applyRuleRegex(text: string, parsed: ParsedRuleRegex): string {
  if (!parsed.pattern || !text) return text
  // 限制输入长度防止极端大页面拖慢正则
  const target = text.length > 250_000 ? text.slice(0, 250_000) : text
  const flags = parsed.onlyFirst ? 'm' : 'gm'
  try {
    return target.replace(new RegExp(parsed.pattern, flags), parsed.replacement ?? '')
  } catch {
    return text
  }
}
