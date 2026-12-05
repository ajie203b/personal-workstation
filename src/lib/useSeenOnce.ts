import { useCallback, useEffect, useState } from 'react'
import { db } from '@/db/db'

const claims = new Map<string, Promise<boolean>>()

function claimHint(key: string): Promise<boolean> {
  const pending = claims.get(key)
  if (pending) return pending
  const storageKey = `uiHintSeen:${key}`
  const claim = (async () => {
    try {
      const row = await db.settings.get(storageKey)
      if (row?.value === true) return false
      await db.settings.put({ key: storageKey, value: true })
      return true
    } catch {
      // 存储暂不可用时仍允许展示，下次挂载再尝试记录。
      return true
    }
  })()
  claims.set(key, claim)
  void claim.finally(() => claims.delete(key)).catch(() => undefined)
  return claim
}

/** 一次性操作提示：首次挂载时展示并记录，本次关闭后不再出现。 */
export function useSeenOnce(key: string) {
  const [showHint, setShowHint] = useState(false)

  useEffect(() => {
    let active = true
    setShowHint(false)
    void claimHint(key).then((show) => {
      if (active) setShowHint(show)
    })
    return () => { active = false }
  }, [key])

  const dismissHint = useCallback(() => setShowHint(false), [])
  return { showHint, dismissHint }
}
