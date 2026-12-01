export const NETWORK_TYPES = {
  residential: '住宅宽带',
  mobile: '移动网络',
  business: '企业网络',
  hosting: '机房 / 云服务',
  vpn: 'VPN 出口',
  tor: 'Tor 出口',
  privacy_relay: '隐私中继',
  bogon: '非公网地址',
  unknown: '类型未知',
} as const

export const RISK_LABELS = {
  hosting: '机房 / 云服务',
  vpn: 'VPN',
  proxy: '代理',
  tor: 'Tor 出口',
  spamhaus: 'Spamhaus 黑名单',
  abuse: 'StopForumSpam 滥用名单',
} as const

type Data = Record<string, unknown>
type Flag = boolean | null
type NetworkType = keyof typeof NETWORK_TYPES

interface Geo {
  ip: string
  source: 'IPWhois' | 'ipapi.is'
  country?: string
  region?: string
  city?: string
  latitude?: number
  longitude?: number
  timezone?: string
  asn?: number
  isp?: string
}

interface Risk {
  network: NetworkType
  asn?: number
  organization?: string
  hostname?: string
  relay: boolean
  flags: Record<keyof typeof RISK_LABELS, Flag>
}

export interface IpReport {
  ip: string
  geo: Geo | null
  risk: Risk | null
  listed: Flag
  score: number | null
  reference: Data | null
}

const GEO_URL = 'https://ipwho.is/'
const GEO_FALLBACK_URL = 'https://api.ipapi.is/'
const RISK_URL = 'https://blackbox.ipinfo.app/api/'
const IP_URL = 'https://api64.ipify.org/?format=json'
export const NET_COFFEE = 'https://ip.net.coffee'
const TIMEOUT_MS = 6000

export function normalizeIp(value: string): string | null {
  const ip = value.trim()
  if (/^(?:0|[1-9]\d{0,2})(?:\.(?:0|[1-9]\d{0,2})){3}$/.test(ip)) {
    return ip.split('.').every((octet) => Number(octet) <= 255) ? ip : null
  }
  if (ip.length > 45 || !ip.includes(':') || !/^[\da-f:.]+$/i.test(ip)) return null
  try {
    const canonical = new URL(`http://[${ip}]`).hostname.slice(1, -1)
    const mapped = /^::ffff:([a-f\d]{1,4}):([a-f\d]{1,4})$/.exec(canonical)
    if (!mapped) return canonical
    return mapped.slice(1).flatMap((word) => {
      const part = Number.parseInt(word, 16)
      return [part >> 8, part & 255]
    }).join('.')
  } catch {
    return null
  }
}

function record(value: unknown): Data {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Data : {}
}

function string(value: unknown): string | undefined {
  return typeof value === 'string' ? value.trim() || undefined : undefined
}

function number(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined
}

function flags(...values: unknown[]): Flag {
  if (values.some((value) => value === true)) return true
  return values.every((value) => value === false) ? false : null
}

function responseIp(value: unknown): string | null {
  return typeof value === 'string' ? normalizeIp(value) : null
}

async function request<T>(
  url: string,
  read: (response: Response) => Promise<T>,
  signal?: AbortSignal,
  init?: RequestInit,
  timeoutMs = TIMEOUT_MS,
): Promise<T | null> {
  // 使用当前页面的连接，避免通过本机中转服务测到另一条网络的出口。
  const controller = new AbortController()
  const abort = () => controller.abort()
  if (signal?.aborted) return null
  signal?.addEventListener('abort', abort, { once: true })
  const timer = setTimeout(abort, timeoutMs)
  try {
    const response = await fetch(url, {
      ...init,
      signal: controller.signal,
      cache: 'no-store',
      credentials: 'omit',
      referrerPolicy: 'no-referrer',
      redirect: 'error',
    })
    return response.ok ? await read(response) : null
  } catch {
    return null
  } finally {
    clearTimeout(timer)
    signal?.removeEventListener('abort', abort)
  }
}

async function readJson(response: Response): Promise<Data> {
  return record(await response.json())
}

export function fetchIpJson(url: string, signal?: AbortSignal, init?: RequestInit, timeoutMs?: number) {
  return request(url, readJson, signal, init, timeoutMs)
}

async function loadIpWhois(ip: string, signal?: AbortSignal): Promise<Geo | null> {
  const data = await request(GEO_URL + ip, readJson, signal)
  if (data?.success !== true) return null
  const address = responseIp(data.ip)
  if (!address || (ip && ip !== address)) return null
  const connection = record(data.connection)
  return {
    ip: address,
    source: 'IPWhois',
    country: string(data.country),
    region: string(data.region),
    city: string(data.city),
    latitude: number(data.latitude),
    longitude: number(data.longitude),
    timezone: string(record(data.timezone).id),
    asn: number(connection.asn),
    isp: string(connection.isp) ?? string(connection.org),
  }
}

async function loadGeo(ip: string, signal?: AbortSignal): Promise<Geo | null> {
  const primary = await loadIpWhois(ip, signal)
  if (primary) return primary
  return loadIpApi(ip, signal)
}

async function loadIpApi(ip: string, signal?: AbortSignal): Promise<Geo | null> {
  const url = ip ? GEO_FALLBACK_URL + '?q=' + encodeURIComponent(ip) : GEO_FALLBACK_URL
  const data = await request(url, readJson, signal)
  if (!data || data.error || data.is_bogon === true) return null
  const address = responseIp(data.ip)
  if (!address || (ip && address !== ip)) return null
  const asn = /^AS(\d+)\b/i.exec(string(data.asn) ?? '')?.[1]
  return {
    ip: address,
    source: 'ipapi.is',
    country: string(data.country),
    region: string(data.region),
    city: string(data.city),
    latitude: number(data.lat),
    longitude: number(data.lon),
    timezone: string(data.timezone),
    asn: asn ? Number(asn) : undefined,
    isp: string(data.company),
  }
}

export function compareIpGeography(report: IpReport, signal?: AbortSignal) {
  return report.geo?.source === 'IPWhois' ? loadIpApi(report.ip, signal) : loadIpWhois(report.ip, signal)
}

function parseRisk(data: Data | null, ip: string): Risk | null {
  if (!data || data.error || responseIp(data.ip) !== ip) return null
  const classification = string(data.classification)
  const network = classification && Object.hasOwn(NETWORK_TYPES, classification)
    ? classification as NetworkType
    : 'unknown'
  const signals = record(data.signals)
  const asn = record(data.asn)
  return {
    network: signals.bogon === true ? 'bogon' : network,
    asn: number(asn.number),
    organization: string(asn.name),
    hostname: string(record(data.rdns).hostname),
    relay: network === 'privacy_relay',
    flags: {
      hosting: flags(signals.hosting, signals.cloud, network === 'hosting'),
      vpn: flags(signals.vpnasn, network === 'vpn'),
      proxy: flags(signals.proxy),
      tor: flags(signals.tor, network === 'tor'),
      spamhaus: flags(signals.spamhaus),
      abuse: flags(signals.sfs_listed, signals.sfs_toxic),
    },
  }
}

async function loadRisk(ip: string, signal?: AbortSignal) {
  const address = encodeURIComponent(ip)
  const data = await request(RISK_URL + 'v3beta/' + address, readJson, signal)
  const risk = parseRisk(data, ip)
  if (risk && (risk.network !== 'unknown' || Object.values(risk.flags).some((flag) => flag !== null))) {
    return { risk, listed: null }
  }
  const summary = await request(RISK_URL + 'v1/' + address, (response) => response.text(), signal)
  return { risk: null, listed: summary?.trim() === 'Y' ? true : summary?.trim() === 'N' ? false : null }
}

function purityScore(risk: Risk | null): number | null {
  if (!risk || risk.network === 'bogon' || Object.values(risk.flags).includes(null)) return null
  const { hosting, vpn, proxy, tor, spamhaus, abuse } = risk.flags
  const anonymity = Math.max(tor ? 60 : 0, vpn || proxy ? 35 : 0, risk.relay ? 15 : 0)
  const reputation = spamhaus ? 55 : abuse ? 45 : 0
  return Math.max(0, 100 - (hosting ? 20 : 0) - anonymity - reputation)
}

export async function lookupIp(input: string, signal?: AbortSignal, onCurrentIp?: (ip: string) => void): Promise<IpReport> {
  const target = input.trim() ? normalizeIp(input) : ''
  if (target === null) throw new Error('请输入单个有效的 IPv4 或 IPv6 地址。')

  const trace = target ? null : await request(NET_COFFEE + '/cdn-cgi/trace', (response) => response.text(), signal)
  let ip = target || responseIp(/^ip=(.+)$/m.exec(trace ?? '')?.[1]) || ''
  const geoRequest = loadGeo(ip, signal)
  if (!ip) {
    const geo = await geoRequest
    const fallback = geo ? null : await request(IP_URL, readJson, signal)
    ip = geo?.ip ?? responseIp(fallback?.ip) ?? ''
    if (!ip) throw new Error('无法识别当前公网出口。请检查网络后重试，或手动输入 IP。')
  }
  if (!target && !signal?.aborted) onCurrentIp?.(ip)

  const [geo, { risk, listed }, data] = await Promise.all([
    geoRequest,
    loadRisk(ip, signal),
    fetchIpJson(NET_COFFEE + '/api/ip/lookup/' + encodeURIComponent(ip), signal, undefined, 11_000),
  ])
  const reference = data && responseIp(data.ip) === ip && number(data.trust_score) !== undefined ? data : null
  if (!geo && !risk && listed === null && !reference && target) {
    throw new Error('查询服务暂时不可用，或该地址没有可用记录。请稍后重试。')
  }
  return { ip, geo, risk, listed, score: purityScore(risk), reference }
}
