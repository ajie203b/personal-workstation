use std::{net::ToSocketAddrs, time::Duration};
use base64::{engine::general_purpose::STANDARD, Engine};
use serde::Serialize;
use tauri::Url;
use tauri_plugin_http::reqwest::{self, redirect::Policy};
use crate::archive::{browser_url, public_ip};

const MAX_BYTES: usize = 3 * 1024 * 1024;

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
    let url = Url::parse(&url).map_err(|_| "书源地址无效")?;
    let domain = url.domain().filter(|domain| {
        let suffix = domain.rsplit('.').next().unwrap_or_default();
        suffix.starts_with(|ch: char| ch.is_ascii_alphabetic())
            && !matches!(suffix, "lan" | "home" | "onion")
    }).ok_or("书源须使用公开 HTTPS 网址")?.to_owned();
    if !browser_url(&url) || url.port().is_some() {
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
        .no_proxy()
        .referer(false)
        .redirect(Policy::none())
        .resolve_to_addrs(&domain, &addresses)
        .build().map_err(|_| "无法创建书源请求")?;
    let request = match body {
        Some(body) => client.post(url).header("Content-Type", "application/x-www-form-urlencoded").body(body),
        None => client.get(url),
    };
    let mut response = request.header("Accept", "text/html,application/xhtml+xml,*/*;q=0.8")
        .send().await.map_err(|_| "书源连接失败或超时")?;
    if !response.status().is_success() {
        return Err(format!("书源请求失败（HTTP {}）", response.status().as_u16()));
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
    Ok(ReadingResponse { bytes: STANDARD.encode(bytes), content_type })
}
