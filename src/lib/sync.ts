import { CapacitorHttp, registerPlugin } from '@capacitor/core'
import { fetch as tauriFetch } from '@tauri-apps/plugin-http'
import type { Table } from 'dexie'
import { db, type Annotation, type Bookmark, type Doc, type Task } from '@/db/db'
import { packMathNote, unpackMathNote, type PackedMathNote } from '@/modules/tools/mathnotes/backupCodec'
import { mergeQuotaRecords, QUOTA_KEY } from '@/modules/stats/aiQuota'
import { isNative, isTauri } from './native'
import { base64ToBytes, bytesToBase64 } from './http'
import { decryptSyncText, maybeEncryptSyncText } from './syncCrypto'
import { mergePayloads, type SyncPayload } from './syncMerge'
import { keepIncomingSyncClocks } from './syncClock'
import { consumeWebdavQuota, markWebdavRateLimited, type WebdavRequestPriority } from './syncQuota'
import { planReconcile } from './syncReconcile'
import {
  buildMathNotesFile,
  mergeMathNotes,
  noteContentFingerprint,
  noteTombstones,
  parseMathNotesFile,
  MATH_NOTES_SYNC_FILE,
  type MathNotesBaseline,
  type MathNotesSyncFile,
} from './mathNotesSyncMerge'
import {
  buildSubscriptionsSyncFile,
  mergeSubscriptionsSync,
  parseSubscriptionsSyncFile,
  SUBSCRIPTIONS_SYNC_FILE,
} from '@/modules/tools/subscriptions/syncMerge'
import { parseGridState, TOOL_GRID_STATE_KEY, TOOL_VISITS_KEY } from '@/modules/tools/toolOrder'

/**
 * 可选 WebDAV 同步（v2.0）：本地优先不变，只是把同一份数据放到自己的 WebDAV 上。
 *
 * 远端布局（相对配置里的目录）：
 *   sync.json            全部结构化数据（任务/文档元信息/批注/书签/位置/专注/墓碑）
 *   mathnotes-sync.json  手写计算笔记（独立文件：旧版客户端会重写整份 sync.json、抹掉不认识的字段，
 *                        独立文件它们不碰；规则见 mathNotesSyncMerge.ts）
 *   blobs/<hash>.b64     文档本体（base64 存文本，避免 WebView 里传二进制要过 CORS / 原生插件）
 *
 * 合并规则在 syncMerge.ts（纯函数、有单测）。文档本体按 hash 寻址：只传缺的那几份。
 * 安卓壳内走 CapacitorHttp、Windows 桌面版走原生请求，不受浏览器 CORS 限制；
 * 开发预览仅用于界面与测试，不作为正式同步端。
 */

export interface WebdavConfig {
  url: string
  username: string
  password: string
  auto: boolean
  /**
   * 文档本体同步上限（MB）：
   * - undefined：默认全部同步（与既有安卓/电脑全量行为 100% 兼容）
   * - 20：仅同步 ≤20 MB 附件，超大 PDF 阅读时按需拉取
   * - 0：仅同步元数据与笔记，所有文档附件均按需拉取
   */
  maxBlobMb?: number
  /**
   * 可选端到端加密口令（Phase 4）：
   * 留空则保持明文兼容；填写后用 PBKDF2 + AES-256-GCM 加密 sync.json / mathnotes-sync.json / blobs/*，
   * 口令仅存本机，不随备份或同步上传。
   */
  e2eePassphrase?: string
}

/** 坚果云预设目录：用户只需填账号和应用密码 */
export const JIANGUOYUN_URL = 'https://dav.jianguoyun.com/dav/Kairos/'

const CFG_KEY = 'webdav'
const LAST_KEY = 'lastSyncAt'
const LAST_ERROR_KEY = 'lastSyncError'
const AUTO_BACKOFF_KEY = 'lastSyncBackoff'
/** 笔记同步失败的原因（主同步照常成功；成功一次就清掉） */
const MATH_ERROR_KEY = 'lastMathNotesSyncError'
const SUBSCRIPTIONS_ERROR_KEY = 'subscriptionsSyncError'
const MATH_BASELINE_KEY = 'mathNotesSyncBaseline'
/** 本机的笔记清空纪元（只在本机，不进导出 / 同步，见 tasks.ts LOCAL_ONLY_SETTINGS） */
export const MATH_EPOCH_KEY = 'mathNotesSyncEpoch'
const SYNC_FILE = 'sync.json'
const AUTO_MIN_INTERVAL = 10 * 60 * 1000
const BACKOFF_BASE_MS = 5 * 60 * 1000
const BACKOFF_MAX_MS = 6 * 60 * 60 * 1000

interface SyncBackoff {
  failures: number
  nextAt: number
}

export async function getWebdavConfig(): Promise<WebdavConfig | null> {
  const row = await db.settings.get(CFG_KEY)
  return (row?.value as WebdavConfig | undefined) ?? null
}

export async function setWebdavConfig(cfg: WebdavConfig | null): Promise<void> {
  if (cfg) await db.settings.put({ key: CFG_KEY, value: cfg })
  else await db.settings.delete(CFG_KEY)
}

export async function getLastSyncAt(): Promise<number | null> {
  const row = await db.settings.get(LAST_KEY)
  return typeof row?.value === 'number' ? row.value : null
}

/* ---------------- 传输层 ---------------- */

function base64Utf8(s: string): string {
  return bytesToBase64(new TextEncoder().encode(s))
}

function authHeader(cfg: WebdavConfig): string {
  return `Basic ${base64Utf8(`${cfg.username}:${cfg.password}`)}`
}

function normalizeBase(url: string): string {
  return url.trim().replace(/\/+$/, '')
}

function join(base: string, path: string): string {
  return `${base}/${path}`
}

interface DavResponse {
  status: number
  text: string
  etag?: string
}

function headerOf(headers: Record<string, string> | undefined, name: string): string | undefined {
  if (!headers) return undefined
  const hit = Object.keys(headers).find((k) => k.toLowerCase() === name)
  return hit ? headers[hit] : undefined
}

/** CapacitorHttp（HttpURLConnection）能发的方法；其余走 WebdavNative */
const STANDARD_METHODS = new Set(['GET', 'HEAD', 'POST', 'PUT', 'DELETE', 'OPTIONS', 'TRACE', 'PATCH'])

interface WebdavNativePlugin {
  request(opts: {
    url: string
    method: string
    headers: Record<string, string>
    body?: string
  }): Promise<{ status: number; data?: string; etag?: string }>
}
const WebdavNative = registerPlugin<WebdavNativePlugin>('WebdavNative')

async function dav(
  cfg: WebdavConfig,
  method: string,
  url: string,
  body?: string,
  extra?: Record<string, string>,
  priority: WebdavRequestPriority = 'core',
): Promise<DavResponse> {
  await consumeWebdavQuota(url, priority)
  const headers: Record<string, string> = { Authorization: authHeader(cfg), ...extra }
  if (body != null) headers['Content-Type'] = 'application/json; charset=utf-8'

  const finish = (res: DavResponse): DavResponse => {
    if (res.status === 429) void markWebdavRateLimited(url)
    return res
  }

  if (isNative() && !STANDARD_METHODS.has(method)) {
    // HttpURLConnection 不认 MKCOL 之类的方法，交给原生 OkHttp 插件
    const res = await WebdavNative.request({ url, method, headers, body })
    return finish({ status: res.status, text: res.data ?? '', etag: res.etag })
  }

  if (isNative()) {
    const res = await CapacitorHttp.request({
      url,
      method,
      headers,
      data: body,
      responseType: 'text',
      connectTimeout: 15000,
      readTimeout: 60000,
    })
    return finish({
      status: res.status,
      text: typeof res.data === 'string' ? res.data : JSON.stringify(res.data ?? ''),
      etag: headerOf(res.headers as Record<string, string>, 'etag'),
    })
  }

  if (isTauri()) {
    // 桌面版：请求由 Rust 发出，不吃跨域限制
    let r: Response
    try {
      r = await tauriFetch(url, { method, headers, body, connectTimeout: 15000 })
    } catch {
      throw new Error('连不上同步服务器：请检查网络')
    }
    return finish({ status: r.status, text: await r.text(), etag: r.headers.get('etag') ?? undefined })
  }

  let res: Response
  try {
    res = await fetch(url, { method, headers, body })
  } catch {
    throw new Error('当前环境不支持直连 WebDAV，请在安卓 App 或 Windows 桌面版中同步')
  }
  return finish({ status: res.status, text: await res.text(), etag: res.headers.get('etag') ?? undefined })
}

async function getText(cfg: WebdavConfig, url: string, priority: WebdavRequestPriority = 'core'): Promise<DavResponse | null> {
  const res = await dav(cfg, 'GET', url, undefined, undefined, priority)
  if (res.status === 404) return null
  if (res.status === 401 || res.status === 403) throw new Error('WebDAV 认证失败：请检查用户名与应用密码')
  if (res.status === 429 || res.status === 503) throw new Error(`同步服务限流（HTTP ${res.status}），自动同步已延后重试`)
  if (res.status >= 400) throw new Error(`WebDAV 读取失败（HTTP ${res.status}）`)
  return res
}

async function putText(cfg: WebdavConfig, url: string, text: string, etag?: string, createOnly = false, priority: WebdavRequestPriority = 'core'): Promise<DavResponse> {
  const condition: Record<string, string> | undefined = etag ? { 'If-Match': etag } : createOnly ? { 'If-None-Match': '*' } : undefined
  const res = await dav(cfg, 'PUT', url, text, condition, priority)
  if (res.status === 412) throw new Error('CONFLICT')
  if (res.status === 429 || res.status === 503) throw new Error(`同步服务限流（HTTP ${res.status}），自动同步已延后重试`)
  if (res.status >= 400) throw new Error(`WebDAV 写入失败（HTTP ${res.status}）`)
  return res
}

const ensuredDirs = new Set<string>()

async function ensureDirs(cfg: WebdavConfig, base: string): Promise<void> {
  const key = `${cfg.username}@${base}`
  if (ensuredDirs.has(key)) return
  for (const url of [base, join(base, 'blobs')]) {
    const res = await dav(cfg, 'MKCOL', url)
    // 201 新建、405 已存在；部分服务对已存在目录回 301/409
    if (res.status >= 400 && res.status !== 405 && res.status !== 409 && res.status !== 301) {
      if (res.status === 401 || res.status === 403) throw new Error('WebDAV 认证失败：请检查用户名与应用密码')
      if (res.status === 429 || res.status === 503) throw new Error(`同步服务限流（HTTP ${res.status}），自动同步已延后重试`)
      throw new Error(`WebDAV 目录不可用（HTTP ${res.status}）：请确认地址指向一个可写的目录`)
    }
  }
  ensuredDirs.add(key)
}

/* ---------------- 文档本体 ---------------- */

const BLOB_SYNC_CONCURRENCY = 4
const MAX_PARALLEL_BLOB_BYTES = 20 * 1024 * 1024

async function blobToBase64(blob: Blob): Promise<string> {
  return bytesToBase64(new Uint8Array(await blob.arrayBuffer()))
}

function base64ToBlob(text: string, type: string): Blob {
  const bytes = base64ToBytes(text.trim())
  return new Blob([bytes.buffer as ArrayBuffer], { type: type || 'application/octet-stream' })
}

async function runConcurrent<T>(items: readonly T[], limit: number, worker: (item: T) => Promise<void>): Promise<void> {
  if (!items.length) return
  let cursor = 0
  let stopped = false
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (!stopped && cursor < items.length) {
      const idx = cursor++
      try {
        await worker(items[idx])
      } catch (error) {
        stopped = true
        throw error
      }
    }
  })
  const results = await Promise.allSettled(workers)
  const failure = results.find((result) => result.status === 'rejected')
  if (failure) throw failure.reason
}

async function syncBlobs<T extends { hash: string }>(
  items: readonly T[], sizes: ReadonlyMap<string, number>, worker: (item: T) => Promise<void>,
): Promise<void> {
  const large = (item: T) => (sizes.get(item.hash) ?? Infinity) > MAX_PARALLEL_BLOB_BYTES
  await runConcurrent(items.filter((item) => !large(item)), BLOB_SYNC_CONCURRENCY, worker)
  for (const item of items.filter(large)) await worker(item)
}

/* ---------------- 本地写入 ---------------- */

// 注意不含 db.blobs：文档本体不在 JSON 里，清掉就找不回来了
// 也不含 db.mathNotes：笔记走独立的 mathnotes-sync.json（见下方 syncMathNotes）
const SYNCED_TABLES = [db.tasks, db.docs, db.positions, db.annotations, db.bookmarks, db.focusSessions, db.folders, db.tombstones, db.settings]

const taskTs = (t: Task) => t.updatedAt ?? t.createdAt
const docTs = (d: Doc) => d.updatedAt ?? d.addedAt
const annTs = (a: Annotation) => a.updatedAt ?? a.createdAt
const markTs = (b: Bookmark) => b.updatedAt ?? b.createdAt

/**
 * 单表对账写入：合并结果 + 写入前的实时本地数据一起看（规则见 syncReconcile.ts）。
 * 必须跑在 rw 事务里：否则「读当前 → 判断 → 写」之间又会被别的写入插队。
 */
async function reconcileInto<T extends object>(
  table: Table<T, string>,
  merged: T[],
  base: T[],
  key: (row: T) => string,
  ts: (row: T) => number,
  stat: { pending: number },
): Promise<void> {
  const current = (await table.toArray()) as T[]
  const plan = planReconcile({ merged, base, current, key, ts })
  if (plan.put.length) await table.bulkPut(plan.put)
  if (plan.del.length) await table.bulkDelete(plan.del)
  stat.pending += plan.pending
}

/** 落库统计：pending = 同步期间又产生的本地改动（本轮以本地为准，下一轮推送） */
interface ApplyStat {
  pending: number
}

/** 同步期间仍可能编辑额度；在事务内与当前数据再次合并。 */
async function applyQuota(p: SyncPayload, base: SyncPayload, replaceAll: boolean): Promise<void> {
  const incoming = p.settings?.find(s => s.key === QUOTA_KEY)
  const original = base.settings?.find(s => s.key === QUOTA_KEY)
  const current = await db.settings.get(QUOTA_KEY)
  if (replaceAll && JSON.stringify(current?.value) === JSON.stringify(original?.value)) {
    if (incoming) await db.settings.put(incoming)
    else await db.settings.delete(QUOTA_KEY)
    return
  }
  if (incoming || current) await db.settings.put({ key: QUOTA_KEY, value: mergeQuotaRecords(current?.value, incoming?.value) })
}

async function applyLocally(merged: { payload: SyncPayload; replaceAll: boolean }, base: SyncPayload): Promise<ApplyStat> {
  const p = merged.payload
  const stat: ApplyStat = { pending: 0 }
  if (merged.replaceAll) {
    // 另一方清空过：本地先整份清掉再写入，避免「清空过的旧数据」被合并回来
    await db.transaction('rw', [...SYNCED_TABLES, db.docText], async (tx) => {
      keepIncomingSyncClocks(tx)
      await db.tasks.clear()
      await db.docs.clear()
      await db.positions.clear()
      await db.annotations.clear()
      await db.bookmarks.clear()
      await db.focusSessions.clear()
      await db.folders.clear()
      await db.tombstones.clear()
      await db.docText.clear()
      await db.tasks.bulkPut(p.tasks)
      await db.docs.bulkPut(p.docs)
      await db.positions.bulkPut(p.positions)
      await db.annotations.bulkPut(p.annotations)
      await db.bookmarks.bulkPut(p.bookmarks)
      await db.focusSessions.bulkPut(p.focusSessions)
      await db.folders.bulkPut(p.folders ?? [])
      await db.tombstones.bulkPut(p.tombstones)
      await applyQuota(p, base, true)
    })
    await db.settings.put({ key: 'syncEpoch', value: p.epoch ?? Date.now() })
    return stat
  }

  await db.transaction('rw', SYNCED_TABLES, async (tx) => {
    keepIncomingSyncClocks(tx)
    await reconcileInto(db.tasks, p.tasks, base.tasks ?? [], (t) => t.id, taskTs, stat)
    await reconcileInto(db.docs, p.docs, base.docs ?? [], (d) => d.id, docTs, stat)
    await reconcileInto(db.positions, p.positions, base.positions ?? [], (x) => x.hash, (x) => x.updatedAt, stat)
    await reconcileInto(db.annotations, p.annotations, base.annotations ?? [], (a) => a.id, annTs, stat)
    await reconcileInto(db.bookmarks, p.bookmarks, base.bookmarks ?? [], (b) => b.id, markTs, stat)
    await reconcileInto(db.focusSessions, p.focusSessions, base.focusSessions ?? [], (f) => f.id, (f) => f.ts, stat)
    await reconcileInto(db.folders, p.folders ?? [], base.folders ?? [], (f) => f.id, (f) => f.updatedAt, stat)
    await reconcileInto(db.tombstones, p.tombstones, base.tombstones ?? [], (t) => t.id, (t) => t.ts, stat)
    await applyQuota(p, base, false)
  })
  if (p.epoch) {
    const cur = (await db.settings.get('syncEpoch'))?.value as number | undefined
    if (!cur || p.epoch > cur) await db.settings.put({ key: 'syncEpoch', value: p.epoch })
  }
  return stat
}

/* ---------------- 主流程 ---------------- */

/** 整份替换后 docText 被清空过：按本地已有的文档本体把全文索引重建回来（不阻塞同步） */
async function reindexMissingDocs(): Promise<void> {
  try {
    const docs = await db.docs.toArray()
    const { indexSyncedDoc } = await import('@/lib/docTextIndex')
    for (const hash of new Set(docs.filter((doc) => !doc.deletedAt).map((doc) => doc.hash))) {
      const blob = (await db.blobs.get(hash))?.blob
      if (blob) await indexSyncedDoc(hash, blob)
    }
  } catch { /* 索引失败不影响阅读 */ }
}

function indexDownloadedBlob(hash: string, blob: Blob): void {
  void import('@/lib/docTextIndex').then(({ indexSyncedDoc }) => indexSyncedDoc(hash, blob)).catch(() => {
    // Later library backfill can retry if indexing was unavailable.
  })
}

export interface SyncProgress {
  phase: 'connecting' | 'downloading' | 'uploading' | 'finalizing'
  done?: number
  total?: number
}

export interface SyncReport {
  tasks: number
  docs: number
  blobsUp: number
  blobsDown: number
  blobsSkipped?: number
  at: number
  /** 同步期间又发生的本地改动条数：本地已保留，下一轮同步会推送 */
  pendingLocal: number
  /** 手写计算笔记（独立文件）的同步结果；失败不影响主同步 */
  mathNotes: { ok: true; pages: number } | { ok: false; error: string }
  /** 订阅源 / 轻应用（独立文件，不含 Cookie）的同步结果；失败不影响主同步 */
  subscriptions?: { ok: true; sources: number } | { ok: false; error: string }
}

const DOC_KIND_MIME: Record<Doc['kind'], string> = {
  pdf: 'application/pdf',
  md: 'text/markdown',
  epub: 'application/epub+zip',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  txt: 'text/plain',
  html: 'text/html',
}

const SYNC_EXCLUDED_SETTINGS = new Set([
  'webdav',
  'webdavRequestWindow',
  'lastSyncAt',
  'lastSyncError',
  'lastSyncBackoff',
  'lastAutoBackupAt',
  'lastManualBackupAt',
  'syncEpoch',
  'mathNotesSyncEpoch',
  'mathNotesSyncError',
  'mathNotesSyncBaseline',
  'subscriptionsSyncError',
  'toolGridState',
])

/** 轻量读取当前本地同步载荷：单事务只读元数据 + blobs 主键，避免每次同步把全库 PDF/EPUB 本体读进内存 */
async function readLocalPayload(): Promise<SyncPayload> {
  return db.transaction('r', [...SYNCED_TABLES, db.blobs], async () => {
    const [tasks, rawSettings, docs, positions, annotations, bookmarks, focusSessions, folders, tombstones, blobKeys] = await Promise.all([
      db.tasks.toArray(),
      db.settings.toArray(),
      db.docs.toArray(),
      db.positions.toArray(),
      db.annotations.toArray(),
      db.bookmarks.toArray(),
      db.focusSessions.toArray(),
      db.folders.toArray(),
      db.tombstones.toArray(),
      db.blobs.toCollection().primaryKeys() as Promise<string[]>,
    ])
    const epoch = rawSettings.find((s) => s.key === 'syncEpoch')?.value
    const settings = rawSettings.filter((s) => !SYNC_EXCLUDED_SETTINGS.has(s.key))
    const kindByHash = new Map<string, Doc['kind']>()
    for (const d of docs) kindByHash.set(d.hash, d.kind)
    const blobMeta = blobKeys.map((hash) => ({
      hash,
      type: kindByHash.has(hash) ? DOC_KIND_MIME[kindByHash.get(hash)!] : 'application/octet-stream',
    }))
    return {
      app: 'personal-workstation',
      version: 4,
      exportedAt: new Date().toISOString(),
      tasks,
      settings,
      docs,
      positions,
      annotations,
      bookmarks,
      focusSessions,
      folders,
      tombstones,
      blobMeta,
      epoch: typeof epoch === 'number' ? epoch : undefined,
    }
  })
}

/**
 * 迁移：本分支测试期写进 sync.json 的 mathNotes。按「updatedAt 新者胜、墓碑优先」并进本机，
 * 随后由独立文件推上去；sync.json 推送时已不再带这个字段（readLocalPayload 删掉了），迁移一次即止。
 */
async function adoptLegacyMathNotes(legacy: PackedMathNote[] | undefined): Promise<void> {
  if (!legacy?.length) return
  await db.transaction('rw', db.mathNotes, db.tombstones, async () => {
    const dead = new Set((await db.tombstones.toArray()).map((t) => t.id))
    for (const packed of legacy) {
      if (dead.has(packed.id)) continue
      const cur = await db.mathNotes.get(packed.id)
      if (!cur || packed.updatedAt > cur.updatedAt) await db.mathNotes.put(unpackMathNote(packed))
    }
  })
}

async function readMathEpoch(): Promise<number | undefined> {
  const v = (await db.settings.get(MATH_EPOCH_KEY))?.value
  return typeof v === 'number' ? v : undefined
}

/**
 * 笔记独立同步：GET mathnotes-sync.json → 合并 → 三方对账落库 → 带 If-Match 推回。
 * 并发冲突（412）时重跑一次。返回同步后的笔记页数。
 */
async function syncMathNotesOnce(cfg: WebdavConfig, base: string, app: string): Promise<number> {
  const url = join(base, MATH_NOTES_SYNC_FILE)
  const got = await getText(cfg, url)
  const remoteText = got?.text ? await decryptSyncText(got.text, cfg.e2eePassphrase) : null
  const remote: MathNotesSyncFile | null = remoteText ? parseMathNotesFile(remoteText) : null

  const baseRows = await db.mathNotes.toArray()
  const local = {
    notes: baseRows.map(packMathNote),
    tombstones: await db.tombstones.toArray(),
    epoch: await readMathEpoch(),
  }
  const baseline = (await db.settings.get(MATH_BASELINE_KEY))?.value as MathNotesBaseline | undefined
  const merged = mergeMathNotes(local, remote, baseline)

  await db.transaction('rw', [db.mathNotes, db.tombstones, db.settings], async () => {
    // 远端墓碑落到本机（id 唯一，混进总墓碑表无妨；也防止本机旧副本以后被推回来）
    for (const t of merged.tombstones) {
      const cur = await db.tombstones.get(t.id)
      if (!cur || t.ts > cur.ts) await db.tombstones.put(t)
    }
    const dead = new Set((await db.tombstones.toArray()).map((t) => t.id))
    const incoming = merged.notes.filter((n) => !dead.has(n.id)).map(unpackMathNote)
    if (merged.replaceLocal) {
      await db.mathNotes.clear()
      await db.mathNotes.bulkPut(incoming)
    } else {
      const current = (await db.mathNotes.toArray()).filter((n) => !dead.has(n.id))
      // 同步期间本机删掉的页：不让合并结果把它放回来
      const plan = planReconcile({ merged: incoming, base: baseRows, current, key: (n) => n.id, ts: (n) => n.updatedAt })
      if (plan.put.length) await db.mathNotes.bulkPut(plan.put)
      const del = [...plan.del, ...(await db.mathNotes.toCollection().primaryKeys() as string[]).filter((id) => dead.has(id))]
      if (del.length) await db.mathNotes.bulkDelete(del)
    }
    await db.settings.put({ key: MATH_EPOCH_KEY, value: merged.epoch })
  })

  // 推送内容以落库后的本机状态为准（同步期间的新编辑不必等下一轮）
  const after = await db.mathNotes.toArray()
  const allTomb = await db.tombstones.toArray()
  const relevant = [...merged.tombstones.map((t) => t.id), ...(remote?.notes ?? []).map((n) => n.id), ...baseRows.map((n) => n.id)]
  const tombstones = noteTombstones(allTomb, relevant)
  const file = buildMathNotesFile(app, after.map(packMathNote), tombstones, merged.epoch)
  const encodedMath = await maybeEncryptSyncText(JSON.stringify(file), cfg.e2eePassphrase)
  await putText(cfg, url, encodedMath, got?.etag, !got)
  // 只有远端写入成功才更新共同基线；只存每页内容指纹而非整份笔迹副本，大幅节省 IndexedDB 体积
  await db.settings.put({ key: MATH_BASELINE_KEY, value: Object.fromEntries(file.notes.map((n) => [n.id, noteContentFingerprint(n)])) })
  return after.length
}

async function syncMathNotes(cfg: WebdavConfig, base: string, app: string): Promise<number> {
  try {
    return await syncMathNotesOnce(cfg, base, app)
  } catch (e) {
    if (e instanceof Error && e.message === 'CONFLICT') return await syncMathNotesOnce(cfg, base, app)
    throw e
  }
}

async function syncSubscriptionsOnce(cfg: WebdavConfig, base: string, app: string): Promise<number> {
  const url = join(base, SUBSCRIPTIONS_SYNC_FILE)
  const got = await getText(cfg, url)
  const remoteText = got?.text ? await decryptSyncText(got.text, cfg.e2eePassphrase) : null
  const remote = remoteText ? parseSubscriptionsSyncFile(remoteText) : null

  const [baseSources, baseMarkets, tombstones, gridRow, visitsRow] = await Promise.all([
    db.rssSources.toArray(),
    db.rssMarkets.toArray(),
    db.tombstones.toArray(),
    db.settings.get(TOOL_GRID_STATE_KEY),
    db.settings.get(TOOL_VISITS_KEY),
  ])
  const localGrid = parseGridState(gridRow?.value, visitsRow?.value)
  const merged = mergeSubscriptionsSync(
    { sources: baseSources, markets: baseMarkets, gridOrder: localGrid, tombstones },
    remote,
  )

  await db.transaction('rw', [db.rssSources, db.rssMarkets, db.tombstones, db.settings], async () => {
    for (const t of merged.tombstones) {
      const cur = await db.tombstones.get(t.id)
      if (!cur || t.ts > cur.ts) await db.tombstones.put(t)
    }
    const dead = new Set((await db.tombstones.toArray()).map((t) => t.id))
    const nextSources = merged.sources.filter((s) => !dead.has(s.id))
    const curSources = (await db.rssSources.toArray()).filter((s) => !dead.has(s.id))
    const srcPlan = planReconcile({ merged: nextSources, base: baseSources, current: curSources, key: (s) => s.id, ts: (s) => s.updatedAt })
    if (srcPlan.put.length) await db.rssSources.bulkPut(srcPlan.put)
    const delSources = [...srcPlan.del, ...(await db.rssSources.toCollection().primaryKeys() as string[]).filter((id) => dead.has(id))]
    if (delSources.length) await db.rssSources.bulkDelete(delSources)

    const nextMarkets = merged.markets.filter((m) => !dead.has(m.id))
    const curMarkets = (await db.rssMarkets.toArray()).filter((m) => !dead.has(m.id))
    const mktPlan = planReconcile({ merged: nextMarkets, base: baseMarkets, current: curMarkets, key: (m) => m.id, ts: (m) => m.updatedAt })
    if (mktPlan.put.length) await db.rssMarkets.bulkPut(mktPlan.put)
    const delMarkets = [...mktPlan.del, ...(await db.rssMarkets.toCollection().primaryKeys() as string[]).filter((id) => dead.has(id))]
    if (delMarkets.length) await db.rssMarkets.bulkDelete(delMarkets)

    if (merged.gridOrder) {
      await db.settings.put({ key: TOOL_GRID_STATE_KEY, value: merged.gridOrder })
    }
  })

  const [afterSources, afterMarkets, afterTombs, afterGrid] = await Promise.all([
    db.rssSources.toArray(),
    db.rssMarkets.toArray(),
    db.tombstones.toArray(),
    db.settings.get(TOOL_GRID_STATE_KEY),
  ])
  const relevant = new Set<string>([
    ...merged.tombstones.map((t) => t.id),
    ...(remote?.sources ?? []).map((s) => s.id),
    ...(remote?.markets ?? []).map((m) => m.id),
    ...baseSources.map((s) => s.id),
    ...baseMarkets.map((m) => m.id),
  ])
  const file = buildSubscriptionsSyncFile(app, {
    sources: afterSources,
    markets: afterMarkets,
    gridOrder: parseGridState(afterGrid?.value),
    tombstones: afterTombs.filter((t) => relevant.has(t.id)),
  })
  const encoded = await maybeEncryptSyncText(JSON.stringify(file), cfg.e2eePassphrase)
  await putText(cfg, url, encoded, got?.etag, !got)
  return afterSources.length
}

async function syncSubscriptions(cfg: WebdavConfig, base: string, app: string): Promise<number> {
  try {
    return await syncSubscriptionsOnce(cfg, base, app)
  } catch (e) {
    if (e instanceof Error && e.message === 'CONFLICT') return await syncSubscriptionsOnce(cfg, base, app)
    throw e
  }
}

async function performSync(onProgress?: (p: SyncProgress) => void): Promise<SyncReport> {
  const cfg = await getWebdavConfig()
  if (!cfg?.url) throw new Error('还没有填写 WebDAV 地址')
  const base = normalizeBase(cfg.url)
  onProgress?.({ phase: 'connecting' })
  await ensureDirs(cfg, base)

  const syncUrl = join(base, SYNC_FILE)
  // 顺序要紧：先完成网络读取，再读本地快照。反过来的话，网络往返期间的本地改动
  // 会被「合并用的旧快照」盖掉（同步期间丢改动就是这个问题）。
  const got = await getText(cfg, syncUrl)
  let remote: SyncPayload | null = null
  if (got?.text) {
    const plain = await decryptSyncText(got.text, cfg.e2eePassphrase)
    try {
      remote = JSON.parse(plain) as SyncPayload
    } catch {
      throw new Error('远端 sync.json 不是合法 JSON（可能被别的程序占用）')
    }
  }

  // 迁移：旧格式 sync.json 里的笔记先并进本机，之后只走独立文件
  await adoptLegacyMathNotes(remote?.mathNotes)

  const local = await readLocalPayload()
  const merged = mergePayloads(local, remote)
  const remoteHashes = new Set((remote?.blobMeta ?? []).map((m) => m.hash))

  // 落库时以「写入前重新读到的本地数据」为准（见 syncReconcile.ts）
  const stat = await applyLocally(merged, local)
  if (merged.replaceAll) void reindexMissingDocs()

  const localHashes = new Set((await db.blobs.toCollection().primaryKeys()) as string[])
  merged.payload.blobMeta = (merged.payload.blobMeta ?? []).filter((m) => localHashes.has(m.hash) || remoteHashes.has(m.hash))
  const blobSizes = new Map(merged.payload.docs.flatMap(({ hash, size }) =>
    Number.isFinite(size) && size > 0 ? [[hash, size] as const] : [],
  ))
  const maxBlobBytes = typeof cfg.maxBlobMb === 'number' && cfg.maxBlobMb >= 0 ? cfg.maxBlobMb * 1024 * 1024 : Infinity
  let blobsSkipped = 0

  // 1) 补下载：远端有、本地没有的文档本体（限并发；超过策略阈值时按需拉取）
  let blobsDown = 0
  const allDownTargets = merged.payload.blobMeta.filter((m, i, arr) =>
    !localHashes.has(m.hash) && remoteHashes.has(m.hash) && arr.findIndex((x) => x.hash === m.hash) === i,
  )
  const downTargets = allDownTargets.filter((m) => {
    if (maxBlobBytes === 0) { blobsSkipped++; return false }
    const sz = blobSizes.get(m.hash) ?? 0
    if (sz > maxBlobBytes) { blobsSkipped++; return false }
    return true
  })
  if (downTargets.length > 0) {
    onProgress?.({ phase: 'downloading', done: 0, total: downTargets.length })
  }
  await syncBlobs(downTargets, blobSizes, async (meta) => {
    const res = await getText(cfg, join(base, `blobs/${meta.hash}.b64`), 'bulk')
    if (!res?.text) return
    const plainB64 = await decryptSyncText(res.text, cfg.e2eePassphrase)
    const blob = base64ToBlob(plainB64, meta.type)
    await db.blobs.put({ hash: meta.hash, blob })
    localHashes.add(meta.hash)
    blobsDown++
    onProgress?.({ phase: 'downloading', done: blobsDown, total: downTargets.length })
    // 全文索引按需重建（不阻塞同步）
    indexDownloadedBlob(meta.hash, blob)
  })

  // 2) 补上传：本地有、远端还没有的文档本体（限并发；超过策略阈值跳过上传）
  let blobsUp = 0
  const allUpTargets = merged.payload.blobMeta.filter((m, i, arr) =>
    localHashes.has(m.hash) && !remoteHashes.has(m.hash) && arr.findIndex((x) => x.hash === m.hash) === i,
  )
  const upTargets = allUpTargets.filter((m) => {
    if (maxBlobBytes === 0) { blobsSkipped++; return false }
    const sz = blobSizes.get(m.hash) ?? 0
    if (sz > maxBlobBytes) { blobsSkipped++; return false }
    return true
  })
  if (upTargets.length > 0) {
    onProgress?.({ phase: 'uploading', done: 0, total: upTargets.length })
  }
  await syncBlobs(upTargets, blobSizes, async (meta) => {
    const row = await db.blobs.get(meta.hash)
    if (!row) return
    if (row.blob.size > maxBlobBytes) {
      blobsSkipped++
      return
    }
    const rawB64 = await blobToBase64(row.blob)
    const body = await maybeEncryptSyncText(rawB64, cfg.e2eePassphrase)
    await putText(cfg, join(base, `blobs/${meta.hash}.b64`), body, undefined, false, 'bulk')
    remoteHashes.add(meta.hash)
    blobsUp++
    onProgress?.({ phase: 'uploading', done: blobsUp, total: upTargets.length })
  })

  // 3) 推合并结果（带上 ETag 防覆盖别人的并发写入）。
  //    内容以落库后的本地状态为准：同步期间的新改动不需要等下一轮才上去。
  onProgress?.({ phase: 'finalizing' })
  const pushed = await readLocalPayload()
  pushed.blobMeta = merged.payload.blobMeta.filter(({ hash }) => remoteHashes.has(hash))
  const encodedSync = await maybeEncryptSyncText(JSON.stringify(pushed), cfg.e2eePassphrase)
  await putText(cfg, syncUrl, encodedSync, got?.etag, !got)

  // 4) 笔记独立文件：失败只记原因，不让主同步失败
  let mathNotes: SyncReport['mathNotes']
  try {
    mathNotes = { ok: true, pages: await syncMathNotes(cfg, base, pushed.app) }
    await db.settings.delete(MATH_ERROR_KEY)
  } catch (e) {
    const message = e instanceof Error ? (e.message === 'CONFLICT' ? '笔记同步文件被另一台设备同时修改，下次同步会重试' : e.message) : String(e)
    mathNotes = { ok: false, error: message }
    await db.settings.put({ key: MATH_ERROR_KEY, value: { at: Date.now(), message } }).catch(() => undefined)
  }

  // 5) 订阅源独立文件（不含 Cookie）：失败只记原因，不让主同步失败
  let subscriptions: SyncReport['subscriptions']
  try {
    subscriptions = { ok: true, sources: await syncSubscriptions(cfg, base, pushed.app) }
    await db.settings.delete(SUBSCRIPTIONS_ERROR_KEY)
  } catch (e) {
    const message = e instanceof Error ? (e.message === 'CONFLICT' ? '订阅源同步文件冲突，下次同步会重试' : e.message) : String(e)
    subscriptions = { ok: false, error: message }
    await db.settings.put({ key: SUBSCRIPTIONS_ERROR_KEY, value: { at: Date.now(), message } }).catch(() => undefined)
  }

  const at = Date.now()
  await db.settings.put({ key: LAST_KEY, value: at })
  await db.settings.delete(LAST_ERROR_KEY)
  await db.settings.delete(AUTO_BACKOFF_KEY)
  return {
    tasks: pushed.tasks.length,
    docs: pushed.docs.length,
    blobsUp,
    blobsDown,
    blobsSkipped,
    at,
    pendingLocal: stat.pending,
    mathNotes,
    subscriptions,
  }
}

const pendingBlobDownloads = new Map<string, Promise<Blob | null>>()

/** 阅读器打开本地缺失附件时，从 WebDAV 按需下载；同一份附件的并发读取共用请求。 */
export function fetchRemoteBlobOnDemand(hash: string, fallbackMime = 'application/octet-stream'): Promise<Blob | null> {
  const pending = pendingBlobDownloads.get(hash)
  if (pending) return pending
  const request = downloadMissingBlob(hash, fallbackMime).finally(() => pendingBlobDownloads.delete(hash))
  pendingBlobDownloads.set(hash, request)
  return request
}

async function downloadMissingBlob(hash: string, fallbackMime: string): Promise<Blob | null> {
  try {
    const cached = await db.blobs.get(hash)
    if (cached?.blob) return cached.blob
    const cfg = await getWebdavConfig()
    if (!cfg?.url || !cfg.username || !cfg.password) return null
    const base = normalizeBase(cfg.url)
    const res = await getText(cfg, join(base, `blobs/${hash}.b64`))
    if (!res?.text) return null
    const doc = await db.docs.where('hash').equals(hash).first()
    const mime = doc ? DOC_KIND_MIME[doc.kind] : fallbackMime
    const plainB64 = await decryptSyncText(res.text, cfg.e2eePassphrase)
    const blob = base64ToBlob(plainB64, mime)
    await db.blobs.put({ hash, blob })
    if (doc) indexDownloadedBlob(hash, blob)
    return blob
  } catch {
    return null
  }
}

/**
 * 同步互斥：自动同步（启动钩子）与「立即同步」按钮可能撞在一起，
 * 两个同步并发读同一份远端、各自整份覆盖，必然互相吃掉对方的写入。
 * 这里让它们排队跑，后进来的等前一个收尾再开始。
 */
let syncChain: Promise<unknown> = Promise.resolve()

async function runOnce(onProgress?: (p: SyncProgress) => void): Promise<SyncReport> {
  try {
    return await performSync(onProgress)
  } catch (e) {
    if (e instanceof Error && e.message === 'CONFLICT') return await performSync(onProgress)
    throw e
  }
}

/** 失败留痕 + 指数退避：防止坚果云 503/429 限流或断网时每次切前台都反复冲击接口 */
async function recordError(e: unknown): Promise<void> {
  const message = e instanceof Error ? e.message : String(e)
  const now = Date.now()
  try {
    await db.settings.put({ key: LAST_ERROR_KEY, value: { at: now, message } })
    const prev = (await db.settings.get(AUTO_BACKOFF_KEY))?.value as SyncBackoff | undefined
    const failures = (prev?.failures ?? 0) + 1
    const delay = Math.min(BACKOFF_MAX_MS, BACKOFF_BASE_MS * (2 ** Math.min(failures - 1, 6)))
    await db.settings.put({ key: AUTO_BACKOFF_KEY, value: { failures, nextAt: now + delay } satisfies SyncBackoff })
  } catch { /* 设置写不进去也不能影响错误上抛 */ }
}

/** 立即同步；并发冲突（412）时重跑一次，多次调用按顺序串行 */
export function syncNow(onProgress?: (p: SyncProgress) => void): Promise<SyncReport> {
  const run = syncChain.then(async () => {
    try {
      return await runOnce(onProgress)
    } catch (e) {
      await recordError(e)
      throw e
    }
  })
  // 链上只保留「已结束」的语义，避免一次失败让后续同步全部短路
  syncChain = run.then(() => undefined, () => undefined)
  return run
}

export interface SyncFailure {
  at: number
  message: string
}

/** 上次同步失败的原因（成功一次就清掉）；没有失败过返回 null */
export async function getLastSyncError(): Promise<SyncFailure | null> {
  const row = await db.settings.get(LAST_ERROR_KEY)
  const v = row?.value as SyncFailure | undefined
  return v && typeof v.message === 'string' ? v : null
}

/** 连接测试：建目录 + 读一次 sync.json（404 也算通） */
export async function testWebdav(cfg: WebdavConfig): Promise<{ ok: boolean; message: string }> {
  try {
    if (!cfg.url.trim()) return { ok: false, message: '请填写 WebDAV 地址' }
    const base = normalizeBase(cfg.url)
    await ensureDirs(cfg, base)
    await getText(cfg, join(base, SYNC_FILE))
    return { ok: true, message: '连接正常，目录可写' }
  } catch (e) {
    return { ok: false, message: e instanceof Error ? e.message : '连接失败' }
  }
}

/** 启动钩子：开启自动同步且距上次超过 10 分钟、且不在失败退避窗口内时静默跑一次 */
let autoSyncRunning = false
export async function maybeAutoSync(): Promise<void> {
  if (autoSyncRunning) return
  autoSyncRunning = true
  try {
    const cfg = await getWebdavConfig()
    if (!cfg?.auto || !cfg.url) return
    const now = Date.now()
    const backoff = (await db.settings.get(AUTO_BACKOFF_KEY))?.value as SyncBackoff | undefined
    if (backoff && typeof backoff.nextAt === 'number' && now < backoff.nextAt) return
    const last = await getLastSyncAt()
    if (last && now - last < AUTO_MIN_INTERVAL) return
    await syncNow()
  } catch { /* 失败详情由 syncNow 记录，可在设置里查看 */ }
  finally { autoSyncRunning = false }
}
