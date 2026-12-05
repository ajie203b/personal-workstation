import { useEffect, useMemo, useRef } from 'react'
import { fetchSubscriptionUrl } from './containerBridge'
import { normalizeHttpUrl } from './legadoParser'

interface Props {
  title: string
  html: string
  baseUrl: string
  headerJson?: string
  onNavigateLink?: (url: string) => void
}

function escapeHtmlAttr(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
}

/**
 * 为 Legado ruleContent 生成的自包含 HTML 注入：
 * 1) 默认浅色基础样式（位于文档最前，源自带暗黑样式会自然覆盖，避免无样式片段黑底黑字）；
 * 2) `<base href="pageUrl">` 修复所有相对路径图片/脚本/链接；
 * 3) 受控 `window.fetch` CORS 穿透桥（遇 CORS 失败自动经 postMessage 走父页防 SSRF 原生代理，解决 sandbox iframe 下 `Origin: null` 拿不到播放地址的问题）；
 * 4) 拦截页面内 `a[href]` 选集跳转交由父页平滑切集。
 */
export function buildSandboxedDocument(rawHtml: string, baseUrl: string): string {
  const safeBase = escapeHtmlAttr(baseUrl)
  const safeBaseJson = JSON.stringify(baseUrl)

  const headPatch = String.raw`<base href="${safeBase}" />
<style data-kairos-base>
html,body{margin:0;padding:0;color:#1e293b;background:#ffffff;font-family:system-ui,-apple-system,sans-serif;line-height:1.55;}
img,video{max-width:100%;height:auto;}
a{color:#2563eb;}
</style>
<script data-kairos-bridge>
(() => {
  const BASE = ${safeBaseJson};
  const origFetch = window.fetch ? window.fetch.bind(window) : null;
  const pending = new Map();
  let seq = 1;

  window.addEventListener('message', (ev) => {
    const d = ev.data;
    if (!d || d.type !== 'kairos-sandbox-fetch-res') return;
    const job = pending.get(d.id);
    if (!job) return;
    pending.delete(d.id);
    if (d.error) {
      job.reject(new TypeError(d.error));
      return;
    }
    const headers = new Headers();
    if (d.contentType) headers.set('content-type', d.contentType);
    job.resolve(new Response(d.body ?? '', { status: d.status || 200, headers }));
  });

  function proxyFetch(url, init) {
    return new Promise((resolve, reject) => {
      const id = 'f_' + (seq++);
      const timer = setTimeout(() => {
        if (pending.delete(id)) reject(new TypeError('代理请求超时'));
      }, 22000);
      pending.set(id, {
        resolve: (r) => { clearTimeout(timer); resolve(r); },
        reject: (e) => { clearTimeout(timer); reject(e); },
      });
      const headers = {};
      if (init && init.headers) {
        try {
          new Headers(init.headers).forEach((v, k) => { headers[k] = v; });
        } catch (_) {}
      }
      window.parent.postMessage({
        type: 'kairos-sandbox-fetch',
        id,
        url,
        method: (init && init.method ? String(init.method).toUpperCase() : 'GET'),
        body: typeof init?.body === 'string' ? init.body : undefined,
        headers,
      }, '*');
    });
  }

  window.fetch = async function(input, init) {
    const raw = typeof input === 'string' ? input : (input && input.url ? input.url : String(input));
    let resolved = raw;
    try { resolved = new URL(raw, BASE).toString(); } catch (_) {}
    if (!/^https?:\/\//i.test(resolved)) {
      return origFetch ? origFetch(input, init) : Promise.reject(new TypeError('Unsupported URL'));
    }
    if (init && init.mode === 'no-cors' && origFetch) {
      return origFetch(resolved, init);
    }
    // 同源接口（如访客凭证 /api/account/bootstrap、播放流 /api/playback）直走父页防 SSRF 原生代理，统一共享会话 Cookie 且绕过 sandbox Origin: null
    let sameOrigin = false;
    try { sameOrigin = new URL(resolved).origin === new URL(BASE).origin; } catch (_) {}
    if (sameOrigin) {
      return proxyFetch(resolved, init);
    }
    if (origFetch) {
      try {
        const directRes = await origFetch(resolved, init);
        if (directRes && directRes.ok) return directRes;
      } catch (_) {
        // 跨域受限时自动回退至父页原生代理
      }
    }
    return proxyFetch(resolved, init);
  };

  if (window.XMLHttpRequest && window.XMLHttpRequest.prototype && window.XMLHttpRequest.prototype.open) {
    const origOpen = window.XMLHttpRequest.prototype.open;
    window.XMLHttpRequest.prototype.open = function(method, url) {
      let nextUrl = url;
      if (typeof url === 'string' && !/^(?:https?:|blob:|data:)/i.test(url)) {
        try { nextUrl = new URL(url, BASE).toString(); } catch (_) {}
      }
      const args = Array.prototype.slice.call(arguments);
      args[1] = nextUrl;
      return origOpen.apply(this, args);
    };
  }

  window.addEventListener('click', (ev) => {
    const a = ev.target instanceof Element ? ev.target.closest('a[href]') : null;
    if (!a || a.hasAttribute('download')) return;
    const rawHref = a.getAttribute('href') || '';
    if (!rawHref || rawHref.startsWith('#') || /^javascript:/i.test(rawHref)) return;
    try {
      const target = new URL(rawHref, BASE).toString();
      if (/^https?:\/\//i.test(target)) {
        ev.preventDefault();
        window.parent.postMessage({ type: 'kairos-sandbox-nav', url: target }, '*');
      }
    } catch (_) {}
  }, true);
})();
</script>`

  const doc = new DOMParser().parseFromString(rawHtml, 'text/html')
  // srcdoc inherits the host's base-uri policy. Resolve media paths before the frame loads.
  for (const el of doc.querySelectorAll('[src], [poster], a[href], link[href]')) {
    for (const attr of ['src', 'poster', 'href']) {
      const value = el.getAttribute(attr)
      if (!value || value.startsWith('#')) continue
      try { el.setAttribute(attr, new URL(value, baseUrl).href) } catch { /* Invalid source URL */ }
    }
  }
  doc.head.insertAdjacentHTML('afterbegin', headPatch)
  return `<!doctype html>${doc.documentElement.outerHTML}`
}

export function RichHtmlSandboxFrame({ title, html, baseUrl, headerJson, onNavigateLink }: Props) {
  const iframeRef = useRef<HTMLIFrameElement>(null)
  const navCallbackRef = useRef(onNavigateLink)
  navCallbackRef.current = onNavigateLink
  const docHtml = useMemo(() => buildSandboxedDocument(html, baseUrl), [html, baseUrl])

  useEffect(() => {
    const onMessage = (event: MessageEvent) => {
      const win = iframeRef.current?.contentWindow
      if (!win || event.source !== win) return
      const data = event.data as Record<string, unknown> | null
      if (!data || typeof data.type !== 'string') return

      if (data.type === 'kairos-sandbox-nav' && typeof data.url === 'string') {
        const safe = normalizeHttpUrl(data.url)
        if (safe) navCallbackRef.current?.(safe)
        return
      }

      if (data.type === 'kairos-sandbox-fetch' && typeof data.id === 'string' && typeof data.url === 'string') {
        const id = data.id
        const safeUrl = normalizeHttpUrl(data.url)
        if (!safeUrl) {
          win.postMessage({ type: 'kairos-sandbox-fetch-res', id, error: '仅允许访问公网 HTTP/HTTPS 地址' }, '*')
          return
        }
        const method = data.method === 'POST' ? 'POST' : 'GET'
        const body = typeof data.body === 'string' ? data.body : undefined
        const extraHeaders = data.headers && typeof data.headers === 'object' && !Array.isArray(data.headers)
          ? (data.headers as Record<string, string>)
          : undefined

        void fetchSubscriptionUrl(safeUrl, { headerJson, headers: extraHeaders, method, body })
          .then((resp) => {
            win.postMessage({
              type: 'kairos-sandbox-fetch-res',
              id,
              status: resp.status,
              contentType: resp.contentType,
              body: resp.body,
            }, '*')
          })
          .catch((err) => {
            win.postMessage({
              type: 'kairos-sandbox-fetch-res',
              id,
              error: typeof err === 'string' ? err : err instanceof Error ? err.message : '请求失败',
            }, '*')
          })
      }
    }

    window.addEventListener('message', onMessage)
    return () => window.removeEventListener('message', onMessage)
  }, [headerJson])

  return (
    <iframe
      ref={iframeRef}
      title={title}
      srcDoc={docHtml}
      sandbox="allow-scripts allow-forms allow-downloads allow-presentation"
      referrerPolicy="no-referrer"
      className="w-full min-h-[70dvh] flex-1 rounded-lg border border-outline bg-surface"
    />
  )
}
