use base64::{engine::general_purpose::STANDARD, Engine};
use serde::{Deserialize, Serialize};
use std::{
    collections::HashMap,
    fs,
    net::{IpAddr, ToSocketAddrs},
    path::PathBuf,
    sync::{
        atomic::{AtomicU64, Ordering},
        Mutex,
    },
    time::Duration,
};
use tauri::{
    webview::{Color, DownloadEvent, NewWindowResponse, PageLoadEvent, WebviewBuilder},
    AppHandle, Emitter, LogicalPosition, LogicalSize, Manager, Rect, Url, WebviewUrl,
    WebviewWindowBuilder,
};
use tauri_plugin_http::reqwest::{
    self,
    header::{HeaderMap, HeaderName, HeaderValue},
    redirect::Policy,
};

const EMBEDDED_LABEL: &str = "rss-embedded";
const PROFILE_DIR_NAME: &str = "rss-container-profile";
const MAX_FETCH_BYTES: usize = 5 * 1024 * 1024;
const MAX_REDIRECTS: usize = 5;
const MAX_SCRIPT_LEN: usize = 128 * 1024;
const DEFAULT_UA: &str = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

const BLOCKED_DOWNLOAD_EXTS: &[&str] = &[
    "apk", "exe", "msi", "bat", "cmd", "com", "scr", "dll",
    "sh", "vbs", "js", "jar", "ps1", "pif", "reg", "lnk", "hta",
];

static WINDOW_SEQ: AtomicU64 = AtomicU64::new(1);

struct PendingCapture {
    token: String,
    sender: std::sync::mpsc::SyncSender<String>,
}

#[derive(Default)]
pub struct WebContainerState {
    current_url: Mutex<Option<String>>,
    current_title: Mutex<Option<String>>,
    current_ua: Mutex<Option<String>>,
    current_script: Mutex<Option<String>>,
    /// 仅存内存的按域名会话 Cookie 罐（不落盘、不同步），供视频播放凭证等接口跨请求保持访客会话
    cookies: Mutex<HashMap<String, HashMap<String, String>>>,
    /// 用户主动触发「存到文档工作站」时的一次性页面快照通道（按随机 token 校验，用后即焚）
    pending_capture: Mutex<Option<PendingCapture>>,
}

#[derive(Deserialize)]
pub struct ContainerBounds {
    x: f64,
    y: f64,
    width: f64,
    height: f64,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum ContainerAction {
    Open,
    Resize,
    Show,
    Hide,
    Close,
    Back,
    Forward,
    Reload,
    Detach,
    Capture,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ContainerCommandInput {
    action: ContainerAction,
    url: Option<String>,
    title: Option<String>,
    bounds: Option<ContainerBounds>,
    user_agent: Option<String>,
    inject_js: Option<String>,
}

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
struct NavPayload {
    url: String,
}

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
struct LoadingPayload {
    loading: bool,
    url: String,
}

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
struct ImportPayload {
    src: String,
    raw_link: String,
}

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
struct BlockedPayload {
    reason: String,
    url: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FetchUrlResult {
    status: u16,
    final_url: String,
    content_type: String,
    body: String,
}

/// 严格拒绝回环、局域网私网、链路本地与保留段；
/// 仅在允许域名请求时兼容常见代理 TUN Fake-IP 段（198.18.0.0/15），避免开梯子 TUN 时误拦公网域名。
pub(crate) fn is_public_ip(ip: IpAddr) -> bool {
    is_public_ip_inner(ip, false)
}

fn is_public_ip_inner(ip: IpAddr, allow_tun_fake_ip: bool) -> bool {
    match ip {
        IpAddr::V4(v4) => {
            let oct = v4.octets();
            if allow_tun_fake_ip && matches!(oct, [198, 18 | 19, ..]) {
                return true;
            }
            !matches!(
                oct,
                [0 | 10 | 127 | 224..=255, ..]
                    | [100, 64..=127, ..]
                    | [169, 254, ..]
                    | [172, 16..=31, ..]
                    | [192, 0, 0 | 2, _]
                    | [192, 168, ..]
                    | [198, 18 | 19, ..]
                    | [198, 51, 100, _]
                    | [203, 0, 113, _]
            )
        }
        IpAddr::V6(v6) => {
            if let Some(mapped) = v6.to_ipv4_mapped() {
                return is_public_ip_inner(IpAddr::V4(mapped), allow_tun_fake_ip);
            }
            matches!(v6.segments(), [0x2000..=0x3fff, ..])
                && !matches!(
                    v6.segments(),
                    [0x2001, 0..=0x01ff | 0x0db8, ..] | [0x2002, ..] | [0x3fff, ..]
                )
        }
    }
}

pub(crate) fn is_safe_http_url(url: &Url) -> bool {
    if !matches!(url.scheme(), "http" | "https") {
        return false;
    }
    if !url.username().is_empty() || url.password().is_some() {
        return false;
    }
    let Some(host_str) = url.host_str() else {
        return false;
    };
    let clean_host = host_str.trim_matches(['[', ']']).trim_end_matches('.');
    if clean_host.is_empty() {
        return false;
    }
    if let Ok(ip) = clean_host.parse::<IpAddr>() {
        return is_public_ip(ip);
    }
    let lower = clean_host.to_ascii_lowercase();
    if lower == "localhost"
        || lower.ends_with(".localhost")
        || lower.ends_with(".local")
        || lower.ends_with(".internal")
        || !lower.contains('.')
    {
        return false;
    }
    true
}

pub(crate) fn extract_legado_import_src(url: &Url) -> Option<String> {
    let scheme = url.scheme();
    if !scheme.eq_ignore_ascii_case("legado") && !scheme.eq_ignore_ascii_case("yuedu") {
        return None;
    }
    let src = url
        .query_pairs()
        .find(|(k, _)| k == "src" || k == "url")
        .map(|(_, v)| v.into_owned())?;
    let parsed = Url::parse(src.trim()).ok()?;
    is_safe_http_url(&parsed).then(|| parsed.to_string())
}

pub(crate) fn is_blocked_download_url(url: &Url) -> bool {
    let Some(leaf) = url.path_segments().and_then(|mut s| s.next_back()) else {
        return false;
    };
    let Some((_, ext)) = leaf.rsplit_once('.') else {
        return false;
    };
    BLOCKED_DOWNLOAD_EXTS
        .iter()
        .any(|bad| ext.eq_ignore_ascii_case(bad))
}

fn verify_dns_public(url: &Url) -> Result<(), String> {
    if !is_safe_http_url(url) {
        return Err("仅允许访问公网 HTTP/HTTPS 地址".into());
    }
    let host = url.host_str().ok_or("网址缺少主机名")?;
    let is_literal_ip = host.trim_matches(['[', ']']).parse::<IpAddr>().is_ok();
    let port = url.port_or_known_default().unwrap_or(80);
    let addrs: Vec<_> = (host, port)
        .to_socket_addrs()
        .map_err(|_| "无法解析目标域名")?
        .collect();
    if addrs.is_empty() {
        return Err("目标域名未返回有效地址".into());
    }
    for addr in addrs {
        // 对显式字面 IP 严格校验；对公网域名允许本机代理 TUN Fake-IP (198.18.0.0/15)
        if !is_public_ip_inner(addr.ip(), !is_literal_ip) {
            return Err("已拦截对本机或内网地址的访问".into());
        }
    }
    Ok(())
}

fn container_profile_dir(app: &AppHandle) -> Result<PathBuf, String> {
    let dir = app
        .path()
        .app_local_data_dir()
        .map_err(|_| "无法定位容器数据目录")?
        .join(PROFILE_DIR_NAME);
    fs::create_dir_all(&dir).map_err(|_| "无法初始化容器隔离目录")?;
    Ok(dir)
}

fn wrap_user_inject_script(script: &str) -> String {
    let trimmed = script.trim();
    if trimmed.is_empty() || trimmed.len() > MAX_SCRIPT_LEN {
        return String::new();
    }
    format!(
        r#"(() => {{
  const __run = () => {{
    if (location.protocol !== 'http:' && location.protocol !== 'https:') return;
    try {{
      {trimmed}
    }} catch (_) {{}}
  }};
  if (document.readyState === 'loading') {{
    window.addEventListener('DOMContentLoaded', __run, {{ once: true }});
  }} else {{
    queueMicrotask(__run);
  }}
}})();"#
    )
}

fn emit_to_main<T: Serialize + Clone>(app: &AppHandle, event: &str, payload: T) {
    if let Some(main) = app.get_webview("main") {
        let _ = main.emit_to("main", event, payload);
    }
}

fn focus_main_window(app: &AppHandle) {
    if let Some(main_win) = app.get_window("main") {
        let _ = main_win.unminimize();
        let _ = main_win.set_focus();
    }
}

fn handle_navigation(app: &AppHandle, url: &Url, track_embedded: bool) -> bool {
    if url.scheme().eq_ignore_ascii_case("kairos-clip") {
        if track_embedded {
            if let Some(host) = url.host_str() {
                let state = app.state::<WebContainerState>();
                let matched = state.pending_capture.lock().ok().and_then(|mut guard| {
                    if guard.as_ref().is_some_and(|p| p.token == host) {
                        guard.take()
                    } else {
                        None
                    }
                });
                if let Some(pending) = matched {
                    if let Some((_, raw)) = url.query_pairs().find(|(k, _)| k == "d") {
                        let _ = pending.sender.try_send(raw.into_owned());
                    }
                }
            }
        }
        return false;
    }

    if let Some(src) = extract_legado_import_src(url) {
        emit_to_main(
            app,
            "web-container-legado-import",
            ImportPayload {
                src,
                raw_link: url.to_string(),
            },
        );
        focus_main_window(app);
        return false;
    }

    if matches!(url.as_str(), "about:blank" | "about:srcdoc") {
        return true;
    }

    if !is_safe_http_url(url) {
        emit_to_main(
            app,
            "web-container-blocked",
            BlockedPayload {
                reason: "已拦截非公网网页或外部应用跳转协议".into(),
                url: url.to_string(),
            },
        );
        return false;
    }

    if is_blocked_download_url(url) {
        emit_to_main(
            app,
            "web-container-blocked",
            BlockedPayload {
                reason: "已拦截危险可执行文件下载".into(),
                url: url.to_string(),
            },
        );
        return false;
    }

    if track_embedded {
        if let Ok(mut cur) = app.state::<WebContainerState>().current_url.lock() {
            *cur = Some(url.to_string());
        };
        emit_to_main(
            app,
            "web-container-nav",
            NavPayload {
                url: url.to_string(),
            },
        );
        emit_to_main(
            app,
            "web-container-loading",
            LoadingPayload {
                loading: true,
                url: url.to_string(),
            },
        );
    }
    true
}

fn handle_download(app: &AppHandle, event: DownloadEvent) -> bool {
    if let DownloadEvent::Finished { url, path, success, .. } = event {
        if !success
            && (is_blocked_download_url(&url)
                || url.path().to_ascii_lowercase().ends_with(".json")
                || !(is_safe_http_url(&url)
                    || (url.scheme() == "blob"
                        && Url::parse(url.path()).is_ok_and(|origin| is_safe_http_url(&origin)))))
        {
            return true;
        }
        let message = if success {
            path.map(|path| format!("已下载至 {}", path.display()))
                .unwrap_or_else(|| "文件已下载".to_owned())
        } else {
            "下载未完成".to_owned()
        };
        emit_to_main(app, "web-container-download", message);
        return true;
    }
    if let DownloadEvent::Requested { url, destination } = event {
        let unsafe_name = destination.extension().and_then(|ext| ext.to_str())
            .is_some_and(|ext| BLOCKED_DOWNLOAD_EXTS.iter().any(|bad| ext.eq_ignore_ascii_case(bad)));
        if unsafe_name || is_blocked_download_url(&url) {
            emit_to_main(
                app,
                "web-container-blocked",
                BlockedPayload {
                    reason: "已拦截高风险文件下载".into(),
                    url: url.to_string(),
                },
            );
            return false;
        }
        // 拦截 .json 源文件的直接下载，转为导入候选并唤起主窗口
        if url.path().to_ascii_lowercase().ends_with(".json") && is_safe_http_url(&url) {
            emit_to_main(
                app,
                "web-container-legado-import",
                ImportPayload {
                    src: url.to_string(),
                    raw_link: url.to_string(),
                },
            );
            focus_main_window(app);
            return false;
        }
        let allowed = is_safe_http_url(&url) || (url.scheme() == "blob"
            && Url::parse(url.path()).is_ok_and(|origin| is_safe_http_url(&origin)));
        let message = if allowed { "正在下载文件…" } else { "下载地址不受支持" };
        emit_to_main(app, "web-container-download", message);
        return allowed;
    }
    true
}

const DETACHED_SHORTCUTS_JS: &str = r#"(() => {
  window.addEventListener('keydown', (e) => {
    if (e.altKey && e.key === 'ArrowLeft') { e.preventDefault(); history.back(); }
    else if (e.altKey && e.key === 'ArrowRight') { e.preventDefault(); history.forward(); }
    else if (e.key === 'F5' || ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'r')) { e.preventDefault(); location.reload(); }
  });
})();"#;

// Keep the original click and form submission inside WebView2 so the site retains
// its referrer, cookies and POST body. Scripted popups still use on_new_window.
const SAME_VIEW_LINKS_JS: &str = include_str!("web_container_links.js");

// Passive in-page media URL observer for MSE/HLS players (zero IPC; read only when user clicks Save to Docs).
const MEDIA_SNIFFER_JS: &str = r#"(() => {
  if (window.__kairosMediaSniffer) return;
  window.__kairosMediaSniffer = true;
  const list = [];
  const seen = new Set();
  const MEDIA_RE = /\.(?:m3u8|mp4|webm|mov|m4v|mpd|flv)(?:[?#]|$)/i;
  const record = (raw) => {
    if (typeof raw !== 'string' || list.length >= 40) return;
    let u = raw.trim();
    if (!u || u.startsWith('blob:') || u.startsWith('data:')) return;
    try { u = new URL(u, location.href).href; } catch { return; }
    if (!/^https?:\/\//i.test(u) || !MEDIA_RE.test(u) || seen.has(u)) return;
    seen.add(u);
    list.push(u);
  };
  Object.defineProperty(window, '__kairosSniffedMedia', { value: list, configurable: false, enumerable: false, writable: false });
  try {
    if (typeof window.fetch === 'function') {
      const origFetch = window.fetch;
      window.fetch = function(input, init) {
        try {
          const u = typeof input === 'string' ? input : (input && input.url ? input.url : '');
          record(u);
        } catch (_) {}
        return origFetch.apply(this, arguments);
      };
    }
  } catch (_) {}
  try {
    if (window.XMLHttpRequest && window.XMLHttpRequest.prototype && window.XMLHttpRequest.prototype.open) {
      const origOpen = window.XMLHttpRequest.prototype.open;
      window.XMLHttpRequest.prototype.open = function(method, url) {
        try { if (typeof url === 'string') record(url); } catch (_) {}
        return origOpen.apply(this, arguments);
      };
    }
  } catch (_) {}
})();"#;

fn open_detached_window_inner(
    app: &AppHandle,
    url: Url,
    title: String,
    user_agent: Option<String>,
    inject_js: Option<String>,
) -> Result<String, String> {
    if !is_safe_http_url(&url) {
        return Err("仅支持打开公网 HTTP/HTTPS 网页".into());
    }
    let profile = container_profile_dir(app)?;
    let seq = WINDOW_SEQ.fetch_add(1, Ordering::Relaxed);
    let label = format!("rss-win-{seq}");
    let nav_app = app.clone();
    let popup_app = app.clone();
    let popup_label = label.clone();
    let dl_app = app.clone();

    // 该独立窗口 label 不在任何 capabilities 白名单中，天然零 Tauri IPC 权限
    let mut builder = WebviewWindowBuilder::new(app, &label, WebviewUrl::External(url))
        .title(if title.trim().is_empty() { "轻应用" } else { title.trim() })
        .inner_size(1100.0, 760.0)
        .min_inner_size(380.0, 480.0)
        .center()
        .background_color(Color(245, 246, 248, 255))
        .data_directory(profile)
        .devtools(false)
        .initialization_script(SAME_VIEW_LINKS_JS)
        .initialization_script(DETACHED_SHORTCUTS_JS)
        .on_navigation(move |target| handle_navigation(&nav_app, target, false))
        .on_new_window(move |target, _| {
            if handle_navigation(&popup_app, &target, false) {
                if let Some(win) = popup_app.get_webview_window(&popup_label) {
                    tauri::async_runtime::spawn(async move {
                        let _ = win.navigate(target);
                    });
                }
            }
            NewWindowResponse::Deny
        })
        .on_download(move |_, event| handle_download(&dl_app, event));

    if let Some(ua) = user_agent.as_deref().map(str::trim).filter(|s| !s.is_empty() && s.len() <= 512) {
        builder = builder.user_agent(ua);
    }
    if let Some(js) = inject_js.as_deref().map(wrap_user_inject_script).filter(|s| !s.is_empty()) {
        builder = builder.initialization_script(&js);
    }

    let win = builder
        .build()
        .map_err(|_| "无法创建独立轻应用窗口，请检查 WebView2 运行环境")?;
    let _ = win.set_focus();
    Ok(label)
}

fn valid_bounds(bounds: Option<ContainerBounds>) -> Result<(LogicalPosition<f64>, LogicalSize<f64>), String> {
    let b = bounds.ok_or("缺少容器区域尺寸")?;
    if ![b.x, b.y, b.width, b.height]
        .into_iter()
        .all(|n| n.is_finite() && (0.0..=16384.0).contains(&n))
        || b.width < 1.0
        || b.height < 1.0
    {
        return Err("容器区域尺寸无效".into());
    }
    Ok((LogicalPosition::new(b.x, b.y), LogicalSize::new(b.width, b.height)))
}

#[tauri::command]
pub async fn web_container_control(
    app: AppHandle,
    input: ContainerCommandInput,
) -> Result<Option<String>, String> {
    let existing = app.get_webview(EMBEDDED_LABEL);

    match input.action {
        ContainerAction::Open => {
            let raw_url = input.url.as_deref().ok_or("缺少目标网址")?;
            let url = Url::parse(raw_url.trim()).map_err(|_| "目标网址格式无效")?;
            if !is_safe_http_url(&url) {
                return Err("仅支持打开公网 HTTP/HTTPS 网页".into());
            }
            let (position, size) = valid_bounds(input.bounds)?;

            if let Some(child) = existing {
                let _ = child.hide();
                let _ = child.close();
            }

            {
                let state = app.state::<WebContainerState>();
                if let Ok(mut u) = state.current_url.lock() { *u = Some(url.to_string()); };
                if let Ok(mut t) = state.current_title.lock() { *t = input.title.clone(); };
                if let Ok(mut ua) = state.current_ua.lock() { *ua = input.user_agent.clone(); };
                if let Ok(mut js) = state.current_script.lock() { *js = input.inject_js.clone(); };
            }

            emit_to_main(
                &app,
                "web-container-loading",
                LoadingPayload {
                    loading: true,
                    url: url.to_string(),
                },
            );

            let window = app.get_window("main").ok_or("主窗口未打开")?;
            let profile = container_profile_dir(&app)?;
            let nav_app = app.clone();
            let popup_app = app.clone();
            let dl_app = app.clone();
            let load_app = app.clone();

            // rss-embedded 不在任何 capabilities 白名单内，严格零 IPC 权限
            let mut builder = WebviewBuilder::new(EMBEDDED_LABEL, WebviewUrl::External(url.clone()))
                .background_color(Color(245, 246, 248, 255))
                .data_directory(profile)
                .devtools(false)
                .initialization_script(SAME_VIEW_LINKS_JS)
                .initialization_script(MEDIA_SNIFFER_JS)
                .on_navigation(move |target| handle_navigation(&nav_app, target, true))
                .on_page_load(move |_, payload| {
                    let loading = matches!(payload.event(), PageLoadEvent::Started);
                    let page_url = payload.url().to_string();
                    if !loading {
                        if let Ok(mut cur) = load_app.state::<WebContainerState>().current_url.lock() {
                            *cur = Some(page_url.clone());
                        };
                        emit_to_main(&load_app, "web-container-nav", NavPayload { url: page_url.clone() });
                    }
                    emit_to_main(&load_app, "web-container-loading", LoadingPayload { loading, url: page_url });
                })
                .on_new_window(move |target, _| {
                    if handle_navigation(&popup_app, &target, true) {
                        if let Some(child) = popup_app.get_webview(EMBEDDED_LABEL) {
                            tauri::async_runtime::spawn(async move {
                                let _ = child.navigate(target);
                            });
                        }
                    }
                    NewWindowResponse::Deny
                })
                .on_download(move |_, event| handle_download(&dl_app, event));

            if let Some(ua) = input.user_agent.as_deref().map(str::trim).filter(|s| !s.is_empty() && s.len() <= 512) {
                builder = builder.user_agent(ua);
            }
            if let Some(js) = input.inject_js.as_deref().map(wrap_user_inject_script).filter(|s| !s.is_empty()) {
                builder = builder.initialization_script(&js);
            }

            let created = window
                .add_child(builder, position, size)
                .map_err(|_| "无法启动内嵌轻应用容器，请检查 WebView2 是否正常")?;
            let _ = created.set_focus();
            Ok(Some(url.to_string()))
        }
        ContainerAction::Resize => {
            if let Some(child) = existing {
                let (position, size) = valid_bounds(input.bounds)?;
                child
                    .set_bounds(Rect {
                        position: position.into(),
                        size: size.into(),
                    })
                    .map_err(|_| "无法调整内嵌容器尺寸")?;
            }
            Ok(None)
        }
        ContainerAction::Show => {
            if let Some(child) = existing {
                if input.bounds.is_some() {
                    let (position, size) = valid_bounds(input.bounds)?;
                    let _ = child.set_bounds(Rect {
                        position: position.into(),
                        size: size.into(),
                    });
                }
                child.show().map_err(|_| "无法显示内嵌容器")?;
            }
            Ok(None)
        }
        ContainerAction::Hide => {
            if let Some(child) = existing {
                let _ = child.hide();
            }
            Ok(None)
        }
        ContainerAction::Close => {
            if let Some(child) = existing {
                let _ = child.hide();
                let _ = child.close();
            }
            emit_to_main(
                &app,
                "web-container-loading",
                LoadingPayload {
                    loading: false,
                    url: String::new(),
                },
            );
            Ok(None)
        }
        ContainerAction::Back => {
            if let Some(child) = existing {
                let _ = child.eval("window.history.back()");
            }
            Ok(None)
        }
        ContainerAction::Forward => {
            if let Some(child) = existing {
                let _ = child.eval("window.history.forward()");
            }
            Ok(None)
        }
        ContainerAction::Reload => {
            if let Some(child) = existing {
                emit_to_main(
                    &app,
                    "web-container-loading",
                    LoadingPayload {
                        loading: true,
                        url: String::new(),
                    },
                );
                let _ = child.eval("window.location.reload()");
            }
            Ok(None)
        }
        ContainerAction::Detach => {
            let state = app.state::<WebContainerState>();
            let url_str = input
                .url
                .or_else(|| state.current_url.lock().ok().and_then(|u| u.clone()))
                .ok_or("当前没有可拆出的页面")?;
            let title = input
                .title
                .or_else(|| state.current_title.lock().ok().and_then(|t| t.clone()))
                .unwrap_or_else(|| "轻应用".into());
            let ua = input
                .user_agent
                .or_else(|| state.current_ua.lock().ok().and_then(|u| u.clone()));
            let js = input
                .inject_js
                .or_else(|| state.current_script.lock().ok().and_then(|s| s.clone()));

            let url = Url::parse(url_str.trim()).map_err(|_| "目标网址格式无效")?;

            // 先隐藏并释放内嵌子 WebView，避免新旧 WebView2 争抢同目录锁与主 UI 线程造成白屏卡顿
            if let Some(child) = existing {
                let _ = child.hide();
                let _ = child.close();
            }

            // 在异步任务中创建独立窗口，避免同步阻塞主窗口 IPC 响应
            let spawn_app = app.clone();
            let result = tauri::async_runtime::spawn_blocking(move || {
                open_detached_window_inner(&spawn_app, url, title, ua, js)
            })
            .await
            .map_err(|_| "创建独立窗口失败".to_owned())??;

            Ok(Some(result))
        }
        ContainerAction::Capture => {
            let child = existing.ok_or("内嵌容器尚未打开")?;
            let seq = WINDOW_SEQ.fetch_add(1, Ordering::Relaxed);
            let nanos = std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .map(|d| d.as_nanos())
                .unwrap_or(0);
            let token = format!("cap-{seq}-{nanos:x}");
            let (sender, receiver) = std::sync::mpsc::sync_channel::<String>(1);
            {
                let state = app.state::<WebContainerState>();
                if let Ok(mut guard) = state.pending_capture.lock() {
                    *guard = Some(PendingCapture { token: token.clone(), sender });
                };
            }
            let script = build_capture_script(&token);
            if child.eval(&script).is_err() {
                if let Ok(mut guard) = app.state::<WebContainerState>().pending_capture.lock() {
                    if guard.as_ref().is_some_and(|p| p.token == token) {
                        *guard = None;
                    }
                }
                return Err("无法读取当前网页内容".into());
            }
            let captured = tauri::async_runtime::spawn_blocking(move || {
                receiver.recv_timeout(Duration::from_secs(4)).ok()
            })
            .await
            .ok()
            .flatten();
            if let Ok(mut guard) = app.state::<WebContainerState>().pending_capture.lock() {
                if guard.as_ref().is_some_and(|p| p.token == token) {
                    *guard = None;
                }
            }
            match captured {
                Some(json) => Ok(Some(json)),
                None => Err("提取页面内容超时".into()),
            }
        }
    }
}

fn build_capture_script(token: &str) -> String {
    format!(
        r##"(() => {{
  const token = "{token}";
  const abs = (u, base) => {{ try {{ return u ? new URL(u, base || location.href).href : ""; }} catch {{ return ""; }} }};
  const isHttp = (u) => /^https?:\/\//i.test(u);
  const isPlaceholderImg = (u) => !u || /(?:loading|placeholder|blank|spacer|transparent|1x1)\.(?:gif|png|svg|webp)(?:[?#]|$)/i.test(u) || /\/images\/loading/i.test(u) || /^data:image\/gif;base64,R0lGODlhAQAB/i.test(u);
  const pickBestSrcset = (raw) => {{
    if (!raw) return "";
    let bestUrl = "";
    let bestScore = -1;
    for (const part of String(raw).split(",")) {{
      const tokens = part.trim().split(/\s+/);
      const u = tokens[0] || "";
      if (!u) continue;
      const desc = tokens[1] || "";
      const num = parseFloat(desc) || 1;
      const score = desc.endsWith("w") ? num : desc.endsWith("x") ? num * 1000 : 1;
      if (score >= bestScore) {{ bestScore = score; bestUrl = u; }}
    }}
    return bestUrl;
  }};
  const LAZY_ATTRS = [
    "z-image-loader-url", "data-original", "data-hi-res-src", "data-full-src", "data-big-src",
    "data-origin", "data-actualsrc", "data-src", "data-lazy-src", "data-lazy",
    "data-echo", "data-url", "data-img", "data-ks-lazyload", "lay-src"
  ];
  const getImgRaw = (img) => {{
    for (const a of LAZY_ATTRS) {{
      const v = img.getAttribute(a);
      if (v && !isPlaceholderImg(v.trim())) return v.trim();
    }}
    const ss = pickBestSrcset(img.getAttribute("data-srcset") || img.getAttribute("srcset") || "");
    if (ss && !isPlaceholderImg(ss)) return ss;
    const cur = (img.currentSrc || img.getAttribute("src") || "").trim();
    return isPlaceholderImg(cur) ? "" : cur;
  }};

  const seenImg = new Set();
  const images = [];
  const pushImg = (raw, alt, w, h, base) => {{
    if (images.length >= 160) return;
    const src = abs((raw || "").trim(), base);
    if (!src || (!isHttp(src) && !/^data:image\//i.test(src)) || isPlaceholderImg(src) || seenImg.has(src)) return;
    seenImg.add(src);
    images.push({{ src, alt: (alt || "").trim().slice(0, 120), width: w || 0, height: h || 0 }});
  }};

  const seenVid = new Set();
  const videos = [];
  let defaultPoster = "";
  const metaImg = document.querySelector('meta[property="og:image"],meta[name="twitter:image"]');
  if (metaImg) {{
    const p = abs(metaImg.getAttribute("content") || "");
    if (isHttp(p)) defaultPoster = p;
  }}
  const classifyVid = (u, mime) => {{
    const m = (mime || "").toLowerCase();
    if (/\.m3u8(?:[?#]|$)/i.test(u) || m.includes("mpegurl")) return "hls";
    if (/\.(?:mp4|webm|ogg|mov|m4v)(?:[?#]|$)/i.test(u) || m.startsWith("video/")) return "direct";
    return "embed";
  }};
  const addVid = (rawSrc, rawPoster, kind, base) => {{
    if (videos.length >= 40) return;
    const cleaned = String(rawSrc || "").replace(/\\\//g, "/").replace(/\\u0026/gi, "&").replace(/&amp;/g, "&").trim();
    const u = abs(cleaned, base);
    if (!u || !isHttp(u) || seenVid.has(u)) return;
    if (/\.(?:js|css|json|jpg|jpeg|png|webp|gif|svg|woff2?)(?:[?#]|$)/i.test(u)) return;
    seenVid.add(u);
    const p = abs((rawPoster || defaultPoster || "").trim(), base);
    videos.push({{ src: u, poster: isHttp(p) ? p : "", kind: kind || classifyVid(u, "") }});
  }};

  const scanDoc = (doc, win, base) => {{
    for (const img of doc.querySelectorAll("img")) {{
      const w = img.naturalWidth || img.width || 0;
      const h = img.naturalHeight || img.height || 0;
      if (img.complete && w > 0 && h > 0 && w < 48 && h < 48) continue;
      const parentA = img.closest("a[href]");
      const aHref = parentA ? (parentA.getAttribute("href") || "").trim() : "";
      if (aHref && /\.(?:jpe?g|png|webp|avif|gif|bmp)(?:[?#]|$)/i.test(aHref)) {{
        pushImg(aHref, img.alt || img.title || "", w, h, base);
      }}
      pushImg(getImgRaw(img), img.alt || img.title || "", w, h, base);
    }}
    for (const srcEl of doc.querySelectorAll("picture source")) {{
      const best = pickBestSrcset(srcEl.getAttribute("data-srcset") || srcEl.getAttribute("srcset") || "");
      if (best) pushImg(best, "", 0, 0, base);
    }}
    for (const a of doc.querySelectorAll("a[href]")) {{
      const href = (a.getAttribute("href") || "").trim();
      if (/\.(?:jpe?g|png|webp|avif|gif)(?:[?#]|$)/i.test(href)) {{
        pushImg(href, a.getAttribute("title") || a.textContent || "", 0, 0, base);
      }} else if (/\.(?:m3u8|mp4|webm|mov|m4v)(?:[?#]|$)/i.test(href)) {{
        addVid(href, "", null, base);
      }}
    }}
    let bgChecked = 0;
    for (const el of doc.querySelectorAll("[style*='background'], .cover, .poster, .img, .thumb, [data-bg], [data-background]")) {{
      if (bgChecked++ >= 220 || images.length >= 160) break;
      const dataBg = el.getAttribute("data-bg") || el.getAttribute("data-background") || "";
      if (dataBg) pushImg(dataBg, el.getAttribute("title") || "", 0, 0, base);
      const st = el.getAttribute("style") || "";
      const m = st.match(/url\(\s*['"]?([^'")\s]+)['"]?\s*\)/i);
      if (m) pushImg(m[1], el.getAttribute("title") || "", 0, 0, base);
      else if (win && win.getComputedStyle) {{
        try {{
          const rect = el.getBoundingClientRect();
          if (rect.width >= 120 && rect.height >= 120) {{
            const bg = win.getComputedStyle(el).backgroundImage || "";
            const cm = bg.match(/url\(\s*['"]?([^'")\s]+)['"]?\s*\)/i);
            if (cm) pushImg(cm[1], el.getAttribute("title") || "", Math.round(rect.width), Math.round(rect.height), base);
          }}
        }} catch (_) {{}}
      }}
    }}
    let canvasCount = 0;
    for (const cv of doc.querySelectorAll("canvas")) {{
      if (canvasCount >= 12 || images.length >= 160) break;
      if (cv.width >= 240 && cv.height >= 240) {{
        try {{
          const dataUrl = cv.toDataURL("image/webp", 0.82);
          if (dataUrl && dataUrl.length < 180000) {{
            pushImg(dataUrl, "画布图片", cv.width, cv.height, base);
            canvasCount++;
          }}
        }} catch (_) {{}}
      }}
    }}

    for (const v of doc.querySelectorAll("video")) {{
      const poster = v.getAttribute("poster") || v.getAttribute("data-poster") || "";
      if (poster && !defaultPoster) {{
        const p = abs(poster, base);
        if (isHttp(p)) defaultPoster = p;
      }}
      for (const attr of ["data-src", "data-url", "data-fallback", "data-hls", "data-video", "src"]) {{
        const val = v.getAttribute(attr);
        if (val) addVid(val, poster, null, base);
      }}
      if (v.currentSrc && isHttp(v.currentSrc)) addVid(v.currentSrc, poster, null, base);
      for (const s of v.querySelectorAll("source")) {{
        const su = s.getAttribute("data-src") || s.getAttribute("src") || "";
        const st = s.getAttribute("type") || "";
        if (su) addVid(su, poster, classifyVid(su, st), base);
      }}
    }}
    for (const el of doc.querySelectorAll("#video-player[data-src], [data-video-url], [data-play-url], [data-hls-url], [data-svf-video], [data-inline-videos], [data-src*='.m3u8'], [data-src*='.mp4']")) {{
      for (const attr of ["data-src", "data-video-url", "data-play-url", "data-hls-url", "data-fallback"]) {{
        const val = el.getAttribute(attr);
        if (val) addVid(val, el.getAttribute("data-poster") || "", null, base);
      }}
      const inlineRaw = el.getAttribute("data-inline-videos");
      if (inlineRaw) {{
        try {{
          const arr = JSON.parse(inlineRaw);
          if (Array.isArray(arr)) for (const item of arr) if (item && item.src) addVid(item.src, item.poster || "", null, base);
        }} catch (_) {{}}
      }}
    }}
    for (const m of doc.querySelectorAll('meta[property^="og:video"], meta[itemprop="contentUrl"]')) {{
      const c = m.getAttribute("content") || "";
      if (c) addVid(c, "", null, base);
    }}
    if (win && Array.isArray(win.__kairosSniffedMedia)) {{
      for (const su of win.__kairosSniffedMedia) addVid(su, "", null, base);
    }}
    try {{
      if (win && win.performance && win.performance.getEntriesByType) {{
        for (const entry of win.performance.getEntriesByType("resource")) {{
          const name = entry && entry.name ? String(entry.name) : "";
          if (/\.(?:m3u8|mp4|webm|mov|m4v|mpd|flv)(?:[?#]|$)/i.test(name)) addVid(name, "", null, base);
        }}
      }}
    }} catch (_) {{}}

    for (const sc of doc.querySelectorAll("script")) {{
      const txt = sc.textContent || "";
      if (!txt || txt.length > 300000) continue;
      if (sc.id === "ai-playback-data") {{
        try {{
          const c = JSON.parse(txt);
          const eps = (c && Array.isArray(c.episodes) && c.episodes.length) ? c.episodes : (c && c.fullUrl ? String(c.fullUrl).split("#") : []);
          for (const ep of eps) addVid(ep, "", null, base);
        }} catch (_) {{}}
      }}
      if ((sc.getAttribute("type") || "").toLowerCase() === "application/ld+json") {{
        try {{
          const ld = JSON.parse(txt);
          const items = Array.isArray(ld) ? ld : [ld];
          for (const it of items) {{
            if (it && it.contentUrl) addVid(it.contentUrl, it.thumbnailUrl || "", null, base);
            if (it && it.embedUrl) addVid(it.embedUrl, it.thumbnailUrl || "", "embed", base);
          }}
        }} catch (_) {{}}
      }}
      const vc = txt.match(/window\.videoConfig\s*=\s*(\{{[\s\S]{{1,4000}}?\}})\s*;/);
      if (vc) {{
        try {{
          const obj = JSON.parse(vc[1]);
          if (obj && obj.img && !defaultPoster) defaultPoster = abs(obj.img, base);
          if (obj && obj.url) addVid(obj.url, obj.img || "", null, base);
        }} catch (_) {{}}
      }}
      const pa = txt.match(/player_aaaa\s*=\s*(\{{[\s\S]{{10,4000}}?\}})/);
      if (pa) {{
        try {{
          const obj = JSON.parse(pa[1]);
          if (obj && typeof obj.url === "string") {{
            let u = obj.url.trim();
            if (obj.encrypt === 1 || obj.encrypt === "1") try {{ u = decodeURIComponent(u); }} catch (_) {{}}
            else if (obj.encrypt === 2 || obj.encrypt === "2") try {{ u = decodeURIComponent(atob(u)); }} catch (_) {{}}
            addVid(u, "", null, base);
          }}
        }} catch (_) {{}}
      }}
      const urlRe = /["'](https?:\\?\/\\?\/[^"'\s<>]+\.(?:m3u8|mp4|webm|mov|m4v)(?:\?[^"'\s<>]*)?)["']/gi;
      let um;
      while ((um = urlRe.exec(txt)) !== null) {{
        addVid(um[1], "", null, base);
        if (videos.length >= 40) break;
      }}
    }}

    for (const f of doc.querySelectorAll("iframe")) {{
      const fu = abs(f.getAttribute("data-src") || f.getAttribute("src") || "", base);
      if (isHttp(fu) && /(?:player|video|embed|play|m3u8|mp4|dplayer|artplayer|hls|vod|stream|bilibili|youtube|vimeo|iqiyi|youku)/i.test(fu)) {{
        addVid(fu, "", "embed", base);
      }}
      try {{
        if (f.contentDocument && f.contentDocument !== doc) {{
          scanDoc(f.contentDocument, f.contentWindow, fu || base);
        }}
      }} catch (_) {{}}
    }}
  }};

  scanDoc(document, window, location.href);
  if (images.length === 0 && defaultPoster) pushImg(defaultPoster, document.title || "", 0, 0, location.href);

  const root = document.querySelector("article, main, [role='main'], #content, .content, .article-content") || document.body;
  let html = "";
  if (root) {{
    const clone = root.cloneNode(true);
    for (const bad of clone.querySelectorAll("script,style,noscript,svg,iframe,nav,footer,aside,form,button,input,select,textarea")) bad.remove();
    for (const img of clone.querySelectorAll("img")) {{
      const u = abs(getImgRaw(img), location.href);
      if (u && (isHttp(u) || /^data:image\//i.test(u))) img.setAttribute("src", u);
      img.removeAttribute("srcset");
    }}
    for (const a of clone.querySelectorAll("a[href]")) {{
      const u = abs(a.getAttribute("href") || "");
      if (u && isHttp(u)) a.setAttribute("href", u);
    }}
    html = clone.innerHTML;
  }}
  const build = (h, imgs) => JSON.stringify({{ url: location.href, title: (document.title || "").trim(), html: h, images: imgs, videos }});
  let payload = build(html, images);
  if (encodeURIComponent(payload).length > 360000) payload = build(html.slice(0, 60000), images);
  if (encodeURIComponent(payload).length > 360000) payload = build("", images);
  if (encodeURIComponent(payload).length > 360000) payload = build("", images.filter((i) => isHttp(i.src)));
  location.href = "kairos-clip://" + token + "?d=" + encodeURIComponent(payload);
}})();"##
    )
}

#[tauri::command]
pub async fn web_container_open_window(
    app: AppHandle,
    url: String,
    title: Option<String>,
    user_agent: Option<String>,
    inject_js: Option<String>,
) -> Result<String, String> {
    let parsed = Url::parse(url.trim()).map_err(|_| "目标网址格式无效")?;
    let spawn_app = app.clone();
    let title_str = title.unwrap_or_else(|| "轻应用".into());
    tauri::async_runtime::spawn_blocking(move || {
        open_detached_window_inner(&spawn_app, parsed, title_str, user_agent, inject_js)
    })
    .await
    .map_err(|_| "创建独立窗口失败".to_owned())?
}

#[tauri::command]
pub async fn web_container_clear_data(app: AppHandle) -> Result<(), String> {
    if let Some(child) = app.get_webview(EMBEDDED_LABEL) {
        let _ = child.clear_all_browsing_data();
        let _ = child.close();
    }
    for (label, win) in app.webview_windows() {
        if label.starts_with("rss-win-") {
            let _ = win.clear_all_browsing_data();
            let _ = win.close();
        }
    }
    Ok(())
}

fn detect_system_proxy_url() -> Option<String> {
    for key in ["HTTPS_PROXY", "https_proxy", "HTTP_PROXY", "http_proxy", "ALL_PROXY", "all_proxy"] {
        if let Ok(val) = std::env::var(key) {
            let trimmed = val.trim();
            if !trimmed.is_empty() {
                return Some(if trimmed.contains("://") {
                    trimmed.to_owned()
                } else {
                    format!("http://{trimmed}")
                });
            }
        }
    }
    #[cfg(target_os = "windows")]
    {
        use winreg::{enums::HKEY_CURRENT_USER, RegKey};
        let settings = RegKey::predef(HKEY_CURRENT_USER)
            .open_subkey(r"Software\Microsoft\Windows\CurrentVersion\Internet Settings").ok()?;
        if settings.get_value::<u32, _>("ProxyEnable").ok()? == 0 {
            return None;
        }
        let server: String = settings.get_value("ProxyServer").ok()?;
        let raw = server.trim();
        let chosen = if raw.contains('=') {
            raw.split(';').find_map(|p| p.trim().strip_prefix("https="))
                .or_else(|| raw.split(';').find_map(|p| p.trim().strip_prefix("http=")))
                .or_else(|| raw.split(';').next()?.split_once('=').map(|(_, v)| v))?
                .trim()
        } else {
            raw
        };
        if !chosen.is_empty() {
            return Some(if chosen.contains("://") { chosen.to_owned() } else { format!("http://{chosen}") });
        }
    }
    None
}

fn build_cookie_header(jar: &Mutex<HashMap<String, HashMap<String, String>>>, host: &str) -> Option<String> {
    let guard = jar.lock().ok()?;
    let map = guard.get(host)?;
    if map.is_empty() {
        return None;
    }
    let joined = map
        .iter()
        .map(|(k, v)| format!("{k}={v}"))
        .collect::<Vec<_>>()
        .join("; ");
    if joined.is_empty() { None } else { Some(joined) }
}

fn absorb_set_cookies(
    jar: &Mutex<HashMap<String, HashMap<String, String>>>,
    host: &str,
    headers: &HeaderMap,
) {
    let mut pairs: Vec<(String, Option<String>)> = Vec::new();
    for val in headers.get_all("set-cookie") {
        let Ok(raw) = val.to_str() else { continue };
        let mut parts = raw.split(';');
        let Some(first) = parts.next() else { continue };
        let Some((name, value)) = first.split_once('=') else { continue };
        let name = name.trim();
        let value = value.trim();
        if name.is_empty() || name.len() > 128 || value.len() > 4096 {
            continue;
        }
        let expired = parts.any(|attr| {
            let trimmed = attr.trim();
            trimmed
                .strip_prefix("Max-Age=")
                .or_else(|| trimmed.strip_prefix("max-age="))
                .and_then(|n| n.trim().parse::<i64>().ok())
                .is_some_and(|n| n <= 0)
        });
        if expired || value.is_empty() {
            pairs.push((name.to_owned(), None));
        } else {
            pairs.push((name.to_owned(), Some(value.to_owned())));
        }
    }
    if pairs.is_empty() {
        return;
    }
    if let Ok(mut guard) = jar.lock() {
        if !guard.contains_key(host) && guard.len() >= 64 {
            if let Some(evict) = guard.keys().next().cloned() {
                guard.remove(&evict);
            }
        }
        let entry = guard.entry(host.to_owned()).or_default();
        for (k, v) in pairs {
            match v {
                Some(val) => {
                    if entry.len() < 32 || entry.contains_key(&k) {
                        entry.insert(k, val);
                    }
                }
                None => {
                    entry.remove(&k);
                }
            }
        }
    }
}

async fn perform_fetch(
    initial: Url,
    method: &str,
    body: Option<&str>,
    base_headers: &HeaderMap,
    proxy_url: Option<&str>,
    cookie_jar: &Mutex<HashMap<String, HashMap<String, String>>>,
    binary: bool,
) -> Result<FetchUrlResult, String> {
    let via_proxy = proxy_url.is_some();
    let mut builder = reqwest::Client::builder()
        .redirect(Policy::none())
        .connect_timeout(Duration::from_secs(10))
        .timeout(Duration::from_secs(25));
    if let Some(px) = proxy_url {
        let proxy = reqwest::Proxy::all(px).map_err(|_| "系统代理地址格式无效")?;
        builder = builder.proxy(proxy);
    } else {
        builder = builder.no_proxy();
    }
    let client = builder.build().map_err(|_| "无法初始化网络客户端")?;

    let mut current = initial;
    let mut use_post = method.eq_ignore_ascii_case("POST");
    let mut current_body = body.map(str::to_owned);
    for hop in 0..=MAX_REDIRECTS {
        if !is_safe_http_url(&current) {
            return Err("仅允许访问公网 HTTP/HTTPS 地址".into());
        }
        // 仅在直连模式下校验本机 DNS；经系统代理时域名由代理节点远端解析，本机 DNS 可能被污染为 127.0.0.1/0.0.0.0
        if !via_proxy {
            let check_url = current.clone();
            tauri::async_runtime::spawn_blocking(move || verify_dns_public(&check_url))
                .await
                .map_err(|_| "域名校验失败")??;
        }

        let mut req_headers = base_headers.clone();
        let host_key = current.host_str().map(|h| h.to_ascii_lowercase());
        if let Some(ref host) = host_key {
            if let Some(cookie_str) = build_cookie_header(cookie_jar, host) {
                if let Ok(val) = HeaderValue::from_str(&cookie_str) {
                    req_headers.insert(HeaderName::from_static("cookie"), val);
                }
            }
        }
        if use_post {
            if !req_headers.contains_key("content-type") {
                let ct = if current_body.as_deref().is_some_and(|b| b.trim_start().starts_with('{') || b.trim_start().starts_with('[')) {
                    "application/json; charset=utf-8"
                } else {
                    "application/x-www-form-urlencoded; charset=utf-8"
                };
                req_headers.insert(HeaderName::from_static("content-type"), HeaderValue::from_static(ct));
            }
            if let Some(ref host) = host_key {
                let origin = match current.port() {
                    Some(p) => format!("{}://{host}:{p}", current.scheme()),
                    None => format!("{}://{host}", current.scheme()),
                };
                if !req_headers.contains_key("origin") {
                    if let Ok(val) = HeaderValue::from_str(&origin) {
                        req_headers.insert(HeaderName::from_static("origin"), val);
                    }
                }
                if !req_headers.contains_key("referer") {
                    if let Ok(val) = HeaderValue::from_str(&format!("{origin}/")) {
                        req_headers.insert(HeaderName::from_static("referer"), val);
                    }
                }
            }
        }

        let req = if use_post {
            client
                .post(current.clone())
                .headers(req_headers)
                .body(current_body.clone().unwrap_or_default())
        } else {
            client.get(current.clone()).headers(req_headers)
        };

        let resp = req
            .send()
            .await
            .map_err(|err| format!("网络请求失败：{err}"))?;

        if let Some(ref host) = host_key {
            absorb_set_cookies(cookie_jar, host, resp.headers());
        }

        let status = resp.status();
        if status.is_redirection() {
            if hop == MAX_REDIRECTS {
                return Err("重定向次数过多".into());
            }
            let loc = resp
                .headers()
                .get("location")
                .and_then(|v| v.to_str().ok())
                .ok_or("重定向缺少目标地址")?;
            current = current.join(loc).map_err(|_| "重定向目标地址无效")?;
            if matches!(status.as_u16(), 301 | 302 | 303) && use_post {
                use_post = false;
                current_body = None;
            }
            continue;
        }

        let content_type = resp
            .headers()
            .get("content-type")
            .and_then(|v| v.to_str().ok())
            .unwrap_or("")
            .to_owned();

        let mut resp = resp;
        let max_bytes = if binary { 8 * 1024 * 1024 } else { MAX_FETCH_BYTES };
        let mut buf: Vec<u8> = Vec::new();
        while let Some(chunk) = resp.chunk().await.map_err(|err| format!("读取响应失败：{err}"))? {
            if buf.len().saturating_add(chunk.len()) > max_bytes {
                return Err(if binary { "返回二进制内容超过 8 MB 上限".into() } else { "返回内容超过 5 MB 上限".into() });
            }
            buf.extend_from_slice(&chunk);
        }

        let body = if binary {
            STANDARD.encode(&buf)
        } else {
            let raw_body = String::from_utf8_lossy(&buf);
            raw_body.strip_prefix('\u{feff}').unwrap_or(&raw_body).to_owned()
        };
        return Ok(FetchUrlResult {
            status: status.as_u16(),
            final_url: current.to_string(),
            content_type,
            body,
        });
    }

    Err("重定向次数过多".into())
}

#[tauri::command]
pub async fn rss_fetch_url(
    state: tauri::State<'_, WebContainerState>,
    url: String,
    headers: Option<HashMap<String, String>>,
    method: Option<String>,
    body: Option<String>,
    binary: Option<bool>,
) -> Result<FetchUrlResult, String> {
    let is_binary = binary.unwrap_or(false);
    let initial = Url::parse(url.trim()).map_err(|_| "网址格式无效")?;
    let http_method = method.unwrap_or_else(|| "GET".to_owned());
    if !http_method.eq_ignore_ascii_case("GET") && !http_method.eq_ignore_ascii_case("POST") {
        return Err("仅支持 GET 或 POST 请求".into());
    }
    if body.as_ref().is_some_and(|b| b.len() > 256 * 1024) {
        return Err("请求体超过 256 KB 上限".into());
    }

    let mut header_map = HeaderMap::new();
    let mut has_ua = false;
    let mut has_accept = false;
    if let Some(custom) = headers {
        for (k, v) in custom {
            let lower = k.trim().to_ascii_lowercase();
            if matches!(lower.as_str(), "cookie" | "host" | "content-length") {
                continue;
            }
            if lower == "user-agent" { has_ua = true; }
            if lower == "accept" { has_accept = true; }
            if let (Ok(name), Ok(val)) = (
                HeaderName::from_bytes(k.trim().as_bytes()),
                HeaderValue::from_str(v.trim()),
            ) {
                header_map.insert(name, val);
            }
        }
    }
    if !has_ua {
        header_map.insert(HeaderName::from_static("user-agent"), HeaderValue::from_static(DEFAULT_UA));
    }
    if !has_accept {
        header_map.insert(
            HeaderName::from_static("accept"),
            HeaderValue::from_static("application/json,text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8"),
        );
    }
    header_map.insert(
        HeaderName::from_static("accept-language"),
        HeaderValue::from_static("zh-CN,zh;q=0.9,en;q=0.8"),
    );

    let proxy_url = tauri::async_runtime::spawn_blocking(detect_system_proxy_url)
        .await
        .ok()
        .flatten();

    if let Some(px) = proxy_url {
        match perform_fetch(initial.clone(), &http_method, body.as_deref(), &header_map, Some(&px), &state.cookies, is_binary).await {
            Ok(res) => Ok(res),
            Err(proxy_err) => {
                // 仅当代理本身连接失败时尝试直连，若直连撞本机 DNS 污染则返回原始代理错误避免误导
                match perform_fetch(initial, &http_method, body.as_deref(), &header_map, None, &state.cookies, is_binary).await {
                    Ok(res) => Ok(res),
                    Err(_) => Err(proxy_err),
                }
            }
        }
    } else {
        perform_fetch(initial, &http_method, body.as_deref(), &header_map, None, &state.cookies, is_binary).await
    }
}

#[tauri::command]
pub async fn rss_fetch_image(
    url: String,
    referer: Option<String>,
    headers: Option<HashMap<String, String>>,
) -> Result<String, String> {
    let initial = Url::parse(url.trim()).map_err(|_| "图片地址无效")?;
    if !is_safe_http_url(&initial) {
        return Err("仅支持加载公网 HTTP/HTTPS 图片".into());
    }
    let mut header_map = HeaderMap::new();
    let mut has_ua = false;
    let mut has_accept = false;
    let mut has_lang = false;
    if let Some(custom) = headers {
        for (k, v) in custom {
            let lower = k.trim().to_ascii_lowercase();
            if matches!(lower.as_str(), "cookie" | "host" | "content-length") {
                continue;
            }
            if lower == "user-agent" { has_ua = true; }
            if lower == "accept" { has_accept = true; }
            if lower == "accept-language" { has_lang = true; }
            if let (Ok(name), Ok(val)) = (
                HeaderName::from_bytes(k.trim().as_bytes()),
                HeaderValue::from_str(v.trim()),
            ) {
                header_map.insert(name, val);
            }
        }
    }
    if !has_ua {
        header_map.insert(HeaderName::from_static("user-agent"), HeaderValue::from_static(DEFAULT_UA));
    }
    if !has_accept {
        header_map.insert(
            HeaderName::from_static("accept"),
            HeaderValue::from_static("image/avif,image/webp,image/apng,image/*,*/*;q=0.8"),
        );
    }
    if !has_lang {
        header_map.insert(
            HeaderName::from_static("accept-language"),
            HeaderValue::from_static("zh-CN,zh;q=0.9,en;q=0.8"),
        );
    }
    if let Some(r) = referer.as_deref().map(str::trim).filter(|s| !s.is_empty() && s.len() <= 1024) {
        if let Ok(val) = HeaderValue::from_str(r) {
            header_map.insert(HeaderName::from_static("referer"), val);
        }
    }

    let proxy_url = tauri::async_runtime::spawn_blocking(detect_system_proxy_url)
        .await
        .ok()
        .flatten();

    async fn fetch_img_bytes(
        initial: Url,
        headers: &HeaderMap,
        proxy_url: Option<&str>,
    ) -> Result<(String, Vec<u8>), String> {
        let via_proxy = proxy_url.is_some();
        let mut builder = reqwest::Client::builder()
            .redirect(Policy::none())
            .connect_timeout(Duration::from_secs(8))
            .timeout(Duration::from_secs(15));
        if let Some(px) = proxy_url {
            let proxy = reqwest::Proxy::all(px).map_err(|_| "系统代理无效")?;
            builder = builder.proxy(proxy);
        } else {
            builder = builder.no_proxy();
        }
        let client = builder.build().map_err(|_| "无法初始化图片客户端")?;

        let mut current = initial;
        for hop in 0..=MAX_REDIRECTS {
            if !is_safe_http_url(&current) {
                return Err("图片地址不安全".into());
            }
            if !via_proxy {
                let check_url = current.clone();
                tauri::async_runtime::spawn_blocking(move || verify_dns_public(&check_url))
                    .await
                    .map_err(|_| "图片域名校验失败")??;
            }
            let resp = client
                .get(current.clone())
                .headers(headers.clone())
                .send()
                .await
                .map_err(|e| format!("图片加载失败：{e}"))?;
            if resp.status().is_redirection() {
                if hop == MAX_REDIRECTS {
                    return Err("图片重定向过多".into());
                }
                let loc = resp.headers().get("location").and_then(|v| v.to_str().ok()).ok_or("缺少跳转地址")?;
                current = current.join(loc).map_err(|_| "跳转地址无效")?;
                continue;
            }
            if !resp.status().is_success() {
                return Err(format!("图片返回 HTTP {}", resp.status().as_u16()));
            }
            let ct = resp
                .headers()
                .get("content-type")
                .and_then(|v| v.to_str().ok())
                .unwrap_or("image/jpeg")
                .split(';')
                .next()
                .unwrap_or("image/jpeg")
                .trim()
                .to_ascii_lowercase();
            let mime = if ct.starts_with("image/") { ct } else { "image/jpeg".to_owned() };
            let mut resp = resp;
            let mut buf: Vec<u8> = Vec::new();
            while let Some(chunk) = resp.chunk().await.map_err(|_| "读取图片失败")? {
                if buf.len().saturating_add(chunk.len()) > 8 * 1024 * 1024 {
                    return Err("图片超过 8 MB 上限".into());
                }
                buf.extend_from_slice(&chunk);
            }
            if buf.is_empty() {
                return Err("图片内容为空".into());
            }
            return Ok((mime, buf));
        }
        Err("图片重定向过多".into())
    }

    let (mime, bytes) = if let Some(px) = proxy_url {
        match fetch_img_bytes(initial.clone(), &header_map, Some(&px)).await {
            Ok(v) => v,
            Err(proxy_err) => fetch_img_bytes(initial, &header_map, None)
                .await
                .map_err(|_| proxy_err)?,
        }
    } else {
        fetch_img_bytes(initial, &header_map, None).await?
    };

    Ok(format!("data:{mime};base64,{}", STANDARD.encode(bytes)))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn blocks_private_and_loopback_ips() {
        for bad in [
            "127.0.0.1",
            "10.0.0.1",
            "172.16.0.1",
            "192.168.1.1",
            "169.254.169.254",
            "100.64.0.1",
            "::1",
            "fe80::1",
            "::ffff:127.0.0.1",
        ] {
            let ip: IpAddr = bad.parse().unwrap();
            assert!(!is_public_ip(ip), "{bad} should be rejected");
        }
        // 显式字面 IP 拒绝 198.18.0.1，但公网域名经代理 TUN 解析的 Fake-IP 允许
        let fake_ip: IpAddr = "198.18.0.1".parse().unwrap();
        assert!(!is_public_ip(fake_ip));
        assert!(is_public_ip_inner(fake_ip, true));

        for ok in ["1.1.1.1", "8.8.8.8", "93.184.216.34", "2606:2800:220:1:248:1893:25c8:1946"] {
            let ip: IpAddr = ok.parse().unwrap();
            assert!(is_public_ip(ip), "{ok} should be allowed");
        }
    }

    #[test]
    fn validates_safe_http_urls_and_legado_links() {
        assert!(is_safe_http_url(&Url::parse("https://example.org/rss.json").unwrap()));
        assert!(is_safe_http_url(&Url::parse("http://example.org/").unwrap()));
        for bad in [
            "http://localhost:8080/",
            "https://tauri.localhost/",
            "http://127.0.0.1/admin",
            "file:///C:/Windows/System32",
            "javascript:alert(1)",
            "https://user:pass@example.org/",
        ] {
            assert!(!is_safe_http_url(&Url::parse(bad).unwrap()), "{bad}");
        }

        let legado = Url::parse("legado://import/rssSource?src=https%3A%2F%2Fexample.org%2Fsub.json").unwrap();
        assert_eq!(extract_legado_import_src(&legado).as_deref(), Some("https://example.org/sub.json"));
        let evil = Url::parse("legado://import/rssSource?src=http%3A%2F%2F127.0.0.1%2Fsecret.json").unwrap();
        assert!(extract_legado_import_src(&evil).is_none());
    }

    #[test]
    fn blocks_dangerous_download_extensions() {
        assert!(is_blocked_download_url(&Url::parse("https://example.org/app.apk").unwrap()));
        assert!(is_blocked_download_url(&Url::parse("https://example.org/setup.EXE").unwrap()));
        assert!(!is_blocked_download_url(&Url::parse("https://example.org/rss.json").unwrap()));
    }

    #[test]
    fn absorbs_and_builds_session_cookies() {
        let jar: Mutex<HashMap<String, HashMap<String, String>>> = Mutex::new(HashMap::new());
        let mut h1 = HeaderMap::new();
        h1.append("set-cookie", HeaderValue::from_static("sid=abc123; Path=/; HttpOnly"));
        h1.append("set-cookie", HeaderValue::from_static("tok=xyz; Max-Age=3600"));
        absorb_set_cookies(&jar, "example.org", &h1);

        let header = build_cookie_header(&jar, "example.org").unwrap();
        assert!(header.contains("sid=abc123"));
        assert!(header.contains("tok=xyz"));

        let mut h2 = HeaderMap::new();
        h2.append("set-cookie", HeaderValue::from_static("tok=deleted; Max-Age=0"));
        absorb_set_cookies(&jar, "example.org", &h2);
        assert_eq!(build_cookie_header(&jar, "example.org").as_deref(), Some("sid=abc123"));
    }

    #[test]
    fn builds_capture_script_with_one_time_token() {
        let script = build_capture_script("cap-42-abcd");
        assert!(script.contains("cap-42-abcd"));
        assert!(script.contains("kairos-clip://"));
        assert!(script.contains("__kairosSniffedMedia"));
        assert!(script.contains("performance.getEntriesByType"));
        assert!(script.contains("data-inline-videos"));
        assert!(MEDIA_SNIFFER_JS.contains("__kairosSniffedMedia"));
    }
}
