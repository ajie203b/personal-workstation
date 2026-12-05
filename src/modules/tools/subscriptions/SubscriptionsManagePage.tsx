import { useMemo, useState } from 'react'
import { useNavigate } from 'react-router'
import { useLiveQuery } from 'dexie-react-hooks'
import {
  ArrowLeft,
  Compass,
  Download,
  Edit3,
  Plus,
  Search,
  ShieldAlert,
  Trash2,
} from 'lucide-react'
import { db } from '@/db/db'
import { Button } from '@/shared/ui/Button'
import { Sheet } from '@/shared/ui/Sheet'
import { cn } from '@/lib/cn'
import { useUi } from '@/stores/ui'
import { clearContainerBrowsingData } from './containerBridge'
import { ImportSubscriptionsSheet } from './ImportSubscriptionsSheet'
import { exportLegadoJson, normalizeHttpUrl } from './legadoParser'
import { deleteRssSources, setRssSourceAllowScript, toggleRssSourceEnabled, upsertRssSource } from './store'
import { SubscriptionIcon } from './SubscriptionIcon'
import type { RssSource, RssSourceKind } from './types'

interface EditDraft {
  id?: string
  name: string
  url: string
  icon: string
  group: string
  kind: RssSourceKind
  customUa: string
  sortUrl: string
  ruleArticles: string
  ruleTitle: string
  ruleLink: string
  ruleContent: string
  injectJs: string
  allowInjectJs: boolean
}

const EMPTY_DRAFT: EditDraft = {
  name: '',
  url: '',
  icon: '',
  group: '',
  kind: 'webview',
  customUa: '',
  sortUrl: '',
  ruleArticles: '',
  ruleTitle: '',
  ruleLink: '',
  ruleContent: '',
  injectJs: '',
  allowInjectJs: false,
}

export function SubscriptionsManagePage() {
  const navigate = useNavigate()
  const sources = useLiveQuery(() => db.rssSources.orderBy('updatedAt').reverse().toArray(), []) ?? []

  const [query, setQuery] = useState('')
  const [groupFilter, setGroupFilter] = useState('all')
  const [importOpen, setImportOpen] = useState(false)
  const [editOpen, setEditOpen] = useState(false)
  const [draft, setDraft] = useState<EditDraft>(EMPTY_DRAFT)

  const groups = useMemo(() => {
    const set = new Set<string>()
    for (const s of sources) {
      if (s.group?.trim()) set.add(s.group.trim())
    }
    return [...set]
  }, [sources])

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase()
    return sources.filter((s) => {
      if (groupFilter !== 'all' && (s.group?.trim() || '') !== groupFilter) return false
      if (!q) return true
      return s.name.toLowerCase().includes(q)
        || s.url.toLowerCase().includes(q)
        || (s.group ?? '').toLowerCase().includes(q)
    })
  }, [sources, query, groupFilter])

  const openEditor = (src?: RssSource) => {
    if (!src) {
      setDraft(EMPTY_DRAFT)
    } else {
      setDraft({
        id: src.id,
        name: src.name,
        url: src.url,
        icon: src.icon ?? '',
        group: src.group ?? '',
        kind: src.kind,
        customUa: src.customUa ?? '',
        sortUrl: src.sortUrl ?? '',
        ruleArticles: src.rules?.articles ?? '',
        ruleTitle: src.rules?.title ?? '',
        ruleLink: src.rules?.link ?? '',
        ruleContent: src.rules?.content ?? '',
        injectJs: src.injectJs ?? '',
        allowInjectJs: src.allowInjectJs,
      })
    }
    setEditOpen(true)
  }

  const saveDraft = async () => {
    const safeUrl = normalizeHttpUrl(draft.url)
    if (!safeUrl) {
      useUi.getState().toast('请输入合法的 http:// 或 https:// 网址')
      return
    }
    const previous = sources.find(s => s.id === draft.id)
    const safeIcon = draft.icon === previous?.icon ? previous.icon : normalizeHttpUrl(draft.icon) ?? undefined
    const rules = draft.kind === 'rule'
      ? {
          ...previous?.rules,
          articles: draft.ruleArticles.trim() || undefined,
          title: draft.ruleTitle.trim() || undefined,
          link: draft.ruleLink.trim() || undefined,
          content: draft.ruleContent.trim() || undefined,
        }
      : undefined
    await upsertRssSource({
      ...previous,
      id: draft.id,
      name: draft.name.trim() || new URL(safeUrl).hostname,
      url: safeUrl,
      icon: safeIcon,
      group: draft.group.trim() || undefined,
      enabled: previous?.enabled ?? true,
      kind: draft.kind,
      singleUrl: draft.kind === 'webview',
      customUa: draft.customUa.trim() || undefined,
      enableJs: previous?.enableJs ?? true,
      injectJs: draft.injectJs.trim() || undefined,
      allowInjectJs: Boolean(draft.injectJs.trim()) && draft.allowInjectJs,
      sortUrl: draft.sortUrl.trim() || undefined,
      rules,
      compatStatus: previous?.compatStatus ?? 'full',
    })
    setEditOpen(false)
    useUi.getState().toast(draft.id ? '已更新订阅源' : '已创建订阅源')
  }

  const handleExport = () => {
    if (sources.length === 0) {
      useUi.getState().toast('暂无可导出的订阅源')
      return
    }
    const json = exportLegadoJson(sources)
    const blob = new Blob([json], { type: 'application/json;charset=utf-8' })
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = url
    a.download = `kairos-rss-sources-${new Date().toISOString().slice(0, 10)}.json`
    a.click()
    URL.revokeObjectURL(url)
    useUi.getState().toast(`已导出 ${sources.length} 个 Legado 兼容订阅源`)
  }

  const handleClearAllContainerData = async () => {
    try {
      await clearContainerBrowsingData()
      useUi.getState().toast('已清理订阅源隔离容器全部 Cookie 与缓存')
    } catch {
      useUi.getState().toast('清理失败')
    }
  }

  return (
    <div className="mx-auto w-full max-w-5xl px-3.5 md:px-8 pt-3 md:pt-6 pb-20 flex flex-col gap-4">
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
            <h1 className="text-lg font-bold text-on-surface">订阅源与轻应用管理</h1>
            <p className="text-xs text-on-surface-2">共 {sources.length} 项 · 源配置随 WebDAV 独立同步（不含 Cookie）</p>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Button size="sm" variant="outline" onClick={() => navigate('/tools/subscriptions/market')}>
            <Compass size={14} />
            源聚集地
          </Button>
          <Button size="sm" variant="outline" onClick={handleExport}>
            <Download size={14} />
            导出 JSON
          </Button>
          <Button size="sm" variant="outline" onClick={() => void handleClearAllContainerData()}>
            清理容器 Cookie
          </Button>
          <Button size="sm" variant="outline" onClick={() => openEditor()}>
            <Plus size={14} />
            手动新建
          </Button>
          <Button size="sm" variant="primary" onClick={() => setImportOpen(true)}>
            导入源
          </Button>
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <div className="relative flex-1 min-w-[200px]">
          <Search size={14} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-on-surface-2" />
          <input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="搜索名称、网址或分组…"
            className="w-full rounded-full border border-outline bg-surface pl-8 pr-3 py-1.5 text-sm text-on-surface focus:border-primary focus:outline-none"
          />
        </div>
        <div className="flex flex-wrap gap-1.5">
          <button
            type="button"
            onClick={() => setGroupFilter('all')}
            className={cn(
              'rounded-full px-3 py-1 text-xs font-medium',
              groupFilter === 'all' ? 'bg-primary text-on-primary' : 'bg-surface-2 text-on-surface-2',
            )}
          >
            全部
          </button>
          {groups.map((g) => (
            <button
              key={g}
              type="button"
              onClick={() => setGroupFilter(g)}
              className={cn(
                'rounded-full px-3 py-1 text-xs font-medium',
                groupFilter === g ? 'bg-primary text-on-primary' : 'bg-surface-2 text-on-surface-2',
              )}
            >
              {g}
            </button>
          ))}
        </div>
      </div>

      <div className="flex flex-col divide-y divide-outline/70 rounded-xl border border-outline bg-surface overflow-hidden">
        {filtered.map((s) => (
          <div key={s.id} className="flex items-center gap-3 px-4 py-3">
            <SubscriptionIcon name={s.name} icon={s.icon} kind={s.kind} size="sm" />
            <button
              type="button"
              onClick={() => navigate(`/tools/subscriptions/view/${s.id}`)}
              className="min-w-0 flex-1 text-left"
            >
              <div className="flex flex-wrap items-center gap-1.5">
                <span className={cn('text-sm font-semibold truncate', s.enabled ? 'text-on-surface' : 'text-on-surface-2 line-through')}>
                  {s.name}
                </span>
                <span className="rounded bg-surface-3 px-1.5 py-0.5 text-xs text-on-surface-2">
                  {s.kind === 'webview' ? '轻应用' : s.kind === 'rss' ? 'RSS' : '规则源'}
                </span>
                {s.group && (
                  <span className="rounded bg-primary-soft px-1.5 py-0.5 text-xs text-primary">{s.group}</span>
                )}
                {s.injectJs && (
                  <span className="inline-flex items-center gap-0.5 rounded bg-amber-500/12 px-1.5 py-0.5 text-xs text-amber-700 dark:text-amber-300">
                    <ShieldAlert size={10} />
                    {s.allowInjectJs ? '脚本已开' : '脚本已关'}
                  </span>
                )}
              </div>
              <div className="mt-0.5 truncate text-xs text-on-surface-2">{s.url}</div>
            </button>
            <div className="flex items-center gap-1.5 shrink-0">
              {s.injectJs && (
                <button
                  type="button"
                  onClick={() => void setRssSourceAllowScript(s.id, !s.allowInjectJs)}
                  className="rounded-md border border-outline px-2 py-1 text-xs text-on-surface-2 hover:text-on-surface"
                >
                  {s.allowInjectJs ? '关脚本' : '开脚本'}
                </button>
              )}
              <button
                type="button"
                onClick={() => void toggleRssSourceEnabled(s.id, !s.enabled)}
                className={cn(
                  'rounded-md border px-2 py-1 text-xs',
                  s.enabled ? 'border-ok/30 bg-ok/10 text-ok' : 'border-outline text-on-surface-2',
                )}
              >
                {s.enabled ? '已启用' : '已隐藏'}
              </button>
              <button
                type="button"
                onClick={() => openEditor(s)}
                aria-label={`编辑 ${s.name}`}
                className="grid size-8 place-items-center rounded-md text-on-surface-2 hover:bg-surface-2 hover:text-on-surface"
              >
                <Edit3 size={14} />
              </button>
              <button
                type="button"
                onClick={() => void deleteRssSources([s.id]).then(() => useUi.getState().toast('已删除'))}
                aria-label={`删除 ${s.name}`}
                className="grid size-8 place-items-center rounded-md text-on-surface-2 hover:bg-danger/10 hover:text-danger"
              >
                <Trash2 size={14} />
              </button>
            </div>
          </div>
        ))}
        {filtered.length === 0 && (
          <div className="p-10 text-center text-xs text-on-surface-2">
            没有匹配的订阅源，点击右上角「导入源」或前往「源聚集地」添加。
          </div>
        )}
      </div>

      <Sheet open={editOpen} onOpenChange={setEditOpen} title={draft.id ? '编辑订阅源' : '新建轻应用 / 订阅源'}>
        <div className="flex flex-col gap-3 p-5 overflow-y-auto flex-1 text-xs">
          <label className="flex flex-col gap-1 text-on-surface-2">
            名称
            <input
              value={draft.name}
              onChange={(e) => setDraft({ ...draft, name: e.target.value })}
              placeholder="例如：优设、煎蛋"
              className="rounded-lg border border-outline bg-surface-2 px-3 py-2 text-sm text-on-surface"
            />
          </label>
          <label className="flex flex-col gap-1 text-on-surface-2">
            源网址（必填）
            <input
              type="url"
              value={draft.url}
              onChange={(e) => setDraft({ ...draft, url: e.target.value })}
              placeholder="https://..."
              className="rounded-lg border border-outline bg-surface-2 px-3 py-2 text-sm text-on-surface"
            />
          </label>
          <div className="grid grid-cols-2 gap-2.5">
            <label className="flex flex-col gap-1 text-on-surface-2">
              运行模式
              <select
                value={draft.kind}
                onChange={(e) => setDraft({ ...draft, kind: e.target.value as RssSourceKind })}
                className="rounded-lg border border-outline bg-surface-2 px-2.5 py-2 text-sm text-on-surface"
              >
                <option value="webview">轻应用（内置容器）</option>
                <option value="rss">标准 RSS / Atom</option>
                <option value="rule">基础规则源（CSS/XPath）</option>
              </select>
            </label>
            <label className="flex flex-col gap-1 text-on-surface-2">
              分组（可选）
              <input
                value={draft.group}
                onChange={(e) => setDraft({ ...draft, group: e.target.value })}
                placeholder="设计 / 资讯 / 工具"
                className="rounded-lg border border-outline bg-surface-2 px-3 py-2 text-sm text-on-surface"
              />
            </label>
          </div>
          <label className="flex flex-col gap-1 text-on-surface-2">
            图标网址（可选）
            <input
              type="url"
              value={draft.icon}
              onChange={(e) => setDraft({ ...draft, icon: e.target.value })}
              placeholder="https://example.org/favicon.ico"
              className="rounded-lg border border-outline bg-surface-2 px-3 py-2 text-sm text-on-surface"
            />
          </label>
          <label className="flex flex-col gap-1 text-on-surface-2">
            自定义 User-Agent（可选）
            <input
              value={draft.customUa}
              onChange={(e) => setDraft({ ...draft, customUa: e.target.value })}
              placeholder="留空使用默认浏览器 UA"
              className="rounded-lg border border-outline bg-surface-2 px-3 py-2 text-xs text-on-surface"
            />
          </label>

          {draft.kind !== 'webview' && (
            <label className="flex flex-col gap-1 text-on-surface-2">
              分类地址 sortUrl（可选，每行 `分类名::URL`）
              <textarea
                rows={3}
                value={draft.sortUrl}
                onChange={(e) => setDraft({ ...draft, sortUrl: e.target.value })}
                placeholder={'首页::https://example.org/\n热门::https://example.org/hot'}
                className="rounded-lg border border-outline bg-surface-2 px-3 py-2 font-mono text-xs text-on-surface"
              />
            </label>
          )}

          {draft.kind === 'rule' && (
            <div className="flex flex-col gap-2 rounded-lg border border-outline bg-surface-2/50 p-3">
              <div className="font-medium text-on-surface">基础抓取规则（支持 CSS / XPath / 正则 / JSONPath）</div>
              <input
                value={draft.ruleArticles}
                onChange={(e) => setDraft({ ...draft, ruleArticles: e.target.value })}
                placeholder="列表规则 ruleArticles（如 class.list@article）"
                className="rounded border border-outline bg-surface px-2.5 py-1.5 font-mono text-xs text-on-surface"
              />
              <input
                value={draft.ruleTitle}
                onChange={(e) => setDraft({ ...draft, ruleTitle: e.target.value })}
                placeholder="标题规则 ruleTitle（如 h2@text）"
                className="rounded border border-outline bg-surface px-2.5 py-1.5 font-mono text-xs text-on-surface"
              />
              <input
                value={draft.ruleLink}
                onChange={(e) => setDraft({ ...draft, ruleLink: e.target.value })}
                placeholder="链接规则 ruleLink（如 a@href）"
                className="rounded border border-outline bg-surface px-2.5 py-1.5 font-mono text-xs text-on-surface"
              />
              <input
                value={draft.ruleContent}
                onChange={(e) => setDraft({ ...draft, ruleContent: e.target.value })}
                placeholder="正文规则 ruleContent（如 class.content@html）"
                className="rounded border border-outline bg-surface px-2.5 py-1.5 font-mono text-xs text-on-surface"
              />
            </div>
          )}

          <label className="flex flex-col gap-1 text-on-surface-2">
            自定义注入脚本 injectJs（可选）
            <textarea
              rows={3}
              value={draft.injectJs}
              onChange={(e) => setDraft({ ...draft, injectJs: e.target.value })}
              placeholder="仅在下方勾选信任后才会在容器页面执行"
              className="rounded-lg border border-outline bg-surface-2 px-3 py-2 font-mono text-xs text-on-surface"
            />
          </label>
          {draft.injectJs.trim() && (
            <label className="flex items-center gap-2 text-on-surface cursor-pointer">
              <input
                type="checkbox"
                checked={draft.allowInjectJs}
                onChange={(e) => setDraft({ ...draft, allowInjectJs: e.target.checked })}
                className="accent-primary"
              />
              <span>信任并允许执行此源的自定义脚本</span>
            </label>
          )}

          <Button variant="primary" onClick={() => void saveDraft()}>保存</Button>
        </div>
      </Sheet>

      <ImportSubscriptionsSheet open={importOpen} onOpenChange={setImportOpen} />
    </div>
  )
}
