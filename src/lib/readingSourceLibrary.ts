import { db } from '@/db/db'
import {
  currentReadingCheck, isReadingSourceEnabled, loadReadingSourceLibrary, saveReadingSources,
  type ReadingDirectoryProgress,
} from '@/db/readingSources'
import { mapWithConcurrency } from './concurrency'
import { probeReadingSource } from './readingRules'
import { readSourcePage } from './readingSourceHttp'
import {
  loadReadingPack, mergeReadingSources, parseReadingPack, readingRuleSignature, readingSourceId, READING_SOURCE_PACKS,
  type ReadingSource,
} from './readingSources'

export const READING_DIRECTORY_URL = 'https://www.yckceo.com/yuedu/shuyuan/index.html'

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

export async function importReadingFile(file: File) {
  if (file.size > 16 * 1024 * 1024) throw new Error('书源文件超过 16 MB')
  const pack = parseReadingPack(JSON.parse(await file.text()))
  const result = await saveReadingSources(pack.sources, true)
  return { ...result, duplicates: result.duplicates + (pack.duplicates ?? 0), skipped: pack.skipped ?? 0 }
}

export async function importReadingDirectory(
  signal: AbortSignal, onProgress: (progress: ReadingDirectoryProgress) => void,
  onPageSaved?: (progress: ReadingDirectoryProgress) => Promise<void>,
) {
  const previous = await db.readingDirectory.get('yckceo')
  let progress: ReadingDirectoryProgress = previous && (previous.page <= previous.lastPage || previous.pending.length)
    ? previous : { id: 'yckceo', revision: previous?.revision ?? 0, page: 1, lastPage: 1, pending: [], reviewed: 0, saved: 0, skipped: 0, duplicates: 0 }
  const gate = requestGate(signal)
  const request = async (url: string) => {
    await gate(400)
    return readSourcePage({ url }, signal)
  }
  const checkpoint = async (next: ReadingDirectoryProgress, sources: ReadingSource[] = []) => {
    progress = await db.transaction('rw', db.readingDirectory, db.readingSources, async () => {
      const current = await db.readingDirectory.get('yckceo')
      if ((current?.revision ?? 0) !== progress.revision) throw new Error('另一个窗口已更新导入进度，请继续导入')
      signal.throwIfAborted()
      const result = await saveReadingSources(sources)
      const updated = { ...next, revision: progress.revision + 1,
        saved: next.saved + result.saved, duplicates: next.duplicates + result.duplicates }
      await db.readingDirectory.put(updated)
      return updated
    })
    onProgress(progress)
  }
  while (progress.pending.length || progress.page <= progress.lastPage) {
    signal.throwIfAborted()
    if (!progress.pending.length) {
      const url = new URL(READING_DIRECTORY_URL)
      if (progress.page > 1) url.searchParams.set('page', String(progress.page))
      const { ids, lastPage } = parseReadingDirectory(await request(url.href), progress.page)
      await checkpoint({ ...progress, page: progress.page + 1, lastPage, pending: ids })
    }
    let interrupted: unknown
    const skippedRow = { sources: [], skipped: 1, duplicates: 0 }
    const batch = progress.pending.slice(0, 12)
    const results = await mapWithConcurrency(batch, 3, async id => {
      if (interrupted || signal.aborted) return null
      try {
        const text = await request(new URL(`/yuedu/shuyuan/json/id/${id}.json`, READING_DIRECTORY_URL).href)
        if (text.trimStart().startsWith('<')) throw new Error(`源仓库的书源 ${id} 暂未返回 JSON`)
        try { return parseReadingPack(JSON.parse(text)) }
        catch { return skippedRow }
      } catch (error) {
        if (/HTTP (?:404|410)\b/.test(String(error))) return skippedRow
        interrupted ??= error
        return null
      }
    })
    signal.throwIfAborted()
    const done = new Set(batch.filter((_, index) => results[index] !== null))
    const packs = results.filter(result => result !== null)
    await checkpoint({ ...progress, reviewed: progress.reviewed + done.size,
      skipped: progress.skipped + packs.reduce((count, pack) => count + (pack.skipped ?? 0), 0),
      duplicates: progress.duplicates + packs.reduce((count, pack) => count + (pack.duplicates ?? 0), 0),
      pending: progress.pending.filter(id => !done.has(id)),
    }, packs.flatMap(pack => pack.sources))
    if (interrupted) throw interrupted
    if (!progress.pending.length) await onPageSaved?.(progress)
  }
  return progress
}

export async function checkReadingSources(
  signal: AbortSignal, includePresets: boolean, onProgress: (done: number, total: number, failedPacks: number) => void,
) {
  const { rows, checks } = await loadReadingSourceLibrary()
  const packs = includePresets ? READING_SOURCE_PACKS.filter(pack => pack.kind === '小说') : []
  const settled = await mapWithConcurrency(packs, 4, async pack => {
    try { return (await loadReadingPack(pack, signal)).sources }
    catch { return null }
  })
  signal.throwIfAborted()
  const overrides = new Set(rows.flatMap(row => [row.id, row.signature]))
  const presets = settled.flatMap(result => result ?? []).filter(source => source.enabled !== false &&
    !overrides.has(readingSourceId(source)) && !overrides.has(readingRuleSignature(source)))
  const sources = mergeReadingSources([...rows.filter(isReadingSourceEnabled).map(row => row.source), ...presets])
  const pending = sources.filter(source => !currentReadingCheck(source, checks))
  const hosts = new Map<string, ReadingSource[]>()
  for (const source of pending) {
    const host = new URL(source.base).hostname
    const group = hosts.get(host)
    if (group) group.push(source)
    else hosts.set(host, [source])
  }
  const failedPacks = settled.filter(result => result === null).length
  let done = sources.length - pending.length
  onProgress(done, sources.length, failedPacks)
  await mapWithConcurrency([...hosts.values()], 6, async sites => {
    const gate = requestGate(signal)
    for (const source of sites) {
      if (signal.aborted) return
      const result = await probeReadingSource(source, signal, () => gate(source.requestGapMs)).catch(error => {
        if (!signal.aborted) throw error
        return null
      })
      if (!result || signal.aborted) return
      await db.readingSourceChecks.put({ ...result, id: readingSourceId(source), signature: readingRuleSignature(source), checkedAt: Date.now() })
      onProgress(++done, sources.length, failedPacks)
    }
  })
  signal.throwIfAborted()
}
