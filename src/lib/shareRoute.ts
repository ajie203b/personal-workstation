/**
 * 智能分享收件箱分类器（Phase 3）：
 * 统一解析 Web Share Target 与安卓 ACTION_SEND 传入的 title / text / url，
 * 识别网页文章与纯文本（启用私有工具扩展时也支持媒体帖子与小说链接）并生成直达目标路由。
 */
import { privateTools } from '@private-tools'

export type ShareIntentKind = 'media' | 'fanqie' | 'article' | 'text'

export interface ShareClassification {
  kind: ShareIntentKind
  title: string
  text: string
  url: string
  /** 传给目标工具或保存的完整原文 */
  rawPayload: string
  /** 建议的主分流路由（纯文本为 null，由用户选择入文档库或转任务） */
  primaryRoute: string | null
  primaryLabel: string
  badge: string
}

const URL_RE = /https?:\/\/[^\s"'<>]+/i
const TRAILING_PUNCT_RE = /[),.;!?，。；！？、）】》」』’”\]]+$/

export function extractFirstHttpUrl(input: string): string {
  const m = URL_RE.exec(input)
  if (!m) return ''
  const candidate = m[0].replace(TRAILING_PUNCT_RE, '')
  try {
    const u = new URL(candidate)
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return ''
    return u.href
  } catch {
    return ''
  }
}

export function classifySharePayload(input: {
  title?: string | null
  text?: string | null
  url?: string | null
}): ShareClassification {
  const rawTitle = (input.title ?? '').trim()
  const rawText = (input.text ?? '').trim()
  const rawUrl = (input.url ?? '').trim()

  const extractedUrl = extractFirstHttpUrl(rawUrl)
    || extractFirstHttpUrl(rawText)
    || extractFirstHttpUrl(privateTools.extractExtraUrl?.(rawUrl) ?? privateTools.extractExtraUrl?.(rawText) ?? '')
  const rawPayload = [rawText, rawUrl && !rawText.includes(rawUrl) ? rawUrl : ''].filter(Boolean).join('\n\n')
  const fallbackTitle = rawTitle || (extractedUrl ? (() => {
    try { return new URL(extractedUrl).hostname.replace(/^www\./, '') } catch { return '分享链接' }
  })() : '分享内容')

  const custom = privateTools.classifySharePayload?.({
    rawTitle,
    rawText,
    rawUrl,
    rawPayload,
    extractedUrl,
    fallbackTitle,
  })
  if (custom) return custom

  if (extractedUrl) {
    return {
      kind: 'article',
      title: fallbackTitle,
      text: rawText,
      url: extractedUrl,
      rawPayload: rawPayload || extractedUrl,
      primaryRoute: `/tools/article?url=${encodeURIComponent(extractedUrl)}`,
      primaryLabel: '离线剪藏（带图片）',
      badge: '网页文章链接',
    }
  }

  return {
    kind: 'text',
    title: fallbackTitle,
    text: rawText,
    url: '',
    rawPayload,
    primaryRoute: null,
    primaryLabel: '存入文档工作站',
    badge: '纯文本内容',
  }
}
