import { useEffect, useState } from 'react'
import { ChevronRight, Eye, EyeOff, Lock, PlugZap } from 'lucide-react'
import { useUi } from '@/stores/ui'
import { Button } from '@/shared/ui/Button'
import { InfoTip } from '@/shared/ui/InfoTip'
import { JellySwitch } from '@/shared/ui/JellySwitch'
import { Segmented } from '@/shared/ui/Segmented'
import { TopProgressLine } from '@/shared/ui/TopProgressLine'
import { fmtDateTime } from '@/lib/date'
import { cn } from '@/lib/cn'
import {
  JIANGUOYUN_URL, getLastSyncAt, getLastSyncError, getWebdavConfig, setWebdavConfig, syncNow, testWebdav,
  type SyncFailure, type SyncProgress, type WebdavConfig,
} from '@/lib/sync'

type BlobPolicy = 'all' | '20mb' | 'meta'

function policyOf(maxBlobMb?: number): BlobPolicy {
  if (maxBlobMb === 0) return 'meta'
  if (typeof maxBlobMb === 'number' && maxBlobMb > 0) return '20mb'
  return 'all'
}

function isInsecurePublicHttp(url: string): boolean {
  const trimmed = url.trim()
  if (!/^http:\/\//i.test(trimmed)) return false
  try {
    const host = new URL(trimmed).hostname.toLowerCase()
    return !(host === 'localhost' || host === '127.0.0.1' || host === '::1' || host.startsWith('192.168.') || host.startsWith('10.') || /^172\.(1[6-9]|2\d|3[01])\./.test(host))
  } catch {
    return true
  }
}

/** 同步分区：坚果云预设，只填账号和应用密码 */
export function SyncTab() {
  return (
    <div className="flex flex-col gap-4 max-w-2xl">
      <WebdavCard />
    </div>
  )
}

/**
 * 坚果云同步：默认只填账号 + 应用密码，目录固定为 JIANGUOYUN_URL；
 * 用别家 WebDAV 的在「高级」里改地址。口令只存本机，不随同步/备份导出。
 */
function WebdavCard() {
  const toast = useUi((s) => s.toast)
  const [cfg, setCfg] = useState<WebdavConfig>({ url: JIANGUOYUN_URL, username: '', password: '', auto: true })
  const [customUrlDraft, setCustomUrlDraft] = useState('')
  const [showPassword, setShowPassword] = useState(false)
  const [showE2ee, setShowE2ee] = useState(false)
  const [last, setLast] = useState<number | null>(null)
  const [note, setNote] = useState<{ ok: boolean; text: string } | null>(null)
  const [lastError, setLastError] = useState<SyncFailure | null>(null)
  const [busy, setBusy] = useState(false)
  const [testing, setTesting] = useState(false)
  const [syncProgress, setSyncProgress] = useState<SyncProgress | null>(null)

  useEffect(() => {
    void Promise.all([getWebdavConfig(), getLastSyncAt(), getLastSyncError()]).then(([c, l, err]) => {
      if (c) {
        const resolved = { ...c, url: c.url || JIANGUOYUN_URL }
        setCfg(resolved)
        if (resolved.url !== JIANGUOYUN_URL) setCustomUrlDraft(resolved.url)
      }
      setLast(l)
      setLastError(err)
    })
  }, [])

  const custom = customUrlDraft.trim() !== '' && customUrlDraft.trim() !== JIANGUOYUN_URL
  const ready = cfg.username.trim() !== '' && cfg.password !== ''
  const insecureHttp = isInsecurePublicHttp(customUrlDraft || cfg.url)

  const persist = async (next: WebdavConfig) => {
    const fixed = { ...next, url: next.url.trim() || JIANGUOYUN_URL }
    setCfg(fixed)
    await setWebdavConfig(fixed)
  }
  const patch = (p: Partial<WebdavConfig>) => void persist({ ...cfg, ...p })

  const handleTest = async () => {
    if (testing || busy) return
    if (!ready) {
      setNote({ ok: false, text: '请先填写账号和应用密码' })
      return
    }
    setTesting(true)
    setNote(null)
    const nextCfg: WebdavConfig = {
      ...cfg,
      username: cfg.username.trim(),
      url: customUrlDraft.trim() || JIANGUOYUN_URL,
    }
    await persist(nextCfg)
    try {
      const r = await testWebdav(nextCfg)
      setNote({ ok: r.ok, text: r.message })
    } finally {
      setTesting(false)
    }
  }

  const sync = async () => {
    if (busy) return
    if (!ready) {
      setNote({ ok: false, text: '请先填写坚果云账号和应用密码' })
      return
    }
    setBusy(true)
    setSyncProgress({ phase: 'connecting' })
    setNote(null)
    const nextCfg: WebdavConfig = {
      ...cfg,
      username: cfg.username.trim(),
      url: customUrlDraft.trim() || JIANGUOYUN_URL,
    }
    await persist(nextCfg)
    try {
      const r = await syncNow(setSyncProgress)
      setLast(r.at)
      setLastError(null)
      setNote({
        ok: true,
        text: `已同步：${r.tasks} 条任务、${r.docs} 篇文档（上传 ${r.blobsUp} / 下载 ${r.blobsDown} 个文件`
          + (r.blobsSkipped ? `，按策略跳过 ${r.blobsSkipped} 个大附件` : '')
          + '）'
          + (r.pendingLocal > 0 ? `；另有 ${r.pendingLocal} 条同步期间的改动已保留，下次同步会推送` : '')
          + (r.mathNotes.ok ? '' : `；手写计算笔记这次没同步上（${r.mathNotes.error}），下次同步会重试`),
      })
      toast('同步完成')
    } catch (e) {
      const text = e instanceof Error ? e.message : '同步失败'
      setNote({ ok: false, text })
      setLastError({ at: Date.now(), message: text })
      toast(text)
    } finally {
      setBusy(false)
      setSyncProgress(null)
    }
  }

  const syncRatio: number | null =
    busy && syncProgress && (syncProgress.phase === 'downloading' || syncProgress.phase === 'uploading') && syncProgress.total
      ? (syncProgress.done ?? 0) / syncProgress.total
      : null
  const syncStatusText = busy
    ? syncProgress?.phase === 'downloading' && syncProgress.total
      ? `正在下载文档附件 ${syncProgress.done ?? 0}/${syncProgress.total}…`
      : syncProgress?.phase === 'uploading' && syncProgress.total
        ? `正在上传文档附件 ${syncProgress.done ?? 0}/${syncProgress.total}…`
        : syncProgress?.phase === 'finalizing'
          ? '正在写入同步清单与笔记…'
          : '正在连接 WebDAV 并对比数据…'
    : testing
      ? '正在测试 WebDAV 连接…'
      : ''

  const authFailed = [note && !note.ok ? note.text : '', !note ? lastError?.message ?? '' : '']
    .some((text) => /401|鉴权|认证|未授权|应用密码/.test(text))
  const inputCls = 'w-full h-10 px-3 rounded-sm bg-surface border border-outline text-caption outline-none focus:border-primary/60'

  return (
    <section className="card relative overflow-hidden p-4 flex flex-col gap-3">
      <TopProgressLine
        active={busy || testing}
        progress={busy ? syncRatio : null}
        label={syncStatusText || 'WebDAV 同步进度'}
      />
      <div>
        <h2 className="text-sm font-semibold mb-0.5">坚果云同步</h2>
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
        <label className="block">
          <span className="block text-xs font-medium text-on-surface-2 mb-1">坚果云账号</span>
          <input
            value={cfg.username}
            onChange={(e) => setCfg({ ...cfg, username: e.target.value })}
            onBlur={() => patch({ username: cfg.username.trim() })}
            placeholder="注册邮箱或手机号"
            autoComplete="username"
            className={inputCls}
          />
        </label>
        <div className="block">
          <div className="flex items-center gap-1 mb-1">
            <label htmlFor="webdav-password" className="text-xs font-medium text-on-surface-2">应用密码</label>
            <InfoTip label="应用密码获取方法">在坚果云网页版「账户信息 → 安全选项 → 第三方应用管理」生成，不是登录密码。</InfoTip>
          </div>
          <div className="relative">
            <input
              id="webdav-password"
              value={cfg.password}
              onChange={(e) => setCfg({ ...cfg, password: e.target.value })}
              onBlur={() => patch({ password: cfg.password })}
              type={showPassword ? 'text' : 'password'}
              autoComplete="current-password"
              className={cn(inputCls, 'pr-9')}
            />
            <button
              type="button"
              aria-label={showPassword ? '隐藏应用密码' : '显示应用密码'}
              onClick={() => setShowPassword((v) => !v)}
              className="absolute right-1.5 top-1/2 -translate-y-1/2 grid place-items-center w-7 h-7 rounded-xs text-on-surface-2 hover:text-on-surface hover:bg-surface-3 cursor-pointer"
            >
              {showPassword ? <EyeOff size={16} /> : <Eye size={16} />}
            </button>
          </div>
        </div>
      </div>

      <div className="flex flex-col gap-1.5">
        <div className="flex items-center justify-between gap-2 flex-wrap">
          <span className="inline-flex items-center gap-1 text-xs font-medium text-on-surface-2">文档附件同步策略
            <InfoTip label="附件同步策略说明">默认全量同步；文档库偏大或触发限流时，可切换「≤20MB」或「仅元数据」，超限文档阅读时按需拉取。</InfoTip>
          </span>
          <Segmented<BlobPolicy>
            size="sm"
            ariaLabel="文档附件同步策略"
            value={policyOf(cfg.maxBlobMb)}
            onChange={(v) => patch({ maxBlobMb: v === 'all' ? undefined : v === '20mb' ? 20 : 0 })}
            options={[
              { value: 'all', label: '全部同步' },
              { value: '20mb', label: '≤20MB' },
              { value: 'meta', label: '仅元数据' },
            ]}
          />
        </div>
      </div>

      <div className="flex flex-col gap-1.5">
        <div className="block">
          <div className="flex items-center gap-1.5 mb-1 flex-wrap">
            <label htmlFor="webdav-e2ee" className="inline-flex items-center gap-1.5 text-xs font-medium text-on-surface-2">
              <Lock size={12.5} /> 端到端加密口令（可选）
            </label>
            <InfoTip label="端到端加密说明">任务、笔记与附件在本机以 AES-256-GCM 加密后上传，云端无法查看明文。</InfoTip>
            {cfg.e2eePassphrase?.trim() && (
              <span className="rounded-full bg-ok/15 text-ok px-1.5 py-0.5 text-xs font-semibold leading-none">
                已启用
              </span>
            )}
          </div>
          <div className="relative">
            <input
              id="webdav-e2ee"
              value={cfg.e2eePassphrase ?? ''}
              onChange={(e) => setCfg({ ...cfg, e2eePassphrase: e.target.value })}
              onBlur={() => patch({ e2eePassphrase: cfg.e2eePassphrase?.trim() || undefined })}
              type={showE2ee ? 'text' : 'password'}
              placeholder="留空则不加密"
              autoComplete="new-password"
              className={cn(inputCls, 'pr-9')}
            />
            <button
              type="button"
              aria-label={showE2ee ? '隐藏加密口令' : '显示加密口令'}
              onClick={() => setShowE2ee((v) => !v)}
              className="absolute right-1.5 top-1/2 -translate-y-1/2 grid place-items-center w-7 h-7 rounded-xs text-on-surface-2 hover:text-on-surface hover:bg-surface-3 cursor-pointer"
            >
              {showE2ee ? <EyeOff size={16} /> : <Eye size={16} />}
            </button>
          </div>
        </div>
        {cfg.e2eePassphrase?.trim() && (
          <p className="text-xs text-p1 leading-relaxed">所有同步设备须填写相同口令，口令遗忘无法找回。</p>
        )}
      </div>

      <div className="flex items-center justify-between gap-3 flex-wrap">
        <div className="flex items-center gap-1">
          <label className="flex items-center gap-2 text-caption text-on-surface-2">
            <JellySwitch checked={cfg.auto} onChange={() => patch({ auto: !cfg.auto })} label="自动同步" />
            打开应用时自动同步
          </label>
          <InfoTip label="自动同步频率">间隔至少 10 分钟，触发限流时自动退避。</InfoTip>
        </div>
        <div className="flex items-center gap-2">
          <Button variant="outline" size="sm" state={testing ? 'loading' : 'idle'} disabled={busy} onClick={() => void handleTest()}>
            <PlugZap size={16} /> 测试连接
          </Button>
          <Button variant="primary" size="sm" state={busy ? 'loading' : 'idle'} disabled={testing} onClick={() => void sync()}>
            立即同步
          </Button>
        </div>
      </div>

      {syncStatusText && (
        <p role="status" className="text-xs text-primary tabular-nums leading-relaxed">
          {syncStatusText}
        </p>
      )}
      {note && (
        <p className={cn('text-xs leading-relaxed', note.ok ? 'text-primary' : 'text-danger')}>{note.text}</p>
      )}
      {!note && lastError && (
        <p className="text-xs leading-relaxed text-danger">
          上次同步失败（{fmtDateTime(lastError.at)}）：{lastError.message}
        </p>
      )}
      {authFailed && (
        <p className="text-xs leading-relaxed text-p1">
          请在坚果云网页版「账户信息 → 安全选项 → 第三方应用管理」生成或检查应用密码，它不是登录密码。
        </p>
      )}
      <p className="text-xs text-on-surface-2">{last ? `上次同步：${fmtDateTime(last)}` : '还没有同步过'}</p>

      <details className="group" open={custom || undefined}>
        <summary className="cursor-pointer select-none text-xs text-on-surface-2 list-none flex items-center gap-1">
          <ChevronRight size={13} className="transition-transform group-open:rotate-90" />
          高级：使用其他 WebDAV
        </summary>
        <label className="block mt-2">
          <span className="block text-xs font-medium text-on-surface-2 mb-1">目录地址（留空即坚果云）</span>
          <input
            value={customUrlDraft}
            onChange={(e) => setCustomUrlDraft(e.target.value)}
            onBlur={() => {
              const trimmed = customUrlDraft.trim()
              setCustomUrlDraft(trimmed === JIANGUOYUN_URL ? '' : trimmed)
              patch({ url: trimmed || JIANGUOYUN_URL })
            }}
            placeholder={JIANGUOYUN_URL}
            className={inputCls}
          />
        </label>
        {insecureHttp && (
          <p className="mt-1.5 text-xs text-p1 leading-relaxed">
            注意：非局域网 HTTP 地址会以明文传输账号密码，建议改用 HTTPS。
          </p>
        )}
      </details>
    </section>
  )
}
