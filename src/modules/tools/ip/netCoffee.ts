import { fetchIpJson, NET_COFFEE, normalizeIp, type IpReport } from './ipLookup'

type Data = Record<string, unknown>

export function textField(value: unknown) {
  return typeof value === 'string' && value.trim() ? value.trim() : undefined
}

export function numberField(value: unknown) {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined
}

export function recordField(value: unknown): Data {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Data : {}
}

export function tableField(value: unknown) {
  return Array.isArray(value) ? value.map(recordField) : []
}

export function sourceScore(data: IpReport['reference']) {
  const score = numberField(data?.trust_score)
  return score !== undefined && score >= 0 && score <= 100 ? score : null
}

export function scoreTier(score: number) {
  if (score >= 95) return '极度纯净'
  if (score >= 80) return '纯净'
  if (score >= 50) return '良好'
  if (score >= 25) return '中性'
  return '可疑'
}

const SCENES = [
  { label: 'TikTok', blocked: ['CN', 'HK', 'IN', 'IR', 'AF', 'KP', 'JO', 'SO', 'SN', 'KG', 'UZ'], partial: [] },
  { label: '社媒运营', blocked: ['CN', 'IR', 'KP', 'TM'], partial: ['RU', 'MM'] },
  { label: 'AI 应用', blocked: ['CN', 'RU', 'BY', 'IR', 'KP', 'CU', 'SY', 'AF'], partial: ['HK', 'MO', 'VE', 'MM'] },
]

export function sceneRatings(data: Data) {
  const score = sourceScore(data)
  if (score === null || data.is_public_service === true || String(data.ip).includes(':')) return []
  const country = textField(data.countryCode)?.toUpperCase() ?? ''
  const registered = textField(data.registered_country_code)?.toUpperCase()
  const hosting = data.is_datacenter === true || data.company_type === 'hosting' || ['hosting', 'cdn'].includes(String(data.asn_kind))
  const crawler = data.is_crawler === true
  const anonymous = [data.is_proxy, data.is_vpn, data.is_tor].includes(true)
  const abusing = data.is_abuser === true
  const intelligence = recordField(data.intelligence)
  const rawAbuse = Number.parseFloat(String(intelligence.abuser_score_raw ?? data.abuser_score))
  const level = String(intelligence.abuser_level ?? '').toLowerCase()
  const abusePenalty = Number.isFinite(rawAbuse)
    ? rawAbuse > 0.05 ? 2 : rawAbuse > 0.025 ? 1 : rawAbuse > 0.01 ? 0.5 : 0
    : ['high', 'very_high', 'veryhigh'].includes(level) ? 2 : level === 'elevated' ? 1 : 0
  const trap = Number(intelligence.rep_threat || intelligence.httpbl_threat)
  const trapPenalty = Number.isFinite(trap) && trap > 0 ? trap <= 25 ? 1 : 2 : 0
  const cap = abusing || anonymous || crawler || abusePenalty > 0 || trapPenalty > 0 ? 9 : 10
  let base = Math.round(score / 10) - abusePenalty - trapPenalty
  if (country && registered) base += country === registered ? 0.5 : -1
  if (!hosting && !crawler) base += 0.5
  if (data.company_type === 'business') base -= 0.5
  if (crawler) base -= 0.5
  return SCENES.map(({ label, blocked, partial }, index) => {
    if (blocked.includes(country)) return { label, score: 0, verdict: '地区不可用' }
    const isAi = index === 2
    const penalties = (hosting ? isAi ? 2 : 3 : 0)
      + (anonymous ? isAi ? 2 : 3 : 0)
      + (abusing ? isAi ? 0.5 : 1 : 0)
    const limited = partial.includes(country)
    const score = Math.max(0, Math.min(limited ? 5 : cap, Math.round(base - penalties)))
    const verdict = limited ? '部分可用' : score >= 10 ? '极佳' : score >= 8 ? '推荐'
      : score >= 5 ? isAi ? '可以尝试' : '可用' : '不推荐'
    return { label, score, verdict }
  })
}

export async function loadNetCoffeeExtras(report: IpReport, signal: AbortSignal) {
  const ip = encodeURIComponent(report.ip)
  const asn = numberField(report.reference?.asn)
  const root = NET_COFFEE + '/api/ipv2/'
  const query = (path: string) => fetchIpJson(root + path, signal, undefined, 12_000)
  const [traffic, dnsbl, heat, bgp, companies] = await Promise.all([
    asn ? query('radar/' + asn) : null,
    query('dnsbl/' + ip),
    query('heat/' + ip),
    query('bgp/' + ip),
    asn ? query('asncos/' + asn) : null,
  ])
  let domains = tableField(report.reference?.related_domains)
  for (let retry = 0; domains.length === 0 && retry < 4 && !signal.aborted; retry++) {
    const response = await fetchIpJson(NET_COFFEE + '/api/ip/related/' + ip, signal)
    domains = tableField(response?.related_domains)
    if (response?.pending !== true || domains.length > 0) break
    await new Promise<void>((resolve) => setTimeout(resolve, 1500))
  }
  return { traffic, dnsbl, heat, bgp, companies, domains }
}

export type NetCoffeeExtras = Awaited<ReturnType<typeof loadNetCoffeeExtras>>

export function neighboringIp(value: unknown) {
  const ip = textField(value)
  return ip ? normalizeIp(ip) : null
}
