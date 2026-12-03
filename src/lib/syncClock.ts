import type { Table, Transaction } from 'dexie'
import { uid } from './id'

interface SyncClock {
  wall: number
  counter: number
  device: string
  rowTime: number
}

export interface ClockedRow {
  syncClock?: SyncClock
}

const DEVICE_KEY = 'kairos:sync-device'
let device: string | undefined

function deviceId(): string {
  if (device) return device
  try {
    device = localStorage.getItem(DEVICE_KEY) || uid()
    localStorage.setItem(DEVICE_KEY, device)
  } catch {
    device ??= uid()
  }
  return device
}

function clockFor(row: ClockedRow, rowTime: number): SyncClock {
  const clock = row.syncClock
  if (clock && clock.rowTime === rowTime && Number.isSafeInteger(clock.wall) && clock.wall >= 0
    && Number.isSafeInteger(clock.counter) && clock.counter >= 0 && clock.counter < Number.MAX_SAFE_INTEGER
    && typeof clock.device === 'string' && clock.device.length > 0 && clock.device.length <= 128) return clock
  // 旧客户端只写墙钟。若旧客户端改了时间但保留了扩展字段，也按旧格式比较。
  return { wall: rowTime, counter: 0, device: '', rowTime }
}

export function compareSyncRows<T extends object>(left: T, right: T, timestamp: (row: T) => number): number {
  const a = clockFor(left as ClockedRow, timestamp(left))
  const b = clockFor(right as ClockedRow, timestamp(right))
  return a.wall - b.wall || a.counter - b.counter || Number(a.device > b.device) - Number(a.device < b.device)
}

/** 对账保留网络往返期间的本机修改时，将它排在这次收到的版本之后。 */
export function rebaseLocalSyncClock<T extends object>(row: T, incoming: T, timestamp: (row: T) => number): T {
  const rowTime = timestamp(row)
  const local = clockFor(row as ClockedRow, rowTime)
  if (!local.device || compareSyncRows(row, incoming, timestamp) > 0) return row
  const observed = clockFor(incoming as ClockedRow, timestamp(incoming))
  return { ...row, syncClock: { ...observed, counter: observed.counter + 1, device: local.device, rowTime } }
}

const applyingRemote = new WeakSet<Transaction>()

/** 同步落库保留发送端的时钟。只有实际本机编辑产生新时钟。 */
export function keepIncomingSyncClocks(tx: Transaction): void {
  applyingRemote.add(tx)
}

export function trackSyncClocks<T extends ClockedRow>(table: Table<T, string>, timestamp: (row: T) => number): void {
  table.hook('creating', (_key, row, tx) => {
    const rowTime = timestamp(row)
    if (applyingRemote.has(tx) || clockFor(row, rowTime).device) return
    row.syncClock = { wall: rowTime, counter: 0, device: deviceId(), rowTime }
  })
  table.hook('updating', (changes, _key, row, tx) => {
    if (applyingRemote.has(tx)) return
    if (!Object.keys(changes).some(key => key !== 'lastOpenedAt' && !key.startsWith('syncClock'))) return
    const before = clockFor(row, timestamp(row))
    const rowTime = timestamp({ ...row, ...changes })
    const wall = Math.max(before.wall, rowTime)
    return { syncClock: { wall, counter: wall === before.wall ? before.counter + 1 : 0, device: deviceId(), rowTime } }
  })
}
