import { afterEach, describe, expect, it, vi } from 'vitest'
import { lookupIp, normalizeIp } from './ipLookup'

const geo = {
  ip: '8.8.8.8', success: true, country: 'United States', city: 'San Jose',
  connection: { asn: 15169, isp: 'Google LLC' },
}

const risk = {
  ip: '8.8.8.8', classification: 'hosting', asn: { number: 15169 },
  signals: {
    bogon: false, hosting: true, cloud: true, proxy: false, vpnasn: false,
    tor: false, spamhaus: false, sfs_listed: false, sfs_toxic: false,
  },
}

afterEach(() => vi.unstubAllGlobals())

describe('IP 出口检测', () => {
  it('只接受单个 IP，并统一 IPv6 的写法用于比对来源', () => {
    expect(normalizeIp(' 2606:4700:4700:0000:0:0:0:1111 ')).toBe('2606:4700:4700::1111')
    expect(normalizeIp('8.8.8.8')).toBe('8.8.8.8')
    for (const invalid of ['8.8.8.8/24', '8.8.8.8:80', '08.8.8.8', '1.2.3.999', 'example.com', '[::1]:80', '1::2::3', 'fe80::1%eth0']) {
      expect(normalizeIp(invalid)).toBeNull()
    }
  })

  it('留空时获取当前出口，并将同一个地址交给风险来源', async () => {
    const fetchIp = vi.fn(async (url: string) => Response.json(url.startsWith('https://ipwho.is/') ? geo : risk))
    vi.stubGlobal('fetch', fetchIp)

    const result = await lookupIp('')
    expect(fetchIp.mock.calls.map(([url]) => url)).toEqual([
      'https://ip.net.coffee/cdn-cgi/trace', 'https://ipwho.is/',
      'https://blackbox.ipinfo.app/api/v3beta/8.8.8.8', 'https://ip.net.coffee/api/ip/lookup/8.8.8.8',
    ])
    expect(result).toMatchObject({ ip: '8.8.8.8', geo: { city: 'San Jose' }, risk: { network: 'hosting' }, score: 80 })
  })

  it('当前出口优先使用原站观测的 IP，同时接收原站真实分值', async () => {
    const fetchIp = vi.fn(async (url: string) => {
      if (url.endsWith('/cdn-cgi/trace')) return new Response('fl=123\nip=8.8.8.8\n')
      if (url.startsWith('https://ipwho.is/')) return Response.json(geo)
      return Response.json(url.includes('/api/ip/lookup/') ? { ip: geo.ip, trust_score: 63 } : risk)
    })
    vi.stubGlobal('fetch', fetchIp)
    const result = await lookupIp('')
    expect(result.reference).toMatchObject({ trust_score: 63 })
    expect(fetchIp.mock.calls.map(([url]) => url)).toContain('https://ipwho.is/8.8.8.8')
  })

  it('在详细报告返回前通知当前出口，指定 IP 查询时不通知', async () => {
    const onCurrentIp = vi.fn()
    let finishReport!: (response: Response) => void
    const pendingReport = new Promise<Response>((resolve) => { finishReport = resolve })
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      if (url.endsWith('/cdn-cgi/trace')) return new Response('ip=8.8.8.8\n')
      if (url.startsWith('https://ipwho.is/')) return Response.json(geo)
      return url.includes('/api/ip/lookup/') ? pendingReport : Response.json(risk)
    }))

    const lookup = lookupIp('', undefined, onCurrentIp)
    try {
      await vi.waitFor(() => expect(onCurrentIp).toHaveBeenCalledExactlyOnceWith('8.8.8.8'))
    } finally {
      finishReport(Response.json({ ip: geo.ip, trust_score: 63 }))
      await lookup
    }
    await lookupIp('8.8.8.8', undefined, onCurrentIp)
    expect(onCurrentIp).toHaveBeenCalledTimes(1)
  })

  it('风险来源缺字段时保留未知项，不给出高分', async () => {
    vi.stubGlobal('fetch', vi.fn(async (url: string) => Response.json(url.startsWith('https://ipwho.is/')
      ? geo
      : { ...risk, signals: { hosting: true } })))

    const result = await lookupIp('8.8.8.8')
    expect(result.risk?.flags.proxy).toBeNull()
    expect(result.risk?.flags.hosting).toBe(true)
    expect(result.score).toBeNull()
  })

  it('详细接口失败时保留归属和基础名单结果', async () => {
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      if (url.startsWith('https://ipwho.is/')) return Response.json(geo)
      return url.includes('/v1/') ? new Response('Y') : new Response('', { status: 503 })
    }))

    const result = await lookupIp('8.8.8.8')
    expect(result).toMatchObject({ geo: { asn: 15169 }, risk: null, listed: true, score: null })
  })

  it('当前 IP 识别优先来源失败后，使用备用出口地址继续检测', async () => {
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      if (url.startsWith('https://ipwho.is/') || url.startsWith('https://api.ipapi.is/')) return new Response('', { status: 429 })
      return Response.json(url.startsWith('https://api64.ipify.org/') ? { ip: geo.ip } : risk)
    }))

    await expect(lookupIp('')).resolves.toMatchObject({ ip: geo.ip, geo: null, score: 80 })
  })

  it('归属来源限流时，用备用来源查询同一地址并解析 ASN', async () => {
    const fetchIp = vi.fn(async (url: string) => {
      if (url.startsWith('https://ipwho.is/')) return new Response('', { status: 429 })
      return Response.json(url.startsWith('https://api.ipapi.is/')
        ? { ip: geo.ip, asn: 'AS15169 Google LLC', company: 'Google LLC' }
        : risk)
    })
    vi.stubGlobal('fetch', fetchIp)

    await expect(lookupIp(geo.ip)).resolves.toMatchObject({
      geo: { ip: geo.ip, source: 'ipapi.is', asn: 15169, isp: 'Google LLC' },
      score: 80,
    })
    expect(fetchIp.mock.calls.map(([url]) => url)).toContain('https://api.ipapi.is/?q=8.8.8.8')
  })
})
