import type {
  LegadoRequestSpec,
  ParsedImportCandidate,
  RssCompatStatus,
  RssSource,
  RssSourceKind,
  RssSourceRules,
  SortCategory,
} from './types'

const MAX_IMPORT_ITEMS = 500
const MAX_SCRIPT_CHARS = 128_000

const RHINO_ONLY_PATTERNS: Array<{ re: RegExp; label: string }> = [
  { re: /\bPackages\./, label: '调用 Java Packages 反射接口' },
  { re: /\borg\.jsoup\b/i, label: '依赖 Rhino 端 org.jsoup' },
  { re: /\bjava\.(?:webview|ajax|get|post|connect|startBrowser|startBrowserAwait|toast|log|put|cookie)\b/, label: '调用 Legado 专有 java.* 脚本接口' },
  { re: /\bsource\.(?:getLoginInfo|getVariable|setVariable|putLoginHeader)\b/, label: '依赖 Legado 专有登录态变量接口' },
  { re: /\bcache\.(?:get|put)\b/, label: '依赖 Legado 专有缓存脚本接口' },
]

const SCRIPT_RISK_PATTERNS: Array<{ re: RegExp; label: string }> = [
  { re: /<script[^>]+src\s*=/i, label: '加载外部远程脚本' },
  { re: /\beval\s*\(|\bnew\s+Function\s*\(/, label: '包含动态 eval/Function 执行' },
  { re: /\bdocument\.cookie\b|\blocalStorage\b|\bsessionStorage\b/, label: '脚本访问页面 Cookie 或本地存储' },
  { re: /\bfetch\s*\(|\bXMLHttpRequest\b|\bnavigator\.sendBeacon\b/, label: '脚本主动发起外部网络请求' },
]

function str(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined
  const trimmed = value.trim()
  return trimmed.length > 0 ? trimmed : undefined
}

function ruleObject(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {}
}

function bool(value: unknown, fallback: boolean): boolean {
  if (typeof value === 'boolean') return value
  if (typeof value === 'number') return value !== 0
  if (typeof value === 'string') {
    const v = value.trim().toLowerCase()
    if (v === 'true' || v === '1') return true
    if (v === 'false' || v === '0') return false
  }
  return fallback
}

/** 清理 Legado 源 URL 常见的后缀配置 `,{"method":...}`、前导 `//`、无协议头裸域名与分页模板 */
function cleanLegadoUrlCandidate(raw: string): string {
  let s = raw.trim().replace(/^[\uFEFF\s]+/, '')
  // 去掉 Legado URL 末尾附带的请求选项 JSON：https://a.com/x,{"headers":...}
  const optIdx = s.search(/,\s*\{/)
  if (optIdx > 0) s = s.slice(0, optIdx).trim()
  // 展开 Legado 常见分页模板变量到第 1 页
  s = s
    .replace(/<[^<>]*\{\{[^}]*page[^}]*\}\}[^<>]*>/gi, '')
    .replace(/\{\{\s*page\s*-\s*1\s*\}\}/gi, '0')
    .replace(/\{\{\s*page\s*\}\}/gi, '1')
    .replace(/\{\{[^}]*\bpage\b[^}]*\}\}/gi, '')
  // 去掉剩余行尾注释或多余换行
  s = s.split(/[\r\n]/)[0]?.trim() ?? ''
  if (s.startsWith('//')) s = `https:${s}`
  if (s && !/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(s) && /^[a-zA-Z0-9-]+(?:\.[a-zA-Z0-9-]+)+(?:[:/]|$)/.test(s)) {
    s = `https://${s}`
  }
  return s
}

export function normalizeHttpUrl(raw: string): string | null {
  const cleaned = cleanLegadoUrlCandidate(raw)
  if (!cleaned) return null
  try {
    const u = new URL(cleaned)
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return null
    if (u.username || u.password) return null
    return u.toString()
  } catch {
    return null
  }
}

/** 从 legado://import/rssSource?src=... 或 legado://import/bookSource?src=... 提取合法源地址 */
export function parseLegadoImportLink(raw: string): string | null {
  const trimmed = raw.trim()
  if (!/^(?:legado|yuedu):\/\//i.test(trimmed)) return null
  try {
    const u = new URL(trimmed)
    const host = u.hostname.toLowerCase()
    const path = u.pathname.toLowerCase()
    if (host !== 'import' && !path.includes('source') && !path.includes('import')) return null
    const src = u.searchParams.get('src') ?? u.searchParams.get('url')
    if (!src) return null
    return normalizeHttpUrl(src)
  } catch {
    return null
  }
}

/** 解析 header JSON，提取安全请求头（过滤掉不应同步的敏感 cookie/authorization） */
export function parseSafeHeaders(headerJson?: string): Record<string, string> {
  if (!headerJson?.trim()) return {}
  try {
    const parsed = JSON.parse(headerJson) as unknown
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {}
    const out: Record<string, string> = {}
    for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) {
      if (typeof v !== 'string') continue
      const key = k.trim()
      const lower = key.toLowerCase()
      if (!key || lower === 'cookie' || lower === 'authorization' || lower === 'host' || lower === 'content-length') continue
      if (/^[\x21-\x7e]+$/.test(key) && v.length <= 1024 && !/[\r\n]/.test(v)) {
        out[key] = v
      }
    }
    return out
  } catch {
    return {}
  }
}

export function extractUserAgent(headerJson?: string): string | undefined {
  const headers = parseSafeHeaders(headerJson)
  for (const [k, v] of Object.entries(headers)) {
    if (k.toLowerCase() === 'user-agent') return v
  }
  return undefined
}

/** 展开 Legado 常见分页模板变量（`<第一页,第N页>` / `{{page}}` / `{{page-1}}` / `{{page == 1 ? 'a' : 'b' + page}}`） */
export function expandPageTemplate(raw: string, page = 1): string {
  const safePage = Math.max(1, Math.floor(page))
  return raw
    .replace(/<([^<>]*),([^<>]*)>/g, (full, firstPart: string, nextPart: string) => {
      if (!/\{\{[^}]*\bpage\b/i.test(firstPart) && !/\{\{[^}]*\bpage\b/i.test(nextPart)) return full
      return safePage <= 1 ? firstPart : nextPart
    })
    .replace(
      /\{\{\s*page\s*={2,3}\s*1\s*\?\s*(['"])([^'"]*)\1\s*:\s*(['"])([^'"]*)\3\s*\+\s*page\s*\}\}/gi,
      (_, _q1: string, firstVal: string, _q2: string, prefix: string) => (safePage <= 1 ? firstVal : `${prefix}${safePage}`),
    )
    .replace(
      /\{\{\s*page\s*!={1,2}\s*1\s*\?\s*(['"])([^'"]*)\1\s*\+\s*page\s*:\s*(['"])([^'"]*)\3\s*\}\}/gi,
      (_, _q1: string, prefix: string, _q2: string, firstVal: string) => (safePage <= 1 ? firstVal : `${prefix}${safePage}`),
    )
    .replace(/\{\{\s*page\s*-\s*1\s*\}\}/gi, String(Math.max(0, safePage - 1)))
    .replace(/\{\{\s*page\s*\}\}/gi, String(safePage))
}

/** 允许公网 http(s) 图标或安全内联 data:image/* 图标（如 AI风月自带的 SVG 图标） */
export function normalizeIconUrl(raw?: string): string | undefined {
  if (!raw?.trim()) return undefined
  const trimmed = raw.trim()
  if (/^data:image\/(?:png|jpeg|jpg|webp|gif|svg\+xml);base64,[A-Za-z0-9+/=\s]+$/i.test(trimmed) && trimmed.length <= 120_000) {
    return trimmed
  }
  return normalizeHttpUrl(trimmed) ?? undefined
}

function bytesToHex(bytes: Uint8Array): string {
  let out = ''
  for (const b of bytes) out += b.toString(16).padStart(2, '0')
  return out
}

function decodeDataUrl(raw: string, dataType?: number): string {
  const comma = raw.indexOf(',')
  if (comma < 0) return ''
  const meta = raw.slice(5, comma).toLowerCase()
  const payload = raw.slice(comma + 1)
  let bytes: Uint8Array
  if (meta.includes(';base64')) {
    try {
      const bin = atob(payload.replace(/\s+/g, ''))
      bytes = Uint8Array.from(bin, (c) => c.charCodeAt(0))
    } catch {
      return ''
    }
  } else {
    try {
      bytes = new TextEncoder().encode(decodeURIComponent(payload))
    } catch {
      bytes = new TextEncoder().encode(payload)
    }
  }
  if (dataType === 0) return bytesToHex(bytes)
  return new TextDecoder('utf-8').decode(bytes)
}

/**
 * 解析 Legado 请求串：
 * 1) `https://api.example.com/list,{"method":"POST","body":"page={{page}}","headers":{...}}`
 * 2) `data:;base64,MA==,{"type":0}`（纯本地数据分类）
 */
export function parseLegadoRequestSpec(
  rawSpec: string,
  baseUrl: string,
  page = 1,
): LegadoRequestSpec | null {
  const expanded = expandPageTemplate(rawSpec.trim(), page)
  if (!expanded) return null

  let urlPart = expanded
  let method: 'GET' | 'POST' = 'GET'
  let body: string | undefined
  let headers: Record<string, string> | undefined
  let dataType: number | undefined

  const optIdx = expanded.search(/,\s*\{/)
  if (optIdx > 0) {
    urlPart = expanded.slice(0, optIdx).trim()
    const optStr = expanded.slice(optIdx + 1).trim()
    try {
      // 兼容单引号 JS 风格对象如 `{'webView': true}`
      const jsonReady = optStr.replace(/'([^'\\]*(?:\\.[^'\\]*)*)'/g, (_, inner: string) =>
        `"${inner.replace(/"/g, '\\"')}"`)
      let opt: Record<string, unknown>
      try { opt = JSON.parse(optStr) } catch { opt = JSON.parse(jsonReady) }
      if (typeof opt.method === 'string' && opt.method.trim().toUpperCase() === 'POST') {
        method = 'POST'
      }
      if (typeof opt.type === 'number') {
        dataType = opt.type
      }
      if (typeof opt.body === 'string') {
        body = expandPageTemplate(opt.body, page)
      } else if (opt.body && typeof opt.body === 'object') {
        body = expandPageTemplate(JSON.stringify(opt.body), page)
      }
      if (typeof opt.headers === 'string') {
        headers = parseSafeHeaders(opt.headers)
      } else if (opt.headers && typeof opt.headers === 'object' && !Array.isArray(opt.headers)) {
        headers = parseSafeHeaders(JSON.stringify(opt.headers))
      }
    } catch {
      // 容错：非标准 JSON 选项仅提取基础 URL
    }
  }

  if (/^data:/i.test(urlPart)) {
    return {
      url: urlPart,
      method: 'GET',
      dataType,
      dataPayload: decodeDataUrl(urlPart, dataType),
    }
  }

  try {
    const resolved = new URL(urlPart, baseUrl || undefined)
    if (resolved.protocol !== 'http:' && resolved.protocol !== 'https:') return null
    if (resolved.username || resolved.password) return null
    return { url: resolved.toString(), method, body, headers }
  } catch {
    return null
  }
}

/** 解析 Legado sortUrl（支持 `名称::URL` 按行或 `&&` 分隔，保留 POST 与分页模板） */
export function parseSortUrls(sortUrl: string | undefined, baseUrl: string): SortCategory[] {
  if (!sortUrl?.trim()) return []
  const cleaned = sortUrl.trim()
  if (/^@js:|<js>/i.test(cleaned)) return []
  const out: SortCategory[] = []
  function add(name: string | undefined, rawTarget: string | undefined) {
    if (!name || !rawTarget) return
    const spec = parseLegadoRequestSpec(rawTarget, baseUrl, 1)
    if (spec) out.push({ name, rawUrl: rawTarget, url: spec.url })
  }
  if (cleaned.startsWith('[')) {
    try {
      const entries: unknown = JSON.parse(cleaned)
      if (Array.isArray(entries)) {
        for (const entry of entries) {
          if (entry) add(str(entry.title) ?? str(entry.name), str(entry.url))
        }
      }
    } catch { /* Malformed category list */ }
  } else {
    for (const chunk of cleaned.split(/\r?\n|&&/)) {
      const sep = chunk.indexOf('::')
      if (sep > 0) add(str(chunk.slice(0, sep)), str(chunk.slice(sep + 2)))
      else if (/^(?:https?:\/\/|\/(?!\/))/i.test(chunk.trim())) add('首页', chunk.trim())
    }
  }
  return out
}

export function dedupeKeyFor(url: string, name: string): string {
  const normalizedUrl = normalizeHttpUrl(url)?.replace(/\/+$/, '').toLowerCase() ?? url.trim().toLowerCase()
  return `${normalizedUrl}::${name.trim().toLowerCase()}`
}

function looksLikeFeedUrl(url: string): boolean {
  return /(?:\/(?:rss|feed|atom)(?:\/|$|\.)|\.(?:xml|rss|atom)(?:\?|$))/i.test(url)
}

function extractSourceListFromJson(parsed: unknown, depth = 0): unknown[] {
  if (Array.isArray(parsed)) return parsed
  if (!parsed || typeof parsed !== 'object') return []
  const obj = parsed as Record<string, unknown>
  if (obj.sourceUrl || obj.bookSourceUrl || depth >= 8) return [obj]
  // 兼容源站 API 外层包装（如 { data: [...] } / { list: [...] } / { sources: [...] }）
  for (const key of ['data', 'list', 'sources', 'rssSources', 'bookSources', 'result', 'items']) {
    const nested = obj[key]
    if (Array.isArray(nested)) return nested
    if (nested && typeof nested === 'object' && !Array.isArray(nested)) {
      const inner = extractSourceListFromJson(nested, depth + 1)
      if (inner.some((item) => item && typeof item === 'object' && ('url' in item || 'sourceUrl' in item || 'bookSourceUrl' in item))) return inner
    }
  }
  return [obj]
}

function analyzeRawSource(raw: Record<string, unknown>, originUrl?: string): ParsedImportCandidate | null {
  const isBookSource = !str(raw.sourceUrl) && Boolean(str(raw.bookSourceUrl))
  const rawUrl = str(raw.sourceUrl) ?? str(raw.bookSourceUrl) ?? str(raw.url) ?? str(raw.exploreUrl)
  const categories = raw.sortUrl ?? (isBookSource ? raw.exploreUrl : undefined)
  const sortUrl = Array.isArray(categories) ? JSON.stringify(categories) : str(categories)
  const categoryUrl = parseSortUrls(sortUrl, '').find((cat) => normalizeHttpUrl(cat.url))?.url
  const url = (rawUrl && normalizeHttpUrl(rawUrl)) || categoryUrl
  if (!url) return null

  const name = str(raw.sourceName) ?? str(raw.bookSourceName) ?? str(raw.name) ?? new URL(url).hostname
  const icon = str(raw.sourceIcon) ?? str(raw.icon)
  const safeIcon = normalizeIconUrl(icon)
  const group = str(raw.sourceGroup) ?? str(raw.bookSourceGroup) ?? str(raw.group)
  const comment = str(raw.sourceComment) ?? str(raw.bookSourceComment) ?? str(raw.comment)
  const headerJson = str(raw.header) ?? (raw.header && typeof raw.header === 'object' ? JSON.stringify(raw.header) : str(raw.headerJson))
  const customUa = extractUserAgent(headerJson) ?? str(raw.customUa)
  const rawInjectJs = str(raw.injectJs)
  const injectJs = rawInjectJs && rawInjectJs.length <= MAX_SCRIPT_CHARS ? rawInjectJs : undefined
  const rawJsLib = str(raw.jsLib)
  const jsLib = rawJsLib && rawJsLib.length <= MAX_SCRIPT_CHARS ? rawJsLib : undefined
  const enableJs = bool(raw.enableJs, true)
  const enabled = bool(raw.enabled, true)

  const nested = ruleObject(raw.rules)
  const explore = isBookSource ? ruleObject(raw.ruleExplore) : {}
  const toc = isBookSource ? ruleObject(raw.ruleToc) : {}
  const search = isBookSource ? ruleObject(raw.ruleSearch) : {}
  const rules: RssSourceRules = {
    articles: str(raw.ruleArticles) ?? str(nested.articles) ?? str(explore.bookList) ?? str(search.bookList),
    title: str(raw.ruleTitle) ?? str(nested.title) ?? str(explore.name) ?? str(search.name),
    link: str(raw.ruleLink) ?? str(nested.link) ?? str(explore.bookUrl) ?? str(search.bookUrl),
    pubDate: str(raw.rulePubDate) ?? str(nested.pubDate),
    image: str(raw.ruleImage) ?? str(nested.image) ?? str(explore.coverUrl) ?? str(search.coverUrl),
    description: str(raw.ruleDescription) ?? str(nested.description) ?? str(explore.intro) ?? str(search.intro),
    content: str(raw.ruleContent) ?? str(nested.content) ?? str(ruleObject(raw.ruleContent).content),
    nextUrl: str(raw.ruleNextPage) ?? str(nested.nextUrl),
  }
  if (str(toc.chapterList)) {
    rules.toc = { articles: str(toc.chapterList), title: str(toc.chapterName), link: str(toc.chapterUrl) }
    rules.tocUrl = str(ruleObject(raw.ruleBookInfo).tocUrl)
  }
  const searchUrl = str(raw.searchUrl) ?? str(nested.searchUrl)
  if (searchUrl) {
    rules.searchUrl = searchUrl
  }
  if (str(search.bookList)) {
    rules.search = {
      articles: str(search.bookList),
      title: str(search.name),
      link: str(search.bookUrl),
      image: str(search.coverUrl),
      description: str(search.intro),
    }
  }
  const hasAnyRule = isBookSource ? Boolean(rules.articles && rules.link) : Object.values(rules).some(Boolean)
  const singleUrl = bool(raw.singleUrl, !hasAnyRule && !looksLikeFeedUrl(url))

  const allRuleText = [
    sortUrl,
    str(raw.loginUrl),
    str(raw.loginUi),
    str(raw.loginCheckJs),
    str(raw.jsLib),
    ...Object.values(rules),
  ].filter(Boolean).join('\n')

  const compatNotes: string[] = []
  if (isBookSource && !hasAnyRule) {
    compatNotes.push('未提供可用的发现列表，可打开原网页或尝试自动阅读')
  }

  let rhinoHit = false
  for (const { re, label } of RHINO_ONLY_PATTERNS) {
    if (re.test(allRuleText) || (injectJs && re.test(injectJs))) {
      rhinoHit = true
      compatNotes.push(label)
    }
  }
  if (str(raw.loginUi) || str(raw.loginCheckJs)) {
    compatNotes.push('含 Legado 自定义登录表单，将跳过自动登录脚本')
  }
  if (sortUrl && /^@js:|<js>/i.test(sortUrl)) {
    compatNotes.push('分类规则由 JS 动态生成，将回退主链接')
  }

  const hasJsRule = /@js:|<js>/i.test(allRuleText)
  let compatStatus: RssCompatStatus = 'full'
  if (rhinoHit && hasAnyRule) {
    compatStatus = 'unsupported-script'
  } else if (rhinoHit || hasJsRule || compatNotes.length > 0) {
    compatStatus = 'partial'
  }

  let kind: RssSourceKind
  if ((isBookSource && !hasAnyRule) || (singleUrl && !rules.articles && !rules.content)) {
    kind = 'webview'
  } else if (hasAnyRule) {
    kind = 'rule'
  } else {
    kind = !singleUrl || looksLikeFeedUrl(url) ? 'rss' : 'webview'
  }

  const scriptWarnings: string[] = []
  const hasScript = Boolean(injectJs)
  if (injectJs) {
    for (const { re, label } of SCRIPT_RISK_PATTERNS) {
      if (re.test(injectJs)) scriptWarnings.push(label)
    }
    if (scriptWarnings.length === 0) {
      scriptWarnings.push('包含页面注入脚本（injectJs），默认关闭，可按需开启')
    }
  }

  let rawJson: string | undefined
  try {
    const serialized = JSON.stringify(raw)
    if (serialized.length <= 200_000) rawJson = serialized
  } catch {
    rawJson = undefined
  }

  return {
    source: {
      name,
      url,
      icon: safeIcon,
      group,
      comment,
      enabled,
      kind,
      singleUrl,
      headerJson,
      customUa,
      enableJs,
      injectJs,
      jsLib,
      allowInjectJs: false,
      sortUrl,
      rules: hasAnyRule ? rules : undefined,
      compatStatus,
      compatNotes: compatNotes.length > 0 ? compatNotes : undefined,
      originUrl,
      rawJson,
    },
    hasScript,
    scriptWarnings,
    dedupeKey: dedupeKeyFor(url, name),
  }
}

/** 探测 XML 字符串是否为标准 RSS / Atom Feed 并转为导入候选项 */
export function detectFeedCandidate(xmlText: string, feedUrl: string): ParsedImportCandidate | null {
  const safeUrl = normalizeHttpUrl(feedUrl)
  if (!safeUrl) return null
  const head = xmlText.slice(0, 2048)
  if (!/<(?:rss|feed|rdf:RDF)\b/i.test(head)) return null
  const titleMatch = xmlText.match(/<title(?:\s[^>]*)?>(?:<!\[CDATA\[)?([\s\S]*?)(?:\]\]>)?<\/title>/i)
  const rawTitle = titleMatch?.[1]?.replace(/<[^>]+>/g, '').trim()
  const name = rawTitle || new URL(safeUrl).hostname
  return {
    source: {
      name,
      url: safeUrl,
      enabled: true,
      kind: 'rss',
      singleUrl: false,
      enableJs: false,
      allowInjectJs: false,
      compatStatus: 'full',
      originUrl: safeUrl,
    },
    hasScript: false,
    scriptWarnings: [],
    dedupeKey: dedupeKeyFor(safeUrl, name),
  }
}

/**
 * 解析任意用户输入：
 * 1) Legado 订阅源 / 书源 JSON（数组、单对象或 API 外层包装对象）
 * 2) 标准 RSS / Atom XML
 * 3) 纯单行 http/https 网址（快速建纯净轻应用）
 */
export function parseSubscriptionInput(
  text: string,
  options?: { originUrl?: string; existingSources?: Pick<RssSource, 'id' | 'url' | 'name'>[] },
): { candidates: ParsedImportCandidate[]; skipped: number; error?: string } {
  const trimmed = text.replace(/^\uFEFF/, '').trim()
  if (!trimmed) return { candidates: [], skipped: 0, error: '请输入订阅源 JSON 或网址' }

  const existingMap = new Map<string, string>()
  for (const s of options?.existingSources ?? []) {
    existingMap.set(dedupeKeyFor(s.url, s.name), s.id)
  }

  if (trimmed.startsWith('<') && options?.originUrl) {
    const feed = detectFeedCandidate(trimmed, options.originUrl)
    if (feed) {
      feed.existingId = existingMap.get(feed.dedupeKey)
      return { candidates: [feed], skipped: 0 }
    }
  }

  if (!trimmed.startsWith('{') && !trimmed.startsWith('[')) {
    const directUrl = normalizeHttpUrl(trimmed)
    if (directUrl) {
      const host = new URL(directUrl).hostname.replace(/^www\./, '')
      const isFeed = looksLikeFeedUrl(directUrl)
      const dedupeKey = dedupeKeyFor(directUrl, host)
      return {
        candidates: [{
          source: {
            name: host,
            url: directUrl,
            enabled: true,
            kind: isFeed ? 'rss' : 'webview',
            singleUrl: !isFeed,
            enableJs: true,
            allowInjectJs: false,
            compatStatus: 'full',
            originUrl: options?.originUrl,
          },
          hasScript: false,
          scriptWarnings: [],
          dedupeKey,
          existingId: existingMap.get(dedupeKey),
        }],
        skipped: 0,
      }
    }
    return { candidates: [], skipped: 0, error: '无法识别输入格式：请粘贴合法的 Legado 订阅源 JSON 或 http(s) 网址' }
  }

  let parsed: unknown
  try {
    parsed = JSON.parse(trimmed)
  } catch {
    return { candidates: [], skipped: 0, error: 'JSON 语法格式有误，请检查是否完整复制' }
  }

  const list = extractSourceListFromJson(parsed)
  if (list.length === 0) {
    return { candidates: [], skipped: 0, error: '未在 JSON 中找到有效的订阅源条目' }
  }

  const seen = new Set<string>()
  const candidates: ParsedImportCandidate[] = []
  let skipped = 0

  for (const item of list.slice(0, MAX_IMPORT_ITEMS)) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      skipped++
      continue
    }
    const candidate = analyzeRawSource(item as Record<string, unknown>, options?.originUrl)
    if (!candidate) {
      skipped++
      continue
    }
    if (seen.has(candidate.dedupeKey)) {
      skipped++
      continue
    }
    seen.add(candidate.dedupeKey)
    candidate.existingId = existingMap.get(candidate.dedupeKey)
    candidates.push(candidate)
  }

  if (list.length > MAX_IMPORT_ITEMS) {
    skipped += list.length - MAX_IMPORT_ITEMS
  }

  if (candidates.length === 0) {
    return { candidates: [], skipped, error: '未找到有效的 http(s) 订阅源或书源地址（请确认所选为订阅源/书源 JSON）' }
  }

  return { candidates, skipped }
}

/** 旧版将带有发现规则的书源和嵌套规则源保存为原网页。 */
export function restoreImportedRules(stored: RssSource): RssSource {
  if (stored.kind !== 'webview' || stored.rules || !stored.rawJson) return stored
  const restored = parseSubscriptionInput(stored.rawJson).candidates[0]?.source
  if (restored?.kind !== 'rule') return stored
  return { ...stored, kind: restored.kind, singleUrl: restored.singleUrl, rules: restored.rules,
    sortUrl: stored.sortUrl ?? restored.sortUrl, compatStatus: restored.compatStatus, compatNotes: restored.compatNotes }
}

/** 导出时保留书源和订阅源各自的格式。 */
export function exportLegadoJson(sources: RssSource[]): string {
  const list = sources.map((s) => {
    let base: Record<string, unknown> = {}
    if (s.rawJson) {
      try {
        const parsed = JSON.parse(s.rawJson) as unknown
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
          base = { ...(parsed as Record<string, unknown>) }
        }
      } catch {
        base = {}
      }
    }
    if (base.bookSourceUrl && !base.sourceUrl) {
      return {
        ...base,
        bookSourceName: s.name,
        bookSourceUrl: s.url,
        enabled: s.enabled,
        bookSourceGroup: s.group,
        bookSourceComment: s.comment,
        header: s.headerJson ?? base.header,
        exploreUrl: s.sortUrl ?? base.exploreUrl,
        ruleExplore: s.rules?.articles
          ? { ...ruleObject(base.ruleExplore), bookList: s.rules.articles, name: s.rules.title, bookUrl: s.rules.link }
          : base.ruleExplore,
        ruleContent: s.rules?.content ? { ...ruleObject(base.ruleContent), content: s.rules.content } : base.ruleContent,
      }
    }
    return {
      ...base,
      sourceName: s.name,
      sourceUrl: s.url,
      ...(s.icon ? { sourceIcon: s.icon } : {}),
      ...(s.group ? { sourceGroup: s.group } : {}),
      ...(s.comment ? { sourceComment: s.comment } : {}),
      enabled: s.enabled,
      singleUrl: s.kind === 'webview' || s.singleUrl,
      enableJs: s.enableJs,
      ...(s.headerJson ? { header: s.headerJson } : {}),
      ...(s.injectJs ? { injectJs: s.injectJs } : {}),
      ...(s.sortUrl ? { sortUrl: s.sortUrl } : {}),
      ...(s.rules?.articles ? { ruleArticles: s.rules.articles } : {}),
      ...(s.rules?.title ? { ruleTitle: s.rules.title } : {}),
      ...(s.rules?.link ? { ruleLink: s.rules.link } : {}),
      ...(s.rules?.pubDate ? { rulePubDate: s.rules.pubDate } : {}),
      ...(s.rules?.image ? { ruleImage: s.rules.image } : {}),
      ...(s.rules?.description ? { ruleDescription: s.rules.description } : {}),
      ...(s.rules?.content ? { ruleContent: s.rules.content } : {}),
      ...(s.rules?.nextUrl ? { ruleNextPage: s.rules.nextUrl } : {}),
    }
  })
  return JSON.stringify(list, null, 2)
}
