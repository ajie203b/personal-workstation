import { useEffect, useState, type ReactNode } from 'react'
import { openExternal } from '@/lib/links'
import { Button } from '@/shared/ui/Button'
import { IpMeterBar, IpScoreRing, IpStatus } from './IpMetrics'
import { loadNetCoffeeExtras, neighboringIp, numberField, recordField, sceneRatings, tableField, textField, type NetCoffeeExtras } from './netCoffee'
import type { IpReport } from './ipLookup'

const panel = 'min-w-0 rounded-2xl border border-outline/80 bg-surface p-4 sm:p-5'
const compactList = 'mt-2 space-y-1.5 text-sm [overflow-wrap:anywhere]'
const count = new Intl.NumberFormat('zh-CN')

function DataPanel({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section aria-label={title} className={panel}>
      <h2 className="text-sm font-semibold">{title}</h2>
      {children}
    </section>
  )
}

function Rows({ rows }: { rows: [string, ReactNode][] }) {
  return (
    <dl className="mt-2 divide-y divide-outline/70 text-sm">
      {rows.map(([key, value]) => (
        <div key={key} className="grid grid-cols-[minmax(6.5rem,0.7fr)_minmax(0,1fr)] gap-2 py-2">
          <dt className="text-on-surface-2">{key}</dt>
          <dd className="min-w-0 [overflow-wrap:anywhere]">{value ?? '—'}</dd>
        </div>
      ))}
    </dl>
  )
}

function dateLabel(value: unknown) {
  const seconds = numberField(value)
  if (!seconds) return '—'
  const day = new Date(seconds * 1000)
  return Number.isNaN(day.valueOf()) ? '—' : day.toISOString().slice(0, 10)
}

function place(item: Record<string, unknown>) {
  return [item.country, item.region, item.city].map(textField).filter(Boolean).join(' / ')
}

function GeoMapLink({ lat, lon }: { lat: number | undefined; lon: number | undefined }) {
  if (lat === undefined || lon === undefined || Math.abs(lat) > 90 || Math.abs(lon) > 180) return null
  const coords = `${lat.toFixed(4)}, ${lon.toFixed(4)}`
  const url = `https://www.google.com/maps?q=${encodeURIComponent(coords)}`
  return (
    <a href={url} target="_blank" rel="noopener noreferrer"
      onClick={(event) => {
        if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return
        event.preventDefault()
        openExternal(url)
      }}
      className="shrink-0 text-xs text-primary underline underline-offset-2">
      {coords}
    </a>
  )
}

function OriginalHistory({ data }: { data: NonNullable<IpReport['reference']> }) {
  const histories = [
    { name: '位置历史', records: tableField(data.location_history), describe: place },
    { name: 'ASN 历史', records: tableField(data.asn_history), describe: (item: Record<string, unknown>) => [numberField(item.asn) ? `AS${item.asn}` : '', textField(item.asn_org)].filter(Boolean).join(' · ') },
    { name: '企业历史', records: tableField(data.company_history), describe: (item: Record<string, unknown>) => [textField(item.company_name), textField(item.company_type)].filter(Boolean).join(' · ') },
  ]
  return (
    <div className="grid gap-3.5 md:grid-cols-3">
      {histories.map(({ name, records, describe }) => (
        <DataPanel key={name} title={name}>
          {records.length ? (
            <ul className={compactList}>
              {records.map((item, i) => <li key={i}><time className="mr-2 text-xs text-on-surface-2">{dateLabel(item.seen_at)}</time>{describe(item)}</li>)}
            </ul>
          ) : <p className={compactList + ' text-on-surface-2'}>暂无历史记录。</p>}
        </DataPanel>
      ))}
    </div>
  )
}

function DomainList({ domains }: { domains: NetCoffeeExtras['domains'] }) {
  const [expanded, setExpanded] = useState(false)
  if (!domains.length) return <p className={compactList + ' text-on-surface-2'}>暂无关联域名。</p>
  return (
    <>
      <ul className={compactList}>
        {(expanded ? domains : domains.slice(0, 8)).map((entry, i) => (
          <li key={i}>{textField(entry.domain)} <span className="text-xs text-on-surface-2">{textField(entry.via)}</span></li>
        ))}
      </ul>
      {domains.length > 8 && (
        <Button size="sm" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
          {expanded ? '收起' : `展开全部（${domains.length} 条）`}
        </Button>
      )}
    </>
  )
}

function TrafficMix({ human, bot }: { human: number; bot: number }) {
  return (
    <div className="mt-2 rounded-xl border border-outline/80 bg-surface-2 px-3 py-2.5">
      <div className="flex flex-wrap items-baseline justify-between gap-1">
        <p className="text-sm font-semibold">人机流量</p>
        <p className="text-xs text-on-surface-2">ASN 聚合</p>
      </div>
      <div className="mt-2 flex h-2 overflow-hidden rounded-full bg-surface-3" aria-hidden>
        <span className="ip-tone ip-meter-fill basis-0" data-tone="good" style={{ flexGrow: human }} />
        <span className="ip-tone ip-meter-fill basis-0" data-tone="warn" style={{ flexGrow: bot }} />
      </div>
      <div className="mt-2 flex flex-wrap justify-between gap-x-3 gap-y-1">
        <IpStatus tone="good">人类 {human.toFixed(1)}%</IpStatus>
        <IpStatus tone="warn">机器 {bot.toFixed(1)}%</IpStatus>
      </div>
    </div>
  )
}

export function NetCoffeePanel({ report, hidden, onLookup, children }: {
  report: IpReport
  hidden: boolean
  onLookup: (ip: string) => void
  children: ReactNode
}) {
  const [extras, setExtras] = useState<NetCoffeeExtras | null>(null)
  useEffect(() => {
    const controller = new AbortController()
    void loadNetCoffeeExtras(report, controller.signal).then((result) => {
      if (!controller.signal.aborted) setExtras(result)
    })
    return () => controller.abort()
  }, [report])

  const data = report.reference
  if (!data) return null
  const intelligence = recordField(data.intelligence)
  const service = recordField(data.public_service)
  const publicService = data.is_public_service === true
  const verdict = recordField(data.ai_verdict)
  const ratings = sceneRatings(data)
  const geo = tableField(data.geo_sources)
  const domains = extras?.domains ?? tableField(data.related_domains)
  const platforms = tableField(extras?.dnsbl?.results).map((item, index) => ({
    label: textField(item.engine) ?? `名单 ${index + 1}`,
    listed: item.listed === true ? true : ['ok', 'nxdomain'].includes(String(item.status)) ? false : null,
  }))
  const listedCount = platforms.filter((item) => item.listed === true).length
  const checkedCount = platforms.filter((item) => item.listed !== null).length
  const companies = tableField(extras?.companies?.companies)
  const neighbors = tableField(data.dc_neighbors)
  const heat = extras?.heat
  const heatDays: unknown[] = Array.isArray(heat?.days) ? heat.days : []
  const heatValues: unknown[] = Array.isArray(heat?.vals) ? heat.vals : []
  const points = heatDays.map((day, i) => ({ day: textField(day), value: numberField(heatValues[i]) }))
    .filter((point) => point.day && point.value !== undefined)
  const maxHeat = Math.max(1, ...points.map((point) => point.value ?? 0))
  const threatItems: unknown[] | null = Array.isArray(intelligence.threats) ? intelligence.threats : null
  const threats = threatItems?.map((item) => textField(item) ?? textField(recordField(item).label)).filter(Boolean).join(' · ')
  const human = numberField(extras?.traffic?.human)
  const bot = numberField(extras?.traffic?.bot)
  const traffic = human !== undefined && bot !== undefined && human >= 0 && human <= 100 && bot >= 0 && bot <= 100 && human + bot > 0
    ? { human, bot }
    : null
  const trafficType = publicService ? '服务器 / 任播 DNS' : data.is_crawler === true ? '偏爬虫' : data.is_datacenter === true ? '机器偏多' : '人类偏多'
  const region = textField(data.countryCode)?.toUpperCase()
  const registered = textField(data.registered_country_code)?.toUpperCase()
  const sourceDomains = !hidden && (domains.length > 0 || extras !== null)
  const rpki = textField(data.rpki_status)

  return (
    <>
      {publicService && textField(service.service) && (
        <aside className="rounded-xl bg-primary-soft/65 px-4 py-3 text-sm">
          <strong>{textField(service.service)}</strong>
          <span className="ml-2 text-on-surface-2">{textField(service.operator)} · {textField(service.note)}</span>
          {!hidden && <p className="mt-1 text-xs text-on-surface-2">{textField(verdict.reasoning)}</p>}
        </aside>
      )}

      <div className="grid gap-3.5 md:grid-cols-2">
        <DataPanel title="使用场景与网络类型">
          <Rows rows={[
            ['原生性', region && registered ? (
              <IpStatus tone={region === registered ? 'good' : 'warn'}>
                {region === registered ? '原生 IP' : `注册于 ${textField(data.registered_country) ?? registered}`}
              </IpStatus>
            ) : undefined],
            ['网络类型', textField(verdict.label) ?? textField(data.company_type)],
            ['运营商类型', textField(data.company_type)],
            ...(!traffic ? [['人机流量', `${trafficType}（按网络类型推断）`] as [string, ReactNode]] : []),
            ['服务商', textField(data.isp)],
          ]} />
          {traffic && <TrafficMix {...traffic} />}
          {ratings.length > 0 && (
            <div className="mt-3 border-t border-outline/75 pt-3">
              <h3 className="text-sm font-semibold">场景评估</h3>
              <dl className="mt-2 grid grid-cols-3 gap-1.5">
                {ratings.map(({ label, score, verdict }) => {
                  const tone = score >= 8 ? 'good' : score >= 5 ? 'warn' : 'bad'
                  return (
                    <div key={label} className="flex min-w-0 flex-col items-center rounded-xl bg-surface-2 px-1 py-2.5">
                      <dt className="text-center text-xs font-semibold">{label}</dt>
                      <dd className="my-1.5"><IpScoreRing value={score} max={10} label={label} tone={tone} compact /></dd>
                      <dd className="ip-tone ip-tone-text text-center text-xs font-semibold" data-tone={tone}>{verdict}</dd>
                    </div>
                  )
                })}
              </dl>
            </div>
          )}
          {!publicService && report.ip.includes(':') && <p className="mt-2 text-xs text-on-surface-2">IPv6 地址暂不评估场景。</p>}
        </DataPanel>

        <DataPanel title="ASN 与运营商">
          <Rows rows={[
            ['ASN', numberField(data.asn) === undefined ? undefined : `AS${data.asn}`],
            ['ASN 归属', textField(data.asname) ?? textField(data.asOrganization)],
            ['ASN 自报类型', textField(data.asn_kind)],
            ['ASN IPv4 总量', numberField(data.asn_ipv4_count) === undefined ? undefined : count.format(Number(data.asn_ipv4_count))],
            ['预估带宽', textField(data.asn_tbps)],
            ['ASN 注册日期', textField(data.asn_allocated)],
            ['企业信息', textField(data.company_name)],
          ]} />
        </DataPanel>
      </div>

      {!publicService && (
        <DataPanel title="IP 情报与技术指标">
          <Rows rows={[
            ['Bogon / 保留地址', typeof data.is_bogon === 'boolean' ? (
              <IpStatus tone={data.is_bogon ? 'bad' : 'good'}>{data.is_bogon ? '非公网地址' : '公网地址'}</IpStatus>
            ) : undefined],
            ['RPKI 状态', rpki && <IpStatus tone={rpki.toLowerCase() === 'valid' ? 'good' : rpki.toLowerCase() === 'invalid' ? 'bad' : 'neutral'}>{rpki}</IpStatus>],
            ['威胁标记', threats || (threatItems ? threatItems.length > 0 ? '有风险标记' : '未发现明显威胁' : undefined)],
            ['滥用等级', textField(intelligence.abuser_level)],
            ['滥用分值', textField(intelligence.abuser_score_raw)],
            ['HTTP 蜜罐', numberField(intelligence.rep_threat) ?? textField(intelligence.rep_threat)],
            ['爬虫 / 机器人', <IpStatus tone={data.is_crawler === true ? 'warn' : data.is_crawler === false ? 'good' : 'neutral'}>
              {data.is_crawler === true ? '已检测到' : data.is_crawler === false ? '未检测到' : '无数据'}
            </IpStatus>],
          ]} />
        </DataPanel>
      )}

      {children}

      {geo.length > 0 && (
        <DataPanel title="多源地理位置与地图">
          <ul className={compactList}>
            {geo.map((item, i) => (
              <li key={i} className="flex flex-wrap items-baseline justify-between gap-x-2 border-b border-outline/65 py-2 last:border-b-0">
                <span>{place(item) || '位置未知'}</span>
                <GeoMapLink lat={numberField(item.lat)} lon={numberField(item.lon)} />
              </li>
            ))}
          </ul>
        </DataPanel>
      )}

      {sourceDomains && <DataPanel title="关联域名"><DomainList domains={domains} /></DataPanel>}
      {!publicService && <OriginalHistory data={data} />}
      {!hidden && neighbors.length > 0 && (
        <DataPanel title="同机房 / 客户活跃">
          <ul className="mt-2 flex flex-wrap gap-2">
            {neighbors.map((item, i) => {
              const address = neighboringIp(item.ip)
              return address && <li key={i}><Button size="sm" variant="outline" onClick={() => onLookup(address)}>{address}</Button></li>
            })}
          </ul>
        </DataPanel>
      )}

      {!extras ? <p role="status" className="px-1 text-sm text-on-surface-2">正在读取 Net.Coffee 的 DNSBL、路由和网段数据…</p> : (
        <>
          <div className="grid gap-3.5 md:grid-cols-2">
            <DataPanel title="全球威胁与垃圾邮件黑名单（DNSBL）">
              {platforms.length ? (
                <>
                  {checkedCount > 0 && (
                    <div className="mt-3 space-y-2 rounded-xl bg-surface-2 px-3 py-2.5">
                      <IpStatus tone={listedCount ? 'bad' : 'good'}>{listedCount} 项命中 / {checkedCount} 项有效结果</IpStatus>
                      <IpMeterBar value={Math.round(listedCount / checkedCount * 100)} tone={listedCount ? 'bad' : 'good'} label="有效名单的命中比例" />
                    </div>
                  )}
                  <Rows rows={platforms.map(({ label, listed }) => [
                    label,
                    <IpStatus tone={listed === true ? 'bad' : listed === false ? 'good' : 'neutral'}>
                      {listed === true ? '已命中' : listed === false ? '未命中' : '无有效结果'}
                    </IpStatus>,
                  ])} />
                </>
              ) : <p className={compactList + ' text-on-surface-2'}>暂无名单结果。</p>}
            </DataPanel>
            <DataPanel title="BGP 路由拓扑">
              <Rows rows={[
                ...(!hidden ? [['路由前缀', textField(extras.bgp?.prefix)] as [string, ReactNode]] : []),
                ['观测路径数', numberField(extras.bgp?.paths)],
                ...[['起源 ASN', 'origins'], ['上游', 'upstreams'], ['二级上游', 'second']].map(([label, field]): [string, ReactNode] => [
                  label,
                  tableField(extras.bgp?.[field]).map((item) => {
                    const share = numberField(item.share)
                    return [numberField(item.asn) ? `AS${item.asn}` : '', textField(item.name), share === undefined ? '' : `(${share}%)`].filter(Boolean).join(' ')
                  }).filter(Boolean).join(' · ') || undefined,
                ]),
              ]} />
            </DataPanel>
          </div>
          <DataPanel title="网段热度趋势">
            {points.length ? (
              <>
                <p className="mt-2 text-xs text-on-surface-2">{textField(heat?.mode)} · {points[0].day} 至 {points.at(-1)?.day}</p>
                <div aria-hidden className="mt-2 flex h-16 items-end gap-1 rounded-lg bg-surface-2 p-2">
                  {points.map(({ day, value }, i) => <div key={i} title={`${day} · ${value}`} className="min-h-0.5 flex-1 rounded-t bg-primary" style={{ height: `${100 * (value ?? 0) / maxHeat}%` }} />)}
                </div>
                <details className="mt-2 text-xs text-on-surface-2">
                  <summary className="cursor-pointer text-primary">查看每日数据</summary>
                  <ul className="mt-2 grid grid-cols-2 gap-1 sm:grid-cols-4">
                    {points.map(({ day, value }, i) => <li key={i}>{day} · {value}</li>)}
                  </ul>
                </details>
              </>
            ) : <p className={compactList + ' text-on-surface-2'}>暂无热度数据。</p>}
          </DataPanel>
          <DataPanel title="同机房供应商 / 客户">
            {companies.length ? <Rows rows={companies.map((item, i) => [textField(item.name) ?? `组织 ${i + 1}`, [textField(item.type), numberField(item.n)].filter((v) => v !== undefined).join(' · ')])} />
              : <p className={compactList + ' text-on-surface-2'}>暂无组织数据。</p>}
          </DataPanel>
        </>
      )}
    </>
  )
}
