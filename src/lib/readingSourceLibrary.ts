import { db } from '@/db/db'
import {
  currentReadingCheck, isReadingSourceEnabled, latestReadingCheck, loadReadingSourceLibrary, saveReadingSources,
  type ReadingDirectoryProgress, type ReadingSourceCheck,
} from '@/db/readingSources'
import { mapWithConcurrency } from './concurrency'
import { CURATED_READING_SOURCES } from './curatedReadingSources'
import { probeReadingSource } from './readingRules'
import { readSourcePage } from './readingSourceHttp'
import {
  classifyReadingSourceError, shouldAutoDisableReadingSource, withReadingSourceRetry,
} from './readingSourceQuality'
import {
  fetchReadingPackFromUrl, loadReadingPack, mergeReadingSources, parseReadingPack, readingRuleSignature,
  readingSourceId, readingUrl, type ReadingPackSummary, type ReadingSource, type ReadingSourcePack,
} from './readingSources'

export const READING_DIRECTORY_URL = 'https://www.yckceo.com/yuedu/shuyuan/index.html'
const SUBSCRIPTIONS_SETTING_KEY = 'readingSourceSubscriptions'

export interface ReadingSourceSubscription {
  id: string
  name: string
  url: string
  addedAt: number
  lastSyncedAt?: number
  lastCount?: number
  lastBlockedPaid?: number
  lastError?: string
}

export async function loadReadingSubscriptions(): Promise<ReadingSourceSubscription[]> {
  const row = await db.settings.get(SUBSCRIPTIONS_SETTING_KEY)
  return Array.isArray(row?.value) ? (row.value as ReadingSourceSubscription[]) : []
}

async function saveReadingSubscriptions(list: ReadingSourceSubscription[]): Promise<void> {
  await db.settings.put({ key: SUBSCRIPTIONS_SETTING_KEY, value: list })
}

export async function removeReadingSubscription(id: string): Promise<ReadingSourceSubscription[]> {
  const list = (await loadReadingSubscriptions()).filter(item => item.id !== id)
  await saveReadingSubscriptions(list)
  return list
}

export async function importReadingSubscriptionUrl(
  rawUrl: string,
  signal: AbortSignal,
  customName?: string,
): Promise<{
  subscription: ReadingSourceSubscription
  saved: number
  duplicates: number
  skipped: number
  blockedPaid: number
  total: number
}> {
  const normalizedUrl = readingUrl(rawUrl.trim()).href
  const pack = await fetchReadingPackFromUrl(normalizedUrl, signal)
  const result = await saveReadingSources(pack.sources, true)
  const existing = await loadReadingSubscriptions()
  const now = Date.now()
  const fallbackName = customName?.trim()
    || new URL(normalizedUrl).hostname.replace(/^www\./, '')
    + (pack.firstSourceName ? ` · ${pack.firstSourceName}` : '')
  const prev = existing.find(item => item.url === normalizedUrl)
  const subscription: ReadingSourceSubscription = {
    id: prev?.id ?? normalizedUrl,
    name: customName?.trim() || prev?.name || fallbackName.slice(0, 80),
    url: normalizedUrl,
    addedAt: prev?.addedAt ?? now,
    lastSyncedAt: now,
    lastCount: pack.sources.length,
    lastBlockedPaid: pack.blockedPaid ?? 0,
    lastError: undefined,
  }
  const nextList = [subscription, ...existing.filter(item => item.id !== subscription.id)]
  await saveReadingSubscriptions(nextList)
  return {
    subscription,
    saved: result.saved,
    duplicates: result.duplicates + (pack.duplicates ?? 0),
    skipped: pack.skipped ?? 0,
    blockedPaid: pack.blockedPaid ?? 0,
    total: pack.total,
  }
}

export async function importReadingPackPreset(
  pack: ReadingSourcePack,
  signal: AbortSignal,
) {
  const summary = await loadReadingPack(pack, signal)
  const result = await saveReadingSources(summary.sources, true)
  const existing = await loadReadingSubscriptions()
  const now = Date.now()
  const subscription: ReadingSourceSubscription = {
    id: pack.id,
    name: pack.title,
    url: pack.url,
    addedAt: existing.find(item => item.id === pack.id)?.addedAt ?? now,
    lastSyncedAt: now,
    lastCount: summary.sources.length,
    lastBlockedPaid: summary.blockedPaid ?? 0,
    lastError: undefined,
  }
  await saveReadingSubscriptions([subscription, ...existing.filter(item => item.id !== pack.id && item.url !== pack.url)])
  return {
    subscription,
    saved: result.saved,
    duplicates: result.duplicates + (summary.duplicates ?? 0),
    skipped: summary.skipped ?? 0,
    blockedPaid: summary.blockedPaid ?? 0,
    total: summary.total,
  }
}

export function parseReadingDirectory(html: string, page: number) {
  const template = document.createElement('template')
  template.innerHTML = html
  const ids = new Set<string>()
  let lastPage = page
  for (const anchor of template.content.querySelectorAll('a[href]')) {
    try {
      const url = new URL(anchor.getAttribute('href')!, READING_DIRECTORY_URL)
      if (url.origin !== new URL(READING_DIRECTORY_URL).origin) continue
      const id = /^\/yuedu\/shuyuan\/content\/id\/(\d{1,12})\.html$/.exec(url.pathname)?.[1]
      if (id) ids.add(id)
      if (url.pathname === '/yuedu/shuyuan/index.html') {
        const target = Number(url.searchParams.get('page'))
        if (Number.isInteger(target) && target > lastPage && target < 10_000) lastPage = target
      }
    } catch { /* 目录中的其他链接与导入无关 */ }
  }
  if (!ids.size) throw new Error('源仓库目录没有返回任何书源')
  return { ids: [...ids], lastPage }
}

function requestGate(signal: AbortSignal) {
  let next = 0
  return async (gap: number) => {
    signal.throwIfAborted()
    const now = Date.now()
    const due = Math.max(now, next)
    next = due + gap
    if (due === now) return
    await new Promise<void>((resolve, reject) => {
      const cancel = () => { clearTimeout(timer); reject(signal.reason) }
      const timer = setTimeout(() => {
        signal.removeEventListener('abort', cancel)
        resolve()
      }, due - now)
      signal.addEventListener('abort', cancel, { once: true })
    })
  }
}

export async function importReadingJsonText(rawText: string) {
  const cleaned = rawText.replace(/^\uFEFF/, '').trim()
  if (!cleaned) throw new Error('请粘贴有效的书源 JSON 代码')
  if (cleaned.length > 16 * 1024 * 1024) throw new Error('粘贴的书源内容超过 16 MB')
  let parsedJson: unknown
  try { parsedJson = JSON.parse(cleaned) } catch { throw new Error('粘贴的内容不是有效的 JSON 格式') }
  const pack = parseReadingPack(parsedJson)
  const result = await saveReadingSources(pack.sources, true)
  return {
    ...result,
    duplicates: result.duplicates + (pack.duplicates ?? 0),
    skipped: pack.skipped ?? 0,
    blockedPaid: pack.blockedPaid ?? 0,
  }
}

export async function importReadingFile(file: File) {
  if (file.size > 16 * 1024 * 1024) throw new Error('书源文件超过 16 MB')
  return importReadingJsonText(await file.text())
}

type DirectoryRowResult = ReadingPackSummary & { error?: unknown }

export async function importReadingDirectory(
  signal: AbortSignal, onProgress: (progress: ReadingDirectoryProgress) => void,
  onPageSaved?: (progress: ReadingDirectoryProgress) => Promise<void>,
) {
  const previous = await db.readingDirectory.get('yckceo')
  let progress: ReadingDirectoryProgress = previous && (previous.page <= previous.lastPage || previous.pending.length)
    ? { failed: 0, failureSamples: [], ...previous }
    : {
        id: 'yckceo', revision: previous?.revision ?? 0, page: 1, lastPage: 1, pending: [], reviewed: 0,
        saved: 0, skipped: 0, duplicates: 0, failed: 0, failureSamples: [],
      }
  const gate = requestGate(signal)
  const request = async (url: string) => withReadingSourceRetry(async () => {
    await gate(400)
    return readSourcePage({ url }, signal)
  }, { signal, retries: 2, baseDelayMs: 600 })
  const checkpoint = async (next: ReadingDirectoryProgress, sources: ReadingSource[] = []) => {
    progress = await db.transaction('rw', db.readingDirectory, db.readingSources, async () => {
      const current = await db.readingDirectory.get('yckceo')
      if ((current?.revision ?? 0) !== progress.revision) throw new Error('另一个窗口已更新导入进度，请继续导入')
      signal.throwIfAborted()
      const result = await saveReadingSources(sources)
      const updated = {
        ...next,
        revision: progress.revision + 1,
        saved: next.saved + result.saved,
        duplicates: next.duplicates + result.duplicates,
      }
      await db.readingDirectory.put(updated)
      return updated
    })
    onProgress(progress)
  }
  try {
    while (progress.pending.length || progress.page <= progress.lastPage) {
      signal.throwIfAborted()
      if (!progress.pending.length) {
        const url = new URL(READING_DIRECTORY_URL)
        if (progress.page > 1) url.searchParams.set('page', String(progress.page))
        try {
          const { ids, lastPage } = parseReadingDirectory(await request(url.href), progress.page)
          await checkpoint({ ...progress, page: progress.page + 1, lastPage, pending: ids })
        } catch (error) {
          signal.throwIfAborted()
          const failure = classifyReadingSourceError(error)
          throw new Error(`源仓库第 ${progress.page} 页读取失败：${failure.reason}。${failure.suggestion}`)
        }
      }
      const batch = progress.pending.slice(0, 12)
      const results = await mapWithConcurrency(batch, 3, async (id): Promise<DirectoryRowResult> => {
        const skippedRow: DirectoryRowResult = { total: 1, sources: [], skipped: 1 }
        try {
          const text = await request(new URL(`/yuedu/shuyuan/json/id/${id}.json`, READING_DIRECTORY_URL).href)
          if (text.trimStart().startsWith('<')) throw new Error(`源仓库的书源 ${id} 暂未返回 JSON`)
          try { return parseReadingPack(JSON.parse(text)) }
          catch { return skippedRow }
        } catch (error) {
          signal.throwIfAborted()
          if (/HTTP (?:404|410)\b/.test(String(error))) return skippedRow
          return { total: 1, sources: [], skipped: 0, error }
        }
      })
      signal.throwIfAborted()
      const failures = results.flatMap((result, index) => {
        if (!result.error) return []
        const failure = classifyReadingSourceError(result.error)
        return [{ id: batch[index], kind: failure.kind, message: `${failure.reason}；${failure.suggestion}` }]
      })
      await checkpoint({
        ...progress,
        reviewed: progress.reviewed + batch.length,
        skipped: progress.skipped + results.reduce((count, pack) => count + (pack.skipped ?? 0), 0),
        duplicates: progress.duplicates + results.reduce((count, pack) => count + (pack.duplicates ?? 0), 0),
        failed: (progress.failed ?? 0) + failures.length,
        failureSamples: [...(progress.failureSamples ?? []), ...failures].slice(-5),
        pending: progress.pending.filter(id => !batch.includes(id)),
      }, results.flatMap(pack => pack.sources))
      if (!progress.pending.length) await onPageSaved?.(progress)
    }
  } catch (error) {
    if (!signal.aborted && progress.saved) await onPageSaved?.(progress).catch(() => undefined)
    throw error
  }
  return progress
}

export interface ReadingCheckOptions {
  force?: boolean
  concurrency?: number
}

export interface ReadingCheckSummary {
  done: number
  total: number
  available: number
  failed: number
  inconclusive: number
  autoDisabled: number
  failedPacks: number
}

export async function checkReadingSources(
  signal: AbortSignal,
  includeCurated: boolean,
  onProgress: (done: number, total: number, failedPacks: number) => void,
  options: ReadingCheckOptions = {},
): Promise<ReadingCheckSummary> {
  const { rows, checks } = await loadReadingSourceLibrary()
  signal.throwIfAborted()
  const overrides = new Set(rows.flatMap(row => [row.id, row.signature]))
  const curated = includeCurated
    ? CURATED_READING_SOURCES.filter(source => source.enabled !== false &&
      !overrides.has(readingSourceId(source)) && !overrides.has(readingRuleSignature(source)))
    : []
  const eligibleRows = rows.filter(row => isReadingSourceEnabled(row) || (options.force && row.autoDisabled))
  const sources = mergeReadingSources([...eligibleRows.map(row => row.source), ...curated])
  const pending = sources.filter(source => options.force || !currentReadingCheck(source, checks))
  const hosts = new Map<string, ReadingSource[]>()
  for (const source of pending) {
    const host = new URL(source.base).hostname
    const group = hosts.get(host)
    if (group) group.push(source)
    else hosts.set(host, [source])
  }
  let done = sources.length - pending.length
  let autoDisabled = 0
  const latest = new Map(checks)
  onProgress(done, sources.length, 0)
  await mapWithConcurrency([...hosts.values()], options.concurrency ?? 6, async sites => {
    const gate = requestGate(signal)
    for (const source of sites) {
      if (signal.aborted) return
      const result = await probeReadingSource(source, signal, () => gate(source.requestGapMs)).catch(error => {
        if (!signal.aborted) throw error
        return null
      })
      if (!result || signal.aborted) return
      const id = readingSourceId(source)
      const signature = readingRuleSignature(source)
      const previous = latestReadingCheck(source, latest)
      const consecutiveFailures = result.state === 'available' ? 0 : (previous?.consecutiveFailures ?? 0) + 1
      const check: ReadingSourceCheck = {
        ...result,
        id,
        signature,
        checkedAt: Date.now(),
        consecutiveFailures,
        successes: (previous?.successes ?? 0) + Number(result.state === 'available'),
        failures: (previous?.failures ?? 0) + Number(result.state === 'failed'),
      }
      latest.set(id, check)
      const disable = shouldAutoDisableReadingSource(result, consecutiveFailures)
      await db.transaction('rw', db.readingSourceChecks, db.readingSources, async () => {
        await db.readingSourceChecks.put(check)
        const row = await db.readingSources.get(id)
        if (row && result.state === 'available' && row.autoDisabled) {
          await db.readingSources.update(id, { enabled: true, autoDisabled: false, disabledReason: undefined })
        } else if (disable && (!row || isReadingSourceEnabled(row))) {
          autoDisabled++
          const disabledReason = result.state === 'failed'
            ? (result.kind === 'paid' ? `含付费/试读或原站导流：${result.reason}` : `连续 ${consecutiveFailures} 次检测失败：${result.reason}`)
            : `连续 ${consecutiveFailures} 次未能验证书源`
          if (row) await db.readingSources.update(id, { enabled: false, autoDisabled: true, disabledReason })
          else await db.readingSources.put({ id, signature, source, enabled: false, autoDisabled: true, disabledReason })
        }
      })
      onProgress(++done, sources.length, 0)
    }
  })
  signal.throwIfAborted()
  const finalChecks = sources.map(source => latest.get(readingSourceId(source))).filter(Boolean)
  return {
    done,
    total: sources.length,
    available: finalChecks.filter(check => check!.state === 'available').length,
    failed: finalChecks.filter(check => check!.state === 'failed').length,
    inconclusive: finalChecks.filter(check => check!.state === 'inconclusive').length,
    autoDisabled,
    failedPacks: 0,
  }
}
