import { useEffect, useRef, useState, type ReactNode } from 'react'
import { ArrowUpRight, Network, Radar, Route } from 'lucide-react'
import { openExternal } from '@/lib/links'
import { Button } from '@/shared/ui/Button'
import { InfoTip } from '@/shared/ui/InfoTip'
import { IpMeterBar } from './IpMetrics'
import {
  loadDiagnostics, loadHostRecords, measureIpLatency, PING_CITIES, REFERENCE, reportUrl,
  type IpDiagnostics, type PingResult,
} from './ipDiagnostics'
import type { IpReport } from './ipLookup'

const box = 'min-w-0 rounded-2xl border border-outline/80 bg-surface p-4 sm:p-5'
const row = 'grid grid-cols-[minmax(6.5rem,0.65fr)_minmax(0,1fr)] gap-2 py-2'
const numberFormat = new Intl.NumberFormat('zh-CN')

function ExternalLink({ href, children }: { href: string; children: ReactNode }) {
  return (
    <a
      className="inline-flex min-h-9 items-center gap-1 rounded-md px-2 text-sm font-medium text-primary hover:bg-primary-soft/70"
      href={href} target="_blank" rel="noopener noreferrer"
      onClick={(event) => {
        if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return
        event.preventDefault()
        openExternal(href)
      }}
    >
      {children}<ArrowUpRight size={13} aria-hidden />
    </a>
  )
}

const RELATED_TOOLS = [
  ['出口分流查询', '/'], ['Claude 检测', '/claude/'], ['GPT 检测', '/gpt/'],
  ['网络连通', '/link/'], ['DNS 泄露', '/dns/'], ['WebRTC 泄露', '/webrtc/'],
  ['Cloudflare', '/cloudflare/'], ['全球 Ping', '/ping/'], ['服务状态', '/status/'], ['Whois 查询', '/whois/'], ['AI 资讯', '/news/'],
]

export function IpReferenceLinks({ ip }: { ip?: string }) {
  return (
    <section aria-labelledby="ip-reference-heading" className={box}>
      <div className="flex flex-wrap items-center justify-between gap-x-2">
        <h2 id="ip-reference-heading" className="text-sm font-semibold">Net.Coffee 原站工具</h2>
        <ExternalLink href={reportUrl(ip)}>{ip ? '查看同一 IP 的完整报告' : '打开原站查询'}</ExternalLink>
      </div>
      <div className="mt-1 flex flex-wrap">
        {RELATED_TOOLS.map(([label, path]) => <ExternalLink key={path} href={REFERENCE + path}>{label}</ExternalLink>)}
        <ExternalLink href="https://card.net.coffee/">IP 卡片</ExternalLink>
      </div>
      {ip && (
        <div className="mt-2 border-t border-outline/65 pt-2">
          <p className="text-xs font-medium text-on-surface-2">交叉验证同一 IP</p>
          <div className="mt-1 flex flex-wrap">
            <ExternalLink href={`https://www.shodan.io/search?query=${encodeURIComponent(ip)}`}>Shodan</ExternalLink>
            <ExternalLink href={`https://www.abuseipdb.com/check/${encodeURIComponent(ip)}`}>AbuseIPDB</ExternalLink>
            <ExternalLink href={`https://www.virustotal.com/gui/ip-address/${encodeURIComponent(ip)}`}>VirusTotal</ExternalLink>
            <ExternalLink href={`https://bgp.tools/prefix/${encodeURIComponent(ip)}`}>BGP.tools</ExternalLink>
            <ExternalLink href={`https://stat.ripe.net/${encodeURIComponent(ip)}`}>RIPEstat</ExternalLink>
          </div>
        </div>
      )}
    </section>
  )
}

export function PingPanel({ ip }: { ip: string }) {
  const active = useRef<AbortController | null>(null)
  const [results, setResults] = useState<PingResult[] | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  useEffect(() => () => {
    active.current?.abort()
    active.current = null
  }, [])

  const run = async () => {
    if (active.current) return
    const controller = new AbortController()
    active.current = controller
    setBusy(true)
    setResults(null)
    setError('')
    try {
      const measured = await measureIpLatency(ip, controller.signal)
      if (!controller.signal.aborted) setResults(measured)
    } catch (err) {
      if (!controller.signal.aborted) setError(err instanceof Error ? err.message : '延迟测试失败。')
    } finally {
      if (active.current === controller) {
        active.current = null
        setBusy(false)
      }
    }
  }

  return (
    <section aria-labelledby="ip-ping-heading" className={box}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 id="ip-ping-heading" className="flex items-center gap-2 text-sm font-semibold">
          <Radar size={16} className="text-primary" aria-hidden /> 全球主要地区延迟
          <InfoTip label="延迟数据来源">Globalping 从各地探针测量到目标 IP 的 ICMP 往返时间与丢包率。</InfoTip>
        </h2>
        <Button variant="outline" size="sm" state={busy ? 'loading' : 'idle'} onClick={() => void run()}>
          {results ? '重新测试' : '开始测试'}
        </Button>
      </div>
      <dl className="mt-3 grid grid-cols-2 gap-2 sm:grid-cols-4">
        {PING_CITIES.map(({ country, city, label }) => {
          const result = results?.find((item) => item.country === country && item.city.toLowerCase() === city.toLowerCase())
          const latency = result?.latency
          const loss = result?.loss
          const tone = latency !== undefined ? latency < 80 ? 'good' : latency < 180 ? 'warn' : 'bad'
            : result ? 'bad' : 'neutral'
          return (
            <div key={city} className="rounded-xl border border-outline/75 bg-surface-2 px-3 py-2.5">
              <dt className="text-xs text-on-surface-2">{label}</dt>
              <dd data-tone={tone} className="ip-tone ip-tone-text mt-1 text-base font-bold tabular-nums">
                {busy ? '测试中' : latency !== undefined ? <>{latency.toFixed(1)} <span className="text-xs font-medium">ms</span></>
                  : result ? '未收到回应' : results ? '无可用探针' : '—'}
              </dd>
              {loss !== undefined && (
                <dd className="mt-1.5 space-y-1 text-xs text-on-surface-2">
                  <span>丢包 {loss}%</span>
                  <IpMeterBar value={loss} tone={loss >= 50 ? 'bad' : loss > 0 ? 'warn' : 'good'} label={`${label}丢包率`} />
                </dd>
              )}
            </div>
          )
        })}
      </dl>
      <div role="status" className="text-xs text-on-surface-2">
        {error ? <p className="mt-2 text-danger">{error}</p> : results ? <span className="sr-only">延迟测试完成</span> : null}
      </div>
    </section>
  )
}

export function ObservedPortPanel({ ip }: { ip: string }) {
  const [ports, setPorts] = useState<number[] | null | undefined>(undefined)
  const [retry, setRetry] = useState(0)
  useEffect(() => {
    const controller = new AbortController()
    void loadHostRecords(ip, controller.signal).then((result) => {
      if (!controller.signal.aborted) setPorts(result?.ports ?? null)
    })
    return () => controller.abort()
  }, [ip, retry])

  return (
    <section aria-labelledby="ip-port-heading" className={box}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 id="ip-port-heading" className="flex items-center gap-1 text-sm font-semibold">端口观测
          <InfoTip label="端口观测数据来源">数据来自 Shodan InternetDB 历史快照，当前开放状态可能不同。</InfoTip>
        </h2>
        <Button variant="outline" size="sm" disabled={ports === undefined} onClick={() => {
          setPorts(undefined)
          setRetry((value) => value + 1)
        }}>刷新</Button>
      </div>
      {ports?.length ? (
        <ul aria-label="已观测端口" className="mt-2 flex flex-wrap gap-1.5">
          {ports.map((port) => <li key={port} className="rounded-md bg-surface-2 px-2 py-1 font-mono text-xs">{port}</li>)}
        </ul>
      ) : <p role="status" className="mt-2 text-sm text-on-surface-2">
        {ports === undefined ? '正在查询端口观测…' : ports === null ? '端口观测暂不可用。' : '没有端口观测记录。'}
      </p>}
    </section>
  )
}

function DetailSections({ result, hidden }: { result: IpDiagnostics; hidden: boolean }) {
  const [showAll, setShowAll] = useState(false)
  const { routing, geographies, host, domains, anycast } = result
  const routingFields = [
    ['注册机构', routing.registry],
    ['ASN 注册名称', routing.name],
    ['ASN 注册日期', routing.registered],
    ['登记组织', routing.organization],
    ['宣告 IPv4 数量', routing.ipv4 === undefined ? undefined : numberFormat.format(routing.ipv4)],
    ['BGP 邻居数', routing.neighbours === undefined ? undefined : numberFormat.format(routing.neighbours)],
    ['起源 ASN', routing.origins.length ? routing.origins.map((asn) => `AS${asn}`).join(' · ') : routing.resource],
    ...(!hidden ? [['路由前缀', routing.prefix]] : []),
    ['RPKI 状态', routing.rpki],
  ]

  return (
    <>
      {anycast && (
        <p className="rounded-xl bg-primary-soft/65 px-4 py-3 text-sm">
          IPinfo 将此地址标记为任播。它可能在多个地点同时宣告，地理数据库给出的单个坐标无法代表所有节点。
        </p>
      )}

      <section aria-labelledby="ip-geo-compare" className={box}>
        <h2 id="ip-geo-compare" className="text-sm font-semibold">地理位置与地图</h2>
        {geographies.length ? (
          <dl className="mt-2 divide-y divide-outline/65">
            {geographies.map((geo) => {
              const coordinates = geo.latitude !== undefined && geo.longitude !== undefined
                ? `${geo.latitude.toFixed(4)}, ${geo.longitude.toFixed(4)}` : null
              return (
                <div key={geo.source} className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 py-2 text-sm">
                  <dt className="font-medium">{geo.source}</dt>
                  <dd className="[overflow-wrap:anywhere] text-on-surface-2">{[geo.country, geo.region, geo.city].filter(Boolean).join(' / ') || '位置未知'}</dd>
                  {coordinates && (
                    <dd><ExternalLink href={`https://www.google.com/maps?q=${encodeURIComponent(coordinates)}`}>{coordinates}</ExternalLink></dd>
                  )}
                </div>
              )
            })}
          </dl>
        ) : <p className="mt-2 text-sm text-on-surface-2">地理数据暂不可用。</p>}
      </section>

      <div className="grid gap-3.5 md:grid-cols-2">
        <section aria-labelledby="ip-bgp-heading" className={box}>
          <h2 id="ip-bgp-heading" className="flex items-center gap-2 text-sm font-semibold">
            <Route size={16} className="text-primary" aria-hidden /> ASN 注册与 BGP 路由
            <InfoTip label="路由数据来源">数据来自 RIPE NCC RIPEstat。</InfoTip>
          </h2>
          <dl className="mt-2 divide-y divide-outline/65 text-sm">
            {routingFields.map(([label, value]) => (
              <div key={label} className={row}>
                <dt className="text-on-surface-2">{label}</dt>
                <dd className="[overflow-wrap:anywhere]">{value ?? '—'}</dd>
              </div>
            ))}
          </dl>
        </section>

        <section aria-labelledby="ip-host-heading" className={box}>
          <h2 id="ip-host-heading" className="flex items-center gap-2 text-sm font-semibold">
            <Network size={16} className="text-primary" aria-hidden /> 端口观测与关联域名
            <InfoTip label="端口与域名数据来源">端口来自 Shodan InternetDB 历史快照，当前开放状态可能不同。</InfoTip>
          </h2>
          {host?.ports.length ? (
            <ul aria-label="已观测端口" className="mt-2 flex flex-wrap gap-1.5">
              {host.ports.map((port) => <li key={port} className="rounded-md bg-surface-2 px-2 py-1 font-mono text-xs">{port}</li>)}
            </ul>
          ) : <p className="mt-2 text-sm text-on-surface-2">{host ? '没有端口观测记录。' : '端口观测暂不可用。'}</p>}
          <h3 className="mt-4 text-sm font-semibold">关联域名</h3>
          {hidden ? <p className="mt-2 text-sm text-on-surface-2">域名已隐藏。</p> : domains.length ? (
            <>
              <ul className="mt-2 space-y-1.5 text-sm">
                {(showAll ? domains : domains.slice(0, 5)).map((name) => <li key={name} className="[overflow-wrap:anywhere]">{name}</li>)}
              </ul>
              {domains.length > 5 && (
                <Button variant="ghost" size="sm" aria-expanded={showAll} onClick={() => setShowAll(!showAll)}>
                  {showAll ? '收起' : `展开全部（${domains.length} 条）`}
                </Button>
              )}
            </>
          ) : <p className="mt-2 text-sm text-on-surface-2">没有关联域名记录。</p>}
        </section>
      </div>

      <section aria-labelledby="ip-routing-history" className={box}>
        <h2 id="ip-routing-history" className="text-sm font-semibold">近 30 天 ASN 路由历史</h2>
        {routing.rows.length ? (
          <ul className="mt-2 divide-y divide-outline/65 text-sm">
            {routing.rows.map(({ asn, from, to, prefix, peers }) => (
              <li key={`${asn}-${prefix}-${from}-${to}`} className="flex flex-wrap gap-x-4 gap-y-1 py-2">
                <span className="font-medium">AS{asn}</span>
                {!hidden && <span className="font-mono text-xs [overflow-wrap:anywhere]">{prefix}</span>}
                <span className="text-on-surface-2">{from?.slice(0, 10)} 至 {to?.slice(0, 10) ?? '—'}</span>
                {peers !== undefined && <span className="text-on-surface-2">{peers} 个观测对等端</span>}
              </li>
            ))}
          </ul>
        ) : <p className="mt-2 text-sm text-on-surface-2">暂无该地址的路由历史。</p>}
      </section>
    </>
  )
}

export function IpDiagnosticsPanel({ report, hidden }: { report: IpReport; hidden: boolean }) {
  const [result, setResult] = useState<IpDiagnostics | null>(null)

  useEffect(() => {
    if (report.risk?.network === 'bogon') return
    const controller = new AbortController()
    void loadDiagnostics(report, controller.signal).then((details) => {
      if (!controller.signal.aborted) setResult(details)
    })
    return () => controller.abort()
  }, [report])

  if (report.risk?.network === 'bogon') return null
  return (
    <>
      <PingPanel ip={report.ip} />
      {result
        ? <DetailSections result={result} hidden={hidden} />
        : <p role="status" className="px-1 text-sm text-on-surface-2">正在查询地理来源、路由与端口观测…</p>}
    </>
  )
}
