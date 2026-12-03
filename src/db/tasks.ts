import { db, type Annotation, type AiMessage, type AiSession, type AiUsageRow, type Bookmark, type Doc, type DocText, type FocusSession, type Priority, type QrHistoryRow, type ReadingPosition, type Folder, type SettingKV, type SignatureRow, type SubTask, type Task, type Tier, type Tombstone } from './db'
import type { Table } from 'dexie'
import { uid } from '@/lib/id'
import { addDaysStr, parseDateStr, todayStr, toDateStr } from '@/lib/date'
import { nextDueForRepeat } from '@/lib/repeat'
import { syncTaskNotification } from '@/lib/notify'
import { markDeleted } from '@/lib/tombstones'
import { validateSnapshot } from './snapshotSchema'
import { packMathNote, unpackMathNote, type PackedMathNote } from '@/modules/tools/mathnotes/backupCodec'
import { indexWikiLinks } from '@/modules/docs/wikiLinks'
import { canStoreQrHistory } from '@/lib/qrPrivacy'

export interface NewTaskInput {
  /** 小组件离线队列用固定 id 去重；普通新建不传，自动生成 */
  id?: string
  title: string
  tier: Tier
  priority?: Priority
  due?: string
  dueTime?: string
  tags?: string[]
  notes?: string
  repeat?: Task['repeat']
  repeatDays?: number[]
  repeatMonthDay?: number
  /** 每个周期要打卡的次数（默认 1） */
  repeatCount?: number
  /** 打卡时间点（可多个） */
  repeatTimes?: string[]
  estimateMinutes?: number
  status?: Task['status']
  startAt?: number
  folderId?: string
  docRef?: Task['docRef']
  aiRef?: string
  subtasks?: SubTask[]
  sortOrder?: number
}

/**
 * 新建任务。
 *
 * 开始、截止时间只记录用户明确填写或文本解析得到的值，留空保持未设置。
 * 创建/更新时间单独记录，不冒充计划开始时间。
 */
export async function addTask(input: NewTaskInput): Promise<Task> {
  const now = Date.now()
  const task: Task = {
    id: input.id ?? uid(),
    title: input.title,
    tier: input.tier,
    priority: input.priority ?? 2,
    status: input.status ?? 'todo',
    tags: input.tags ?? [],
    notes: input.notes,
    due: input.due,
    dueTime: input.dueTime,
    repeat: input.repeat,
    repeatDays: input.repeatDays,
    repeatMonthDay: input.repeatMonthDay,
    repeatCount: input.repeatCount,
    repeatTimes: input.repeatTimes,
    estimateMinutes: input.estimateMinutes,
    startAt: input.startAt,
    folderId: input.folderId,
    docRef: input.docRef,
    aiRef: input.aiRef,
    subtasks: input.subtasks?.length ? input.subtasks : undefined,
    sortOrder: input.sortOrder,
    createdAt: now,
    updatedAt: now,
  }
  await db.tasks.add(task)
  void syncTaskNotification(task)
  return task
}

/** 影响提醒调度的字段：变化时才重排通知，避免编辑标题时反复取消/注册 */
const REMINDER_KEYS = ['due', 'dueTime', 'repeatTimes', 'status'] as const

export async function updateTask(id: string, patch: Partial<Omit<Task, 'id' | 'createdAt'>>): Promise<void> {
  await db.tasks.update(id, { ...patch, updatedAt: Date.now() })
  if (REMINDER_KEYS.some((k) => k in patch)) {
    const t = await db.tasks.get(id)
    if (t) void syncTaskNotification(t)
  }
}

/** 勾选完成 / 恢复。完成时事务内写 doneAt + 生成下一次（返回该新任务供撤销）；恢复时事务内回收已生成的下一次 */
export async function toggleDone(task: Task): Promise<Task | null> {
  if (task.status === 'done') {
    let removed: Task[] = []
    await db.transaction('rw', [db.tasks, db.tombstones], async () => {
      await db.tasks.update(task.id, { status: 'todo', doneAt: undefined, updatedAt: Date.now() })
      if (!task.repeat) return
      const refDay = task.doneAt ? toDateStr(new Date(task.doneAt)) : todayStr()
      const nextDue = nextDueForRepeat(task.due, task.repeat, refDay, { days: task.repeatDays, monthDay: task.repeatMonthDay })
      const spawned = await db.tasks
        .filter((t) => t.title === task.title && t.repeat === task.repeat && t.due === nextDue && t.status === 'todo' && t.createdAt >= (task.doneAt ?? 0) && t.id !== task.id)
        .toArray()
      if (spawned.length) {
        removed = spawned
        await db.tasks.bulkDelete(spawned.map((t) => t.id))
        await markDeleted(...spawned.map((t) => t.id))
      }
    })
    void syncTaskNotification({ ...task, status: 'todo' })
    for (const s of removed) void syncTaskNotification({ ...s, status: 'done' })
    return null
  }
  // 事务回调内的赋值需要非收窄载体
  const spawnedRef: { next: Task | null } = { next: null }
  await db.transaction('rw', db.tasks, async () => {
    const now = Date.now()
    await db.tasks.update(task.id, { status: 'done', doneAt: now, updatedAt: now, ...(task.checkin ? { checkin: task.checkin } : {}) })
    if (!task.repeat) return
    const nextDue = nextDueForRepeat(task.due, task.repeat, todayStr(), { days: task.repeatDays, monthDay: task.repeatMonthDay })
    const nextStart = nextCycleStart(nextDue, task.startAt)
    const next: Task = {
      id: uid(),
      title: task.title,
      tier: nextDue > todayStr() ? 'upcoming' : task.tier,
      priority: task.priority,
      status: 'todo',
      due: nextDue,
      dueTime: task.dueTime,
      tags: task.tags,
      notes: task.notes,
      repeat: task.repeat,
      repeatDays: task.repeatDays,
      repeatMonthDay: task.repeatMonthDay,
      // 打卡次数与时间点跟着下一周期走，进度从 0 重新开始
      repeatCount: task.repeatCount,
      repeatTimes: task.repeatTimes,
      estimateMinutes: task.estimateMinutes,
      folderId: task.folderId,
      pinned: task.pinned,
      subtasks: task.subtasks?.map((s) => ({ ...s, done: false })),
      checkin: undefined,
      startAt: nextStart,
      docRef: task.docRef,
      aiRef: task.aiRef,
      sortOrder: task.sortOrder,
      createdAt: now,
      updatedAt: now,
    }
    spawnedRef.next = next
    await db.tasks.add(next)
  })
  void syncTaskNotification({ ...task, status: 'done' })
  const spawned = spawnedRef.next
  if (spawned) void syncTaskNotification(spawned)
  return spawned
}

/* ---------------- 打卡（v3.1：自定义时间与次数） ---------------- */

export interface CheckInResult {
  /** 是否已打满次数（任务归档，重复任务还会生成下一次） */
  completed: boolean
  /** 本周期已打卡次数 */
  count: number
  /** 本周期目标次数 */
  total: number
  spawned: Task | null
}

/** 周期间的清零键：有截止日用截止日，没有（∞）就按天算 */
function checkinCycleKey(task: Task): string {
  return task.due ?? todayStr()
}

/** 打卡进度：次数以 repeatCount 为准（默认 1），跨周期自动归零 */
export function checkinProgress(task: Task): { count: number; total: number } {
  const total = Math.max(1, Math.round(task.repeatCount ?? 1))
  const fresh = task.checkin && task.checkin.due === checkinCycleKey(task) ? task.checkin.count : 0
  return { count: Math.max(0, Math.min(fresh, total)), total }
}

/**
 * 打卡一次：没打满就只 +1，打满才走「完成」流程（归档 + 生成下一次）。
 * 返回结果让 UI 能显示「已打卡 2/3」而不是一句笼统的已完成。
 */
export async function checkInTask(task: Task): Promise<CheckInResult> {
  const { count, total } = checkinProgress(task)
  const at = Date.now()
  if (total <= 1 || count + 1 >= total) {
    const spawned = await toggleDone({ ...task, checkin: { due: checkinCycleKey(task), count: total, at } })
    return { completed: true, count: total, total, spawned }
  }
  await db.tasks.update(task.id, {
    checkin: { due: checkinCycleKey(task), count: count + 1, at },
    updatedAt: at,
  })
  return { completed: false, count: count + 1, total, spawned: null }
}

/**
 * 下一次任务的开始时刻：默认下一周期当天 00:00（防今天误勾明天，且明天任意时刻可提前完成）；
 * 仅当原任务本身明确设过非零点的计划开始时刻时，才沿用对应的时分偏移。
 */
function nextCycleStart(due: string, prevStartAt?: number): number {
  const base = parseDateStr(due)
  if (prevStartAt != null && Number.isFinite(prevStartAt)) {
    const prev = new Date(prevStartAt)
    const h = prev.getHours()
    const m = prev.getMinutes()
    if (h !== 0 || m !== 0) {
      return new Date(base.getFullYear(), base.getMonth(), base.getDate(), h, m, 0, 0).getTime()
    }
  }
  return base.getTime()
}

/** 撤销「勾选完成」：回到原状态（含 doing），并删除完成时生成的下一次任务（同步写墓碑防复活） */
export async function undoToggleDone(task: Task, spawned: Task | null): Promise<void> {
  await db.transaction('rw', [db.tasks, db.tombstones], async () => {
    await db.tasks.update(task.id, { status: task.status, doneAt: undefined, checkin: task.checkin, updatedAt: Date.now() })
    if (spawned) {
      await db.tasks.delete(spawned.id)
      await markDeleted(spawned.id)
    }
  })
  void syncTaskNotification(task)
  if (spawned) void syncTaskNotification({ ...spawned, status: 'done' })
}

export async function moveTier(id: string, tier: Tier): Promise<void> {
  if (tier !== 'anytime') return updateTask(id, { tier })

  const moved = await db.transaction('rw', db.tasks, async () => {
    const task = await db.tasks.get(id)
    if (!task || task.tier === tier) return
    const patch = task.repeat
      ? { tier, updatedAt: Date.now() }
      : { tier, updatedAt: Date.now(), startAt: undefined, due: undefined, dueTime: undefined }
    await db.tasks.update(id, patch)
    return { ...task, ...patch }
  })
  if (moved && !moved.repeat) void syncTaskNotification(moved)
}

/** 删除：返回快照供撤销；同时取消提醒，并立墓碑供同步判重 */
export async function deleteTask(task: Task): Promise<Task> {
  await db.transaction('rw', [db.tasks, db.tombstones], async () => {
    await db.tasks.delete(task.id)
    await markDeleted(task.id)
  })
  void syncTaskNotification({ ...task, status: 'done' })
  return task
}

/** 顺延一天：截止日与开始时间一起往后推；没有截止的任务设成明天 */
export async function postponeTask(task: Task, days = 1): Promise<void> {
  const due = task.due ? addDaysStr(days, parseDateStr(task.due)) : addDaysStr(days)
  await updateTask(task.id, {
    due,
    tier: due > todayStr() ? 'upcoming' : task.tier,
    ...(task.startAt ? { startAt: task.startAt + days * 86400000 } : {}),
  })
}

/** 每日回顾：把今天没做完的整体挪到明天（截止日改明天、清单进「近期」） */
export async function rolloverTasks(tasks: Task[], toDate = addDaysStr(1)) {
  const moved: Task[] = []
  await db.transaction('rw', db.tasks, async () => {
    for (const task of tasks) {
      const current = await db.tasks.get(task.id)
      if (!current || current.status === 'done' || current.due !== task.due || current.tier !== task.tier) continue
      await db.tasks.update(task.id, { due: toDate, tier: 'upcoming', updatedAt: Date.now() })
      moved.push(current)
    }
  })
  for (const task of moved) void syncTaskNotification({ ...task, due: toDate, tier: 'upcoming' })

  const undo = async () => {
    const restored: Task[] = []
    await db.transaction('rw', db.tasks, async () => {
      for (const previous of moved) {
        const current = await db.tasks.get(previous.id)
        // 跳过已删除、已完成或后来又调整了日期和清单的任务。
        if (!current || current.status === 'done' || current.due !== toDate || current.tier !== 'upcoming') continue
        const patch = { due: previous.due, tier: previous.tier, updatedAt: Date.now() }
        await db.tasks.update(previous.id, patch)
        restored.push({ ...current, ...patch })
      }
    })
    for (const task of restored) void syncTaskNotification(task)
    return restored.length
  }
  return { count: moved.length, undo }
}

export async function restoreTask(task: Task): Promise<void> {
  // 撤销删除时连同墓碑一起摘掉，否则下次同步会把刚恢复的任务再删一次
  await db.transaction('rw', [db.tasks, db.tombstones], async () => {
    await db.tasks.put(task)
    await db.tombstones.delete(task.id)
  })
  void syncTaskNotification(task)
}

/** 排序：置顶沉顶 → 优先级 P0→P3 → 截止日期 → 创建时间 */
export function sortTasks(tasks: Task[]): Task[] {
  return [...tasks].sort((a, b) => {
    if (!!a.pinned !== !!b.pinned) return a.pinned ? -1 : 1
    const ao = a.sortOrder ?? Infinity
    const bo = b.sortOrder ?? Infinity
    if (ao !== bo) return ao - bo
    if (a.priority !== b.priority) return a.priority - b.priority
    const ad = a.due ?? '9999-12-31'
    const bd = b.due ?? '9999-12-31'
    if (ad !== bd) return ad < bd ? -1 : 1
    if ((a.dueTime ?? '') !== (b.dueTime ?? '')) return (a.dueTime ?? '') < (b.dueTime ?? '') ? -1 : 1
    return b.createdAt - a.createdAt
  })
}

/** 重排当前可见任务，隐藏任务保留槽位；跨置顶区域时跟随落点的置顶状态。 */
export async function reorderTasks(visibleIds: string[], activeId: string, overId: string, mode: 'move' | 'swap' = 'move'): Promise<void> {
  if (activeId === overId) return
  await db.transaction('rw', db.tasks, async () => {
    const all = sortTasks((await db.tasks.toArray()).filter(t => t.status !== 'done'))
    const byId = new Map(all.map(t => [t.id, t]))
    const visible = [...new Set(visibleIds)].filter(id => byId.has(id))
    const from = visible.indexOf(activeId)
    const to = visible.indexOf(overId)
    if (from < 0 || to < 0) return
    const updatedAt = Date.now()
    const pinnedChanged = new Set<string>()
    const targetPinned = byId.get(overId)?.pinned
    if (!!byId.get(activeId)?.pinned !== !!targetPinned) {
      if (mode === 'swap') {
        const overTask = byId.get(overId)!
        byId.set(overId, { ...overTask, pinned: byId.get(activeId)?.pinned || undefined })
        pinnedChanged.add(overId)
      }
      const activeTask = byId.get(activeId)!
      byId.set(activeId, { ...activeTask, pinned: targetPinned || undefined })
      pinnedChanged.add(activeId)
    }
    if (mode === 'swap') [visible[from], visible[to]] = [visible[to], visible[from]]
    else visible.splice(to, 0, visible.splice(from, 1)[0])
    const ids = new Set(visible)
    let index = 0
    const changed: Task[] = []
    for (const [rank, task] of all.entries()) {
      const id = ids.has(task.id) ? visible[index++] : task.id
      const current = byId.get(id)!
      if (current.sortOrder !== rank || pinnedChanged.has(id)) {
        changed.push({ ...current, sortOrder: rank, updatedAt })
      }
    }
    if (changed.length) await db.tasks.bulkPut(changed)
  })
}

type BlobOut = { hash: string; type: string; blob: Blob }

interface ExportPayload {
  app: 'personal-workstation'
  version: 4
  exportedAt: string
  tasks: Task[]
  settings: SettingKV[]
  docs: Doc[]
  positions: ReadingPosition[]
  annotations: Annotation[]
  bookmarks: Bookmark[]
  aiSessions: AiSession[]
  aiMessages: AiMessage[]
  aiUsage: AiUsageRow[]
  docText: DocText[]
  focusSessions: FocusSession[]
  tombstones: Tombstone[]
  folders: Folder[]
  /** v3.3 工具矩阵：手写签名 / 二维码历史（可选，老备份没有） */
  signatures?: SignatureRow[]
  qrHistory?: QrHistoryRow[]
  /** 手写计算的笔记页（可选，老备份没有）；笔迹按 mathnotes/backupCodec.ts 紧凑编码 */
  mathNotes?: PackedMathNote[]
  /** 手动导出的 JSON：文档本体内联 base64 */
  blobRows?: { hash: string; type: string; data: string }[]
  /** 目录式快照：文档本体在 blobs/<hash>，这里只留清单 */
  blobMeta?: { hash: string; type: string }[]
}

const SNAPSHOT_HEAD = { app: 'personal-workstation' as const, version: 4 as const }

/** 只属于本机的设置：WebDAV 口令、同步/备份时间戳、通知权限状态 */
// mathNotesSyncEpoch：本机的笔记清空纪元，只描述这台设备，跟着备份 / 同步走到别处会误判「对方清空过」
const LOCAL_ONLY_SETTINGS = new Set(['webdav', 'webdavRequestWindow', 'lastSyncAt', 'lastSyncError', 'lastSyncBackoff', 'lastAutoBackupAt', 'lastManualBackupAt', 'syncEpoch', 'notifyEnabled', 'mathNotesSyncEpoch', 'mathNotesSyncBaseline', 'lastMathNotesSyncError', 'localMarkdownLinks'])

/**
 * 一次读出所有表（手动导出与自动快照共用），单只读事务防跨表撕裂。
 *
 * 有意不含 aiProviders：那张表存的是明文 apiKey，AI 面板下线后已无用途，
 * 导出 / 自动快照 / WebDAV 同步都不该把它带出去。
 */
type TableData = Pick<ExportPayload, 'tasks' | 'settings' | 'docs' | 'positions' | 'annotations' | 'bookmarks' | 'aiSessions' | 'aiMessages' | 'aiUsage' | 'docText' | 'focusSessions' | 'tombstones' | 'folders' | 'signatures' | 'qrHistory' | 'mathNotes'>

async function collectAll(): Promise<{ data: TableData; blobs: BlobOut[] }> {
  return db.transaction(
    'r',
    [
      db.tasks, db.settings, db.docs, db.blobs, db.positions, db.annotations, db.bookmarks,
      db.aiSessions, db.aiMessages, db.aiUsage, db.docText, db.focusSessions, db.tombstones,
      db.folders, db.signatures, db.qrHistory, db.mathNotes,
    ],
    async () => {
      const [tasks, settings, docs, blobs, positions, annotations, bookmarks, aiSessions, aiMessages, aiUsage, docText, focusSessions, tombstones, folders, signatures, qrHistory, rawMathNotes] = await Promise.all([
        db.tasks.toArray(),
        db.settings.toArray(),
        db.docs.toArray(),
        db.blobs.toArray(),
        db.positions.toArray(),
        db.annotations.toArray(),
        db.bookmarks.toArray(),
        db.aiSessions.toArray(),
        db.aiMessages.toArray(),
        db.aiUsage.toArray(),
        db.docText.toArray(),
        db.focusSessions.toArray(),
        db.tombstones.toArray(),
        db.folders.toArray(),
        db.signatures.toArray(),
        db.qrHistory.toArray(),
        db.mathNotes.toArray(),
      ])
      const mathNotes = rawMathNotes.map(packMathNote)
      return {
        // 设备本地的口令 / 时间戳不进导出，避免同步或备份时把 WebDAV 口令带出去
        data: {
          tasks,
          settings: settings.filter((s) => !LOCAL_ONLY_SETTINGS.has(s.key)),
          docs,
          positions,
          annotations,
          bookmarks,
          aiSessions,
          aiMessages,
          aiUsage,
          docText,
          focusSessions,
          tombstones,
          folders,
          signatures,
          qrHistory: qrHistory.filter(canStoreQrHistory),
          mathNotes,
        },
        blobs: blobs.map((r) => ({ hash: r.hash, type: r.blob.type, blob: r.blob })),
      }
    },
  )
}

/** 手动导出：单个 JSON（文档内联 base64），能拷到别的设备导入 */
export async function exportAll(): Promise<string> {
  const { data, blobs } = await collectAll()
  const blobRows = await Promise.all(
    blobs.map(async (r) => ({ hash: r.hash, type: r.type, data: await blobToBase64(r.blob) })),
  )
  return JSON.stringify({ ...SNAPSHOT_HEAD, exportedAt: new Date().toISOString(), ...data, blobRows }, null, 2)
}

/**
 * 自动快照：JSON 只写清单，文档本体由调用方逐个写进 OPFS。
 * 旧实现把整个文档库 base64 塞进一个字符串（体积 +33%，且要在内存里拼出巨型 string），
 * 文档一多，开 App 时那次静默备份就会卡顿甚至被系统杀掉。
 */
export async function exportSnapshotParts(): Promise<{ json: string; blobs: BlobOut[] }> {
  const { data, blobs } = await collectAll()
  return {
    json: JSON.stringify({ ...SNAPSHOT_HEAD, exportedAt: new Date().toISOString(), ...data, blobMeta: blobs.map(({ hash, type }) => ({ hash, type })) }, null, 2),
    blobs,
  }
}

async function blobToBase64(blob: Blob): Promise<string> {
  const buf = new Uint8Array(await blob.arrayBuffer())
  let bin = ''
  const CHUNK = 0x8000
  for (let i = 0; i < buf.length; i += CHUNK) {
    bin += String.fromCharCode(...buf.subarray(i, i + CHUNK))
  }
  return btoa(bin)
}

function base64ToBlob(data: string, type: string): Blob {
  const bin = atob(data)
  const bytes = new Uint8Array(bin.length)
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i)
  return new Blob([bytes], { type })
}

export interface ImportResult {
  tasks: number
  settings: number
  docs?: number
  /** 结构校验通过但有疑点（孤儿批注、缺本体等），由 UI 提示 */
  warnings: string[]
}

/** merge = 手动导入（同 id 覆盖，不动别的）；replace = 恢复快照（快照没覆盖的表保持原样） */
export type ImportMode = 'merge' | 'replace'

/** 选择性恢复分区 */
export type BackupScope = 'tasks' | 'docs' | 'mathNotes' | 'settings'

export const ALL_BACKUP_SCOPES: BackupScope[] = ['tasks', 'docs', 'mathNotes', 'settings']

const IMPORT_TABLES: [string, Table<any, any>][] = [
  ['tasks', db.tasks],
  ['settings', db.settings],
  ['docs', db.docs],
  ['blobs', db.blobs],
  ['positions', db.positions],
  ['annotations', db.annotations],
  ['bookmarks', db.bookmarks],
  ['aiSessions', db.aiSessions],
  ['aiMessages', db.aiMessages],
  ['aiUsage', db.aiUsage],
  ['docText', db.docText],
  ['focusSessions', db.focusSessions],
  ['tombstones', db.tombstones],
  ['folders', db.folders],
  ['signatures', db.signatures],
  ['qrHistory', db.qrHistory],
  ['mathNotes', db.mathNotes],
]

function scopeAllowsKey(key: string, scopes?: readonly BackupScope[]): boolean {
  if (!scopes || scopes.length === 0) return true
  const set = new Set(scopes)
  if (key === 'tasks' || key === 'focusSessions') return set.has('tasks')
  if (key === 'docs' || key === 'blobs' || key === 'blobRows' || key === 'positions' || key === 'annotations' || key === 'bookmarks' || key === 'docText') return set.has('docs')
  if (key === 'folders') return set.has('tasks') || set.has('docs')
  if (key === 'mathNotes') return set.has('mathNotes')
  if (key === 'settings' || key === 'signatures' || key === 'qrHistory') return set.has('settings')
  if (key === 'tombstones') return set.size === ALL_BACKUP_SCOPES.length
  return set.size === ALL_BACKUP_SCOPES.length
}

/**
 * 写入前的统一入口：
 * 1) 结构校验（应用标识 / 版本 / 字段类型 / 枚举）——不通过就一条数据都不写
 * 2) replace 模式只替换「备份及所选分区负责的数据」，本机专属设置（WebDAV 口令、同步时间戳）保留
 * 3) merge 模式清理与刚导入记录冲突的本地墓碑，避免恢复出来的任务/文档下次 WebDAV 同步被秒删
 */
async function writeAll(raw: unknown, mode: ImportMode, scopes?: readonly BackupScope[]): Promise<ImportResult> {
  const { data, warnings } = validateSnapshot(raw)
  const result: ImportResult = { tasks: 0, settings: 0, docs: 0, warnings }
  const has = (k: string) => scopeAllowsKey(k, scopes) && Array.isArray(data[k])
  await db.transaction(
    'rw',
    IMPORT_TABLES.map(([, t]) => t),
    async () => {
      if (mode === 'replace') {
        // 真恢复：先清空快照与所选分区覆盖到的表——快照之后新建的记录会消失，快照之后删掉的会回来。
        // 老备份缺哪张表就不动哪张，避免顺手把现有数据清空。
        for (const [key, t] of IMPORT_TABLES) {
          if (key === 'blobs') {
            if (has('blobRows')) await t.clear()
            continue
          }
          if (key === 'settings') {
            if (has('settings')) {
              // 只清「备份负责的设置」。整表 clear 会把 webdav（含口令）、lastSyncAt、
              // lastAutoBackupAt、notifyEnabled 一起清掉 —— 恢复一次备份就得重新填 WebDAV。
              await db.settings.filter((s) => !LOCAL_ONLY_SETTINGS.has(s.key)).delete()
            }
            continue
          }
          if (has(key)) await t.clear()
        }
      }
      const restoredIds: string[] = []
      if (has('tasks')) {
        const list = data.tasks as Task[]
        await db.tasks.bulkPut(list)
        result.tasks = list.length
        for (const t of list) restoredIds.push(t.id)
      }
      if (has('settings')) {
        // 备份本不该带本机专属项（导出时已排除），手改过的文件这里再挡一道，别让它覆盖本机口令
        const rows = (data.settings as SettingKV[]).filter((s) => !LOCAL_ONLY_SETTINGS.has(s.key))
        await db.settings.bulkPut(rows)
        result.settings = rows.length
      }
      if (has('docs')) {
        const list = data.docs as Doc[]
        await db.docs.bulkPut(list)
        result.docs = list.length
        for (const d of list) restoredIds.push(d.id)
      }
      if (has('blobRows')) {
        const rows = (data.blobRows as { hash: string; type?: string; data?: string; blob?: Blob }[]).map((r) => ({
          hash: r.hash,
          blob: r.blob instanceof Blob ? r.blob : base64ToBlob(r.data ?? '', r.type ?? 'application/octet-stream'),
        }))
        await db.blobs.bulkPut(rows)
      }
      if (has('positions')) {
        const list = data.positions as ReadingPosition[]
        await db.positions.bulkPut(list)
        for (const p of list) restoredIds.push(p.hash)
      }
      if (has('annotations')) {
        const list = data.annotations as Annotation[]
        await db.annotations.bulkPut(list)
        for (const a of list) restoredIds.push(a.id)
      }
      if (has('bookmarks')) {
        const list = data.bookmarks as Bookmark[]
        await db.bookmarks.bulkPut(list)
        for (const b of list) restoredIds.push(b.id)
      }
      // 老备份里的 aiProviders 不还原：那是明文 apiKey，回来就等于把密钥又摊在磁盘上
      if (has('aiSessions')) await db.aiSessions.bulkPut(data.aiSessions as AiSession[])
      if (has('aiMessages')) await db.aiMessages.bulkPut(data.aiMessages as AiMessage[])
      if (has('aiUsage')) await db.aiUsage.bulkPut(data.aiUsage as AiUsageRow[])
      if (has('docText')) await db.docText.bulkPut((data.docText as DocText[]).map((row) => ({ ...row, outlinks: indexWikiLinks(row.text) })))
      if (has('focusSessions')) {
        const list = data.focusSessions as FocusSession[]
        await db.focusSessions.bulkPut(list)
        for (const f of list) restoredIds.push(f.id)
      }
      if (has('tombstones')) await db.tombstones.bulkPut(data.tombstones as Tombstone[])
      if (has('folders')) {
        const list = data.folders as Folder[]
        await db.folders.bulkPut(list)
        for (const f of list) restoredIds.push(f.id)
      }
      if (has('signatures')) await db.signatures.bulkPut(data.signatures as SignatureRow[])
      if (has('qrHistory')) await db.qrHistory.bulkPut((data.qrHistory as QrHistoryRow[]).filter(canStoreQrHistory))
      // 笔记页按 id 合并（merge 同 id 覆盖；replace 已先清表）；老备份没有这个字段就不动本机笔记
      if (has('mathNotes')) {
        const list = (data.mathNotes as PackedMathNote[]).map(unpackMathNote)
        await db.mathNotes.bulkPut(list)
        for (const n of list) restoredIds.push(n.id)
      }
      if (mode === 'merge' && restoredIds.length) {
        await db.tombstones.bulkDelete(restoredIds)
      }
    },
  )
  return result
}

export async function importAll(json: string, mode: ImportMode = 'merge', scopes?: readonly BackupScope[]): Promise<ImportResult> {
  return writeAll(parseJson(json), mode, scopes)
}

/** 供流式 ZIP 备份直接写入已校验好的对象（文档本体以原始 Blob 传入，跳过 Base64 编解码） */
export async function importSnapshotObject(raw: unknown, mode: ImportMode = 'merge', scopes?: readonly BackupScope[]): Promise<ImportResult> {
  return writeAll(raw, mode, scopes)
}

/** JSON 解析失败时给一句人话（文件截断、选错文件都落到这里） */
function parseJson(json: string): unknown {
  try {
    return JSON.parse(json) as unknown
  } catch {
    throw new Error('文件不是合法 JSON：可能已损坏或被截断')
  }
}

export async function clearAllData(): Promise<void> {
  await db.transaction(
    'rw',
    [
      db.tasks, db.settings, db.docs, db.blobs, db.positions, db.annotations, db.bookmarks,
      db.aiProviders, db.aiSessions, db.aiMessages, db.aiUsage, db.docText, db.focusSessions,
      db.tombstones, db.folders, db.fanqieBooks, db.fanqieChapters, db.signatures, db.qrHistory, db.mathNotes,
      db.readingSources, db.readingSourceChecks, db.readingDirectory,
    ],
    async () => {
      await db.tasks.clear()
      await db.settings.clear()
      await db.docs.clear()
      await db.blobs.clear()
      await db.positions.clear()
      await db.annotations.clear()
      await db.bookmarks.clear()
      await db.aiProviders.clear()
      await db.aiSessions.clear()
      await db.aiMessages.clear()
      await db.aiUsage.clear()
      await db.docText.clear()
      await db.focusSessions.clear()
      await db.tombstones.clear()
      await db.folders.clear()
      await db.fanqieBooks.clear()
      await db.fanqieChapters.clear()
      await db.readingSources.clear()
      await db.readingSourceChecks.clear()
      await db.readingDirectory.clear()
      await db.signatures.clear()
      await db.qrHistory.clear()
      await db.mathNotes.clear()
      localStorage.removeItem('ws-doc-tabs')
      localStorage.removeItem('ws-focus-records')
    },
  )
  // 清空也是一次「删除」：写一个纪元时间戳，另一台设备同步时不会把旧数据合并回来。
  // 笔记走独立同步文件，单独记一个同值的笔记纪元（见 lib/mathNotesSyncMerge.ts）
  const epoch = Date.now()
  await db.settings.put({ key: 'syncEpoch', value: epoch })
  await db.settings.put({ key: 'mathNotesSyncEpoch', value: epoch })
}
