import { useEffect, useMemo, useRef, useState } from 'react'
import { AlertTriangle, Check, FileUp, Globe, Link2, ShieldAlert, ShieldCheck, Sparkles } from 'lucide-react'
import { db } from '@/db/db'
import { Sheet } from '@/shared/ui/Sheet'
import { Button } from '@/shared/ui/Button'
import { TopProgressLine } from '@/shared/ui/TopProgressLine'
import { cn } from '@/lib/cn'
import { useUi } from '@/stores/ui'
import { fetchSubscriptionUrl } from './containerBridge'
import { parseLegadoImportLink, parseSubscriptionInput } from './legadoParser'
import { importSubscriptionCandidates, type ImportConflictStrategy } from './store'
import { SubscriptionIcon } from './SubscriptionIcon'
import { useSmoothProgress } from './useSmoothProgress'
import type { ParsedImportCandidate } from './types'

type InputMode = 'text' | 'url' | 'file'

interface Props {
  open: boolean
  onOpenChange: (open: boolean) => void
  /** 外部拦截到 legado:// 链接或 .json 链接时直接拉取进入审查 */
  initialImportUrl?: string | null
  onImported?: (summary: { added: number; updated: number; skipped: number }) => void
}

const KIND_LABEL = {
  webview: '轻应用',
  rss: 'RSS',
  rule: '规则源',
} as const

export function ImportSubscriptionsSheet({ open, onOpenChange, initialImportUrl, onImported }: Props) {
  const [mode, setMode] = useState<InputMode>('text')
  const [rawText, setRawText] = useState('')
  const [remoteUrl, setRemoteUrl] = useState('')
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const [candidates, setCandidates] = useState<ParsedImportCandidate[]>([])
  const [skippedParse, setSkippedParse] = useState(0)
  const [selectedKeys, setSelectedKeys] = useState<Set<string>>(new Set())
  const [allowScriptKeys, setAllowScriptKeys] = useState<Set<string>>(new Set())
  const [strategy, setStrategy] = useState<ImportConflictStrategy>('overwrite')
  const [importing, setImporting] = useState(false)
  const importProg = useSmoothProgress(loading || importing)
  const fileRef = useRef<HTMLInputElement>(null)

  const resetPreview = () => {
    setCandidates([])
    setSkippedParse(0)
    setSelectedKeys(new Set())
    setAllowScriptKeys(new Set())
    setError('')
  }

  const runParseText = async (text: string, originUrl?: string) => {
    setError('')
    const existing = await db.rssSources.toArray()
    // 支持直接粘贴 legado://import/rssSource?src=...
    const legadoSrc = parseLegadoImportLink(text)
    if (legadoSrc) {
      await runFetchUrl(legadoSrc)
      return
    }
    const res = parseSubscriptionInput(text, { originUrl, existingSources: existing })
    if (res.error) {
      setError(res.error)
      return
    }
    setCandidates(res.candidates)
    setSkippedParse(res.skipped)
    setSelectedKeys(new Set(res.candidates.map((c) => c.dedupeKey)))
    // 安全默认值：包含 injectJs 的外部源默认不开启脚本注入，由用户显式勾选
    setAllowScriptKeys(new Set())
  }

  const runFetchUrl = async (targetUrl: string) => {
    const cleaned = targetUrl.trim()
    const resolved = parseLegadoImportLink(cleaned) ?? cleaned
    if (!/^https?:\/\//i.test(resolved)) {
      setError('请输入以 http:// 或 https:// 开头的源地址，或 legado:// 导入链接')
      return
    }
    setLoading(true)
    setError('')
    try {
      const resp = await fetchSubscriptionUrl(resolved)
      if (resp.status >= 400) {
        setError(`远端返回错误状态码 ${resp.status}`)
        return
      }
      await runParseText(resp.body, resp.finalUrl || resolved)
    } catch (e) {
      const msg = typeof e === 'string' ? e : e instanceof Error ? e.message : ''
      setError(msg || '拉取远端订阅源失败，请检查网络连接或改为粘贴 JSON 导入')
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => {
    if (!open) return
    if (initialImportUrl) {
      setMode('url')
      setRemoteUrl(initialImportUrl)
      resetPreview()
      void runFetchUrl(initialImportUrl)
    }
  }, [open, initialImportUrl])

  const stats = useMemo(() => {
    let scripted = 0
    let duplicates = 0
    let partial = 0
    for (const c of candidates) {
      if (c.hasScript) scripted++
      if (c.existingId) duplicates++
      if (c.source.compatStatus !== 'full') partial++
    }
    return { scripted, duplicates, partial }
  }, [candidates])

  const toggleSelect = (key: string) => {
    setSelectedKeys((prev) => {
      const next = new Set(prev)
      if (next.has(key)) next.delete(key)
      else next.add(key)
      return next
    })
  }

  const toggleScriptTrust = (key: string) => {
    setAllowScriptKeys((prev) => {
      const next = new Set(prev)
      if (next.has(key)) next.delete(key)
      else next.add(key)
      return next
    })
  }

  const selectCleanOnly = () => {
    setSelectedKeys(new Set(candidates.filter((c) => !c.hasScript).map((c) => c.dedupeKey)))
  }

  const handleConfirmImport = async () => {
    const picked = candidates.filter((c) => selectedKeys.has(c.dedupeKey))
    if (picked.length === 0) {
      useUi.getState().toast('请至少勾选一个订阅源')
      return
    }
    setImporting(true)
    try {
      const summary = await importSubscriptionCandidates(picked, { strategy, allowScriptKeys })
      useUi.getState().toast(
        `导入完成：新增 ${summary.added}${summary.updated ? ` · 更新 ${summary.updated}` : ''}${summary.skipped ? ` · 跳过 ${summary.skipped}` : ''}`,
      )
      onImported?.(summary)
      resetPreview()
      setRawText('')
      setRemoteUrl('')
      onOpenChange(false)
    } catch (e) {
      setError(e instanceof Error ? e.message : '写入订阅源失败')
    } finally {
      setImporting(false)
    }
  }

  const onFilePick = async (file?: File) => {
    if (!file) return
    if (file.size > 5 * 1024 * 1024) {
      setError('文件超过 5 MB 上限')
      return
    }
    const text = await file.text()
    await runParseText(text)
  }

  const pasteClipboard = async () => {
    try {
      const txt = await navigator.clipboard.readText()
      if (!txt.trim()) {
        useUi.getState().toast('剪贴板为空')
        return
      }
      setRawText(txt)
    } catch {
      useUi.getState().toast('无法读取剪贴板，请手动粘贴')
    }
  }

  return (
    <Sheet open={open} onOpenChange={onOpenChange} title={candidates.length > 0 ? '安全审查与导入确认' : '导入订阅源 / 轻应用'}>
      <div className="relative flex flex-col gap-4 p-5 overflow-y-auto flex-1">
        <TopProgressLine active={importProg.visible} progress={importProg.progress} label={importing ? '正在写入订阅源' : '正在拉取订阅源'} />
        {candidates.length === 0 ? (
          <>
            <div className="grid grid-cols-3 gap-1.5 rounded-lg bg-surface-2 p-1">
              {[
                { id: 'text', label: 'JSON / 网址', icon: Sparkles },
                { id: 'url', label: '网络链接', icon: Link2 },
                { id: 'file', label: '本地文件', icon: FileUp },
              ].map(({ id, label, icon: Icon }) => (
                <button
                  key={id}
                  type="button"
                  onClick={() => { setMode(id as InputMode); setError('') }}
                  className={cn(
                    'flex items-center justify-center gap-1.5 rounded-md py-2 text-xs font-medium transition-colors',
                    mode === id ? 'bg-surface text-on-surface shadow-xs' : 'text-on-surface-2 hover:text-on-surface',
                  )}
                >
                  <Icon size={14} />
                  {label}
                </button>
              ))}
            </div>

            {mode === 'text' && (
              <div className="flex flex-col gap-2.5">
                <div className="flex items-center justify-between">
                  <span className="text-xs text-on-surface-2">支持 Legado 订阅源 JSON、单个网址或 legado:// 链接</span>
                  <button
                    type="button"
                    onClick={() => void pasteClipboard()}
                    className="text-xs font-medium text-primary hover:underline"
                  >
                    粘贴剪贴板
                  </button>
                </div>
                <textarea
                  value={rawText}
                  onChange={(e) => setRawText(e.target.value)}
                  rows={8}
                  placeholder={'粘贴阅读（Legado）订阅源 JSON，或直接输入一个常用网站 URL（例如 https://www.uisdc.com/）'}
                  className="w-full rounded-lg border border-outline bg-surface-2 px-3 py-2.5 text-xs font-mono text-on-surface focus:border-primary focus:outline-none"
                />
                <Button
                  variant="primary"
                  disabled={loading || !rawText.trim()}
                  onClick={() => void runParseText(rawText)}
                >
                  {loading ? '解析中…' : '解析并安全审查'}
                </Button>
              </div>
            )}

            {mode === 'url' && (
              <div className="flex flex-col gap-2.5">
                <p className="text-xs text-on-surface-2">
                  输入远程 JSON 订阅源 / 书源地址、标准 RSS/Atom 地址，或 <code className="rounded bg-surface-2 px-1 py-0.5 font-mono text-[11px]">legado://import/rssSource?...</code> 链接：
                </p>
                <input
                  type="url"
                  value={remoteUrl}
                  onChange={(e) => setRemoteUrl(e.target.value)}
                  placeholder="https://example.org/rss-sources.json"
                  className="w-full rounded-lg border border-outline bg-surface-2 px-3 py-2.5 text-sm text-on-surface focus:border-primary focus:outline-none"
                />
                <Button
                  variant="primary"
                  disabled={loading || !remoteUrl.trim()}
                  onClick={() => void runFetchUrl(remoteUrl)}
                >
                  {loading ? '正在安全拉取…' : '拉取并安全审查'}
                </Button>
              </div>
            )}

            {mode === 'file' && (
              <div className="flex flex-col items-center justify-center gap-3 rounded-xl border border-dashed border-outline bg-surface-2/60 p-8 text-center">
                <FileUp size={28} className="text-on-surface-2" />
                <div className="text-sm font-medium text-on-surface">选择导出的订阅源 JSON 文件</div>
                <p className="text-xs text-on-surface-2">兼容阅读（Legado）导出的 `.json` / `.txt` 订阅源包（≤ 5 MB）</p>
                <input
                  ref={fileRef}
                  type="file"
                  accept=".json,.txt,application/json,text/plain"
                  className="hidden"
                  onChange={(e) => void onFilePick(e.target.files?.[0])}
                />
                <Button variant="outline" onClick={() => fileRef.current?.click()}>
                  选择文件
                </Button>
              </div>
            )}

            <div className="rounded-lg bg-surface-2/80 p-3 text-xs text-on-surface-2 leading-relaxed">
              <div className="flex items-center gap-1.5 font-medium text-on-surface mb-1">
                <ShieldCheck size={14} className="text-ok" />
                安全隔离说明
              </div>
              外部订阅源将在与工作站隔离的容器中运行，无法访问本地文件或 WebDAV 凭证。若源包含第三方 <code className="rounded bg-surface px-1 py-0.5 font-mono text-[11px]">injectJs</code> 脚本，导入时将默认关闭，可按需手动开启。
            </div>

            {error && (
              <div role="alert" className="rounded-lg bg-danger/10 border border-danger/25 px-3 py-2 text-xs text-danger">
                {error}
              </div>
            )}
          </>
        ) : (
          <>
            <div className="rounded-lg border border-outline bg-surface-2/70 p-3 text-xs flex flex-col gap-2">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="font-semibold text-on-surface">
                  共解析 {candidates.length} 个源
                  {skippedParse > 0 ? `（跳过无效/重复 ${skippedParse}）` : ''}
                </span>
                <button
                  type="button"
                  onClick={resetPreview}
                  className="text-primary hover:underline"
                >
                  重新选择
                </button>
              </div>
              <div className="flex flex-wrap gap-2 text-[11px] text-on-surface-2">
                <span>已选 {selectedKeys.size}</span>
                {stats.duplicates > 0 && <span>· 同名同址 {stats.duplicates}</span>}
                {stats.scripted > 0 && <span className="text-amber-600 dark:text-amber-400">· 含脚本 {stats.scripted}（默认关闭注入）</span>}
                {stats.partial > 0 && <span>· 部分兼容 {stats.partial}</span>}
              </div>
              <div className="flex flex-wrap items-center gap-2 pt-1">
                <button
                  type="button"
                  onClick={() => setSelectedKeys(new Set(candidates.map((c) => c.dedupeKey)))}
                  className="rounded px-2 py-0.5 bg-surface text-on-surface-2 hover:text-on-surface border border-outline"
                >
                  全选
                </button>
                <button
                  type="button"
                  onClick={() => setSelectedKeys(new Set())}
                  className="rounded px-2 py-0.5 bg-surface text-on-surface-2 hover:text-on-surface border border-outline"
                >
                  全不选
                </button>
                {stats.scripted > 0 && (
                  <button
                    type="button"
                    onClick={selectCleanOnly}
                    className="rounded px-2 py-0.5 bg-ok/10 text-ok border border-ok/25"
                  >
                    仅选无脚本干净源
                  </button>
                )}
                {stats.duplicates > 0 && (
                  <select
                    aria-label="重复源处理策略"
                    value={strategy}
                    onChange={(e) => setStrategy(e.target.value as ImportConflictStrategy)}
                    className="ml-auto rounded border border-outline bg-surface px-2 py-0.5 text-[11px] text-on-surface"
                  >
                    <option value="overwrite">重复项：覆盖更新</option>
                    <option value="skip">重复项：跳过保留旧版</option>
                    <option value="duplicate">重复项：保留双份</option>
                  </select>
                )}
              </div>
            </div>

            <div className="flex flex-col gap-2 max-h-[48dvh] overflow-y-auto pr-0.5">
              {candidates.map((item) => {
                const checked = selectedKeys.has(item.dedupeKey)
                const trusted = allowScriptKeys.has(item.dedupeKey)
                return (
                  <div
                    key={item.dedupeKey}
                    className={cn(
                      'rounded-lg border p-2.5 transition-colors',
                      checked ? 'border-primary/40 bg-surface' : 'border-outline/70 bg-surface-2/40 opacity-70',
                    )}
                  >
                    <div className="flex items-start gap-2.5">
                      <button
                        type="button"
                        onClick={() => toggleSelect(item.dedupeKey)}
                        aria-label={`选择 ${item.source.name}`}
                        className={cn(
                          'mt-1 grid size-4 shrink-0 place-items-center rounded border transition-colors',
                          checked ? 'border-primary bg-primary text-on-primary' : 'border-outline bg-surface',
                        )}
                      >
                        {checked && <Check size={11} strokeWidth={3} />}
                      </button>
                      <SubscriptionIcon name={item.source.name} icon={item.source.icon} kind={item.source.kind} size="sm" />
                      <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="text-xs font-semibold text-on-surface truncate">{item.source.name}</span>
                          <span className="rounded bg-surface-3 px-1.5 py-0.5 text-[10px] text-on-surface-2">
                            {KIND_LABEL[item.source.kind]}
                          </span>
                          {item.source.group && (
                            <span className="rounded bg-primary-soft px-1.5 py-0.5 text-[10px] text-primary">
                              {item.source.group}
                            </span>
                          )}
                          {item.existingId && (
                            <span className="rounded bg-amber-500/15 px-1.5 py-0.5 text-[10px] text-amber-600 dark:text-amber-400">
                              已存在
                            </span>
                          )}
                        </div>
                        <div className="mt-0.5 flex items-center gap-1 text-[11px] text-on-surface-2 truncate">
                          <Globe size={11} className="shrink-0" />
                          <span className="truncate">{item.source.url}</span>
                        </div>
                        {item.hasScript && (
                          <div className="mt-1.5 flex flex-col gap-1 rounded bg-amber-500/10 px-2 py-1.5 text-[11px] text-amber-700 dark:text-amber-300">
                            <div className="flex items-center gap-1 font-medium">
                              <ShieldAlert size={12} className="shrink-0" />
                              {item.scriptWarnings[0]}
                            </div>
                            <label className="flex items-center gap-1.5 cursor-pointer select-none">
                              <input
                                type="checkbox"
                                checked={trusted}
                                onChange={() => toggleScriptTrust(item.dedupeKey)}
                                className="accent-primary"
                              />
                              <span>我信任此源，允许执行其 injectJs</span>
                            </label>
                          </div>
                        )}
                        {item.source.compatNotes && item.source.compatNotes.length > 0 && (
                          <div className="mt-1 flex items-start gap-1 text-[11px] text-on-surface-2">
                            <AlertTriangle size={12} className="mt-0.5 shrink-0 text-amber-500" />
                            <span>{item.source.compatNotes.join('；')}</span>
                          </div>
                        )}
                      </div>
                    </div>
                  </div>
                )
              })}
            </div>

            {error && (
              <div role="alert" className="rounded-lg bg-danger/10 border border-danger/25 px-3 py-2 text-xs text-danger">
                {error}
              </div>
            )}

            <div className="flex items-center gap-2 pt-2 border-t border-outline">
              <Button variant="ghost" className="flex-1" onClick={() => onOpenChange(false)}>
                取消
              </Button>
              <Button
                variant="primary"
                className="flex-1"
                disabled={importing || selectedKeys.size === 0}
                onClick={() => void handleConfirmImport()}
              >
                {importing ? '导入中…' : `确认导入 (${selectedKeys.size})`}
              </Button>
            </div>
          </>
        )}
      </div>
    </Sheet>
  )
}
