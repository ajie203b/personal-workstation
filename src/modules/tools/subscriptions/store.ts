import { db } from '@/db/db'
import { uid } from '@/lib/id'
import { TOOL_GRID_STATE_KEY, TOOL_VISITS_KEY, parseGridState, subGridId } from '../toolOrder'
import type { ParsedImportCandidate, RssArticleItem, RssMarket, RssSource } from './types'

export type ImportConflictStrategy = 'overwrite' | 'skip' | 'duplicate'

export async function importSubscriptionCandidates(
  candidates: ParsedImportCandidate[],
  options: {
    strategy?: ImportConflictStrategy
    allowScriptKeys?: Set<string>
  } = {},
): Promise<{ added: number; updated: number; skipped: number }> {
  const strategy = options.strategy ?? 'overwrite'
  const allowScriptKeys = options.allowScriptKeys ?? new Set<string>()
  const now = Date.now()
  let added = 0
  let updated = 0
  let skipped = 0

  await db.transaction('rw', db.rssSources, async () => {
    for (const item of candidates) {
      const allowInjectJs = item.hasScript ? allowScriptKeys.has(item.dedupeKey) : false
      if (item.existingId && strategy === 'skip') {
        skipped++
        continue
      }
      if (item.existingId && strategy === 'overwrite') {
        const cur = await db.rssSources.get(item.existingId)
        await db.rssSources.put({
          ...item.source,
          allowInjectJs,
          id: item.existingId,
          createdAt: cur?.createdAt ?? now,
          updatedAt: now,
        })
        updated++
        continue
      }
      await db.rssSources.put({
        ...item.source,
        allowInjectJs,
        id: `rss_${uid()}`,
        createdAt: now,
        updatedAt: now,
      })
      added++
    }
  })

  return { added, updated, skipped }
}

export async function upsertRssSource(
  draft: Omit<RssSource, 'id' | 'createdAt' | 'updatedAt'> & { id?: string },
): Promise<RssSource> {
  const now = Date.now()
  const existing = draft.id ? await db.rssSources.get(draft.id) : undefined
  const row: RssSource = {
    ...draft,
    id: existing?.id ?? draft.id ?? `rss_${uid()}`,
    createdAt: existing?.createdAt ?? now,
    updatedAt: now,
  }
  await db.rssSources.put(row)
  return row
}

export async function deleteRssSources(ids: string[]): Promise<void> {
  if (ids.length === 0) return
  const now = Date.now()
  await db.transaction('rw', [db.rssSources, db.rssArticlesCache, db.tombstones, db.settings], async () => {
    await db.rssSources.bulkDelete(ids)
    await db.rssArticlesCache.bulkDelete(ids)
    await db.tombstones.bulkPut(ids.map((id) => ({ id, ts: now })))
    const [gridRow, visitsRow] = await Promise.all([
      db.settings.get(TOOL_GRID_STATE_KEY),
      db.settings.get(TOOL_VISITS_KEY),
    ])
    const state = parseGridState(gridRow?.value, visitsRow?.value)
    let changed = false
    for (const id of ids) {
      const gid = subGridId(id)
      if (gid in state.pins) { delete state.pins[gid]; changed = true }
      if (gid in state.stats) { delete state.stats[gid]; changed = true }
    }
    if (changed) await db.settings.put({ key: TOOL_GRID_STATE_KEY, value: state })
  })
}

export async function toggleRssSourceEnabled(id: string, enabled: boolean): Promise<void> {
  const cur = await db.rssSources.get(id)
  if (!cur) return
  await db.rssSources.put({ ...cur, enabled, updatedAt: Date.now() })
}

export async function setRssSourceAllowScript(id: string, allowInjectJs: boolean): Promise<void> {
  const cur = await db.rssSources.get(id)
  if (!cur) return
  await db.rssSources.put({ ...cur, allowInjectJs, updatedAt: Date.now() })
}

export async function upsertRssMarket(
  draft: { id?: string; name: string; url: string; note?: string },
): Promise<RssMarket> {
  const now = Date.now()
  const existing = draft.id ? await db.rssMarkets.get(draft.id) : undefined
  const row: RssMarket = {
    id: existing?.id ?? draft.id ?? `mkt_${uid()}`,
    name: draft.name.trim(),
    url: draft.url.trim(),
    note: draft.note?.trim() || undefined,
    createdAt: existing?.createdAt ?? now,
    updatedAt: now,
  }
  await db.rssMarkets.put(row)
  return row
}

export async function deleteRssMarket(id: string): Promise<void> {
  const now = Date.now()
  await db.transaction('rw', [db.rssMarkets, db.tombstones], async () => {
    await db.rssMarkets.delete(id)
    await db.tombstones.put({ id, ts: now })
  })
}

export async function saveArticlesCache(
  sourceId: string,
  items: RssArticleItem[],
  category?: string,
): Promise<void> {
  const existing = await db.rssArticlesCache.get(sourceId)
  await db.rssArticlesCache.put({
    sourceId,
    category,
    items,
    readLinks: existing?.readLinks ?? [],
    fetchedAt: Date.now(),
  })
}

export async function markArticleRead(sourceId: string, link: string): Promise<void> {
  const existing = await db.rssArticlesCache.get(sourceId)
  if (!existing) return
  if (existing.readLinks.includes(link)) return
  const next = [...existing.readLinks.slice(-499), link]
  await db.rssArticlesCache.put({ ...existing, readLinks: next })
}
