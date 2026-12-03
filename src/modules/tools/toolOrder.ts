import { db } from '@/db/db'
import { TOOL_CATALOG } from './toolCatalog'

export const TOOL_VISITS_KEY = 'toolVisits'

function visitsFrom(saved: unknown): Record<string, number> {
  if (saved == null || typeof saved !== 'object' || Array.isArray(saved)) return {}
  return Object.fromEntries(Object.entries(saved).filter(([, count]) => Number.isSafeInteger(count) && count > 0))
}

export function orderTools<T extends { to: string }>(tools: T[], saved: unknown): T[] {
  const visits = visitsFrom(saved)
  return [...tools].sort((a, b) => (visits[b.to] ?? 0) - (visits[a.to] ?? 0))
}

export async function recordToolVisit(path: string): Promise<void> {
  if (!TOOL_CATALOG.some(tool => tool.to === path)) return
  await db.transaction('rw', db.settings, async () => {
    const saved = await db.settings.get(TOOL_VISITS_KEY)
    const visits = visitsFrom(saved?.value)
    visits[path] = Math.min(Number.MAX_SAFE_INTEGER, (visits[path] ?? 0) + 1)
    await db.settings.put({ key: TOOL_VISITS_KEY, value: visits })
  })
}
