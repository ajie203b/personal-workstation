import type { ComponentType } from 'react'
import type { ToolEntry } from '@/modules/tools/toolCatalog'
import type { PresetSubscriptionMarket } from '@/modules/tools/subscriptions/types'
import type { ShareClassification } from '@/lib/shareRoute'

export interface PrivateToolCommandAction {
  path: string
  to: string
  label: string
  keywords: string
}

export interface PrivateToolBadge {
  text: string
  tone: string
}

export interface PrivateShareClassifyInput {
  rawTitle: string
  rawText: string
  rawUrl: string
  rawPayload: string
  extractedUrl: string
  fallbackTitle: string
}

export interface PrivateToolsExtension {
  readonly enabled: boolean
  /** 追加到工具中心的扩展条目（公开版自动回退独立「文章离线」条目） */
  readonly toolEntries: readonly ToolEntry[]
  readonly pageTitles: Readonly<Record<string, string>>
  readonly commandActions: readonly PrivateToolCommandAction[]
  /** 仅在启用媒体下载扩展时提供「媒体下载 / 文章离线」双页签切换条 */
  readonly DownloadModeNav?: ComponentType<{ mode: 'media' | 'article' }>
  readonly FanqiePage?: ComponentType
  readonly ArchivePage?: ComponentType
  readonly MediaParsePage?: ComponentType
  /** 私有构建提供的增强版订阅源阅读/播放视图与管理页（支持完整 Legado 规则、多形态观感与书源显隐） */
  readonly SubscriptionViewPage?: ComponentType
  readonly SubscriptionsManagePage?: ComponentType
  /** 工具中心各私有卡片的实时徽标状态 */
  useToolBadges: () => Record<string, PrivateToolBadge | undefined>
  /** 私有构建预置的订阅源聚集地快捷入口（公开版不内置第三方聚合站） */
  readonly presetSubscriptionMarkets?: readonly PresetSubscriptionMarket[]
  /** 从分享文本中补全无协议头的裸链接（如 t.me/...） */
  extractExtraUrl?: (text: string) => string | null
  /** 扩展系统分享链接分类（媒体帖子 / 小说链接等） */
  classifySharePayload?: (input: PrivateShareClassifyInput) => ShareClassification | null
}
