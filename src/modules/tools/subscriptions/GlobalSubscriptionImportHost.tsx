import { useEffect, useState } from 'react'
import { useUi } from '@/stores/ui'
import { isMainWindow, isNative, isTauri } from '@/lib/native'
import { hideEmbeddedContainer, subscribeContainerEvents } from './containerBridge'
import { ImportSubscriptionsSheet } from './ImportSubscriptionsSheet'

/**
 * 全局监听来自任意隔离容器（内嵌或已拆出的独立窗口）的 legado:// / .json 导入拦截事件。
 * 无论主窗口当前停留在哪个页面，在独立窗口点击「一键导入」都能立即拉起安全审查弹窗。
 */
export function GlobalSubscriptionImportHost() {
  const [open, setOpen] = useState(false)
  const [pendingUrl, setPendingUrl] = useState<string | null>(null)

  useEffect(() => {
    if (!isMainWindow() || (!isTauri() && !isNative())) return
    let active = true
    let dispose: (() => void) | undefined

    void subscribeContainerEvents({
      onLegadoImport: (ev) => {
        if (!active || !ev?.src) return
        void hideEmbeddedContainer()
        setPendingUrl(ev.src)
        setOpen(true)
      },
      onDownload: (message) => { if (active) useUi.getState().toast(message) },
      onBlocked: (ev) => {
        if (active && ev?.reason) {
          useUi.getState().toast(ev.reason)
        }
      },
    }).then((stop) => {
      if (active) dispose = stop
      else stop()
    })

    return () => {
      active = false
      dispose?.()
    }
  }, [])

  return (
    <ImportSubscriptionsSheet
      open={open}
      onOpenChange={(next) => {
        setOpen(next)
        if (!next) {
          setPendingUrl(null)
          window.dispatchEvent(new CustomEvent('kairos-subscription-import-closed'))
        }
      }}
      initialImportUrl={pendingUrl}
    />
  )
}
