use std::{error::Error, net::ToSocketAddrs, time::Duration};
use base64::{engine::general_purpose::STANDARD, Engine};
use serde::Serialize;
use tauri::Url;
use tauri_plugin_http::reqwest::{self, redirect::Policy};
use crate::archive::{browser_url, public_ip};

const MAX_BYTES: usize = 3 * 1024 * 1024;
const MAX_REDIRECTS: usize = 5;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ReadingResponse {
    bytes: String,
    content_type: Option<String>,
}

#[tauri::command]
pub async fn reading_source_request(url: String, body: Option<String>) -> Result<ReadingResponse, String> {
    if url.len() > 4096 || body.as_ref().is_some_and(|value| value.is_empty() || value.len() > 4096) {
        return Err("书源请求参数无效".into());
    }
    let mut current_url = Url::parse(&url).map_err(|_| "书源地址无效")?;
    let mut current_body = body;
    let mut use_post = current_body.is_some();

    for redirect_count in 0..=MAX_REDIRECTS {
        if current_url.as_str().len() > 4096 {
            return Err("书源请求参数无效".into());
        }
        let domain = current_url.domain().filter(|domain| {
            let suffix = domain.rsplit('.').next().unwrap_or_default();
            suffix.starts_with(|ch: char| ch.is_ascii_alphabetic())
                && !matches!(suffix, "lan" | "home" | "onion")
        }).ok_or("书源须使用公开 HTTPS 网址")?.to_owned();
        if !browser_url(&current_url) || current_url.port().is_some() {
            return Err("书源须使用公开 HTTPS 网址".into());
        }
        let host = domain.clone();
        let addresses = tauri::async_runtime::spawn_blocking(move || {
            (host.as_str(), 443).to_socket_addrs().map(|addresses| addresses.collect::<Vec<_>>())
        }).await.map_err(|_| "无法解析书源域名")?.map_err(|_| "无法解析书源域名")?;
        if addresses.is_empty() || addresses.iter().any(|address| !public_ip(address.ip())) {
            return Err("书源解析到了非公网地址".into());
        }
        let client = reqwest::Client::builder()
            .connect_timeout(Duration::from_secs(5))
            .timeout(Duration::from_secs(12))
            .referer(false)
            .redirect(Policy::none())
            .resolve_to_addrs(&domain, &addresses)
            .build().map_err(|_| "无法创建书源请求")?;
        let request = if use_post {
            client.post(current_url.clone())
                .header("Content-Type", "application/x-www-form-urlencoded")
                .body(current_body.clone().unwrap_or_default())
        } else {
            client.get(current_url.clone())
        };
        let mut response = request
            .header("User-Agent", "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36")
            .header("Accept", "text/html,application/xhtml+xml,*/*;q=0.8")
            .send().await.map_err(|error| {
                if error.is_timeout() {
                    "书源请求超时".to_owned()
                } else if error.is_connect() {
                    let cause = error.source().map(ToString::to_string).unwrap_or_default();
                    if cause.to_lowercase().contains("dns") { "书源域名解析失败".to_owned() }
                    else { format!("书源连接失败：{error}") }
                } else {
                    format!("书源连接失败或超时：{error}")
                }
            })?;
        let status = response.status().as_u16();
        if matches!(status, 301 | 302 | 303 | 307 | 308) {
            if redirect_count == MAX_REDIRECTS {
                return Err("书源重定向次数过多".into());
            }
            let location = response.headers().get("location")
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
        let content_type = response.headers().get("content-type").and_then(|value| value.to_str().ok()).map(str::to_owned);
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
        return Ok(ReadingResponse { bytes: STANDARD.encode(bytes), content_type });
    }
    Err("书源重定向次数过多".into())
}
