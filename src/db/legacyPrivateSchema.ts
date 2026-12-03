/**
 * 保留旧版本与可选扩展共用的 IndexedDB 表记录类型（仅纯数据结构，无业务逻辑）。
 * 无论是否加载可选私有工具扩展，WorkstationDB 均维持相同的表结构版本（v8 / v13），
 * 确保用户本机数据完全兼容、不丢失。
 */

export interface StoredFanqieChapterMeta {
  index: number
  itemId: string
  title: string
  volume?: string
  wordCount?: number
  url?: string
  locked?: boolean
  paid?: boolean
}

export interface StoredFanqieBook {
  id: string
  title: string
  author: string
  cover?: string
  abstract: string
  status: string
  wordCount?: number
  chapterCount: number
  tags: string[]
  lastChapterTitle?: string
  updatedAt?: number
  chapters: StoredFanqieChapterMeta[]
  downloadedCount: number
  createdAt: number
  savedAt: number
  lastError?: string
  catalogComplete?: boolean
  catalogNote?: string
  alternates?: unknown[]
  downloadStats?: Record<string, unknown>
  readingSource?: Record<string, unknown>
}

export interface StoredFanqieChapterRow {
  /** `${bookId}:${itemId}` */
  id: string
  bookId: string
  itemId: string
  index: number
  title: string
  volume?: string
  content: string
  savedAt: number
}

export interface StoredReadingSourceRow {
  id: string
  signature: string
  source: Record<string, unknown>
  enabled?: boolean
  autoDisabled?: boolean
  disabledReason?: string
}

export interface StoredReadingSourceCheckRow {
  id: string
  signature: string
  state: 'available' | 'inconclusive' | 'failed'
  checkedAt: number
  latencyMs: number
  consecutiveFailures?: number
  successes?: number
  failures?: number
  [key: string]: unknown
}

export interface StoredReadingDirectoryProgressRow {
  id: 'yckceo'
  revision: number
  page: number
  lastPage: number
  pending: string[]
  reviewed: number
  saved: number
  skipped: number
  duplicates: number
  failed?: number
  failureSamples?: { id: string; kind: string; message: string }[]
}
