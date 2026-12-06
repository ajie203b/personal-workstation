export type RssSourceKind = 'webview' | 'rss' | 'rule'

export type RssCompatStatus = 'full' | 'partial' | 'unsupported-script'

export interface RssSourceRules {
  articles?: string
  title?: string
  link?: string
  pubDate?: string
  image?: string
  description?: string
  content?: string
  nextUrl?: string
  toc?: Pick<RssSourceRules, 'articles' | 'title' | 'link'>
  tocUrl?: string
  searchUrl?: string
  search?: Pick<RssSourceRules, 'articles' | 'title' | 'link' | 'pubDate' | 'image' | 'description'>
}

export interface RssSource {
  id: string
  name: string
  url: string
  icon?: string
  group?: string
  comment?: string
  enabled: boolean
  kind: RssSourceKind
  singleUrl: boolean
  headerJson?: string
  customUa?: string
  enableJs: boolean
  injectJs?: string
  /** Legado 订阅源公共函数库（规则沙箱执行时自动注入，仅用于解析规则） */
  jsLib?: string
  /** 安全开关：包含 injectJs 的外部源默认关闭，由用户显式授权后才注入 */
  allowInjectJs: boolean
  sortUrl?: string
  rules?: RssSourceRules
  compatStatus: RssCompatStatus
  compatNotes?: string[]
  originUrl?: string
  createdAt: number
  updatedAt: number
  /** 保留导入原始 JSON 便于导出回 Legado 兼容格式 */
  rawJson?: string
}

export interface RssMarket {
  id: string
  name: string
  url: string
  note?: string
  createdAt: number
  updatedAt: number
}

export interface PresetSubscriptionMarket {
  id: string
  name: string
  url: string
  note?: string
}

export interface RssArticleItem {
  bookStage?: 'book' | 'chapter'
  id: string
  title: string
  link: string
  pubDate?: string
  image?: string
  description?: string
  content?: string
}

export interface RssArticlesCacheRow {
  sourceId: string
  category?: string
  items: RssArticleItem[]
  readLinks: string[]
  fetchedAt: number
}

export interface ParsedImportCandidate {
  source: Omit<RssSource, 'id' | 'createdAt' | 'updatedAt'>
  hasScript: boolean
  scriptWarnings: string[]
  dedupeKey: string
  existingId?: string
}

export interface LegadoRequestSpec {
  url: string
  method: 'GET' | 'POST'
  body?: string
  headers?: Record<string, string>
  /** 若为 data: URI（如 `data:;base64,MA==,{"type":0}`），直接本地解码不走网络 */
  dataPayload?: string
  /** Legado 选项 `{"type":0}` 表示以 hex 字符串传给规则 */
  dataType?: number
}

export interface SortCategory {
  name: string
  /** 保留原始模板与可选 Legado 请求选项（如 `,{"method":"POST","body":"..."}`）以便支持分页与 POST */
  rawUrl: string
  /** 首页展开后的纯 URL（便于显示与基础跳转） */
  url: string
}
