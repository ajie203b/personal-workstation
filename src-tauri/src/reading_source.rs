use std::{
    collections::HashMap,
    error::Error,
    net::ToSocketAddrs,
    sync::{Mutex, OnceLock},
    time::{Duration, Instant},
};
use base64::{engine::general_purpose::STANDARD, Engine};
use serde::Serialize;
use tauri::Url;
use tauri_plugin_http::reqwest::{self, redirect::Policy};
use crate::archive::public_ip;

const MAX_BYTES: usize = 3 * 1024 * 1024;
const MAX_REDIRECTS: usize = 5;
const CLIENT_CACHE_TTL: Duration = Duration::from_secs(300);
const CLIENT_CACHE_MAX: usize = 32;
const DEFAULT_UA: &str = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36";

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ReadingResponse {
    bytes: String,
    content_type: Option<String>,
    final_url: String,
}

fn client_cache() -> &'static Mutex<HashMap<String, (Instant, reqwest::Client)>> {
    static CACHE: OnceLock<Mutex<HashMap<String, (Instant, reqwest::Client)>>> = OnceLock::new();
    CACHE.get_or_init(|| Mutex::new(HashMap::new()))
}

fn is_public_reading_url(url: &Url) -> bool {
    let scheme_ok = matches!(url.scheme(), "https" | "http");
    let port_ok = url.port().is_none();
    let auth_ok = url.username().is_empty() && url.password().is_none();
    let domain_ok = url.domain().is_some_and(|domain| {
        let host = domain.trim_end_matches('.');
        let suffix = host.rsplit('.').next().unwrap_or_default();
        host.contains('.')
            && suffix.starts_with(|ch: char| ch.is_ascii_alphabetic())
            && !host.ends_with(".localhost")
            && !host.ends_with(".local")
            && !host.ends_with(".internal")
            && !matches!(suffix, "lan" | "home" | "onion")
    });
    scheme_ok && port_ok && auth_ok && domain_ok
}

async fn pooled_client_for(domain: &str, port: u16) -> Result<reqwest::Client, String> {
    let key = format!("{domain}:{port}");
    if let Ok(mut map) = client_cache().lock() {
        if let Some((created, client)) = map.get(&key) {
            if created.elapsed() < CLIENT_CACHE_TTL {
                return Ok(client.clone());
            }
            map.remove(&key);
        }
    }
    let host = domain.to_owned();
    let addresses = tauri::async_runtime::spawn_blocking(move || {
        (host.as_str(), port)
            .to_socket_addrs()
            .map(|addresses| addresses.collect::<Vec<_>>())
    })
    .await
    .map_err(|_| "无法解析书源域名")?
    .map_err(|_| "无法解析书源域名")?;
    if addresses.is_empty() || addresses.iter().any(|address| !public_ip(address.ip())) {
        return Err("书源解析到了非公网地址".into());
    }
    let client = reqwest::Client::builder()
        .connect_timeout(Duration::from_secs(5))
        .timeout(Duration::from_secs(12))
        .pool_max_idle_per_host(16)
        .pool_idle_timeout(Duration::from_secs(60))
        .referer(false)
        .redirect(Policy::none())
        .resolve_to_addrs(domain, &addresses)
        .build()
        .map_err(|_| "无法创建书源请求")?;
    if let Ok(mut map) = client_cache().lock() {
        map.retain(|_, (created, _)| created.elapsed() < CLIENT_CACHE_TTL);
        if map.len() >= CLIENT_CACHE_MAX {
            if let Some(oldest) = map
                .iter()
                .min_by_key(|(_, (created, _))| *created)
                .map(|(k, _)| k.clone())
            {
                map.remove(&oldest);
            }
        }
        map.insert(key, (Instant::now(), client.clone()));
    }
    Ok(client)
}

fn sanitize_headers(raw: Option<HashMap<String, String>>) -> Vec<(String, String)> {
    let Some(map) = raw else { return Vec::new(); };
    let mut out = Vec::new();
    for (key, value) in map {
        let lower = key.trim().to_ascii_lowercase();
        if !matches!(
            lower.as_str(),
            "referer" | "user-agent" | "accept" | "accept-language" | "content-type" | "x-requested-with"
        ) {
            continue;
        }
        let cleaned = value.trim();
        if cleaned.is_empty() || cleaned.len() > 512 || cleaned.bytes().any(|b| b == b'\r' || b == b'\n' || b == 0) {
            continue;
        }
        out.push((lower, cleaned.to_owned()));
    }
    out
}

#[tauri::command]
pub async fn reading_source_request(
    url: String,
    body: Option<String>,
    headers: Option<HashMap<String, String>>,
) -> Result<ReadingResponse, String> {
    if url.len() > 4096 || body.as_ref().is_some_and(|value| value.is_empty() || value.len() > 4096) {
        return Err("书源请求参数无效".into());
    }
    let mut current_url = Url::parse(&url).map_err(|_| "书源地址无效")?;
    let mut current_body = body;
    let mut use_post = current_body.is_some();
    let safe_headers = sanitize_headers(headers);

    for redirect_count in 0..=MAX_REDIRECTS {
        if current_url.as_str().len() > 4096 {
            return Err("书源请求参数无效".into());
        }
        if !is_public_reading_url(&current_url) {
            return Err("书源须使用公开 HTTP/HTTPS 网址".into());
        }
        let domain = current_url.domain().ok_or("书源须使用公开 HTTP/HTTPS 网址")?.to_owned();
        let port = if current_url.scheme() == "https" { 443 } else { 80 };
        let client = pooled_client_for(&domain, port).await?;

        let mut has_ua = false;
        let mut has_accept = false;
        let mut has_content_type = false;
        let mut builder = if use_post {
            client.post(current_url.clone()).body(current_body.clone().unwrap_or_default())
        } else {
            client.get(current_url.clone())
        };
        for (name, value) in &safe_headers {
            if name == "content-type" && !use_post {
                continue;
            }
            if name == "user-agent" { has_ua = true; }
            if name == "accept" { has_accept = true; }
            if name == "content-type" { has_content_type = true; }
            builder = builder.header(name.as_str(), value.as_str());
        }
        if use_post && !has_content_type {
            builder = builder.header("Content-Type", "application/x-www-form-urlencoded");
        }
        if !has_ua {
            builder = builder.header("User-Agent", DEFAULT_UA);
        }
        if !has_accept {
            builder = builder.header("Accept", "text/html,application/xhtml+xml,application/json,*/*;q=0.8");
        }

        let mut response = builder.send().await.map_err(|error| {
            if error.is_timeout() {
                "书源请求超时".to_owned()
            } else if error.is_connect() {
                let cause = error.source().map(ToString::to_string).unwrap_or_default();
                if cause.to_lowercase().contains("dns") {
                    "书源域名解析失败".to_owned()
                } else {
                    format!("书源连接失败：{error}")
                }
            } else {
                format!("书源连接失败或超时：{error}")
            }
        })?;

        let status = response.status().as_u16();
        if matches!(status, 301 | 302 | 303 | 307 | 308) {
            if redirect_count == MAX_REDIRECTS {
                return Err("书源重定向次数过多".into());
            }
            let location = response
                .headers()
                .get("location")
                .and_then(|value| value.to_str().ok())
                .ok_or("书源重定向缺少 Location")?
                .to_owned();
            current_url = current_url.join(&location).map_err(|_| "书源重定向地址无效")?;
            if status == 303 || (matches!(status, 301 | 302) && use_post) {
                use_post = false;
                current_body = None;
            }
            continue;
        }
        if !response.status().is_success() {
            return Err(format!("书源请求失败（HTTP {}）", status));
        }
        let content_type = response
            .headers()
            .get("content-type")
            .and_then(|value| value.to_str().ok())
            .map(str::to_owned);
        if response.content_length().is_some_and(|length| length > MAX_BYTES as u64) {
            return Err("书源响应过大".into());
        }
        let mut bytes = Vec::new();
        while let Some(chunk) = response.chunk().await.map_err(|_| "书源响应中断")? {
            if bytes.len() + chunk.len() > MAX_BYTES {
                return Err("书源响应过大".into());
            }
            bytes.extend_from_slice(&chunk);
        }
        return Ok(ReadingResponse {
            bytes: STANDARD.encode(bytes),
            content_type,
            final_url: current_url.to_string(),
        });
    }
    Err("书源重定向次数过多".into())
}
