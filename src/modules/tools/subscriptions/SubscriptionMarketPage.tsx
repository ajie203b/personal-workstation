import { useEffect, useMemo, useRef, useState } from 'react'
import { useNavigate } from 'react-router'
import { useLiveQuery } from 'dexie-react-hooks'
import {
  ArrowLeft,
  ArrowRight,
  Compass,
  ExternalLink,
  PictureInPicture2,
  Plus,
  RefreshCw,
  Trash2,
} from 'lucide-react'
import { db } from '@/db/db'
import { privateTools } from '@private-tools'
import { Button } from '@/shared/ui/Button'
import { Sheet } from '@/shared/ui/Sheet'
import { TopProgressLine } from '@/shared/ui/TopProgressLine'
import { isNative, isTauri } from '@/lib/native'
import { useUi } from '@/stores/ui'
import {
  closeEmbeddedContainer,
  detachEmbeddedContainer,
  hideEmbeddedContainer,
  navigateEmbeddedContainer,
  openEmbeddedContainer,
  openNativeContainer,
  resizeEmbeddedContainer,
  showEmbeddedContainer,
  subscribeContainerEvents,
} from './containerBridge'
import { ImportSubscriptionsSheet } from './ImportSubscriptionsSheet'
import { normalizeHttpUrl } from './legadoParser'
import { deleteRssMarket, upsertRssMarket } from './store'
import { useSmoothProgress } from './useSmoothProgress'

interface MarketItem {
  id: string
  name: string
  url: string
  note?: string
  preset?: boolean
}

export function SubscriptionMarketPage() {
  const navigate = useNavigate()
  const customMarkets = useLiveQuery(() => db.rssMarkets.orderBy('updatedAt').reverse().toArray(), []) ?? []

  const allMarkets = useMemo<MarketItem[]>(() => {
    const presets: MarketItem[] = (privateTools.presetSubscriptionMarkets ?? []).map((m) => ({
      ...m,
      preset: true,
    }))
    const custom: MarketItem[] = customMarkets.map((m) => ({
      id: m.id,
      name: m.name,
      url: m.url,
      note: m.note,
      preset: false,
    }))
    return [...presets, ...custom]
  }, [customMarkets])

  const [activeMarket, setActiveMarket] = useState<MarketItem | null>(null)
  const [currentUrl, setCurrentUrl] = useState('')
  const [containerLoading, setContainerLoading] = useState(false)
  const [detaching, setDetaching] = useState(false)
  const marketProg = useSmoothProgress(containerLoading || detaching)
  const [importOpen, setImportOpen] = useState(false)
  const [addOpen, setAddOpen] = useState(false)
  const [draftName, setDraftName] = useState('')
  const [draftUrl, setDraftUrl] = useState('')
  const [draftNote, setDraftNote] = useState('')

  const stageRef = useRef<HTMLDivElement>(null)
  const openedUrlRef = useRef('')

  useEffect(() => {
    let active = true
    let dispose: (() => void) | undefined
    void subscribeContainerEvents({
      onNav: (url) => { if (active) setCurrentUrl(url) },
      onLoading: (ev) => { if (active) setContainerLoading(ev.loading) },
    }).then((stop) => {
      if (active) dispose = stop
      else stop()
    })
    const onGlobalImportClosed = () => {
      if (!active || !isTauri() || !stageRef.current || !openedUrlRef.current) return
      const r = stageRef.current.getBoundingClientRect()
      if (r.width > 10 && r.height > 10) {
        void showEmbeddedContainer({ x: r.left, y: r.top, width: r.width, height: r.height })
      }
    }
    window.addEventListener('kairos-subscription-import-closed', onGlobalImportClosed)
    return () => {
      active = false
      dispose?.()
      window.removeEventListener('kairos-subscription-import-closed', onGlobalImportClosed)
    }
  }, [])

  // 弹窗开启时避让原生子 WebView
  useEffect(() => {
    if (!isTauri() || !activeMarket) return
    if (importOpen || addOpen) {
      void hideEmbeddedContainer()
    } else if (stageRef.current && openedUrlRef.current) {
      const r = stageRef.current.getBoundingClientRect()
      if (r.width > 10 && r.height > 10) {
        void showEmbeddedContainer({ x: r.left, y: r.top, width: r.width, height: r.height })
      }
    }
  }, [importOpen, addOpen, activeMarket])

  useEffect(() => {
    if (!isTauri() || !activeMarket) {
      openedUrlRef.current = ''
      setContainerLoading(false)
      void closeEmbeddedContainer()
      return
    }
    const el = stageRef.current
    if (!el) return
    let cancelled = false

    const sync = () => {
      if (cancelled || importOpen || addOpen) return
      const r = el.getBoundingClientRect()
      if (r.width < 10 || r.height < 10) return
      const bounds = { x: r.left, y: r.top, width: r.width, height: r.height }
      if (openedUrlRef.current !== activeMarket.url) {
        openedUrlRef.current = activeMarket.url
        setCurrentUrl(activeMarket.url)
        setContainerLoading(true)
        void openEmbeddedContainer({ url: activeMarket.url, title: activeMarket.name, bounds }).catch((err) => {
          setContainerLoading(false)
          useUi.getState().toast(typeof err === 'string' ? err : err instanceof Error ? err.message : '无法启动源站容器')
        })
      } else {
        void resizeEmbeddedContainer(bounds).catch(() => undefined)
      }
    }

    sync()
    const observer = new ResizeObserver(sync)
    observer.observe(el)
    window.addEventListener('resize', sync)

    return () => {
      cancelled = true
      observer.disconnect()
      window.removeEventListener('resize', sync)
      openedUrlRef.current = ''
      setContainerLoading(false)
      void closeEmbeddedContainer()
    }
  }, [activeMarket?.id, activeMarket?.url])

  const openMarket = (item: MarketItem) => {
    if (isTauri()) {
      setActiveMarket(item)
      return
    }
    if (isNative()) {
      void openNativeContainer({ url: item.url, title: item.name, enableJs: true })
      return
    }
    window.open(item.url, '_blank', 'noopener,noreferrer')
  }

  const handleAddMarket = async () => {
    const safe = normalizeHttpUrl(draftUrl)
    if (!safe) {
      useUi.getState().toast('请输入合法的 http:// 或 https:// 源聚集地网址')
      return
    }
    const name = draftName.trim() || new URL(safe).hostname
    await upsertRssMarket({ name, url: safe, note: draftNote })
    setDraftName('')
    setDraftUrl('')
    setDraftNote('')
    setAddOpen(false)
    useUi.getState().toast('已添加源聚集地')
  }

  if (activeMarket && isTauri()) {
    return (
      <div className="relative flex h-full min-h-0 flex-col bg-canvas">
        <TopProgressLine active={marketProg.visible} progress={marketProg.progress} label="正在加载源聚集地" />
        <header className="flex shrink-0 items-center gap-1.5 border-b border-outline bg-surface px-3 py-2">
          <Button size="sm" variant="ghost" onClick={() => setActiveMarket(null)}>
            <ArrowLeft size={14} />
            返回源站列表
          </Button>
          <button
            type="button"
            onClick={() => void navigateEmbeddedContainer('back')}
            aria-label="后退"
            className="grid size-8 place-items-center rounded-md text-on-surface-2 hover:bg-surface-2 hover:text-on-surface"
          >
            <ArrowLeft size={14} />
          </button>
          <button
            type="button"
            onClick={() => void navigateEmbeddedContainer('forward')}
            aria-label="前进"
            className="grid size-8 place-items-center rounded-md text-on-surface-2 hover:bg-surface-2 hover:text-on-surface"
          >
            <ArrowRight size={14} />
          </button>
          <button
            type="button"
            onClick={() => void navigateEmbeddedContainer('reload')}
            aria-label="刷新"
            className="grid size-8 place-items-center rounded-md text-on-surface-2 hover:bg-surface-2 hover:text-on-surface"
          >
            <RefreshCw size={14} />
          </button>
          <div className="min-w-0 flex-1 px-1">
            <div className="truncate text-sm font-semibold text-on-surface">{activeMarket.name}</div>
            <div className="truncate text-[11px] text-on-surface-2">
              {currentUrl || activeMarket.url} · 点击站内「一键导入阅读」将自动接管审查
            </div>
          </div>
          <Button size="sm" variant="outline" onClick={() => setImportOpen(true)}>
            手动导入
          </Button>
          <Button
            size="sm"
            variant="ghost"
            disabled={detaching}
            onClick={() => {
              setDetaching(true)
              void detachEmbeddedContainer({ url: currentUrl || activeMarket.url, title: activeMarket.name })
                .then(() => {
                  setActiveMarket(null)
                  useUi.getState().toast('已拆出独立窗口，在独立窗点击导入仍会自动同步到主窗口')
                })
                .catch((err) => useUi.getState().toast(typeof err === 'string' ? err : '拆出窗口失败'))
                .finally(() => setDetaching(false))
            }}
            title="拆出独立窗口"
          >
            <PictureInPicture2 size={14} />
          </Button>
        </header>
        <div ref={stageRef} className="flex-1 min-h-[360px] bg-surface-2/40 flex items-center justify-center text-xs text-on-surface-2">
          正在加载 {activeMarket.name} …
        </div>

        <ImportSubscriptionsSheet open={importOpen} onOpenChange={setImportOpen} />
      </div>
    )
  }

  return (
    <div className="h-full overflow-y-auto">
    <div className="mx-auto w-full max-w-4xl px-3.5 md:px-8 pt-3 md:pt-6 pb-20 flex flex-col gap-5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => navigate('/tools')}
            aria-label="返回工具页"
            className="grid size-8 place-items-center rounded-md text-on-surface-2 hover:bg-surface-2 hover:text-on-surface"
          >
            <ArrowLeft size={16} />
          </button>
          <div>
            <h1 className="text-lg font-bold text-on-surface">订阅源聚集地</h1>
            <p className="text-xs text-on-surface-2">
              在客户端隔离容器中浏览源站，点击「一键导入阅读」或 `.json` 链接即可自动拦截并安全审查导入
            </p>
          </div>
        </div>
        <div className="flex items-center gap-2">
          <Button size="sm" variant="outline" onClick={() => setImportOpen(true)}>
            直接导入 JSON
          </Button>
          <Button size="sm" variant="primary" onClick={() => setAddOpen(true)}>
            <Plus size={14} />
            添加源站
          </Button>
        </div>
      </div>

      {allMarkets.length === 0 ? (
        <div className="rounded-xl border border-dashed border-outline bg-surface p-8 text-center flex flex-col items-center gap-3">
          <Compass size={28} className="text-on-surface-2" />
          <div className="text-sm font-medium text-on-surface">还没有添加源聚集地</div>
          <p className="text-xs text-on-surface-2 max-w-sm">
            你可以添加任意兼容阅读（Legado）的订阅源仓库或个人收藏网址，添加后会随 WebDAV 同步到其他设备。
          </p>
          <Button variant="primary" size="sm" onClick={() => setAddOpen(true)}>
            <Plus size={14} />
            添加第一个源站
          </Button>
        </div>
      ) : (
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          {allMarkets.map((item) => (
            <div
              key={item.id}
              className="flex flex-col justify-between gap-3 rounded-xl border border-outline bg-surface p-4 hover:border-primary/40 transition-colors"
            >
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0">
                  <div className="flex items-center gap-1.5">
                    <span className="text-sm font-semibold text-on-surface truncate">{item.name}</span>
                    {item.preset && (
                      <span className="rounded-full bg-primary-soft px-2 py-0.5 text-[10px] font-medium text-primary">
                        预置
                      </span>
                    )}
                  </div>
                  <div className="mt-1 text-xs text-on-surface-2 break-all">{item.url}</div>
                  {item.note && <p className="mt-1.5 text-xs text-on-surface-2/90">{item.note}</p>}
                </div>
                {!item.preset && (
                  <button
                    type="button"
                    onClick={() => void deleteRssMarket(item.id)}
                    aria-label={`删除 ${item.name}`}
                    className="grid size-7 shrink-0 place-items-center rounded-md text-on-surface-2 hover:bg-danger/10 hover:text-danger"
                  >
                    <Trash2 size={14} />
                  </button>
                )}
              </div>
              <div className="flex items-center gap-2">
                <Button size="sm" variant="primary" className="flex-1" onClick={() => openMarket(item)}>
                  {isTauri() || isNative() ? '在隔离容器中浏览' : '打开源站'}
                  <ExternalLink size={13} />
                </Button>
              </div>
            </div>
          ))}
        </div>
      )}

      <Sheet open={addOpen} onOpenChange={setAddOpen} title="添加自定义源聚集地" compact>
        <div className="flex flex-col gap-3 p-5">
          <label className="flex flex-col gap-1 text-xs text-on-surface-2">
            名称
            <input
              value={draftName}
              onChange={(e) => setDraftName(e.target.value)}
              placeholder="例如：我的订阅源站"
              className="rounded-lg border border-outline bg-surface-2 px-3 py-2 text-sm text-on-surface"
            />
          </label>
          <label className="flex flex-col gap-1 text-xs text-on-surface-2">
            网址（必填）
            <input
              type="url"
              value={draftUrl}
              onChange={(e) => setDraftUrl(e.target.value)}
              placeholder="https://..."
              className="rounded-lg border border-outline bg-surface-2 px-3 py-2 text-sm text-on-surface"
            />
          </label>
          <label className="flex flex-col gap-1 text-xs text-on-surface-2">
            备注（可选）
            <input
              value={draftNote}
              onChange={(e) => setDraftNote(e.target.value)}
              placeholder="说明用途或特点"
              className="rounded-lg border border-outline bg-surface-2 px-3 py-2 text-sm text-on-surface"
            />
          </label>
          <Button variant="primary" onClick={() => void handleAddMarket()}>保存</Button>
        </div>
      </Sheet>

      <ImportSubscriptionsSheet open={importOpen} onOpenChange={setImportOpen} />
    </div>
    </div>
  )
}
