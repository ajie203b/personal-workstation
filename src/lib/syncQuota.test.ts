import 'fake-indexeddb/auto'
import { beforeEach, describe, expect, it } from 'vitest'
import { db } from '@/db/db'
import {
  consumeWebdavQuota,
  inspectWebdavQuota,
  isJianguoyunUrl,
  JIANGUOYUN_BULK_SOFT_LIMIT,
  JIANGUOYUN_CORE_HARD_LIMIT,
  JIANGUOYUN_WINDOW_MS,
  markWebdavRateLimited,
  resetWebdavQuotaCacheForTest,
  WEBDAV_QUOTA_KEY,
} from './syncQuota'

const JGY_URL = 'https://dav.jianguoyun.com/dav/Kairos/sync.json'

describe('syncQuota（坚果云 30 分钟请求配额滑动窗口）', () => {
  beforeEach(async () => {
    resetWebdavQuotaCacheForTest()
    await db.settings.delete(WEBDAV_QUOTA_KEY)
  })

  it('仅对坚果云域名启用配额限制，自建 WebDAV 不受影响', async () => {
    expect(isJianguoyunUrl(JGY_URL)).toBe(true)
    expect(isJianguoyunUrl('https://nas.example.com/webdav/Kairos/')).toBe(false)
    const info = await inspectWebdavQuota('https://nas.example.com/webdav/')
    expect(info.enforced).toBe(false)
  })

  it('达到软上限后拦截批量附件传输，但继续放行核心同步，直到硬上限熔断', async () => {
    const base = 1_700_000_000_000
    await db.settings.put({
      key: WEBDAV_QUOTA_KEY,
      value: { timestamps: Array.from({ length: JIANGUOYUN_BULK_SOFT_LIMIT }, (_, i) => base - 10_000 + i) },
    })

    await expect(consumeWebdavQuota(JGY_URL, 'bulk', base)).rejects.toThrow(/预留配额|暂停批量附件/)
    await expect(consumeWebdavQuota(JGY_URL, 'core', base)).resolves.toBeUndefined()

    resetWebdavQuotaCacheForTest()
    await db.settings.put({
      key: WEBDAV_QUOTA_KEY,
      value: { timestamps: Array.from({ length: JIANGUOYUN_CORE_HARD_LIMIT }, (_, i) => base - 10_000 + i) },
    })
    await expect(consumeWebdavQuota(JGY_URL, 'core', base)).rejects.toThrow(/接近上限/)
  })

  it('超过 30 分钟的旧请求自动滑出窗口，429 冷却期内阻断并在到期后恢复', async () => {
    const base = 1_700_000_000_000
    await db.settings.put({
      key: WEBDAV_QUOTA_KEY,
      value: { timestamps: Array.from({ length: JIANGUOYUN_CORE_HARD_LIMIT }, () => base - JIANGUOYUN_WINDOW_MS - 1_000) },
    })
    const status = await inspectWebdavQuota(JGY_URL, base)
    expect(status.used).toBe(0)
    await expect(consumeWebdavQuota(JGY_URL, 'bulk', base)).resolves.toBeUndefined()

    await markWebdavRateLimited(JGY_URL, base)
    await expect(consumeWebdavQuota(JGY_URL, 'core', base + 60_000)).rejects.toThrow(/限流保护中/)
    await expect(consumeWebdavQuota(JGY_URL, 'core', base + 16 * 60_000)).resolves.toBeUndefined()
  })
})
