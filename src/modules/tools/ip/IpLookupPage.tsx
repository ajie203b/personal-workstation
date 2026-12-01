import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react'
import { useNavigate } from 'react-router'
import { Copy, Eye, EyeOff, Globe2, MapPin, Search, ShieldCheck } from 'lucide-react'
import { cn } from '@/lib/cn'
import { IconToolIp } from '@/shared/icons'
import { BackButton } from '@/shared/ui/BackButton'
import { Button } from '@/shared/ui/Button'
import { ToolIconTile } from '@/shared/ui/ToolIconTile'
import { useUi } from '@/stores/ui'
import { lookupIp, NETWORK_TYPES, RISK_LABELS, type IpReport } from './ipLookup'
import { IpDiagnosticsPanel, IpReferenceLinks, ObservedPortPanel, PingPanel } from './IpDiagnosticsPanel'
import { NetCoffeePanel } from './NetCoffeePanel'
import { numberField, recordField, scoreTier, sourceScore, textField } from './netCoffee'
import { IpScoreRing, IpStatus, scoreTone } from './IpMetrics'

const card = 'min-w-0 rounded-2xl border border-outline/80 bg-surface'
const valueClass = 'min-w-0 [overflow-wrap:anywhere] text-sm font-medium'

function formatAsn(asn?: number) {
  return asn === undefined ? undefined : `AS${asn}`
}

function LookupResult({ report, hidden }: { report: IpReport; hidden: boolean }) {
  const { ip, geo, risk, listed, reference } = report
  const originalScore = sourceScore(reference)
  const score = originalScore ?? report.score
  const toast = useUi((state) => state.toast)
  const hasRisk = risk && (Object.values(risk.flags).includes(true) || risk.relay)
  const bogon = reference?.is_bogon === true || risk?.network === 'bogon'
  const verdict = bogon ? '非公网地址'
    : originalScore !== null ? scoreTier(originalScore)
      : hasRisk || listed === true ? '发现风险信号'
      : score === 100 ? '未发现风险信号'
        : listed === false ? '基础名单未命中' : '风险数据不足'
  const tone = bogon ? 'neutral'
    : originalScore !== null ? scoreTone(originalScore)
      : hasRisk || listed === true ? 'warn' : score === 100 || listed === false ? 'good' : 'neutral'
  const location = (reference ? [reference.country, reference.region, reference.city].map(textField) : [geo?.country, geo?.region, geo?.city]).filter(Boolean).join(' · ')
  const coordinates = geo?.latitude !== undefined && geo.longitude !== undefined
    ? `${geo.latitude.toFixed(4)}, ${geo.longitude.toFixed(4)}` : undefined
  const originalNetwork = textField(recordField(reference?.ai_verdict).label)
  const network = originalNetwork ?? (risk ? NETWORK_TYPES[risk.network] : '类型未知')
  const originalFlags = { hosting: reference?.is_datacenter, proxy: reference?.is_proxy, vpn: reference?.is_vpn, tor: reference?.is_tor }
  const signals = (Object.keys(RISK_LABELS) as Array<keyof typeof RISK_LABELS>).map((key) => {
    const flag = key === 'spamhaus' || key === 'abuse' ? undefined : originalFlags[key]
    return { key, hit: bogon ? null : typeof flag === 'boolean' ? flag : risk?.flags[key] ?? null }
  })
  const hits = signals.filter(({ hit }) => hit === true).length
  const asn = formatAsn(numberField(reference?.asn) ?? geo?.asn ?? risk?.asn)
  const organization = textField(reference?.isp) ?? textField(reference?.company_name) ?? geo?.isp ?? risk?.organization
  const asnMatch = geo?.asn !== undefined && risk?.asn !== undefined
    ? geo.asn === risk.asn ? '两家来源的 ASN 一致' : '两家来源的 ASN 不一致' : null

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(ip)
      toast('已复制 IP')
    } catch {
      toast('无法访问剪贴板，请选中 IP 手动复制')
    }
  }

  const detailRows = [
    ['时区', geo?.timezone],
    ['估算坐标', coordinates],
    ...(!hidden ? [['反向 DNS', textField(reference?.rdns) ?? risk?.hostname]] : []),
  ]

  return (
    <div className="grid gap-3.5">
      <section aria-labelledby="ip-result-heading" className={cn(card, 'overflow-hidden')}>
        <div className="grid gap-4 bg-linear-to-br from-primary-soft/75 via-surface to-surface px-4 pt-4 pb-4 sm:grid-cols-[minmax(0,1fr)_minmax(218px,0.65fr)] sm:items-center sm:gap-6 sm:px-6 sm:pt-6">
          <div className="min-w-0">
            <h2 id="ip-result-heading" className="flex items-center gap-2 text-sm font-semibold text-on-surface-2">
              <Globe2 size={16} aria-hidden /> 查询结果
            </h2>
            <div className="mt-1 flex items-center gap-1.5">
              <span className="min-w-0 font-mono text-2xl leading-tight font-semibold tracking-tight tabular-nums [overflow-wrap:anywhere] sm:text-[29px]">
                {hidden ? 'IP 已隐藏' : ip}
              </span>
              {!hidden && (
                <Button variant="ghost" size="icon" aria-label="复制 IP" title="复制 IP" className="min-h-11 min-w-11 shrink-0" onClick={() => void copy()}>
                  <Copy size={16} aria-hidden />
                </Button>
              )}
            </div>
            <p className="mt-1.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-on-surface-2">
              <span className="rounded-md bg-surface/90 px-2 py-1 font-medium ring-1 ring-outline/80">{ip.includes(':') ? 'IPv6' : 'IPv4'}</span>
              <span className="rounded-md bg-primary-soft px-2 py-1 font-semibold text-primary">{network}</span>
            </p>
          </div>

          <div className="flex min-w-0 items-center gap-3.5 border-t border-outline/80 pt-4 sm:border-t-0 sm:border-l sm:pt-0 sm:pl-5">
            <IpScoreRing value={bogon ? null : score} max={100} label="出口纯净度" />
            <div className="min-w-0 space-y-1.5">
              <p className="text-sm font-semibold">出口纯净度</p>
              <IpStatus tone={tone}>{verdict}</IpStatus>
              {originalScore !== null && <p className="text-xs text-on-surface-2">Net.Coffee 原站评分</p>}
            </div>
          </div>
        </div>
        <dl className="grid grid-cols-[minmax(0,1fr)_minmax(0,0.65fr)] gap-px border-t border-outline/80 bg-outline/70 sm:grid-cols-[minmax(0,1.15fr)_minmax(0,1fr)_minmax(0,0.55fr)]">
          {[
            ['地理位置', location],
            ['运营商 / 组织', organization],
            ['ASN', asn],
          ].map(([label, value], index) => (
            <div key={label} className={cn('min-w-0 bg-surface px-4 py-2.5 sm:px-5 sm:py-3', index === 0 && 'col-span-2 sm:col-span-1')}>
              <dt className="text-xs text-on-surface-2">{label}</dt>
              <dd className="mt-0.5 text-sm font-semibold [overflow-wrap:anywhere]">{value || '—'}</dd>
            </div>
          ))}
        </dl>
      </section>

      <div className="grid gap-3.5 sm:grid-cols-2 sm:items-start">
        <section aria-labelledby="ip-risk-heading" className={cn(card, 'p-4 sm:col-start-2 sm:row-start-1 sm:p-5')}>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 id="ip-risk-heading" className="flex items-center gap-2 text-sm font-semibold">
              <ShieldCheck size={17} className="text-primary" aria-hidden /> 风险信号
            </h2>
            {hits > 0 && <IpStatus tone={signals.some(({ key, hit }) => key !== 'hosting' && hit) ? 'bad' : 'warn'}>{hits} 项命中</IpStatus>}
          </div>
          <dl className="mt-2 divide-y divide-outline/65">
            {signals.map(({ key, hit }) => (
              <div key={key} className="flex items-center justify-between gap-2 py-2">
                <dt className="text-sm">{RISK_LABELS[key]}</dt>
                <dd className="shrink-0">
                  <IpStatus tone={hit === true ? key === 'hosting' ? 'warn' : 'bad' : hit === false ? 'good' : 'neutral'}>
                    {hit === true ? '已命中' : hit === false ? '未命中' : '无数据'}
                  </IpStatus>
                </dd>
              </div>
            ))}
          </dl>
          {listed !== null && (
            <p className="mt-2 text-xs leading-relaxed text-on-surface-2">
              Blackbox 基础查询{listed ? '命中至少一项检测名单' : '未命中检测名单'}。
            </p>
          )}
        </section>

        <div className="grid min-w-0 gap-3.5 sm:col-start-1 sm:row-start-1">
          <section aria-labelledby="ip-location-heading" className={cn(card, 'p-4 sm:p-5')}>
            <h2 id="ip-location-heading" className="flex items-center gap-2 text-sm font-semibold">
              <MapPin size={17} className="text-primary" aria-hidden /> 网络位置与解析
            </h2>
            <dl className="mt-2 divide-y divide-outline/65">
              {detailRows.map(([label, value]) => (
                <div key={label} className="grid grid-cols-[5.75rem_minmax(0,1fr)] items-baseline gap-2 py-2.5">
                  <dt className="text-xs text-on-surface-2">{label}</dt>
                  <dd className={valueClass}>{value || '—'}</dd>
                </div>
              ))}
            </dl>
          </section>
          <section aria-labelledby="ip-sources-heading" className={cn(card, 'px-4 py-3.5 sm:px-5')}>
            <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
              <h2 id="ip-sources-heading" className="text-sm font-semibold">数据来源</h2>
              {asnMatch && <IpStatus tone={geo?.asn === risk?.asn ? 'good' : 'warn'}>{asnMatch}</IpStatus>}
            </div>
            <dl className="mt-2 grid gap-2 text-sm lg:grid-cols-2">
              <div className="min-w-0 rounded-xl bg-surface-2 px-3 py-2.5">
                <dt className="font-medium">{geo?.source ?? 'IP 归属'}</dt>
                <dd className="mt-0.5 text-xs leading-relaxed [overflow-wrap:anywhere] text-on-surface-2">
                  {geo ? [formatAsn(geo.asn), geo.isp].filter(Boolean).join(' · ') || '已返回归属数据' : '归属数据暂不可用'}
                </dd>
              </div>
              <div className="min-w-0 rounded-xl bg-surface-2 px-3 py-2.5">
                <dt className="font-medium">Blackbox</dt>
                <dd className="mt-0.5 text-xs leading-relaxed [overflow-wrap:anywhere] text-on-surface-2">
                  {risk ? [formatAsn(risk.asn), risk.organization].filter(Boolean).join(' · ') || '已返回风险数据'
                    : listed !== null ? '仅返回基础名单结果' : '风险数据暂不可用'}
                </dd>
              </div>
            </dl>
          </section>
        </div>
      </div>

      {originalScore === null && <details className="px-1 text-xs leading-relaxed text-on-surface-2">
        <summary className="w-fit cursor-pointer py-2 font-medium text-primary">评分怎么算</summary>
        <p>
          Kairos 从 100 分起算。机房扣 20 分。匿名信号按最高一项扣分，Tor 60 分、VPN 或代理 35 分、隐私中继 15 分。
          名单信号同样取最高一项，Spamhaus 55 分、StopForumSpam 45 分。最低为 0 分，风险数据不全时暂不评分。
        </p>
      </details>}
    </div>
  )
}

export function IpLookupPage() {
  const navigate = useNavigate()
  const requestRef = useRef<AbortController | null>(null)
  const inputRef = useRef<HTMLInputElement>(null)
  const [input, setInput] = useState('')
  const [hidden, setHidden] = useState(false)
  const [pending, setPending] = useState(false)
  const [report, setReport] = useState<IpReport | null>(null)
  const [error, setError] = useState('')

  const runLookup = useCallback(async (value: string) => {
    requestRef.current?.abort()
    const controller = new AbortController()
    requestRef.current = controller
    setPending(true)
    setError('')
    setReport(null)
    try {
      const result = await lookupIp(value, controller.signal, (address) => {
        setInput((current) => current.trim() ? current : address)
      })
      if (!controller.signal.aborted) setReport(result)
    } catch (err) {
      if (!controller.signal.aborted) setError(err instanceof Error ? err.message : '查询失败，请重试。')
    } finally {
      if (requestRef.current === controller) {
        requestRef.current = null
        setPending(false)
      }
    }
  }, [])

  useEffect(() => {
    const timer = setTimeout(() => void runLookup(''), 0)
    return () => {
      clearTimeout(timer)
      requestRef.current?.abort()
      requestRef.current = null
    }
  }, [runLookup])

  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    void runLookup(input)
  }

  const lookupNeighbor = (address: string) => {
    setInput(address)
    void runLookup(address)
    inputRef.current?.scrollIntoView({ block: 'center' })
  }

  const cancel = () => {
    requestRef.current?.abort()
    requestRef.current = null
    setPending(false)
  }

  return (
    <div className="enter mx-auto flex w-full max-w-4xl flex-col gap-4 px-4 pt-4 pb-16 md:px-8 md:pb-12">
      <BackButton text="工具" label="返回工具" onClick={() => navigate('/tools')} className="hidden w-fit md:inline-flex" />

      <header className="flex items-center gap-3">
        <ToolIconTile icon={IconToolIp} size="lg" className="hidden md:grid" />
        <div className="min-w-0">
          <h1 className="hidden text-2xl leading-tight font-bold tracking-tight md:block">IP 纯净度检测</h1>
          <p className="text-sm leading-relaxed text-on-surface-2 md:mt-1">检查梯子出口的归属、网络类型和风险记录。</p>
        </div>
      </header>

      <form className={cn(card, 'p-4 sm:p-5')} onSubmit={(event) => void submit(event)}>
        <div className="mb-1.5 flex flex-wrap items-center justify-between gap-x-3">
          <label className="text-sm font-semibold" htmlFor="ip-address">IP 地址</label>
          <label className="flex min-h-10 cursor-pointer items-center gap-1.5 text-xs text-on-surface-2">
            {hidden ? <EyeOff size={15} aria-hidden /> : <Eye size={15} aria-hidden />}
            隐藏 IP
            <input type="checkbox" className="ml-1 size-4 accent-primary" checked={hidden} onChange={(event) => setHidden(event.target.checked)} />
          </label>
        </div>
        <div className="flex flex-col gap-2 sm:flex-row">
          <input
            ref={inputRef}
            id="ip-address"
            value={input}
            onChange={(event) => { setInput(event.target.value); setError('') }}
            type={hidden ? 'password' : 'text'}
            placeholder="例如 8.8.8.8 或 2606:4700:4700::1111"
            autoComplete="off"
            autoCapitalize="none"
            spellCheck={false}
            maxLength={80}
            disabled={pending}
            aria-describedby="ip-lookup-help"
            className="min-h-11 min-w-0 rounded-xl border border-outline bg-surface-2 px-3 font-mono text-sm placeholder:font-sans placeholder:text-on-surface-2/80 focus-visible:border-primary focus-visible:outline-2 focus-visible:outline-primary/35 sm:flex-1"
          />
          <div className="flex gap-2">
            <Button type="submit" variant="primary" state={pending ? 'loading' : 'idle'} className="min-h-11 flex-1 whitespace-nowrap sm:min-w-32">
              <Search size={16} aria-hidden /> {input.trim() ? '查询 IP' : '检测当前出口'}
            </Button>
            {pending ? <Button variant="outline" onClick={cancel} className="min-h-11">取消</Button>
              : input.trim() && (
                <Button variant="outline" className="min-h-11 whitespace-nowrap" onClick={() => {
                  setInput('')
                  void runLookup('')
                }}>
                  <Globe2 size={15} aria-hidden /> 查当前出口
                </Button>
              )}
          </div>
        </div>
        <p id="ip-lookup-help" className="mt-3 text-xs leading-relaxed text-on-surface-2">
          自动填入当前公网出口，也可输入其他 IPv4 或 IPv6 地址。评分和详细报告优先使用 Net.Coffee。
        </p>
      </form>

      {error && <p role="alert" className="rounded-xl bg-danger/10 px-4 py-3 text-sm text-danger">{error}</p>}
      <div role="status" className={pending ? 'px-1 text-sm text-on-surface-2' : 'sr-only'}>
        {pending ? '正在查询归属和风险信号…' : report ? '查询完成' : ''}
      </div>
      {report && <LookupResult report={report} hidden={hidden} />}
      {report && (report.reference ? (
        <NetCoffeePanel report={report} hidden={hidden} onLookup={lookupNeighbor}>
          {report.reference.is_bogon !== true && <><PingPanel ip={report.ip} /><ObservedPortPanel ip={report.ip} /></>}
        </NetCoffeePanel>
      ) : <IpDiagnosticsPanel report={report} hidden={hidden} />)}
      <IpReferenceLinks ip={hidden ? undefined : report?.ip} />
    </div>
  )
}
