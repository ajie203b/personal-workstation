import type { ReadingProbeResult } from '@/lib/readingSourceQuality'
import { readingRuleSignature, readingSourceId, type ReadingSource } from '@/lib/readingSources'
import { db } from './db'

export interface StoredReadingSource {
  id: string
  signature: string
  source: ReadingSource
  enabled?: boolean
  autoDisabled?: boolean
  disabledReason?: string
}

export type ReadingSourceCheck = ReadingProbeResult & {
  id: string
  signature: string
  checkedAt: number
  consecutiveFailures?: number
  successes?: number
  failures?: number
}

export interface ReadingDirectoryProgress {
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

export const isReadingSourceEnabled = (row: StoredReadingSource) => row.enabled ?? row.source.enabled !== false

export async function saveReadingSources(sources: readonly ReadingSource[], preferIncoming = false) {
  const rows = sources.map(source => ({ id: readingSourceId(source), signature: readingRuleSignature(source), source }))
  if (!rows.length) return { saved: 0, duplicates: 0 }
  return db.transaction('rw', db.readingSources, async () => {
    const [sameIds, sameRules] = await Promise.all([
      db.readingSources.bulkGet(rows.map(row => row.id)),
      db.readingSources.where('signature').anyOf(rows.map(row => row.signature)).toArray(),
    ])
    const ids = new Map([...sameIds, ...sameRules].flatMap(row => row ? [[row.id, row]] : []))
    const signatures = new Map([...ids.values()].map(row => [row.signature, row.id]))
    const updates = new Map<string, StoredReadingSource>()
    let duplicates = 0
    for (const row of rows) {
      const previous = ids.get(row.id)
      const alias = signatures.get(row.signature)
      const age = (row.source.updatedAt ?? 0) - (previous?.source.updatedAt ?? 0)
      if ((alias !== undefined && alias !== row.id) || (previous && (age < 0 || (age === 0 && !preferIncoming))) ||
        (previous && JSON.stringify(row.source) === JSON.stringify(previous.source))) {
        duplicates++
        continue
      }
      if (previous) signatures.delete(previous.signature)
      const updated = {
        ...row,
        enabled: previous?.enabled,
        autoDisabled: previous?.autoDisabled,
        disabledReason: previous?.disabledReason,
      }
      updates.set(row.id, updated)
      ids.set(row.id, updated)
      signatures.set(row.signature, row.id)
    }
    await db.readingSources.bulkPut([...updates.values()])
    return { saved: updates.size, duplicates }
  })
}

const checkTtl = { available: 7 * 24 * 60 * 60_000, inconclusive: 6 * 60 * 60_000, failed: 15 * 60_000 }

/** 最近一次的同规则结果，包括已过期的历史数据；用于评分和趋势，不代表当前可用。 */
export function latestReadingCheck(
  source: ReadingSource, checks: ReadonlyMap<string, ReadingSourceCheck>,
): ReadingSourceCheck | undefined {
  const result = checks.get(readingSourceId(source))
  return result?.signature === readingRuleSignature(source) ? result : undefined
}

export function currentReadingCheck(
  source: ReadingSource, checks: ReadonlyMap<string, ReadingSourceCheck>, now = Date.now(),
): ReadingSourceCheck | undefined {
  const result = checks.get(readingSourceId(source))
  if (result && now - result.checkedAt < checkTtl[result.state] && result.signature === readingRuleSignature(source)) return result
}

export async function loadReadingSourceLibrary() {
  const [rows, results] = await Promise.all([db.readingSources.toArray(), db.readingSourceChecks.toArray()])
  return { rows, checks: new Map(results.map(check => [check.id, check])) }
}
