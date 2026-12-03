import { useEffect, useMemo, useRef, useState } from 'react'
import { useLiveQuery } from 'dexie-react-hooks'
import { useNavigate } from 'react-router'
import {
  BarChart3, CalendarCheck, FileText, ListTodo, Moon, Plus, Search, Settings2, Sun, WalletCards, Wrench, X,
} from 'lucide-react'
import { db, type Doc, type DocKind, type DocText, type Task } from '@/db/db'
import { useUi, togglePalette } from '@/stores/ui'
import { useTasksUi } from '@/stores/tasks'
import { docHitPath } from '@/shared/DeepLink'
import { Skeleton } from '@/shared/ui/Skeleton'
import { cn } from '@/lib/cn'
import { guardNavigation } from '@/lib/unsavedGuard'
import { isNative, isTauri } from '@/lib/native'
import { modKeyLabel } from '@/lib/shortcut'
import { TOOL_CATALOG } from '@/modules/tools/toolCatalog'
import { privateTools } from '@private-tools'

interface PaletteItem {
  id: string
  group: '动作' | '工具' | '任务' | '文档' | '全文'
  label: string
  hint?: string
  keywords?: string
  icon: React.ReactNode
  run: () => void
}

interface FulltextHit {
  docId: string
  kind: DocKind
  title: string
  count: number
  /** 命中所在分段序号（1 基，来自索引 segments） */
  seg?: number
  unit: string
}

const TOOL_ACTIONS = [
  { path: '/tools/pdf', to: '/tools/pdf?tool=compress', label: '压缩 PDF', keywords: 'pdf 压缩 pdf compress 减小体积' },
  { path: '/tools/pdf', to: '/tools/pdf?tool=merge', label: '合并 PDF', keywords: 'pdf 合并 pdf merge' },
  { path: '/tools/pdf', to: '/tools/pdf?tool=split', label: '拆分 PDF', keywords: 'pdf 拆分 pdf split 提取页面' },
  { path: '/tools/qrcode', to: '/tools/qrcode?tab=scan', label: '扫码', keywords: 'scan qr 二维码 相机' },
  { path: '/tools/ocr', to: '/tools/ocr', label: '识别截图', keywords: 'ocr screenshot 图片转文字' },
  ...privateTools.commandActions,
]

/** ⌘K 命令面板（方案 2.4/4.x）：跨模块统一检索直达 + 快捷动作 */
export function CommandPalette() {
  const open = useUi((s) => s.paletteOpen)
  const setOpen = useUi((s) => s.setPaletteOpen)
  const theme = useUi((s) => s.theme)
  const setTheme = useUi((s) => s.setTheme)
  const navigate = useNavigate()
  const [query, setQuery] = useState('')
  const [cursor, setCursor] = useState(0)
  const inputRef = useRef<HTMLInputElement>(null)
  const listRef = useRef<HTMLDivElement>(null)

  const tasks = useLiveQuery(
    () => (open ? db.tasks.filter((t) => t.status !== 'done').toArray() : Promise.resolve([] as Task[])),
    [open],
    [] as Task[],
  )
  const docs = useLiveQuery(
    () => (open ? db.docs.filter(d => !d.deletedAt).toArray() : Promise.resolve([] as Doc[])),
    [open],
    [] as Doc[],
  )

  // 全文命中（v1.3.1）：≥2 字符时检索 docText，直达命中页/章/片。
  // 索引行只在面板打开时读一次，小写副本按 indexedAt 缓存；
  // 原来每次击键都全表重读并整篇 toLowerCase，文档一多输入就明显掉帧。
  const kw = query.trim().toLowerCase()
  const needFulltext = open && kw.length >= 2
  const indexRows = useLiveQuery(
    () => (needFulltext ? db.docText.toArray() : Promise.resolve([] as DocText[])),
    [needFulltext],
    [] as DocText[],
  )
  const lowerCache = useRef(new Map<string, { at: number; lower: string }>())
  const fulltextHits = useMemo<FulltextHit[]>(() => {
    if (!open || kw.length < 2) return []
    const docByHash = new Map(docs.map((d) => [d.hash, d]))
    const out: FulltextHit[] = []
    for (const r of indexRows) {
      let entry = lowerCache.current.get(r.hash)
      if (!entry || entry.at !== r.indexedAt) {
        entry = { at: r.indexedAt, lower: r.text.toLowerCase() }
        lowerCache.current.set(r.hash, entry)
      }
      const lower = entry.lower
      let pos = lower.indexOf(kw)
      if (pos === -1) continue
      let firstSeg: number | undefined
      if (r.segments?.length) {
        let acc = 0
        for (let i = 0; i < r.segments.length; i++) {
          acc += r.segments[i].length + 1
          if (firstSeg == null && acc > pos) firstSeg = i + 1
        }
      }
      let count = 0
      while (pos !== -1 && count < 999) { count++; pos = lower.indexOf(kw, pos + kw.length) }
      const doc = docByHash.get(r.hash)
      if (!doc) continue
      out.push({
        docId: doc.id,
        kind: doc.kind,
        title: doc.title,
        count,
        seg: firstSeg,
        unit: doc.kind === 'pdf' ? '页' : doc.kind === 'pptx' ? '片' : doc.kind === 'epub' ? '章' : '段',
      })
    }
    return out.sort((a, b) => b.count - a.count).slice(0, 6)
  }, [open, kw, indexRows, docs])

  const items = useMemo<PaletteItem[]>(() => {
    const go = (to: string, after?: () => void) =>
      guardNavigation(() => {
        navigate(to)
        after?.()
      })
    const openTask = (id: string, tier: string) =>
      guardNavigation(() => {
        useTasksUi.getState().openDetail(id)
        navigate(`/tasks?tier=${tier}`)
      })
    const actions: PaletteItem[] = [
      { id: 'a-new-task', group: '动作', label: '新建任务', hint: 'N', icon: <Plus size={16} />, run: () => go('/tasks', () => setTimeout(() => window.dispatchEvent(new CustomEvent('ws:focus-quickadd')), 150)) },
      { id: 'a-new-doc', group: '动作', label: '写文档', hint: 'MD 编辑器', icon: <FileText size={16} />, run: () => go('/docs/new') },
      { id: 'a-today', group: '动作', label: '今日', icon: <CalendarCheck size={16} />, run: () => go('/today') },
      { id: 'a-tasks', group: '动作', label: '任务清单', icon: <ListTodo size={16} />, run: () => go('/tasks') },
      { id: 'a-docs', group: '动作', label: '文档工作站', icon: <FileText size={16} />, run: () => go('/docs') },
      { id: 'a-tools', group: '动作', label: '工具箱', keywords: 'tools utilities 小工具', icon: <Wrench size={16} />, run: () => go('/tools') },
      { id: 'a-stats', group: '动作', label: '统计', keywords: 'stats heatmap focus 热力图 专注 统计', icon: <BarChart3 size={15} />, run: () => go('/stats') },
      { id: 'a-quota', group: '动作', label: '模型额度', keywords: 'ai quota api subscription 会员 余额 续费', icon: <WalletCards size={16} />, run: () => go('/stats?tab=quota') },
      { id: 'a-settings', group: '动作', label: '设置', icon: <Settings2 size={16} />, run: () => go('/settings') },
      {
        id: 'a-theme', group: '动作',
        label: theme === 'dark' ? '切换到浅色主题' : '切换到深色主题',
        icon: theme === 'dark' ? <Sun size={16} /> : <Moon size={16} />,
        run: () => setTheme(theme === 'dark' ? 'light' : 'dark'),
      },
    ]
    const nativeClient = isNative() || isTauri()
    const toolItems: PaletteItem[] = TOOL_CATALOG.map((t) => ({
      id: `tool-${t.to}`,
      group: '工具',
      label: t.title,
      hint: t.nativeOnly && !nativeClient ? '仅客户端' : (t.badge ?? t.sub),
      keywords: `${t.sub} ${t.keywords}`,
      icon: <t.icon size={18} />,
      run: () => go(t.to),
    }))
    const toolActions: PaletteItem[] = TOOL_ACTIONS.map(action => {
      const tool = TOOL_CATALOG.find(entry => entry.to === action.path)
      const Icon = tool?.icon
      return {
        id: `tool-action-${action.label}`, group: '工具', label: action.label, hint: tool?.title,
        keywords: action.keywords, icon: Icon ? <Icon size={18} /> : <Wrench size={20} />, run: () => go(action.to),
      }
    })
    const taskItems: PaletteItem[] = (tasks ?? []).map((t) => ({
      id: `t-${t.id}`, group: '任务', label: t.title, hint: t.tier === 'today' ? '今日' : t.tier === 'upcoming' ? '近期' : t.tier === 'anytime' ? '随时' : '将来',
      icon: <ListTodo size={16} />, run: () => openTask(t.id, t.tier),
    }))
    const docItems: PaletteItem[] = (docs ?? []).map((d) => ({
      id: `d-${d.id}`, group: '文档', label: d.title, hint: d.kind.toUpperCase(),
      icon: <FileText size={16} />, run: () => go(`/docs/${d.id}`),
    }))
    const fulltextItems: PaletteItem[] = (kw.length >= 2 ? fulltextHits : []).map((h) => ({
      id: `ft-${h.docId}`,
      group: '全文' as const,
      label: h.title,
      hint: `${h.count} 处命中${h.seg ? ` · 第${h.seg}${h.unit}` : ''}`,
      icon: <Search size={16} />,
      run: () => guardNavigation(() => navigate(docHitPath({ id: h.docId, kind: h.kind }, h.seg, kw))),
    }))
    return [...actions, ...(kw ? [...toolActions, ...toolItems] : toolItems), ...taskItems, ...docItems, ...fulltextItems]
  }, [tasks, docs, fulltextHits, kw, theme, navigate, setTheme])

  // 拼音搜索：惰性加载 pinyin-pro
  const [pinyinFn, setPinyinFn] = useState<((s: string) => string) | null>(null)
  useEffect(() => {
    if (query.trim() && !pinyinFn) {
      import('pinyin-pro').then((m) => setPinyinFn(() => m.pinyin)).catch(() => {})
    }
  }, [query, pinyinFn])

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase()
    if (!q) {
      const byGroup = (g: string, n: number) => items.filter((i) => i.group === g).slice(0, n)
      return [...byGroup('动作', 5), ...byGroup('工具', 4), ...byGroup('任务', 3), ...byGroup('文档', 3)]
    }
    // 拼音匹配：把中文标题转拼音后比对
    const match = (text: string) => {
      if (text.toLowerCase().includes(q)) return true
      if (pinyinFn) {
        const py = (pinyinFn as (s: string, o?: object) => string)(text, { toneType: 'none' }).replace(/\s/g, '').toLowerCase()
        if (py.includes(q)) return true
        const initials = (pinyinFn as (s: string, o?: object) => string)(text, { pattern: 'first', toneType: 'none' }).replace(/\s/g, '').toLowerCase()
        if (initials.includes(q)) return true
      }
      return false
    }
    return items.filter((i) => i.group === '全文' || match(i.label) || (i.hint ?? '').toLowerCase().includes(q) || (i.keywords ?? '').toLowerCase().includes(q)).slice(0, 24)
  }, [items, query, pinyinFn])

  // 打开时重置
  useEffect(() => {
    if (open) {
      setQuery('')
      setCursor(0)
      setTimeout(() => inputRef.current?.focus(), 30)
    }
  }, [open])

  useEffect(() => { setCursor(0) }, [query])

  /**
   * 搜索结果的出场（ui-motion 55）：查询落定后再让结果依次淡入，
   * 敲字过程中先摆三条骨架行 —— 不然每敲一个字整列结果闪一下，很难看清。
   */
  const [settled, setSettled] = useState('')
  useEffect(() => {
    const t = window.setTimeout(() => setSettled(query), 160)
    return () => window.clearTimeout(t)
  }, [query])
  const searching = query.trim().length > 0 && settled !== query

  // 键盘：↑↓/Enter/Esc（保护中文输入法回车，空结果不把游标置 -1）
  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.nativeEvent.isComposing) return
    if (e.key === 'ArrowDown' || (e.key === 'n' && e.ctrlKey)) {
      e.preventDefault()
      setCursor((c) => (filtered.length ? Math.min(c + 1, filtered.length - 1) : 0))
    } else if (e.key === 'ArrowUp' || (e.key === 'p' && e.ctrlKey)) {
      e.preventDefault()
      setCursor((c) => Math.max(c - 1, 0))
    } else if (e.key === 'Enter') {
      if (searching) return
      e.preventDefault()
      const item = filtered[cursor]
      if (item) {
        setOpen(false)
        item.run()
      }
    } else if (e.key === 'Escape') {
      e.preventDefault()
      setOpen(false)
    }
  }

  // 选中项滚动到可见
  useEffect(() => {
    listRef.current?.querySelector(`[data-idx="${cursor}"]`)?.scrollIntoView({ block: 'nearest' })
  }, [cursor])

  if (!open) return null

  let flatIdx = -1
  const groups: { name: PaletteItem['group']; items: PaletteItem[] }[] = []
  for (const item of filtered) {
    let g = groups.find((x) => x.name === item.group)
    if (!g) {
      g = { name: item.group, items: [] }
      groups.push(g)
    }
    g.items.push(item)
  }

  return (
    <div className="fixed inset-0 z-50" onClick={() => setOpen(false)}>
      <div className="absolute inset-0 bg-black/28 backdrop-blur-[6px]" />
      <div
        role="dialog"
        aria-modal="true"
        aria-label="命令面板"
        className="pop absolute left-1/2 top-[max(3.25rem,calc(env(safe-area-inset-top,0px)+0.75rem))] md:top-[13%] -translate-x-1/2 w-[min(600px,92vw)] overflow-hidden"
        style={{ animation: 'scale-in var(--dur-2) var(--ease-spring)' }}
        onClick={(e) => e.stopPropagation()}
        onKeyDown={onKeyDown}
      >
        <div className="flex items-center gap-2.5 px-4 h-13 py-3 border-b border-outline">
          <Search size={16} className="text-on-surface-2 shrink-0" />
          <input
            ref={inputRef}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="搜索任务、文档、全文，或输入动作…"
            className="flex-1 min-w-0 bg-transparent outline-none text-base placeholder:text-on-surface-2/70"
          />
          {query && (
            <button
              type="button"
              aria-label="清空搜索"
              onClick={() => { setQuery(''); inputRef.current?.focus() }}
              className="grid place-items-center size-7 rounded-full text-on-surface-2 hover:bg-surface-3 hover:text-on-surface cursor-pointer shrink-0"
            >
              <X size={16} />
            </button>
          )}
          <kbd className="kbd hidden sm:inline-block">Esc</kbd>
          <button
            type="button"
            aria-label="关闭"
            onClick={() => setOpen(false)}
            className="sm:hidden text-caption font-medium text-on-surface-2 px-1 py-1 cursor-pointer shrink-0"
          >
            关闭
          </button>
        </div>
        <div ref={listRef} className="max-h-[min(52vh,calc(100dvh-9rem))] overflow-y-auto p-2">
          {searching && (
            <div className="flex flex-col gap-1 px-1 py-1" aria-hidden>
              {Array.from({ length: 3 }).map((_, i) => (
                <div key={i} className="flex items-center gap-2.5 px-3 h-10">
                  <Skeleton className="w-4 h-4 rounded-xs shrink-0" />
                  <Skeleton className="h-3.5 flex-1" />
                  <Skeleton className="h-3 w-10 shrink-0" />
                </div>
              ))}
            </div>
          )}
          {!searching && filtered.length === 0 && (
            <p className="text-center text-caption text-on-surface-2 py-8">没有匹配的结果</p>
          )}
          {!searching && groups.map((g) => (
            <div key={g.name} className="mb-1">
              <p className="text-xs text-on-surface-2 px-3 pt-2 pb-1 tracking-wide">{g.name}</p>
              {g.items.map((item) => {
                flatIdx++
                const idx = flatIdx
                return (
                  <button
                    key={`${settled}-${item.id}`}
                    data-idx={idx}
                    onMouseEnter={() => setCursor(idx)}
                    onClick={() => { setOpen(false); item.run() }}
                    style={{
                      animation: 'fade-up var(--dur-2) var(--ease-standard) both',
                      animationDelay: `${Math.min(idx * 18, 180)}ms`,
                    }}
                    className={cn(
                      'w-full flex items-center gap-2.5 px-3 h-10 rounded-sm text-left cursor-pointer transition-colors',
                      idx === cursor ? 'bg-primary-soft text-primary' : 'text-on-surface hover:bg-surface-3',
                    )}
                  >
                    <span className={cn('shrink-0', idx === cursor ? 'text-primary' : 'text-on-surface-2')}>{item.icon}</span>
                    <span className="text-caption truncate flex-1">{item.label}</span>
                    {item.hint && <span className="text-xs text-on-surface-2 shrink-0">{item.hint}</span>}
                  </button>
                )
              })}
            </div>
          ))}
        </div>
        <div className="hidden sm:flex items-center gap-3 px-4 py-2 border-t border-outline text-xs text-on-surface-2">
          <span><kbd className="kbd">↑↓</kbd> 选择</span>
          <span><kbd className="kbd">↵</kbd> 打开</span>
          <span className="ml-auto"><kbd className="kbd">{modKeyLabel('K')}</kbd> 呼出/关闭</span>
        </div>
      </div>
    </div>
  )
}

// 供 GlobalHotkeys 引用
export { togglePalette }
