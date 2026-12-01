import { compareIpGeography, fetchIpJson, NET_COFFEE, normalizeIp, type IpReport } from './ipLookup'

const RIPE = 'https://stat.ripe.net/data/'
const GLOBALPING = 'https://api.globalping.io/v1/measurements'
export const REFERENCE = NET_COFFEE

type Data = Record<string, unknown>

function object(value: unknown): Data {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Data : {}
}

function list(value: unknown): unknown[] {
  return Array.isArray(value) ? value : []
}

function text(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value.trim() : undefined
}

function numeric(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined
}

export function reportUrl(ip?: string) {
  const address = ip ? normalizeIp(ip) : null
  return REFERENCE + '/ip/' + (address ? encodeURIComponent(address) : '')
}

interface GeoComparison {
  source: string
  country?: string
  region?: string
  city?: string
  latitude?: number
  longitude?: number
}

function coordinate(value: string | undefined, max: number) {
  if (!value || !/^-?\d+(\.\d+)?$/.test(value)) return undefined
  const parsed = Number(value)
  return Math.abs(parsed) <= max ? parsed : undefined
}

async function loadIpInfo(ip: string, signal: AbortSignal) {
  const data = await fetchIpJson(`https://ipinfo.io/${encodeURIComponent(ip)}/json`, signal)
  if (!data || normalizeIp(text(data.ip) ?? '') !== ip) return null
  const [lat, lon] = (text(data.loc) ?? '').split(',')
  const countryCode = text(data.country)
  return {
    source: 'IPinfo',
    country: countryCode && /^[A-Z]{2}$/.test(countryCode)
      ? new Intl.DisplayNames(['en'], { type: 'region' }).of(countryCode)
      : countryCode,
    region: text(data.region),
    city: text(data.city),
    latitude: coordinate(lat, 90),
    longitude: coordinate(lon, 180),
    anycast: data.anycast === true,
  }
}

async function ripe(endpoint: string, resource: string, signal: AbortSignal, extra?: Record<string, string>) {
  const query = new URLSearchParams({ resource, ...extra })
  const data = await fetchIpJson(`${RIPE}${endpoint}/data.json?${query}`, signal)
  return data?.status === 'ok' ? object(data.data) : null
}

async function loadRouting(report: IpReport, signal: AbortSignal) {
  const network = await ripe('network-info', report.ip, signal)
  const prefix = text(network?.prefix)
  const origins = list(network?.asns).map(String).filter((asn) => /^[1-9]\d{0,9}$/.test(asn))
  const asn = origins[0] ?? report.risk?.asn ?? report.geo?.asn
  const resource = asn ? `AS${asn}` : undefined
  const start = new Date(Date.now() - 30 * 86_400_000).toISOString()
  const [whois, status, rpki, history] = await Promise.all([
    resource ? ripe('whois', resource, signal) : null,
    resource ? ripe('routing-status', resource, signal) : null,
    resource && prefix ? ripe('rpki-validation', resource, signal, { prefix }) : null,
    prefix ? ripe('routing-history', prefix, signal, { starttime: start, max_rows: '20' }) : null,
  ])
  const fields = list(whois?.records).flatMap(list).map(object)
  const field = (...keys: string[]) => text(fields.find((item) => keys.includes(String(item.key).toLowerCase()))?.value)
  const rows = list(history?.by_origin).flatMap((item) => {
    const { origin, prefixes } = object(item)
    return list(prefixes).flatMap((entry) => {
      const route = object(entry)
      return list(route.timelines).map((entry) => {
        const time = object(entry)
        return { asn: String(origin ?? ''), prefix: text(route.prefix), from: text(time.starttime), to: text(time.endtime), peers: numeric(time.full_peers_seeing) }
      })
    })
  }).filter((row) => row.from && row.prefix && /^\d+(?:\s+\d+)?$/.test(row.asn))
    .sort((a, b) => (b.from ?? '').localeCompare(a.from ?? '')).slice(0, 10)
  return {
    prefix, origins, rows, resource,
    registry: field('source'),
    name: field('asname', 'as-name'),
    registered: field('regdate', 'created')?.slice(0, 10),
    organization: field('orgname', 'org-name'),
    ipv4: numeric(object(object(status?.announced_space).v4).ips),
    neighbours: numeric(object(status?.observed_neighbours).unique),
    rpki: text(rpki?.status),
  }
}

export async function loadHostRecords(ip: string, signal: AbortSignal) {
  const data = await fetchIpJson('https://internetdb.shodan.io/' + encodeURIComponent(ip), signal)
  if (!data || normalizeIp(text(data.ip) ?? '') !== ip) return null
  const ports = list(data.ports).filter((port): port is number =>
    typeof port === 'number' && Number.isInteger(port) && port >= 1 && port <= 65535,
  )
  const domains = list(data.hostnames).filter((name): name is string =>
    typeof name === 'string' && name.length <= 253 && /^[a-z0-9][a-z0-9.-]+\.[a-z0-9.-]+$/i.test(name),
  )
  return { ports: [...new Set(ports)].sort((a, b) => a - b), domains: [...new Set(domains)] }
}

export async function loadDiagnostics(report: IpReport, signal: AbortSignal) {
  const [second, ipinfo, routing, host] = await Promise.all([
    compareIpGeography(report, signal),
    loadIpInfo(report.ip, signal),
    loadRouting(report, signal),
    loadHostRecords(report.ip, signal),
  ])
  const geographies: GeoComparison[] = [report.geo, second, ipinfo].filter((geo) => geo !== null)
  const ptr = report.risk?.hostname
  const domains = [...new Set([...(ptr ? [ptr] : []), ...(host?.domains ?? [])])]
  return { anycast: ipinfo?.anycast ?? false, geographies, routing, host, domains }
}

export type IpDiagnostics = Awaited<ReturnType<typeof loadDiagnostics>>

export const PING_CITIES = [
  { country: 'CN', city: 'Shanghai', label: '上海' },
  { country: 'HK', city: 'Hong Kong', label: '香港' },
  { country: 'JP', city: 'Tokyo', label: '东京' },
  { country: 'SG', city: 'Singapore', label: '新加坡' },
  { country: 'US', city: 'Los Angeles', label: '洛杉矶' },
  { country: 'CA', city: 'Vancouver', label: '温哥华' },
  { country: 'DE', city: 'Frankfurt', label: '法兰克福' },
  { country: 'FR', city: 'Paris', label: '巴黎' },
]

export interface PingResult {
  country: string
  city: string
  latency?: number
  loss?: number
}

export async function measureIpLatency(ip: string, signal: AbortSignal): Promise<PingResult[]> {
  const target = normalizeIp(ip)
  if (!target) throw new Error('请输入有效的公网 IP。')
  const created = await fetchIpJson(GLOBALPING, signal, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      type: 'ping',
      target,
      locations: PING_CITIES.map(({ city, country }) => ({ city, country, limit: 1 })),
      measurementOptions: { packets: 3 },
    }),
  })
  const id = text(created?.id)
  if (!id || !/^[\da-z-]{8,64}$/i.test(id)) throw new Error('暂时无法发起延迟测试。请稍后重试。')

  for (let attempt = 0; attempt < 10 && !signal.aborted; attempt++) {
    const status = await fetchIpJson(`${GLOBALPING}/${id}`, signal)
    if (!status) break
    if (status.status === 'finished') {
      return list(status.results).flatMap((row) => {
        const probe = object(object(row).probe)
        const stats = object(object(object(row).result).stats)
        const city = text(probe.city)
        const country = text(probe.country)
        if (!city || !country) return []
        const loss = numeric(stats.loss)
        return [{ country, city, latency: loss === 100 ? undefined : numeric(stats.avg), loss }]
      })
    }
    if (status.status !== 'in-progress') break
    await new Promise<void>((resolve) => setTimeout(resolve, 700))
  }
  throw new Error('延迟测试未完成。请稍后重试。')
}
