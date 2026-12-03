import 'fake-indexeddb/auto'
import { it, expect } from 'vitest'
import { db } from '@/db/db'
import { exportSnapshotParts, importSnapshotObject } from '@/db/tasks'
import { recordQrHistory } from './qrHistory'

it('去重普通历史，排除新旧 Wi-Fi 数据的写入与备份', async () => {
  const wifi = 'WIFI:T:WPA;S:Test;P:example;;'
  await recordQrHistory({ action: 'generate', kind: 'wifi', content: wifi })
  await recordQrHistory({ action: 'scan', content: wifi })
  await Promise.all([
    recordQrHistory({ action: 'generate', kind: 'text', content: '讲座通知' }),
    recordQrHistory({ action: 'generate', kind: 'text', content: '讲座通知' }),
  ])
  expect(await db.qrHistory.count()).toBe(1)
  const old = { id: 'old', action: 'scan' as const, content: wifi, createdAt: 1 }
  await db.qrHistory.put(old)
  const snapshot = JSON.parse((await exportSnapshotParts()).json)
  expect(snapshot.qrHistory).toEqual([expect.objectContaining({ content: '讲座通知' })])
  await db.qrHistory.clear()
  await importSnapshotObject({ ...snapshot, qrHistory: [...snapshot.qrHistory, old] })
  expect(await db.qrHistory.get(old.id)).toBeUndefined()
  expect(await db.qrHistory.count()).toBe(1)
})
