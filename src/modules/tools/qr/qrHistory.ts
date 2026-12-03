import { db, type QrHistoryRow } from '@/db/db'
import { uid } from '@/lib/id'
import { canStoreQrHistory } from '@/lib/qrPrivacy'

export async function recordQrHistory(entry: Pick<QrHistoryRow, 'action' | 'content' | 'kind'>): Promise<void> {
  if (!entry.content || !canStoreQrHistory(entry)) return
  await db.transaction('rw', db.qrHistory, async () => {
    const matches = db.qrHistory.where('action').equals(entry.action).and(row => row.content === entry.content)
    await matches.delete()
    await db.qrHistory.add({ ...entry, id: uid(), createdAt: Date.now() })
  })
}
