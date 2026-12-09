const PUBLIC_COMMANDS: &[&str] = &[
    "save_text_file",
    "save_binary_file",
    "reveal_saved_file",
    "local_markdown_pick",
    "local_markdown_list",
    "local_markdown_read",
    "local_markdown_read_binary",
    "local_markdown_write",
    "local_markdown_image",
    "local_document_open_with",
    "local_markdown_navigate",
    "local_markdown_linked_folders",
    "local_markdown_is_linked",
    "local_markdown_set_linked",
    "local_markdown_open_linked",
    "local_markdown_search",
    "local_markdown_resolve_link",
    "local_markdown_grant_link",
    "local_markdown_reveal",
    "local_markdown_open_default",
    "local_markdown_focus_main",
    "web_container_control",
    "web_container_open_window",
    "web_container_clear_data",
    "rss_fetch_url",
    "rss_fetch_image",
];

const ALL_COMMANDS: &[&str] = &[
    "save_text_file",
    "save_binary_file",
    "reveal_saved_file",
    "local_markdown_pick",
    "local_markdown_list",
    "local_markdown_read",
    "local_markdown_read_binary",
    "local_markdown_write",
    "local_markdown_image",
    "local_document_open_with",
    "local_markdown_navigate",
    "local_markdown_linked_folders",
    "local_markdown_is_linked",
    "local_markdown_set_linked",
    "local_markdown_open_linked",
    "local_markdown_search",
    "local_markdown_resolve_link",
    "local_markdown_grant_link",
    "local_markdown_reveal",
    "local_markdown_open_default",
    "local_markdown_focus_main",
    "web_container_control",
    "web_container_open_window",
    "web_container_clear_data",
    "rss_fetch_url",
    "rss_fetch_image",
    "archive_browser",
    "archive_downloads",
    "archive_download_read",
    "archive_download_remove",
    "archive_download_link",
    "archive_set_target",
    "archive_download_save_local",
    "archive_open_downloads_dir",
    "reading_source_request",
    "legado_http_request",
    "legado_webview_eval",
    "legado_cookies",
];

fn main() {
    println!("cargo:rustc-check-cfg=cfg(kairos_private_tools)");
    println!("cargo:rerun-if-env-changed=KAIROS_PUBLIC_ONLY");
    let archive_rs = std::path::Path::new("../extensions/private-tools/tauri/archive.rs");
    let reading_rs = std::path::Path::new("../extensions/private-tools/tauri/reading_source.rs");
    let legado_rs = std::path::Path::new("../extensions/private-tools/tauri/legado_runtime.rs");
    println!("cargo:rerun-if-changed={}", archive_rs.display());
    println!("cargo:rerun-if-changed={}", reading_rs.display());
    println!("cargo:rerun-if-changed={}", legado_rs.display());

    let public_only = std::env::var("KAIROS_PUBLIC_ONLY").is_ok_and(|v| v == "1");
    let private_tools = !public_only && archive_rs.exists() && reading_rs.exists() && legado_rs.exists();
    if private_tools {
        println!("cargo:rustc-cfg=kairos_private_tools");
    }

    // 私有能力清单按构建模式同步，避免公开构建缺少对应命令时被 Tauri 权限校验拦下
    let cap_dir = std::path::Path::new("capabilities");
    let private_cap_dir = std::path::Path::new("../extensions/private-tools/tauri/capabilities");
    for file in ["archive.json", "reading-sources.json", "media-download.json"] {
        let src = private_cap_dir.join(file);
        let dst = cap_dir.join(file);
        println!("cargo:rerun-if-changed={}", src.display());
        if private_tools && src.exists() {
            let needs_copy = match (std::fs::read(&src), std::fs::read(&dst)) {
                (Ok(a), Ok(b)) => a != b,
                _ => true,
            };
            if needs_copy {
                let _ = std::fs::copy(&src, &dst);
            }
        } else if dst.exists() {
            let _ = std::fs::remove_file(&dst);
        }
    }

    let commands: &'static [&'static str] = if private_tools {
        ALL_COMMANDS
    } else {
        PUBLIC_COMMANDS
    };

    tauri_build::try_build(
        tauri_build::Attributes::new()
            .app_manifest(tauri_build::AppManifest::new().commands(commands)),
    )
    .expect("Kairos 权限清单生成失败");
}
