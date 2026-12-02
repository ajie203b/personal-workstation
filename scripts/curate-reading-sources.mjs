/**
 * 自动化「黄金免费全本源」筛选脚本。
 *
 * 用法：
 *   node scripts/curate-reading-sources.mjs [--limit=80] [--concurrency=24] [extra-pack.json ...]
 *
 * 流程：
 * 1. 拉取社区持续维护的免费书源包（XIU2 / AOAOSTAR / yuedu520 / yckceo 等）及可选本地 JSON；
 * 2. 通过 Kairos v2 解析器自动过滤商业付费站、需登录源、JS 扩展源并去重；
 * 3. 使用与客户端完全一致的 `probeReadingSource` 执行「搜索 → 多页目录校验 → 首/中/尾三点全分页正文抽检」；
 * 4. 仅保留免费、尾章完整、非反爬/非转码的高分高速源，写入 `src/lib/readingPacks/verified.json`。
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { JSDOM } from 'jsdom'
import { createServer } from 'vite'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(__dirname, '..')
const OUTPUT_PATH = path.join(ROOT, 'src/lib/readingPacks/verified.json')
const LEGACY_PACK = path.join(ROOT, 'src/lib/readingPacks/b778fe6b.json')

const CHROME_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36'

const REMOTE_FEEDS = [
  {
    name: '源仓库 2026 无18+合集(1340)',
    urls: ['https://www.yckceo.com/yuedu/shuyuans/json/id/1340.json'],
  },
  {
    name: '源仓库 2026 校验400+(1336)',
    urls: ['https://www.yckceo.com/yuedu/shuyuans/json/id/1336.json'],
  },
  {
    name: '源仓库 26.10.15全校验(1316)',
    urls: ['https://www.yckceo.com/yuedu/shuyuans/json/id/1316.json'],
  },
  {
    name: '源仓库 2026 验证2遍(1325)',
    urls: ['https://www.yckceo.com/yuedu/shuyuans/json/id/1325.json'],
  },
  {
    name: '源仓库 2026 超级精选(1335)',
    urls: ['https://www.yckceo.com/yuedu/shuyuans/json/id/1335.json'],
  },
  {
    name: '源仓库 2026 墨辰7.5(1331)',
    urls: ['https://www.yckceo.com/yuedu/shuyuans/json/id/1331.json'],
  },
  {
    name: '源仓库 得奇速读谷书海阁(1320)',
    urls: ['https://www.yckceo.com/yuedu/shuyuans/json/id/1320.json'],
  },
  {
    name: 'XIU2 自用精品',
    urls: ['https://yuedu.xiu2.xyz/shuyuan', 'https://bitbucket.org/xiu2/yuedu/raw/master/shuyuan'],
  },
  {
    name: 'AOAOSTAR 聚合',
    urls: ['https://jihulab.com/aoaostar/legado/-/raw/release/cache/3fc2c64c5489c491de6284dca2c2dfce7f551bc9.json'],
  },
  {
    name: 'yuedu520 精选',
    urls: [
      'https://gcore.jsdelivr.net/gh/yuedu520/yuedu/250415.json',
      'https://raw.githubusercontent.com/yuedu520/yuedu/main/250415.json',
    ],
  },
  {
    name: 'yuedu520 新手全量',
    urls: [
      'https://gcore.jsdelivr.net/gh/yuedu520/yuedu/250422.json',
      'https://raw.githubusercontent.com/yuedu520/yuedu/main/250422.json',
    ],
  },
]

const args = process.argv.slice(2)
const numArg = (prefix, fallback) => {
  const hit = args.find(a => a.startsWith(prefix))
  if (!hit) return fallback
  const n = Number(hit.slice(prefix.length))
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : fallback
}
const TARGET_LIMIT = numArg('--limit=', 60)
const CONCURRENCY = numArg('--concurrency=', 24)
const MAX_CANDIDATES = numArg('--max-probe=', 500)
const EXTRA_FILES = args.filter(a => !a.startsWith('--'))

// 注入 JSDOM 环境（供 readingRules.ts 的 DOM / XPath 引擎使用）
const dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'https://localhost/' })
globalThis.window = dom.window
globalThis.document = dom.window.document
globalThis.Node = dom.window.Node
globalThis.Element = dom.window.Element
globalThis.XPathResult = dom.window.XPathResult

// 为 Node fetch 补上与原生插件一致的浏览器 UA 与语言头，避免纯 Node UA 触发误拦截
const nativeFetch = globalThis.fetch.bind(globalThis)
globalThis.fetch = (input, init = {}) => {
  const headers = new Headers(init.headers ?? {})
  if (!headers.has('user-agent')) headers.set('user-agent', CHROME_UA)
  if (!headers.has('accept')) headers.set('accept', 'text/html,application/xhtml+xml,application/json,*/*;q=0.8')
  if (!headers.has('accept-language')) headers.set('accept-language', 'zh-CN,zh;q=0.9')
  return nativeFetch(input, { ...init, headers })
}

async function fetchJsonWithFallback(urls, timeoutMs = 15_000) {
  let lastErr
  for (const url of urls) {
    const ctrl = new AbortController()
    const timer = setTimeout(() => ctrl.abort(new Error('timeout')), timeoutMs)
    try {
      const res = await nativeFetch(url, {
        signal: ctrl.signal,
        headers: { 'user-agent': CHROME_UA, accept: 'application/json,text/plain,*/*' },
      })
      if (!res.ok) throw new Error(`HTTP ${res.status}`)
      const text = (await res.text()).replace(/^\uFEFF/, '').trim()
      return JSON.parse(text)
    } catch (err) {
      lastErr = err
    } finally {
      clearTimeout(timer)
    }
  }
  throw lastErr
}

async function fetchRecentYckceoSources(pages = 6) {
  const ids = new Set()
  for (let p = 1; p <= pages; p++) {
    try {
      const url = p === 1
        ? 'https://www.yckceo.com/yuedu/shuyuan/index.html'
        : `https://www.yckceo.com/yuedu/shuyuan/index.html?page=${p}`
      const ctrl = new AbortController()
      const timer = setTimeout(() => ctrl.abort(), 10_000)
      const res = await nativeFetch(url, { signal: ctrl.signal, headers: { 'user-agent': CHROME_UA } })
      clearTimeout(timer)
      if (!res.ok) break
      const html = await res.text()
      for (const m of html.matchAll(/\/yuedu\/shuyuan\/content\/id\/(\d{1,12})\.html/g)) {
        ids.add(m[1])
      }
    } catch { break }
  }
  const rows = []
  const list = [...ids]
  let idx = 0
  const worker = async () => {
    while (idx < list.length) {
      const id = list[idx++]
      try {
        const raw = await fetchJsonWithFallback([`https://www.yckceo.com/yuedu/shuyuan/json/id/${id}.json`], 8_000)
        if (Array.isArray(raw)) rows.push(...raw)
        else if (raw && typeof raw === 'object') rows.push(raw)
      } catch { /* skip broken id */ }
    }
  }
  await Promise.all(Array.from({ length: 8 }, worker))
  return rows
}

async function main() {
  const vite = await createServer({
    root: ROOT,
    logLevel: 'error',
    server: { middlewareMode: true, hmr: false },
    optimizeDeps: { noDiscovery: true },
  })
  try {
    const { parseReadingPack, mergeReadingSources, readingSourceId } = await vite.ssrLoadModule('/src/lib/readingSources.ts')
    const { probeReadingSource } = await vite.ssrLoadModule('/src/lib/readingRules.ts')
    const { readingSourceQuality } = await vite.ssrLoadModule('/src/lib/readingSourceQuality.ts')

    const collected = []
    let totalRaw = 0
    let totalBlockedPaid = 0

    for (const feed of REMOTE_FEEDS) {
      try {
        const raw = await fetchJsonWithFallback(feed.urls)
        const parsed = parseReadingPack(raw)
        totalRaw += parsed.total
        totalBlockedPaid += parsed.blockedPaid ?? 0
        collected.push(...parsed.sources)
        console.log(`[拉取成功] ${feed.name}: 原始 ${parsed.total} → 兼容免费 ${parsed.sources.length}（拦截付费 ${parsed.blockedPaid ?? 0}）`)
      } catch (err) {
        console.log(`[拉取跳过] ${feed.name}: ${err instanceof Error ? err.message : String(err)}`)
      }
    }

    try {
      const recentYck = await fetchRecentYckceoSources(6)
      if (recentYck.length) {
        const parsed = parseReadingPack(recentYck)
        totalRaw += parsed.total
        totalBlockedPaid += parsed.blockedPaid ?? 0
        collected.push(...parsed.sources)
        console.log(`[拉取成功] 源仓库最新6页: 原始 ${parsed.total} → 兼容免费 ${parsed.sources.length}（拦截付费 ${parsed.blockedPaid ?? 0}）`)
      }
    } catch (err) {
      console.log(`[拉取跳过] 源仓库最新6页: ${err instanceof Error ? err.message : String(err)}`)
    }

    const localFiles = [...EXTRA_FILES]
    if (fs.existsSync(LEGACY_PACK)) localFiles.push(LEGACY_PACK)
    if (fs.existsSync(OUTPUT_PATH)) localFiles.push(OUTPUT_PATH)
    for (const filePath of localFiles) {
      try {
        const abs = path.isAbsolute(filePath) ? filePath : path.resolve(ROOT, filePath)
        const raw = JSON.parse(fs.readFileSync(abs, 'utf8'))
        const parsed = parseReadingPack(raw)
        totalRaw += parsed.total
        totalBlockedPaid += parsed.blockedPaid ?? 0
        collected.push(...parsed.sources)
        console.log(`[本地读取] ${path.basename(abs)}: 原始 ${parsed.total} → 兼容免费 ${parsed.sources.length}`)
      } catch (err) {
        console.log(`[本地跳过] ${filePath}: ${err instanceof Error ? err.message : String(err)}`)
      }
    }

    const merged = mergeReadingSources(collected)
      .filter(s => s.enabled !== false)
      .sort((a, b) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0))

    // 每个域名最多取最新 2 条规则参与实测，避免重复浪费并发
    const perHostCount = new Map()
    const candidates = []
    for (const src of merged) {
      const host = new URL(src.base).hostname.replace(/^www\./, '')
      const count = perHostCount.get(host) ?? 0
      if (count >= 2) continue
      perHostCount.set(host, count + 1)
      candidates.push(src)
      if (candidates.length >= MAX_CANDIDATES) break
    }

    console.log(`\n去重后共 ${merged.length} 条免费兼容规则，本次实测前 ${candidates.length} 条（目标精选 ${TARGET_LIMIT} 条，并发 ${CONCURRENCY}）...\n`)

    const verified = []
    const failureStats = new Map()
    let tested = 0
    let cursor = 0

    const worker = async () => {
      while (cursor < candidates.length && verified.length < TARGET_LIMIT) {
        const source = candidates[cursor++]
        const ctrl = new AbortController()
        const timer = setTimeout(() => ctrl.abort(new Error('单源探测超时')), 18_000)
        try {
          const result = await probeReadingSource(source, ctrl.signal, async () => {})
          tested++
          if (result.state === 'available'
            && result.tailVerified
            && (result.loadedChapterCount ?? 0) >= 10
            && (result.contentLength ?? 0) >= 180) {
            const q = readingSourceQuality(result, true)
            if (q.score >= 55) {
              verified.push({ source, result, score: q.score })
              console.log(
                `  ✓ [${verified.length}/${TARGET_LIMIT}] ${source.name} (${new URL(source.base).hostname}) ` +
                `score=${q.score} latency=${result.latencyMs}ms ch=${result.loadedChapterCount} avgWords=${result.contentLength}`,
              )
            }
          } else {
            const key = result.state === 'available' ? 'low_quality' : `${result.stage}:${result.kind}`
            failureStats.set(key, (failureStats.get(key) ?? 0) + 1)
          }
        } catch (err) {
          tested++
          const msg = err instanceof Error ? err.message : String(err)
          const key = msg.includes('超时') ? 'timeout' : 'error'
          failureStats.set(key, (failureStats.get(key) ?? 0) + 1)
        } finally {
          clearTimeout(timer)
        }
        if (tested % 50 === 0) {
          console.log(`... 进度 ${tested}/${candidates.length}，已通过三点免费全本验真 ${verified.length} 条`)
        }
      }
    }

    await Promise.all(Array.from({ length: Math.min(CONCURRENCY, candidates.length) }, worker))

    // 同域名只保留得分最高、速度最快的 1 条规则
    const byHost = new Map()
    for (const entry of verified) {
      const host = new URL(entry.source.base).hostname.replace(/^www\./, '')
      const prev = byHost.get(host)
      if (!prev || entry.score > prev.score || (entry.score === prev.score && entry.result.latencyMs < prev.result.latencyMs)) {
        byHost.set(host, entry)
      }
    }

    const ADULT_FILTER_RE = /(?:🔞|肉书屋|肉文|污书屋|欲望社|御书屋|bl书阁|耽美|rou[a-z]*wu|yuwangshe|blshuge|blxsw|3322t|xyuzhaiwu|miaoquan2016|yswnovel|yushuwu|yeshuyuan)/i
    const cleanSourceName = name =>
      name
        .replace(/[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}\uFE0F]/gu, '')
        .replace(/\([^)]*\)\d{6,8}/g, '')
        .replace(/\[分页\]/g, '')
        .replace(/（优\+{1,}）/g, '')
        .replace(/[①-⑳]/g, '')
        .replace(/#+\d*$/g, '')
        .replace(/\s+/g, ' ')
        .trim()

const finalEntries = [...byHost.values()]
  .filter(({ source }) => !ADULT_FILTER_RE.test(source.name) && !ADULT_FILTER_RE.test(source.base))
  .sort((a, b) => b.score - a.score || a.result.latencyMs - b.result.latencyMs)
  .slice(0, TARGET_LIMIT)
  .map(({ source }) => ({
    ...source,
    id: readingSourceId(source),
    name: cleanSourceName(source.name) || new URL(source.base).hostname,
    group: '黄金免费精选',
    curated: true,
    enabled: true,
    updatedAt: Date.now(),
  }))

    console.log('\n===== 筛选汇总 =====')
    console.log(`原始扫描: ${totalRaw} | 拦截付费源: ${totalBlockedPaid} | 实测: ${tested} | 最终精选去重: ${finalEntries.length}`)
    console.log('淘汰原因分布:', Object.fromEntries([...failureStats.entries()].sort((a, b) => b[1] - a[1]).slice(0, 12)))

    if (finalEntries.length > 0) {
      fs.writeFileSync(OUTPUT_PATH, JSON.stringify(finalEntries, null, 2) + '\n', 'utf8')
      console.log(`\n已写入 ${finalEntries.length} 条实测黄金免费源到 ${OUTPUT_PATH}`)
    } else {
      console.error('\n未筛出可用免费源，未覆盖现有 verified.json（请检查当前网络环境或补充候选书源包）。')
      process.exitCode = 1
    }
  } finally {
    await vite.close()
  }
  process.exit(process.exitCode ?? 0)
}

await main()
