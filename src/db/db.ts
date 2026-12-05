import Dexie, { type Table } from 'dexie'
import type {
  StoredFanqieBook,
  StoredFanqieChapterRow,
  StoredReadingDirectoryProgressRow,
  StoredReadingSourceCheckRow,
  StoredReadingSourceRow,
} from './legacyPrivateSchema'
import type { MathNotePage } from '@/modules/tools/mathnotes/types'
import { restoreImportedRules } from '@/modules/tools/subscriptions/legadoParser'
import type { RssArticlesCacheRow, RssMarket, RssSource } from '@/modules/tools/subscriptions/types'
import { indexWikiLinks } from '@/modules/docs/wikiLinks'
import { canStoreQrHistory } from '@/lib/qrPrivacy'
import { trackSyncClocks, type ClockedRow } from '@/lib/syncClock'

export const TIERS = ['today', 'upcoming', 'anytime', 'someday'] as const
export type Tier = (typeof TIERS)[number]

export const TIER_LABEL: Record<Tier, string> = {
  today: '今日',
  upcoming: '近期',
  anytime: '随时',
  someday: '将来',
}

export type Priority = 0 | 1 | 2 | 3

export const PRIORITY_LABEL = ['P0 紧急', 'P1 重要', 'P2 普通', 'P3 低'] as const

export const PRIORITY_VAR: Record<Priority, string> = {
  0: 'var(--p0)',
  1: 'var(--p1)',
  2: 'var(--p2)',
  3: 'var(--p3)',
}

export type TaskStatus = 'todo' | 'doing' | 'done'
export type RepeatKind = 'daily' | 'weekly' | 'weekdays' | 'monthly'

/** 子任务/清单项（v1.3） */
export interface SubTask {
  id: string
  title: string
  done: boolean
}

export interface DocRef {
  docId: string
  /** 页码/块锚点定位串，如 `p3` / `b7`，可带 `#annId` 后缀闪烁批注 */
  anchor?: string
  label?: string
}

/** 任务 = 方案 3.3 数据模型（docRef / aiRef 即三模块互跳外键） */
export interface Task extends ClockedRow {
  id: string
  title: string
  notes?: string
  tier: Tier
  priority: Priority
  status: TaskStatus
  due?: string // YYYY-MM-DD
  dueTime?: string // HH:mm
  tags: string[]
  repeat?: RepeatKind
  /** 每周重复的星期集合（0=周日…6）： 「每周一三五」→ [1,3,5] */
  repeatDays?: number[]
  /** 每月重复的日号：「每月15号」→ 15 */
  repeatMonthDay?: number
  /**
   * 每个周期要打卡的次数（v3.1，默认 1）。
   * 「每天喝水 8 次」→ 8：每打一次 +1，打满才归档并生成下一次。
   * 这是**次数**，与列表里的显示位置无关（别再和 sortOrder 混在一起）。
   */
  repeatCount?: number
  /** 打卡时间点（HH:mm，可多个）：「早8点 晚9点」→ ['08:00','21:00']，用于提醒与展示 */
  repeatTimes?: string[]
  /** 当前周期的打卡进度；due 换天（或下一次任务生成）时归零 */
  checkin?: { due?: string; count: number; at: number }
  /** 预计用时（分钟），来自自然语言「30分钟」；详情里展示，用于估时 */
  estimateMinutes?: number
  /** 用户明确设置或从描述解析的计划开始时间；未设置时不补创建时刻 */
  startAt?: number
  /** 关联的文档文件夹（长期任务 ↔ 资料夹，v2.1） */
  folderId?: string
  docRef?: DocRef
  aiRef?: string
  subtasks?: SubTask[] // v1.3 子任务清单
  pinned?: boolean // v1.3 置顶（列表视图内沉顶）
  /** 用户拖动后的显示顺序，与打卡次数 repeatCount 独立。 */
  sortOrder?: number
  createdAt: number
  updatedAt: number
  doneAt?: number // 完成即入 Logbook
}

export interface SettingKV {
  key: string
  value: unknown
}

/* ============ 文档工作站（M2） ============ */

export type DocKind = 'pdf' | 'md' | 'epub' | 'docx' | 'pptx' | 'txt' | 'html'

export const DOC_KIND_LABEL: Record<DocKind, string> = {
  html: 'HTML',
  pdf: 'PDF',
  md: 'Markdown',
  epub: 'EPUB',
  docx: 'Word',
  pptx: 'PPT',
  txt: 'TXT',
}

export type DocReadStatus = 'unread' | 'reading' | 'done'

export interface DocMeta {
  author?: string
  year?: string
  venue?: string
  doi?: string
}

/** 文档元信息；文件本体按 hash 存 blobs 表（重命名不丢进度） */
export interface Doc extends ClockedRow {
  id: string
  /** 回收站删除时间；保留正文与阅读记录，手动清空时才彻底删除。 */
  deletedAt?: number
  hash: string
  title: string
  kind: DocKind
  size: number
  pages?: number // PDF 页数（首次打开时回填）
  addedAt: number
  /** 元信息最后修改时间：同步按它判新旧（只写 addedAt 的话标题/正文改动永远输给另一端） */
  updatedAt?: number
  lastOpenedAt?: number
  /** 所属文件夹（v2.1） */
  folderId?: string
  /** 来源网址（v3.3 网页转文档）：同一链接再抓时提示更新而不是重复入库 */
  sourceUrl?: string
  /** 星标收藏（Zotero P1） */
  starred?: boolean
  /** 阅读状态（Zotero P1） */
  readStatus?: DocReadStatus
  /** 多标签（Zotero P1） */
  tags?: string[]
  /** 文献元数据（Zotero P1） */
  meta?: DocMeta
}

/** 文档文件夹（v2.1）：给长期任务收拢资料，任务与文件夹互相链接 */
export interface Folder extends ClockedRow {
  id: string
  name: string
  /** 上级文件夹 id，支持多级文献目录树 */
  parentId?: string
  /** 关联的任务 id（一个文件夹对应一个长期任务；不设唯一约束，允许先建夹后关联） */
  taskId?: string
  createdAt: number
  updatedAt: number
}

/** 手写签名（v3.3 PDF 工具箱）：透明 PNG dataURL，拖到 PDF 页面上用 */
export interface SignatureRow {
  id: string
  name: string
  /** canvas.toDataURL('image/png') 的透明底签名 */
  dataUrl: string
  width: number
  height: number
  createdAt: number
}

/** 二维码历史（v3.3）：生成与扫码都记一条，方便复用 */
export interface QrHistoryRow {
  id: string
  /** generate | scan */
  action: 'generate' | 'scan'
  /** 原始内容（文本 / WiFi 串 / vCard…） */
  content: string
  /** 生成才有：内容模板类型 */
  kind?: 'text' | 'url' | 'wifi' | 'vcard' | 'email' | 'sms'
  createdAt: number
}

/** 沉浸排版设置（按文档记忆，方案 2.2） */
export interface DocSettings {
  theme: 'day' | 'night' | 'sepia' | 'dusk'
  fontSize: number // px
  leading: number // 行高倍数
  widthPct: number // 正文栏宽占比 50~100
  /** PDF 页宽倍数（v2.1）：1 = 适配阅读区，加载/手势缩放都写这里，按文档记忆 */
  zoom?: number
  /** PDF 宽屏双页视图 */
  pdfSpread?: boolean
  /** PDF 页边白边适度裁切 */
  pdfTrimMargins?: boolean
}

/**
 * 双坐标阅读位置（Readwise Reader 模式，方案 2.2）：
 * - lastScroll 瞬时滚动位置（防快速翻页污染，刷新级恢复）
 * - progress 深度阅读进度（关掉重开恢复的就是它）
 */
export interface ReadingPosition extends ClockedRow {
  hash: string
  lastScroll?: { top: number; at: number }
  progress?:
    | { kind: 'pdf'; page: number; offsetRatio: number }
    | { kind: 'md'; blockIdx: number; ratio: number }
    | { kind: 'flow'; segIdx: number; ratio: number; segmentedFlow?: true }
  /** 0~1 总进度，用于列表展示 */
  progressPct?: number
  settings?: DocSettings
  updatedAt: number
}

/** 旧版间隔重复记录，保留用于旧备份和同步数据。 */
export interface ReviewState {
  due: string
  interval: number
  ease: number
  reps: number
  lastAt?: number
}

/** 文本偏移以对应 Markdown 块或流式章节的 DOM 文本为准，允许跨段、跨章节。 */
export interface AnnotationTextAnchor {
  blockIdx: number
  start: number
  end: number
  text: string
}

/** 批注：文字高亮（≤4 色）或区域截图（M2.5），结构化存储可供任务消费 */
export interface Annotation extends ClockedRow {
  id: string
  docHash: string
  /** text=划词高亮（默认）；shot=区域截图（含 img 缩略图） */
  kind?: 'text' | 'shot'
  /** 截图缩略图（JPEG dataURL，最长边 ~480px，仅存本地） */
  img?: string
  /** PDF 归一化矩形（相对页宽高），MD 为 undefined */
  rects?: { x: number; y: number; w: number; h: number }[]
  page?: number // PDF 页码（1 起）
  blockIdx?: number // MD 块序号
  /** 新批注保存精确选区；旧批注仍通过 blockIdx + text 定位，无需迁移。 */
  textAnchors?: AnnotationTextAnchor[]
  segmentedFlow?: true
  text: string // 摘录（截图批注为备注文字）
  color: 'yellow' | 'green' | 'blue' | 'red'
  comment?: string
  createdAt: number
  /** 最后修改时间，同步按它取新 */
  updatedAt?: number
  /** 旧版批注附带的间隔重复记录 */
  review?: ReviewState
}

export interface Bookmark extends ClockedRow {
  id: string
  docHash: string
  label: string
  /** 与 Annotation 定位同构：pdf=p 页码；md=b 块号 */
  anchor: string
  /** 添加书签时该处的第一句话，只作列表摘要用（不参与索引，无需建表版本） */
  quote?: string
  createdAt: number
  updatedAt?: number
}

/** 删除墓碑（v2.0 同步）：记录本地删掉的 id，防止另一台设备把旧数据推回来 */
export interface Tombstone {
  id: string
  /** 删除发生时刻；同步时与记录自身的更新时间比较，谁新听谁 */
  ts: number
}

/* ============ v1.3 大更新 ============ */

/** 全文索引（导入时抽取，支持标题/内容搜索与命中定位） */
export interface DocText {
  hash: string
  kind: DocKind
  /** 全文纯文本（搜索用） */
  text: string
  outlinks?: string[]
  /** PDF/EPUB/PPTX：按页/章/片的分段文本，命中时可定位 */
  segments?: string[]
  segmentUnit?: 'page' | 'chapter' | 'slide'
  pdfTextLayerOrder?: true
  indexedAt: number
}

/** 专注会话（番茄钟落库，可绑定任务 → 每任务耗时统计） */
export interface FocusSession {
  id: string
  day: string // YYYY-MM-DD
  ts: number // 完成时刻
  minutes: number
  taskId?: string
}

/* ============ AI 助手面板（M3） ============ */

export type MessageState = 'queued' | 'streaming' | 'done' | 'cancelled' | 'failed'

/**
 * AI 资产（方案 2.3 改）：会员订阅 或 API 套餐，一张卡管理一个资产
 */
export type AiAssetKind = 'subscription' | 'api'

export interface AiProvider {
  id: string
  kind: AiAssetKind
  name: string
  /** 会员订阅：套餐名（如 ChatGPT Plus）；API：可留空 */
  planName?: string
  /** 会员订阅：到期日 YYYY-MM-DD */
  expiresAt?: string
  /** 会员订阅：续费周期 */
  cycle?: 'monthly' | 'yearly' | 'once'
  /** 账号 / 邮箱备注 */
  account?: string
  /** 官网 / 管理页链接 */
  manageUrl?: string
  /** API：OpenAI 兼容根地址 */
  baseUrl?: string
  /** API：Key 本地存储，永不明文回显 */
  apiKey?: string
  /** API：可用模型列表（可手填，也可从 /models 拉取） */
  models: string[]
  /** API：每百万 token 价格（可选，用于费用统计） */
  pricePrompt?: number
  priceCompletion?: number
  /** 额度展示（可选）：总额度与重置日 */
  quotaTotal?: number
  quotaUsed?: number
  quotaResetDay?: string // YYYY-MM-DD
  createdAt: number
}

export interface AiSession {
  id: string
  title: string
  providerId: string
  model: string
  sourceModule?: 'task' | 'doc'
  sourceId?: string
  sourceLabel?: string
  createdAt: number
  updatedAt: number
}

export interface AiMessage {
  id: string
  sessionId: string
  role: 'user' | 'assistant' | 'system'
  content: string
  state: MessageState
  model?: string
  tokensIn?: number
  tokensOut?: number
  latencyMs?: number
  /** failed 态的失败原因（保留已生成内容） */
  error?: string
  createdAt: number
}

export interface AiUsageRow {
  id: string
  ts: number
  provider: string
  model: string
  tokensIn: number
  tokensOut: number
  cost: number
  latencyMs: number
  module: 'chat' | 'task' | 'doc' // 发起来源模块（时间×模型×模块下钻）
  ok: boolean
}

export type FanqieBook = StoredFanqieBook
export type FanqieChapterRow = StoredFanqieChapterRow

export interface RankingChart {
  image: Blob
  date: string
  requestedAt: number
}

class WorkstationDB extends Dexie {
  rankingCharts!: Table<RankingChart, string>
  tasks!: Table<Task, string>
  settings!: Table<SettingKV, string>
  docs!: Table<Doc, string>
  blobs!: Table<{ hash: string; blob: Blob }, string>
  positions!: Table<ReadingPosition, string>
  annotations!: Table<Annotation, string>
  bookmarks!: Table<Bookmark, string>
  aiProviders!: Table<AiProvider, string>
  aiSessions!: Table<AiSession, string>
  aiMessages!: Table<AiMessage, string>
  aiUsage!: Table<AiUsageRow, string>
  docText!: Table<DocText, string>
  focusSessions!: Table<FocusSession, string>
  tombstones!: Table<Tombstone, string>
  folders!: Table<Folder, string>
  fanqieBooks!: Table<StoredFanqieBook, string>
  fanqieChapters!: Table<StoredFanqieChapterRow, string>
  readingSources!: Table<StoredReadingSourceRow, string>
  readingSourceChecks!: Table<StoredReadingSourceCheckRow, string>
  readingDirectory!: Table<StoredReadingDirectoryProgressRow, string>
  signatures!: Table<SignatureRow, string>
  qrHistory!: Table<QrHistoryRow, string>
  mathNotes!: Table<MathNotePage, string>
  rssSources!: Table<RssSource, string>
  rssMarkets!: Table<RssMarket, string>
  rssArticlesCache!: Table<RssArticlesCacheRow, string>

  constructor() {
    super('workstation')
    this.version(1).stores({
      tasks: 'id, tier, status, priority, due, doneAt, updatedAt',
      settings: 'key',
    })
    // v2（M2）：新增文档相关表，纯增表无需数据迁移
    this.version(2).stores({
      docs: 'id, hash, kind, lastOpenedAt',
      blobs: 'hash',
      positions: 'hash',
      annotations: 'id, docHash, page, blockIdx, createdAt',
      bookmarks: 'id, docHash',
    })
    // v3（M3）：AI 面板
    this.version(3).stores({
      aiProviders: 'id, name, createdAt',
      aiSessions: 'id, updatedAt, sourceModule',
      aiMessages: 'id, sessionId, createdAt',
      aiUsage: 'id, ts, provider, model, module',
    })
    // v4（v1.3）：全文索引 + 专注会话（纯增表）
    this.version(4).stores({
      docText: 'hash',
      focusSessions: 'id, day, taskId, ts',
    })
    // v5（v2.0）：同步墓碑（纯增表）
    this.version(5).stores({
      tombstones: 'id, ts',
    })
    // v6（v2.1）：文档文件夹 + 任务开始时间/所属文件夹
    this.version(6).stores({
      tasks: 'id, tier, status, priority, due, doneAt, updatedAt, folderId',
      docs: 'id, hash, kind, lastOpenedAt, folderId',
      folders: 'id, taskId, createdAt',
    })
    // v7（v2.0.1）：AI 面板已下线，aiProviders 里留着明文 apiKey —— 本机也一并清掉，
    // 免得旧数据还能被导出、快照或 WebDAV 同步带出去
    this.version(7).stores({}).upgrade(async (tx) => {
      await tx.table('aiProviders').clear()
    })
    // v8（v2.2）：番茄小说本地书架（纯增表；正文不参与备份/同步）
    this.version(8).stores({
      fanqieBooks: 'id, savedAt',
      fanqieChapters: 'id, bookId, index',
    })
    // v9（v3.3）：工具矩阵——文档来源网址、手写签名、二维码历史（纯增字段/表）
    this.version(9).stores({
      docs: 'id, hash, kind, lastOpenedAt, folderId, sourceUrl',
      signatures: 'id, createdAt',
      qrHistory: 'id, action, createdAt',
    })
    // v10（手写计算）：数学笔记页——笔迹 + 识别结果（纯增表；进 JSON 备份 / 自动快照 / WebDAV 同步，笔迹紧凑编码）
    this.version(10).stores({
      mathNotes: 'id, updatedAt',
    })
    // v11（Zotero P1）：多级目录树 + 文档标签多值索引
    this.version(11).stores({
      docs: 'id, hash, kind, lastOpenedAt, folderId, sourceUrl, *tags',
      folders: 'id, taskId, parentId, createdAt',
    })
    // 可重新下载的本机缓存，不参与备份与同步。
    this.version(12).stores({ rankingCharts: '' })
    this.version(13).stores({
      readingSources: 'id, signature',
      readingSourceChecks: 'id',
      readingDirectory: 'id',
    })
    this.version(14).stores({ docText: 'hash, *outlinks' }).upgrade((tx) =>
      tx.table<DocText>('docText').toCollection().modify((row) => { row.outlinks = indexWikiLinks(row.text) }),
    )
    this.version(15).stores({}).upgrade((tx) =>
      tx.table<QrHistoryRow>('qrHistory').filter(row => !canStoreQrHistory(row)).delete(),
    )
    // v16（订阅源 / 轻应用容器）：源列表与自定义源聚集地走独立同步文件，文章缓存仅存本机
    this.version(16).stores({
      rssSources: 'id, group, enabled, updatedAt',
      rssMarkets: 'id, updatedAt',
      rssArticlesCache: 'sourceId, fetchedAt',
    })
    this.version(17).stores({}).upgrade(tx => tx.table<RssSource>('rssSources')
      .filter(row => row.kind === 'webview' && !row.rules && Boolean(row.rawJson))
      .modify(row => { Object.assign(row, restoreImportedRules(row)) }))
    trackSyncClocks(this.tasks, row => row.updatedAt ?? row.createdAt)
    trackSyncClocks(this.docs, row => row.updatedAt ?? row.addedAt)
    trackSyncClocks(this.positions, row => row.updatedAt)
    trackSyncClocks(this.annotations, row => row.updatedAt ?? row.createdAt)
    trackSyncClocks(this.bookmarks, row => row.updatedAt ?? row.createdAt)
    trackSyncClocks(this.folders, row => row.updatedAt)
  }
}

export const db = new WorkstationDB()
