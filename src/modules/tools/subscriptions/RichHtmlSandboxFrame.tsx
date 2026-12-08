import { useEffect, useRef, useState } from 'react'
import { Loader2 } from 'lucide-react'
import { fetchSubscriptionUrl } from './containerBridge'
import { normalizeHttpUrl } from './legadoParser'

interface Props {
  title: string
  html: string
  baseUrl: string
  headerJson?: string
  rawPageHtml?: string
  onNavigateLink?: (url: string) => void
  onRuntimeIssue?: (message: string) => void
}

export interface SandboxedDocOptions {
  hlsSource?: string
  inlinedStyles?: Map<string, string>
  extraCssBlocks?: string[]
  inlinedScripts?: Map<string, string>
}

function escapeInlineScript(code: string): string {
  return code.replace(/<\/(script)/gi, '<\\/$1')
}

const HLS_SANDBOX_PATCH_JS = `(() => {
  if (typeof window.Hls !== 'function' || window.Hls.__kairosWrapped) return;
  const OrigHls = window.Hls;
  function WrappedHls(userConfig) {
    const cfg = Object.assign({}, userConfig || {}, {
      enableWorker: false,
      enableSoftwareAES: true,
    });
    const inst = new OrigHls(cfg);
    try {
      if (inst && typeof inst.on === 'function' && OrigHls.Events && OrigHls.Events.ERROR) {
        inst.on(OrigHls.Events.ERROR, function(_ev, data) {
          if (!data) return;
          if (data.fatal || data.details === 'manifestLoadError' || data.details === 'keyLoadError' || data.details === 'fragLoadError') {
            const code = data.response && data.response.code ? ' HTTP ' + data.response.code : '';
            const rawU = data.url || (data.context && data.context.url) || (data.frag && data.frag.decryptdata && data.frag.decryptdata.uri) || (data.frag && data.frag.url) || '';
            const u = rawU ? ' ' + String(rawU).slice(0, 96) : '';
            window.parent.postMessage({
              type: 'kairos-sandbox-issue',
              message: 'HLS 播放异常：' + (data.details || data.type || 'unknown') + code + u,
            }, '*');
          }
        });
      }
    } catch (_) {}
    return inst;
  }
  try { Object.setPrototypeOf(WrappedHls, OrigHls); } catch (_) {}
  WrappedHls.prototype = OrigHls.prototype;
  WrappedHls.__kairosWrapped = true;
  window.Hls = WrappedHls;
})();`

function isHlsScriptUrl(url: string): boolean {
  return /(?:^|\/)hls(?:\.light)?(?:\.min)?\.m?js(?:[@?#]|$)|\/hls\.js(?:[@/?#]|$)/i.test(url)
}

function rewriteCssUrls(css: string, cssUrl: string): string {
  return css.replace(/url\(\s*(['"]?)([^'")]+)\1\s*\)/gi, (full, quote: string, raw: string) => {
    const trimmed = raw.trim()
    if (!trimmed || /^(?:data:|blob:|https?:|#)/i.test(trimmed)) return full
    try {
      const abs = new URL(trimmed, cssUrl).href
      return `url(${quote}${abs}${quote})`
    } catch {
      return full
    }
  })
}

let cachedHlsSourcePromise: Promise<string | undefined> | null = null
function getLocalHlsSource(): Promise<string | undefined> {
  if (!cachedHlsSourcePromise) {
    cachedHlsSourcePromise = import('hls.js/dist/hls.min.js?raw')
      .then((mod) => (typeof mod.default === 'string' && mod.default.length > 0 ? mod.default : undefined))
      .catch(() => undefined)
  }
  return cachedHlsSourcePromise
}

/**
 * 为 Legado ruleContent 生成的自包含 HTML 注入：
 * 1) 默认浅色基础样式（位于文档最前，源自带暗黑样式会自然覆盖，避免无样式片段黑底黑字）；
 * 2) 安全的内存级 localStorage / sessionStorage 垫片（避免无 allow-same-origin 沙箱抛 SecurityError 导致选集/倒序脚本中断）；
 * 3) 受控 `window.fetch` 与 `XMLHttpRequest` CORS 穿透桥（同源或跨域受限时经 postMessage 走父页防 SSRF 原生代理，绕过 sandbox Origin: null）；
 * 4) 本地打包的 hls.min.js blob 替换与外链 CSS/JS 内联（绕过 Tauri 严格 CSP 对外链脚本/样式的拦截，且不放宽主窗口 CSP）；
 * 5) 拦截页面内 `a[href]` 选集跳转交由父页平滑切集。
 */
export function buildSandboxedDocument(
  rawHtml: string,
  baseUrl: string,
  options?: SandboxedDocOptions,
): string {
  const safeBaseJson = JSON.stringify(baseUrl)

  const headPatch = String.raw`<style data-kairos-base>
html,body{margin:0;padding:0;color:#1e293b;background:#ffffff;font-family:system-ui,-apple-system,sans-serif;line-height:1.55;}
img,video{max-width:100%;height:auto;}
a{color:#2563eb;}
</style>
<script data-kairos-bridge>
(() => {
  const BASE = ${safeBaseJson};
  function makeMemStorage() {
    const m = new Map();
    return {
      get length() { return m.size; },
      key(i) { return Array.from(m.keys())[i] ?? null; },
      getItem(k) { return m.has(String(k)) ? m.get(String(k)) : null; },
      setItem(k, v) { m.set(String(k), String(v)); },
      removeItem(k) { m.delete(String(k)); },
      clear() { m.clear(); },
    };
  }
  try { void window.localStorage; } catch (_) {
    try { Object.defineProperty(window, 'localStorage', { value: makeMemStorage(), configurable: true }); } catch (_) {}
  }
  try { void window.sessionStorage; } catch (_) {
    try { Object.defineProperty(window, 'sessionStorage', { value: makeMemStorage(), configurable: true }); } catch (_) {}
  }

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
    job.resolve(d);
  });

  function proxyFetchRaw(url, method, body, headers, binary) {
    return new Promise((resolve, reject) => {
      const id = 'f_' + (seq++);
      const timer = setTimeout(() => {
        if (pending.delete(id)) reject(new TypeError('代理请求超时'));
      }, 22000);
      pending.set(id, {
        resolve: (r) => { clearTimeout(timer); resolve(r); },
        reject: (e) => { clearTimeout(timer); reject(e); },
      });
      window.parent.postMessage({
        type: 'kairos-sandbox-fetch',
        id,
        url,
        method: method || 'GET',
        body,
        headers: headers || {},
        binary: Boolean(binary),
      }, '*');
    });
  }

  function decodeBase64ToArrayBuffer(b64) {
    const bin = atob(String(b64 || ''));
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    return bytes.buffer;
  }

  function extractHeaders(rawHeaders) {
    const headers = {};
    if (!rawHeaders) return headers;
    try {
      new Headers(rawHeaders).forEach((v, k) => { headers[k] = v; });
    } catch (_) {
      if (typeof rawHeaders === 'object') {
        for (const k of Object.keys(rawHeaders)) {
          if (rawHeaders[k] !== undefined && rawHeaders[k] !== null) headers[k] = String(rawHeaders[k]);
        }
      }
    }
    return headers;
  }

  function serializeBody(body) {
    if (body === undefined || body === null) return undefined;
    if (typeof body === 'string') return body;
    if (typeof URLSearchParams !== 'undefined' && body instanceof URLSearchParams) return body.toString();
    return undefined;
  }

  async function proxyFetch(url, init, reqInput) {
    const method = (init && init.method
      ? String(init.method)
      : (reqInput && reqInput.method ? String(reqInput.method) : 'GET')).toUpperCase();
    const headers = Object.assign(
      {},
      reqInput && reqInput.headers ? extractHeaders(reqInput.headers) : {},
      init && init.headers ? extractHeaders(init.headers) : {},
    );
    const body = serializeBody(init && init.body !== undefined ? init.body : undefined);
    const d = await proxyFetchRaw(url, method, body, headers);
    const respHeaders = new Headers();
    if (d.contentType) respHeaders.set('content-type', d.contentType);
    const status = d.status || 200;
    const isNullBody = status === 204 || status === 304 || status === 205;
    const resp = new Response(isNullBody ? null : (d.body ?? ''), { status, headers: respHeaders });
    if (d.finalUrl) {
      try { Object.defineProperty(resp, 'url', { value: d.finalUrl }); } catch (_) {}
    }
    return resp;
  }

  window.fetch = async function(input, init) {
    const isReq = typeof Request !== 'undefined' && input instanceof Request;
    const raw = typeof input === 'string' ? input : (input && input.url ? input.url : String(input));
    let resolved = raw;
    try { resolved = new URL(raw, BASE).toString(); } catch (_) {}
    if (!/^https?:\/\//i.test(resolved)) {
      return origFetch ? origFetch(input, init) : Promise.reject(new TypeError('Unsupported URL'));
    }
    if (init && init.mode === 'no-cors' && origFetch) {
      return origFetch(resolved, init);
    }
    let sameOrigin = false;
    try { sameOrigin = new URL(resolved).origin === new URL(BASE).origin; } catch (_) {}
    const wantsCreds = (init && init.credentials === 'include') || (isReq && input.credentials === 'include');
    if (sameOrigin || wantsCreds) {
      return proxyFetch(resolved, init, isReq ? input : null);
    }
    if (origFetch) {
      try {
        const directRes = await origFetch(resolved, init);
        if (directRes && directRes.ok) return directRes;
      } catch (_) {
        // 跨域受限时自动回退至父页原生代理
      }
    }
    return proxyFetch(resolved, init, isReq ? input : null);
  };

  if (window.XMLHttpRequest && window.XMLHttpRequest.prototype && window.XMLHttpRequest.prototype.open) {
    const origOpen = window.XMLHttpRequest.prototype.open;
    const origSetHeader = window.XMLHttpRequest.prototype.setRequestHeader;
    const origSend = window.XMLHttpRequest.prototype.send;
    window.XMLHttpRequest.prototype.open = function(method, url) {
      let nextUrl = url;
      if (typeof url === 'string' && !/^(?:https?:|blob:|data:)/i.test(url)) {
        try { nextUrl = new URL(url, BASE).toString(); } catch (_) {}
      }
      this.__kMethod = typeof method === 'string' ? method.toUpperCase() : 'GET';
      this.__kUrl = typeof nextUrl === 'string' ? nextUrl : '';
      this.__kHeaders = {};
      const args = Array.prototype.slice.call(arguments);
      args[1] = nextUrl;
      return origOpen.apply(this, args);
    };
    window.XMLHttpRequest.prototype.setRequestHeader = function(k, v) {
      if (this.__kHeaders && typeof k === 'string') this.__kHeaders[k] = String(v);
      return origSetHeader.apply(this, arguments);
    };
    window.XMLHttpRequest.prototype.send = function(body) {
      const xhr = this;
      const targetUrl = xhr.__kUrl || '';
      const rt = (xhr.responseType || '').toLowerCase();
      const isTextLike = !rt || rt === 'text' || rt === 'json';
      let sameOrigin = false;
      try { sameOrigin = /^https?:\/\//i.test(targetUrl) && new URL(targetUrl).origin === new URL(BASE).origin; } catch (_) {}
      if (isTextLike && /^https?:\/\//i.test(targetUrl) && (sameOrigin || xhr.withCredentials)) {
        runProxyXhr(xhr, targetUrl, xhr.__kMethod || 'GET', serializeBody(body), xhr.__kHeaders || {}, rt);
        return;
      }
      if (!isTextLike && /^https?:\/\//i.test(targetUrl) && (xhr.__kMethod || 'GET') === 'GET') {
        // 对二进制 XHR（如 HLS AES-128 crypt.key 与 .ts 分片）：
        // 1) 先按原样直连最快；
        // 2) 若带自定义头触发预检/403 失败，先试无头简单直连；
        // 3) 若仍遇 403/CORS 失败（如需要 Referer / 会话 Cookie / 同代理出口 IP），自动走父页原生二进制代理取回 ArrayBuffer！
        const hasCustomHeaders = Boolean(xhr.__kHeaders && Object.keys(xhr.__kHeaders).length > 0);
        const deliverValues = (status, statusText, response, finalUrl, contentType, hdrSource) => {
          try { Object.defineProperty(xhr, 'readyState', { value: 4, configurable: true }); } catch (_) {}
          try { Object.defineProperty(xhr, 'status', { value: status, configurable: true }); } catch (_) {}
          try { Object.defineProperty(xhr, 'statusText', { value: statusText || (status >= 200 && status < 300 ? 'OK' : ''), configurable: true }); } catch (_) {}
          try { Object.defineProperty(xhr, 'response', { value: response, configurable: true }); } catch (_) {}
          if (finalUrl) {
            try { Object.defineProperty(xhr, 'responseURL', { value: finalUrl, configurable: true }); } catch (_) {}
          }
          if (hdrSource) {
            xhr.getResponseHeader = (n) => hdrSource.getResponseHeader(n);
            xhr.getAllResponseHeaders = () => hdrSource.getAllResponseHeaders();
          } else if (contentType) {
            xhr.getResponseHeader = (n) => (String(n || '').toLowerCase() === 'content-type' ? contentType : null);
            xhr.getAllResponseHeaders = () => 'content-type: ' + contentType + '\r\n';
          }
          if (typeof xhr.onreadystatechange === 'function') xhr.onreadystatechange(new Event('readystatechange'));
          xhr.dispatchEvent(new Event('readystatechange'));
          if (status > 0) {
            if (typeof xhr.onload === 'function') xhr.onload(new ProgressEvent('load'));
            xhr.dispatchEvent(new ProgressEvent('load'));
          } else {
            if (typeof xhr.onerror === 'function') xhr.onerror(new ProgressEvent('error'));
            xhr.dispatchEvent(new ProgressEvent('error'));
          }
          if (typeof xhr.onloadend === 'function') xhr.onloadend(new ProgressEvent('loadend'));
          xhr.dispatchEvent(new ProgressEvent('loadend'));
        };
        const fallbackToParentBin = () => {
          proxyFetchRaw(targetUrl, 'GET', undefined, xhr.__kHeaders || {}, true)
            .then((d) => {
              const status = d.status || 200;
              const buf = d.body ? decodeBase64ToArrayBuffer(d.body) : new ArrayBuffer(0);
              const payload = rt === 'blob' ? new Blob([buf], { type: d.contentType || 'application/octet-stream' }) : buf;
              deliverValues(status, '', payload, d.finalUrl || targetUrl, d.contentType || '', null);
            })
            .catch(() => {
              deliverValues(0, '', null, targetUrl, '', null);
            });
        };
        const runBin = (withHeaders) => {
          const inner = new XMLHttpRequest();
          inner.responseType = xhr.responseType;
          inner.withCredentials = withHeaders ? xhr.withCredentials : false;
          inner.onprogress = (pe) => {
            if (typeof xhr.onprogress === 'function') xhr.onprogress(pe);
            xhr.dispatchEvent(new ProgressEvent('progress', { loaded: pe.loaded, total: pe.total, lengthComputable: pe.lengthComputable }));
          };
          inner.onload = () => {
            if (inner.status === 0 || inner.status === 403) {
              if (withHeaders && hasCustomHeaders) {
                runBin(false);
                return;
              }
              fallbackToParentBin();
              return;
            }
            deliverValues(inner.status, inner.statusText, inner.response, inner.responseURL, '', inner);
          };
          inner.onerror = () => {
            if (withHeaders && hasCustomHeaders) {
              runBin(false);
              return;
            }
            fallbackToParentBin();
          };
          origOpen.call(inner, 'GET', targetUrl, true);
          if (withHeaders && hasCustomHeaders) {
            for (const k of Object.keys(xhr.__kHeaders)) {
              try { origSetHeader.call(inner, k, xhr.__kHeaders[k]); } catch (_) {}
            }
          }
          origSend.call(inner, null);
        };
        runBin(true);
        return;
      }
      if (isTextLike && /^https?:\/\//i.test(targetUrl)) {
        const origOnError = xhr.onerror;
        xhr.addEventListener('error', function onDirectErr() {
          if (xhr.status === 0 && !xhr.__kRetried) {
            xhr.__kRetried = true;
            runProxyXhr(xhr, targetUrl, xhr.__kMethod || 'GET', serializeBody(body), xhr.__kHeaders || {}, rt, origOnError);
          }
        }, { once: true });
      }
      return origSend.apply(this, arguments);
    };
    function runProxyXhr(xhr, targetUrl, method, serializedBody, reqHeaders, rt, fallbackErr) {
      proxyFetchRaw(targetUrl, method, serializedBody, reqHeaders)
        .then((d) => {
          const status = d.status || 200;
          const text = d.body ?? '';
          let parsedResp = text;
          if (rt === 'json') {
            try { parsedResp = JSON.parse(text); } catch (_) { parsedResp = null; }
          }
          try { Object.defineProperty(xhr, 'readyState', { value: 4, configurable: true }); } catch (_) {}
          try { Object.defineProperty(xhr, 'status', { value: status, configurable: true }); } catch (_) {}
          try { Object.defineProperty(xhr, 'statusText', { value: status >= 200 && status < 300 ? 'OK' : '', configurable: true }); } catch (_) {}
          try { Object.defineProperty(xhr, 'responseText', { value: text, configurable: true }); } catch (_) {}
          try { Object.defineProperty(xhr, 'response', { value: parsedResp, configurable: true }); } catch (_) {}
          if (d.contentType) {
            xhr.getResponseHeader = (name) => (String(name || '').toLowerCase() === 'content-type' ? d.contentType : null);
            xhr.getAllResponseHeaders = () => 'content-type: ' + d.contentType + '\r\n';
          }
          if (d.finalUrl) {
            try { Object.defineProperty(xhr, 'responseURL', { value: d.finalUrl, configurable: true }); } catch (_) {}
          }
          if (typeof xhr.onreadystatechange === 'function') xhr.onreadystatechange(new Event('readystatechange'));
          xhr.dispatchEvent(new Event('readystatechange'));
          if (typeof xhr.onload === 'function') xhr.onload(new ProgressEvent('load'));
          xhr.dispatchEvent(new ProgressEvent('load'));
          if (typeof xhr.onloadend === 'function') xhr.onloadend(new ProgressEvent('loadend'));
          xhr.dispatchEvent(new ProgressEvent('loadend'));
        })
        .catch(() => {
          if (typeof fallbackErr === 'function') fallbackErr.call(xhr, new ProgressEvent('error'));
          else if (typeof xhr.onerror === 'function') xhr.onerror(new ProgressEvent('error'));
          xhr.dispatchEvent(new ProgressEvent('error'));
          if (typeof xhr.onloadend === 'function') xhr.onloadend(new ProgressEvent('loadend'));
          xhr.dispatchEvent(new ProgressEvent('loadend'));
        });
    }
  }

  let reportedErr = false;
  const reportIssue = (msg) => {
    if (reportedErr || !msg) return;
    reportedErr = true;
    window.parent.postMessage({ type: 'kairos-sandbox-issue', message: String(msg).slice(0, 200) }, '*');
  };
  window.addEventListener('error', (ev) => {
    if (ev && ev.message) reportIssue(ev.message);
  });
  window.addEventListener('unhandledrejection', (ev) => {
    const r = ev && ev.reason;
    if (r) reportIssue(r.message || String(r));
  });

  // 若页面动态插入外链 hls.min.js 且本地 Hls 已预载，直接触发 onload 避免撞 CSP
  const isDynHlsScript = (child) =>
    child && child.tagName === 'SCRIPT' && typeof child.src === 'string'
    && /(?:^|\/)hls(?:\.light)?(?:\.min)?\.m?js(?:[@?#]|$)|\/hls\.js(?:[@/?#]|$)/i.test(child.src)
    && typeof window.Hls !== 'undefined';
  const completeDynScript = (child) => {
    setTimeout(() => {
      if (typeof child.onload === 'function') child.onload(new Event('load'));
      child.dispatchEvent(new Event('load'));
    }, 0);
    return child;
  };
  const origAppend = Node.prototype.appendChild;
  Node.prototype.appendChild = function(child) {
    if (isDynHlsScript(child)) return completeDynScript(child);
    return origAppend.call(this, child);
  };
  const origInsertBefore = Node.prototype.insertBefore;
  Node.prototype.insertBefore = function(child, ref) {
    if (isDynHlsScript(child)) return completeDynScript(child);
    return origInsertBefore.call(this, child, ref);
  };
  if (Element.prototype.append) {
    const origElAppend = Element.prototype.append;
    Element.prototype.append = function() {
      const rest = [];
      for (let i = 0; i < arguments.length; i++) {
        const item = arguments[i];
        if (isDynHlsScript(item)) completeDynScript(item);
        else rest.push(item);
      }
      if (rest.length) return origElAppend.apply(this, rest);
    };
  }

  document.addEventListener('error', (ev) => {
    const t = ev && ev.target;
    if (t && t.tagName === 'VIDEO') {
      const code = t.error ? t.error.code : '';
      const src = t.currentSrc || t.getAttribute('src') || '';
      reportIssue('视频播放失败 (code=' + code + ') ' + String(src).slice(0, 80));
    }
  }, true);

  function extractDirectStreamFromPlayerUrl(rawSrc) {
    if (!rawSrc || typeof rawSrc !== 'string') return null;
    let u;
    try { u = new URL(rawSrc, BASE); } catch (_) { return null; }
    if (!/^https?:$/i.test(u.protocol)) return null;
    for (const key of ['vid', 'url', 'v', 'src', 'play']) {
      const val = u.searchParams.get(key);
      if (!val) continue;
      const cleaned = val.trim().replace(/\$(?:mp4|m3u8|hls|flv|webm|ckplayer|dplayer|yun).*$/i, '').trim();
      if (/^https?:\/\/\S+\.(?:m3u8|mp4|webm|mov)(?:[?#]|$)/i.test(cleaned)) {
        return cleaned;
      }
    }
    return null;
  }

  function mountNativeVideoForIframe(iframe, streamUrl) {
    if (!iframe || !iframe.parentNode) return;
    let host = iframe.__kairosVideoHost;
    if (!host) {
      host = document.createElement('div');
      host.setAttribute('data-kairos-player-host', '1');
      host.style.cssText = 'width:100%;aspect-ratio:16/9;min-height:300px;max-height:70vh;background:#000;border-radius:10px;overflow:hidden;margin-bottom:10px;';
      const video = document.createElement('video');
      video.controls = true;
      video.autoplay = true;
      video.playsInline = true;
      video.style.cssText = 'width:100%;height:100%;display:block;background:#000;';
      host.appendChild(video);
      iframe.parentNode.insertBefore(host, iframe);
      iframe.style.display = 'none';
      iframe.__kairosVideoHost = host;
      iframe.__kairosVideo = video;
    }
    if (iframe.__kairosLastStream === streamUrl) return;
    iframe.__kairosLastStream = streamUrl;
    const video = iframe.__kairosVideo;
    if (iframe.__kairosHls) {
      try { iframe.__kairosHls.destroy(); } catch (_) {}
      iframe.__kairosHls = null;
    }
    const isHls = /\.m3u8(?:[?#]|$)/i.test(streamUrl);
    if (isHls && typeof window.Hls === 'function' && window.Hls.isSupported()) {
      const hls = new window.Hls({ enableWorker: false, enableSoftwareAES: true });
      iframe.__kairosHls = hls;
      hls.loadSource(streamUrl);
      hls.attachMedia(video);
      hls.on(window.Hls.Events.MANIFEST_PARSED, function() {
        try { video.play().catch(function() {}); } catch (_) {}
      });
    } else {
      video.src = streamUrl;
      try { video.play().catch(function() {}); } catch (_) {}
    }
  }

  function inspectPlayerIframe(el) {
    if (!el || el.tagName !== 'IFRAME') return;
    const rawSrc = el.getAttribute('src') || '';
    const stream = extractDirectStreamFromPlayerUrl(rawSrc);
    if (stream) {
      mountNativeVideoForIframe(el, stream);
      el.setAttribute('src', 'about:blank');
    }
  }

  const startIframeObserver = () => {
    try {
      document.querySelectorAll('iframe').forEach(inspectPlayerIframe);
      const mo = new MutationObserver((records) => {
        for (const rec of records) {
          if (rec.type === 'attributes' && rec.target && rec.target.tagName === 'IFRAME') {
            inspectPlayerIframe(rec.target);
          } else if (rec.type === 'childList') {
            rec.addedNodes.forEach((n) => {
              if (n && n.nodeType === 1) {
                if (n.tagName === 'IFRAME') inspectPlayerIframe(n);
                else if (n.querySelectorAll) n.querySelectorAll('iframe').forEach(inspectPlayerIframe);
              }
            });
          }
        }
      });
      mo.observe(document.documentElement, { subtree: true, childList: true, attributes: true, attributeFilter: ['src'] });
    } catch (_) {}
  };
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', startIframeObserver, { once: true });
  } else {
    startIframeObserver();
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
  for (const baseEl of Array.from(doc.querySelectorAll('base'))) {
    baseEl.remove()
  }

  for (const el of doc.querySelectorAll('[src], [poster], a[href], link[href]')) {
    for (const attr of ['src', 'poster', 'href']) {
      const value = el.getAttribute(attr)
      if (!value || value.startsWith('#')) continue
      try { el.setAttribute(attr, new URL(value, baseUrl).href) } catch { /* Invalid source URL */ }
    }
  }

  // 内联外链样式表（绕过 Tauri style-src CSP 对外链 CSS 的拦截）
  if (options?.inlinedStyles?.size) {
    for (const link of Array.from(doc.querySelectorAll('link[rel~="stylesheet"][href]'))) {
      const href = link.getAttribute('href') ?? ''
      const css = options.inlinedStyles.get(href)
      if (css !== undefined) {
        const styleEl = doc.createElement('style')
        styleEl.setAttribute('data-kairos-inlined', '1')
        styleEl.textContent = css
        link.replaceWith(styleEl)
      }
    }
  }

  // 将外链 hls.min.js 及其他外链脚本直接内联为 <script>（避免父窗口创建的 blob: URL 在无同源沙箱内被分区拦截，同时满足 script-src 'unsafe-inline' CSP）
  // 并在 hls.min.js 之后立即注入 sandbox AES-128 兼容补丁（关闭 Worker + 开启软件 AES 解密，避免无同源沙箱里视频无限转圈）
  let replacedHlsScript = false
  for (const sc of Array.from(doc.querySelectorAll('script[src]'))) {
    const src = sc.getAttribute('src') ?? ''
    if (options?.hlsSource && isHlsScriptUrl(src)) {
      const inlineHls = doc.createElement('script')
      inlineHls.setAttribute('data-kairos-hls', '1')
      inlineHls.textContent = escapeInlineScript(options.hlsSource)
      const patchEl = doc.createElement('script')
      patchEl.setAttribute('data-kairos-hls-patch', '1')
      patchEl.textContent = HLS_SANDBOX_PATCH_JS
      sc.replaceWith(inlineHls, patchEl)
      replacedHlsScript = true
      continue
    }
    const scriptBody = options?.inlinedScripts?.get(src)
    if (scriptBody !== undefined) {
      const inlineSc = doc.createElement('script')
      inlineSc.setAttribute('data-kairos-inlined', '1')
      inlineSc.textContent = escapeInlineScript(scriptBody)
      sc.replaceWith(inlineSc)
    }
  }

  const hlsAutoTag = options?.hlsSource && !replacedHlsScript
    ? `<script data-kairos-hls="1">${escapeInlineScript(options.hlsSource)}</script><script data-kairos-hls-patch="1">${HLS_SANDBOX_PATCH_JS}</script>`
    : ''
  const extraStylesHtml = options?.extraCssBlocks?.length
    ? options.extraCssBlocks.map((css) => `<style data-kairos-inlined="1">${css.replace(/<\/style/gi, '<\\/style')}</style>`).join('')
    : ''

  doc.head.insertAdjacentHTML('afterbegin', `${headPatch}${extraStylesHtml}${hlsAutoTag}`)
  return `<!doctype html>${doc.documentElement.outerHTML}`
}

export function RichHtmlSandboxFrame({ title, html, baseUrl, headerJson, rawPageHtml, onNavigateLink, onRuntimeIssue }: Props) {
  const iframeRef = useRef<HTMLIFrameElement>(null)
  const navCallbackRef = useRef(onNavigateLink)
  navCallbackRef.current = onNavigateLink
  const issueCallbackRef = useRef(onRuntimeIssue)
  issueCallbackRef.current = onRuntimeIssue

  const [preparedHtml, setPreparedHtml] = useState<string>('')
  const [preparing, setPreparing] = useState<boolean>(true)

  useEffect(() => {
    let active = true

    const prepare = async () => {
      const probe = new DOMParser().parseFromString(html, 'text/html')
      const styleUrls: string[] = []
      for (const link of Array.from(probe.querySelectorAll('link[rel~="stylesheet"][href], link[href$=".css"]'))) {
        const raw = link.getAttribute('href')?.trim()
        if (!raw) continue
        try {
          const abs = new URL(raw, baseUrl).href
          if (/^https?:\/\//i.test(abs) && !styleUrls.includes(abs)) styleUrls.push(abs)
        } catch { /* ignore */ }
      }

      // 若规则提取的是网页正文片段（自身无 <style> 与 <link>），尝试继承原页面 <head> 的样式表避免退化为无样式纯列表
      const inheritedStyleUrls: string[] = []
      if (styleUrls.length === 0 && !probe.querySelector('style') && rawPageHtml && rawPageHtml !== html) {
        const rawProbe = new DOMParser().parseFromString(rawPageHtml, 'text/html')
        for (const link of Array.from(rawProbe.querySelectorAll('link[rel~="stylesheet"][href]'))) {
          const raw = link.getAttribute('href')?.trim()
          if (!raw) continue
          try {
            const abs = new URL(raw, baseUrl).href
            if (/^https?:\/\//i.test(abs) && !inheritedStyleUrls.includes(abs)) inheritedStyleUrls.push(abs)
          } catch { /* ignore */ }
        }
      }

      const hasNestedIframe = Boolean(probe.querySelector('iframe[src]'))
      if (hasNestedIframe) {
        issueCallbackRef.current?.('当前页面包含嵌套第三方播放器，若画面空白或无剧集，可点右侧「打开原网页」正常观看')
      }

      const extScriptUrls: string[] = []
      let needsHls = /\bhls\b|\.m3u8|<iframe\b/i.test(html)
      for (const sc of Array.from(probe.querySelectorAll('script[src]'))) {
        const raw = sc.getAttribute('src')?.trim()
        if (!raw) continue
        try {
          const abs = new URL(raw, baseUrl).href
          if (!/^https?:\/\//i.test(abs)) continue
          if (isHlsScriptUrl(abs)) {
            needsHls = true
          } else if (!extScriptUrls.includes(abs)) {
            extScriptUrls.push(abs)
          }
        } catch { /* ignore */ }
      }

      const needsAsync = needsHls || styleUrls.length > 0 || inheritedStyleUrls.length > 0 || extScriptUrls.length > 0
      if (!needsAsync) {
        if (active) {
          setPreparedHtml(buildSandboxedDocument(html, baseUrl))
          setPreparing(false)
        }
        return
      }

      setPreparing(true)
      const [hlsSource, styleEntries, inheritedStyles, scriptEntries] = await Promise.all([
        needsHls ? getLocalHlsSource() : Promise.resolve(undefined),
        Promise.all(
          styleUrls.slice(0, 6).map(async (u) => {
            try {
              const resp = await fetchSubscriptionUrl(u, { headerJson })
              if (resp.status >= 200 && resp.status < 400 && resp.body) {
                return [u, rewriteCssUrls(resp.body, resp.finalUrl || u)] as const
              }
            } catch { /* ignore */ }
            return null
          }),
        ),
        Promise.all(
          inheritedStyleUrls.slice(0, 4).map(async (u) => {
            try {
              const resp = await fetchSubscriptionUrl(u, { headerJson })
              if (resp.status >= 200 && resp.status < 400 && resp.body) {
                return rewriteCssUrls(resp.body, resp.finalUrl || u)
              }
            } catch { /* ignore */ }
            return null
          }),
        ),
        Promise.all(
          extScriptUrls.slice(0, 6).map(async (u) => {
            try {
              const resp = await fetchSubscriptionUrl(u, { headerJson })
              if (resp.status >= 200 && resp.status < 400 && resp.body) {
                return [u, resp.body] as const
              }
            } catch { /* ignore */ }
            return null
          }),
        ),
      ])

      if (!active) return

      const inlinedStyles = new Map<string, string>()
      for (const item of styleEntries) if (item) inlinedStyles.set(item[0], item[1])
      const extraCssBlocks = inheritedStyles.filter((c): c is string => Boolean(c))
      const inlinedScripts = new Map<string, string>()
      for (const item of scriptEntries) if (item) inlinedScripts.set(item[0], item[1])

      setPreparedHtml(buildSandboxedDocument(html, baseUrl, { hlsSource, inlinedStyles, extraCssBlocks, inlinedScripts }))
      setPreparing(false)
    }

    void prepare()
    return () => {
      active = false
    }
  }, [html, baseUrl, headerJson, rawPageHtml])

  useEffect(() => {
    const onMessage = (event: MessageEvent) => {
      const win = iframeRef.current?.contentWindow
      if (!win || event.source !== win) return
      const data = event.data as Record<string, unknown> | null
      if (!data || typeof data.type !== 'string') return

      if (data.type === 'kairos-sandbox-issue' && typeof data.message === 'string') {
        issueCallbackRef.current?.(data.message)
        return
      }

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
        const binary = Boolean(data.binary)
        const extraHeaders = data.headers && typeof data.headers === 'object' && !Array.isArray(data.headers)
          ? (data.headers as Record<string, string>)
          : undefined

        const runFetch = async () => {
          const initialHeaders = binary
            ? { Referer: baseUrl, ...(extraHeaders ?? {}) }
            : extraHeaders
          let resp = await fetchSubscriptionUrl(safeUrl, { headerJson, headers: initialHeaders, method, body, binary })
          if (binary && resp.status === 403 && extraHeaders && Object.keys(extraHeaders).length > 0) {
            resp = await fetchSubscriptionUrl(safeUrl, { headerJson, headers: { Referer: baseUrl }, method, body, binary })
          }
          if (binary && resp.status === 403) {
            resp = await fetchSubscriptionUrl(safeUrl, { headerJson, method, body, binary })
          }
          return resp
        }

        void runFetch()
          .then((resp) => {
            win.postMessage({
              type: 'kairos-sandbox-fetch-res',
              id,
              status: resp.status,
              finalUrl: resp.finalUrl,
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
  }, [headerJson, baseUrl])

  if (preparing || !preparedHtml) {
    return (
      <div className="flex w-full min-h-[45dvh] items-center justify-center gap-2 rounded-lg border border-outline bg-surface text-xs text-on-surface-2">
        <Loader2 size={15} className="animate-spin text-primary" />
        <span>正在初始化播放器与页面资源…</span>
      </div>
    )
  }

  return (
    <iframe
      ref={iframeRef}
      title={title}
      srcDoc={preparedHtml}
      sandbox="allow-scripts allow-forms allow-downloads allow-presentation"
      referrerPolicy="no-referrer"
      className="w-full min-h-[70dvh] flex-1 rounded-lg border border-outline bg-surface"
    />
  )
}
