use base64::{engine::general_purpose::STANDARD, Engine};
use serde::Serialize;
use std::{
    collections::{HashMap, VecDeque},
    fs,
    io::{Read, Write},
    path::{Path, PathBuf},
    sync::Mutex,
};
use tauri::{Emitter, Manager, WebviewUrl, WebviewWindowBuilder};
use tauri_plugin_dialog::DialogExt;

#[derive(Default)]
pub struct LocalMarkdownState {
    /// 目录授权按窗口隔离：文档窗口之间、文档窗口与主窗口互不越权
    roots: Mutex<HashMap<String, Scope>>,
    registry_lock: Mutex<()>,
    write_lock: Mutex<()>,
    /// 记录新开待置顶的文档窗口标签：各自页面就绪及冷启动主窗口就绪时把文档窗口置顶到主窗口之上
    pending_focus: Mutex<Vec<String>>,
    startup_focus: Mutex<Vec<String>>,
    /// 主窗口重建后待投递的站内路由（用于独立窗口跳转回文档工作站）
    pending_main_route: Mutex<Option<String>>,
}

const DOC_TEXT_EXTENSIONS: &[&str] = &["md", "markdown", "txt", "csv", "tsv", "json", "html", "htm"];
const EXTRA_TEXT_EXTENSIONS: &[&str] = &[
    "yaml", "yml", "toml", "xml", "ini", "cfg", "conf", "log",
    "tex", "bib", "py", "js", "jsx", "ts", "tsx", "mjs", "cjs",
    "rs", "c", "h", "cpp", "hpp", "cc", "java", "go", "css", "scss",
    "sql", "sh", "m", "r", "vue", "svelte",
];
const PREVIEW_EXTENSIONS: &[&str] = &["pdf", "docx", "pptx", "epub"];
const IMAGE_EXTENSIONS: &[&str] = &["png", "jpg", "jpeg", "gif", "webp", "avif", "bmp", "svg"];
const EXECUTABLE_EXTENSIONS: &[&str] = &[
    "exe", "msi", "bat", "cmd", "ps1", "vbs", "vbe", "jse", "wsf", "wsh",
    "scr", "com", "pif", "cpl", "lnk", "reg", "hta", "msc",
];
const SEARCH_SKIP_DIRS: &[&str] = &[".git", "node_modules", "target", "dist", ".venv", "__pycache__", ".idea", ".vscode"];

const TEXT_LIMIT: usize = 8 * 1024 * 1024;
const PREVIEW_LIMIT: usize = 128 * 1024 * 1024;
const IMAGE_LIMIT: usize = 24 * 1024 * 1024;

fn has_extension(path: &Path, extensions: &[&str]) -> bool {
    path.extension()
        .and_then(|ext| ext.to_str())
        .is_some_and(|ext| extensions.iter().any(|allowed| ext.eq_ignore_ascii_case(allowed)))
}

fn extension_lower(path: &Path) -> String {
    path.extension()
        .and_then(|ext| ext.to_str())
        .map(|ext| ext.to_ascii_lowercase())
        .unwrap_or_default()
}

fn is_text_document(path: &Path) -> bool {
    has_extension(path, DOC_TEXT_EXTENSIONS) || has_extension(path, EXTRA_TEXT_EXTENSIONS)
}

fn is_document(path: &Path) -> bool {
    is_text_document(path) || has_extension(path, PREVIEW_EXTENSIONS)
}

fn is_image(path: &Path) -> bool {
    has_extension(path, IMAGE_EXTENSIONS)
}

fn is_previewable(path: &Path) -> bool {
    is_document(path) || is_image(path)
}

fn is_executable(path: &Path) -> bool {
    has_extension(path, EXECUTABLE_EXTENSIONS)
}

fn image_mime(path: &Path) -> Option<&'static str> {
    match extension_lower(path).as_str() {
        "png" => Some("image/png"),
        "jpg" | "jpeg" => Some("image/jpeg"),
        "gif" => Some("image/gif"),
        "webp" => Some("image/webp"),
        "avif" => Some("image/avif"),
        "bmp" => Some("image/bmp"),
        "svg" => Some("image/svg+xml"),
        _ => None,
    }
}

fn is_noise_entry(name: &str, show_hidden: bool) -> bool {
    if name.contains(".kairos-tmp-") || name.starts_with("~$") {
        return true;
    }
    if show_hidden {
        return false;
    }
    if name.starts_with('.') {
        return true;
    }
    matches!(
        name.to_ascii_lowercase().as_str(),
        "desktop.ini" | "thumbs.db" | ".ds_store"
    )
}

pub fn clean_display_path(path: &Path) -> String {
    let raw = path.to_string_lossy();
    if let Some(unc) = raw.strip_prefix(r"\\?\UNC\") {
        format!(r"\\{unc}")
    } else {
        raw.strip_prefix(r"\\?\").unwrap_or(&raw).to_owned()
    }
}

#[cfg(windows)]
fn path_eq(a: &Path, b: &Path) -> bool {
    a.to_string_lossy().eq_ignore_ascii_case(&b.to_string_lossy())
}

#[cfg(not(windows))]
fn path_eq(a: &Path, b: &Path) -> bool {
    a == b
}

#[cfg(windows)]
fn path_starts_with(path: &Path, root: &Path) -> bool {
    let mut path_comps = path.components();
    for root_comp in root.components() {
        let Some(p_comp) = path_comps.next() else { return false };
        if !p_comp.as_os_str().to_string_lossy().eq_ignore_ascii_case(&root_comp.as_os_str().to_string_lossy()) {
            return false;
        }
    }
    true
}

#[cfg(not(windows))]
fn path_starts_with(path: &Path, root: &Path) -> bool {
    path.starts_with(root)
}

fn covered(roots: &[PathBuf], path: &Path) -> bool {
    roots.iter().any(|root| path_starts_with(path, root))
}

fn is_dangerous_root(path: &Path) -> bool {
    if path.parent().is_none() {
        return true;
    }
    for env_key in ["USERPROFILE", "HOME"] {
        if let Ok(home) = std::env::var(env_key) {
            let home_path = fs::canonicalize(&home).unwrap_or_else(|_| PathBuf::from(&home));
            if path_eq(path, &home_path) {
                return true;
            }
        }
    }
    #[cfg(windows)]
    {
        let clean = clean_display_path(path).trim_end_matches('\\').to_ascii_lowercase();
        if matches!(
            clean.as_str(),
            "c:\\windows" | "c:\\program files" | "c:\\program files (x86)" | "c:\\programdata" | "c:\\users"
        ) {
            return true;
        }
    }
    false
}

fn common_ancestor(a: &Path, b: &Path) -> Option<PathBuf> {
    let mut ancestor = PathBuf::new();
    for (ca, cb) in a.components().zip(b.components()) {
        #[cfg(windows)]
        let same = ca.as_os_str().to_string_lossy().eq_ignore_ascii_case(&cb.as_os_str().to_string_lossy());
        #[cfg(not(windows))]
        let same = ca == cb;
        if !same {
            break;
        }
        ancestor.push(ca.as_os_str());
    }
    if ancestor.as_os_str().is_empty() || is_dangerous_root(&ancestor) {
        return None;
    }
    Some(ancestor)
}

#[derive(Clone, Default)]
struct Scope {
    roots: Vec<PathBuf>,
    // 侧栏点「上一级」仅授权单层，不连带暴露不相关兄弟子树。
    direct: Vec<PathBuf>,
    // 持久关联的大文件夹授权整棵子树；解除关联时整棵回收。
    linked: Vec<PathBuf>,
}

impl Scope {
    fn directory(&self, path: &Path) -> bool {
        covered(&self.roots, path)
            || covered(&self.linked, path)
            || self.direct.iter().any(|dir| path_eq(dir, path))
    }
    fn file(&self, path: &Path) -> bool {
        path.parent().is_some_and(|parent| self.directory(parent))
    }
}

fn scoped(scope: &Scope, path: &Path) -> Result<PathBuf, String> {
    let path = fs::canonicalize(path).map_err(|_| "文件已移动、删除或无法访问".to_string())?;
    if !(if path.is_dir() { scope.directory(&path) } else { scope.file(&path) }) {
        return Err("此链接超出已打开的文件夹，请通过打开文件选择它".into());
    }
    Ok(path)
}

fn roots(state: &LocalMarkdownState, label: &str) -> Result<Scope, String> {
    state
        .roots
        .lock()
        .map_err(|_| "文件夹状态不可用")?
        .get(label)
        .cloned()
        .ok_or_else(|| "请先打开本地文件或文件夹".into())
}

fn grant(state: &LocalMarkdownState, label: &str, directory: PathBuf) -> Result<(), String> {
    let mut map = state.roots.lock().map_err(|_| "文件夹状态不可用")?;
    let roots = &mut map.entry(label.to_owned()).or_default().roots;
    // 只保留最宽的授权：新目录里的旧授权被它取代，已被更宽授权覆盖的新目录不再追加
    roots.retain(|root| !path_starts_with(root, &directory));
    if !roots.iter().any(|root| path_starts_with(&directory, root)) {
        roots.push(directory);
    }
    Ok(())
}

fn grant_linked_scope(state: &LocalMarkdownState, label: &str, directory: PathBuf) -> Result<(), String> {
    let mut map = state.roots.lock().map_err(|_| "文件夹状态不可用")?;
    let linked = &mut map.entry(label.to_owned()).or_default().linked;
    if !linked.iter().any(|existing| path_eq(existing, &directory)) {
        linked.push(directory);
    }
    Ok(())
}

fn grant_matching_linked(app: &tauri::AppHandle, state: &LocalMarkdownState, label: &str, path: &Path) {
    let Ok(registry) = registry_path_from_app(app) else { return };
    let Ok(dirs) = read_registry(&registry) else { return };
    let mut map = match state.roots.lock() {
        Ok(guard) => guard,
        Err(_) => return,
    };
    let scope = map.entry(label.to_owned()).or_default();
    for dir in dirs {
        let canonical = fs::canonicalize(&dir).unwrap_or(dir);
        if path_starts_with(path, &canonical) && !scope.linked.iter().any(|existing| path_eq(existing, &canonical)) {
            scope.linked.push(canonical);
        }
    }
}

fn grant_adjacent(state: &LocalMarkdownState, label: &str, from: &Path, directory: &Path) -> Result<Scope, String> {
    let mut map = state.roots.lock().map_err(|_| "文件夹状态不可用")?;
    let scope = map.get_mut(label).ok_or("窗口授权已结束")?;
    if !scope.directory(from) || !are_adjacent(from, directory) {
        return Err("只能从已打开的目录切换到相邻文件夹".into());
    }
    // 向上返回父目录仅授单层 direct（不暴露兄弟子树）；向下主动进入子目录则授子树 roots（保证子目录内配图/下级可读）
    if directory.parent().is_some_and(|p| path_eq(p, from)) {
        let roots = &mut scope.roots;
        roots.retain(|root| !path_starts_with(root, directory));
        if !roots.iter().any(|root| path_starts_with(directory, root)) {
            roots.push(directory.to_owned());
        }
    } else if !scope.directory(directory) {
        scope.direct.push(directory.to_owned());
    }
    Ok(scope.clone())
}

fn are_adjacent(from: &Path, target: &Path) -> bool {
    from.parent().is_some_and(|p| path_eq(p, target))
        || target.parent().is_some_and(|p| path_eq(p, from))
}

pub fn revoke_window(state: &LocalMarkdownState, label: &str) {
    if let Ok(mut map) = state.roots.lock() {
        map.remove(label);
    }
    if let Ok(mut pending) = state.pending_focus.lock() {
        pending.retain(|item| item != label);
    }
    if let Ok(mut startup) = state.startup_focus.lock() {
        startup.retain(|item| item != label);
    }
}

/// 文件路径进 URL 查询串：只保留 unreserved 字符，其余按 UTF-8 百分号编码
fn encode_component(value: &str) -> String {
    let mut out = String::new();
    for byte in value.as_bytes() {
        match byte {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'.' | b'_' | b'~' => out.push(*byte as char),
            _ => out.push_str(&format!("%{:02X}", byte)),
        }
    }
    out
}

fn window_label(path: &Path) -> String {
    let mut hash: u64 = 0xcbf29ce484222325;
    for byte in path.to_string_lossy().as_bytes() {
        hash ^= *byte as u64;
        hash = hash.wrapping_mul(0x100000001b3);
    }
    format!("md-{:016x}", hash)
}

pub fn has_document_args(args: &[String], cwd: &Path) -> bool {
    args.iter().skip(1).any(|arg| {
        if arg.starts_with('-') {
            return false;
        }
        let path = PathBuf::from(arg);
        let path = if path.is_absolute() { path } else { cwd.join(path) };
        fs::canonicalize(&path).is_ok_and(|p| p.is_dir() || (p.is_file() && is_previewable(&p)))
    })
}

pub fn build_main_window(app: &tauri::AppHandle, focused: bool) -> tauri::Result<tauri::WebviewWindow> {
    WebviewWindowBuilder::new(app, "main", WebviewUrl::default())
        .title("Kairos")
        .inner_size(1280.0, 820.0)
        .min_inner_size(380.0, 560.0)
        .center()
        .focused(focused)
        .build()
}

#[cfg(windows)]
fn bring_window_to_front(window: &tauri::WebviewWindow) {
    use std::ffi::c_void;

    #[link(name = "user32")]
    extern "system" {
        fn BringWindowToTop(hwnd: *mut c_void) -> i32;
        fn SetForegroundWindow(hwnd: *mut c_void) -> i32;
        fn GetForegroundWindow() -> *mut c_void;
        fn SetWindowPos(hwnd: *mut c_void, insert_after: *mut c_void, x: i32, y: i32, cx: i32, cy: i32, flags: u32) -> i32;
    }

    const HWND_TOPMOST: isize = -1;
    const HWND_NOTOPMOST: isize = -2;
    const SWP_NOSIZE: u32 = 0x0001;
    const SWP_NOMOVE: u32 = 0x0002;
    const SWP_SHOWWINDOW: u32 = 0x0040;

    let _ = window.unminimize();
    let _ = window.show();
    let _ = window.set_focus();
    if let Ok(hwnd) = window.hwnd() {
        let raw = hwnd.0 as *mut c_void;
        unsafe {
            BringWindowToTop(raw);
            SetForegroundWindow(raw);
            if GetForegroundWindow() != raw {
                SetWindowPos(raw, HWND_TOPMOST as *mut c_void, 0, 0, 0, 0, SWP_NOMOVE | SWP_NOSIZE | SWP_SHOWWINDOW);
                SetWindowPos(raw, HWND_NOTOPMOST as *mut c_void, 0, 0, 0, 0, SWP_NOMOVE | SWP_NOSIZE | SWP_SHOWWINDOW);
                BringWindowToTop(raw);
                SetForegroundWindow(raw);
            }
        }
    }
}

#[cfg(not(windows))]
fn bring_window_to_front(window: &tauri::WebviewWindow) {
    let _ = window.unminimize();
    let _ = window.show();
    let _ = window.set_focus();
}

#[cfg(windows)]
fn place_window_behind(lower: &tauri::WebviewWindow, upper: &tauri::WebviewWindow) {
    use std::ffi::c_void;

    #[link(name = "user32")]
    extern "system" {
        fn SetWindowPos(hwnd: *mut c_void, insert_after: *mut c_void, x: i32, y: i32, cx: i32, cy: i32, flags: u32) -> i32;
    }

    const SWP_NOSIZE: u32 = 0x0001;
    const SWP_NOMOVE: u32 = 0x0002;
    const SWP_NOACTIVATE: u32 = 0x0010;

    if lower.is_minimized().unwrap_or(false) {
        return;
    }
    if let (Ok(lower_hwnd), Ok(upper_hwnd)) = (lower.hwnd(), upper.hwnd()) {
        unsafe {
            SetWindowPos(
                lower_hwnd.0 as *mut c_void,
                upper_hwnd.0 as *mut c_void,
                0,
                0,
                0,
                0,
                SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE,
            );
        }
    }
}

#[cfg(not(windows))]
fn place_window_behind(_lower: &tauri::WebviewWindow, _upper: &tauri::WebviewWindow) {}

fn focus_document_window(app: &tauri::AppHandle, label: &str) {
    let app_handle = app.clone();
    let label = label.to_owned();
    let _ = app.run_on_main_thread(move || {
        if let Some(doc) = app_handle.get_webview_window(&label) {
            bring_window_to_front(&doc);
            if label != "main" {
                if let Some(main) = app_handle.get_webview_window("main") {
                    place_window_behind(&main, &doc);
                }
            }
        }
    });
}

fn focus_main_window(app: &tauri::AppHandle) {
    let app_handle = app.clone();
    let _ = app.run_on_main_thread(move || {
        if let Some(main) = app_handle.get_webview_window("main") {
            bring_window_to_front(&main);
        }
    });
}

pub fn handle_page_loaded(window: &tauri::Webview) {
    let state = window.state::<LocalMarkdownState>();
    let label = window.label();
    if label == "main" {
        if let Ok(mut pending_route) = state.pending_main_route.lock() {
            if let Some(route) = pending_route.take() {
                let _ = window.emit_to("main", "kairos-navigate", route);
            }
        }
        let labels = state
            .startup_focus
            .lock()
            .map(|mut pending| std::mem::take(&mut *pending))
            .unwrap_or_default();
        for doc_label in labels.iter().rev() {
            focus_document_window(window.app_handle(), doc_label);
        }
        return;
    }
    let should_focus = state
        .pending_focus
        .lock()
        .map(|mut pending| {
            if let Some(pos) = pending.iter().position(|item| item == label) {
                pending.remove(pos);
                true
            } else {
                false
            }
        })
        .unwrap_or(false);
    if should_focus {
        focus_document_window(window.app_handle(), label);
    }
}

/// 处理操作系统级拖放到窗口的文件或文件夹：仅由 Rust 窗口事件触发并授予作用域。
pub fn handle_dropped_paths(window: &tauri::Window, paths: Vec<PathBuf>) {
    if paths.is_empty() {
        return;
    }
    let state = window.state::<LocalMarkdownState>();
    let label = window.label();
    let mut entries = Vec::new();
    for raw in paths {
        let Ok(canonical) = fs::canonicalize(&raw) else { continue };
        let grant_dir = if canonical.is_dir() {
            canonical.clone()
        } else {
            canonical.parent().map(Path::to_path_buf).unwrap_or_else(|| canonical.clone())
        };
        if grant(&state, label, grant_dir).is_err() {
            continue;
        }
        grant_matching_linked(window.app_handle(), &state, label, &canonical);
        if let Some(entry) = entry_from_path(&canonical, None) {
            entries.push(entry);
        }
    }
    if !entries.is_empty() {
        let _ = window.emit_to(label, "kairos-files-dropped", entries);
    }
}

/// 资源管理器递入的每个文件或文件夹各开一个独立窗口；同一路径复用已有窗口，并把文档窗口置顶于主窗口之上。
/// restore_main 只在运行中的单实例回调里开：没带文件而主窗口已被关闭时，把主窗口找回来。
pub fn open_files(app: &tauri::AppHandle, args: &[String], cwd: &Path, restore_main: bool) {
    let mut opened = false;
    let mut had_target_arg = false;
    for arg in args.iter().skip(1) {
        if arg.starts_with('-') {
            continue;
        }
        let path = PathBuf::from(arg);
        let path = if path.is_absolute() { path } else { cwd.join(path) };
        let Ok(path) = fs::canonicalize(&path) else { continue };
        let is_dir = path.is_dir();
        if !is_dir && (!path.is_file() || !is_previewable(&path)) {
            continue;
        }
        had_target_arg = true;
        let label = window_label(&path);
        let state = app.state::<LocalMarkdownState>();
        let grant_dir = if is_dir {
            path.clone()
        } else {
            path.parent().map(Path::to_path_buf).unwrap_or_else(|| path.clone())
        };
        if let Some(window) = app.get_webview_window(&label) {
            let _ = grant(&state, &label, grant_dir);
            grant_matching_linked(app, &state, &label, &path);
            focus_document_window(app, &label);
            let event = if is_dir { "kairos-open-folder" } else { "kairos-open-original" };
            let _ = window.emit_to(window.label(), event, path.to_string_lossy().into_owned());
            opened = true;
            continue;
        }
        if grant(&state, &label, grant_dir).is_err() {
            continue;
        }
        grant_matching_linked(app, &state, &label, &path);
        let title = format!(
            "{} — Kairos",
            path.file_name()
                .map(|s| s.to_string_lossy().into_owned())
                .unwrap_or_else(|| "本地文档".into())
        );
        let query_key = if is_dir { "folder" } else { "file" };
        let url = format!(
            "index.html#/local-markdown?{}={}",
            query_key,
            encode_component(&path.to_string_lossy())
        );
        let window = WebviewWindowBuilder::new(app, &label, WebviewUrl::App(url.into()))
            .title(title)
            .inner_size(1100.0, 800.0)
            .min_inner_size(380.0, 560.0)
            .center()
            .focused(true)
            .build();
        if window.is_err() {
            continue;
        }
        opened = true;
        if let Ok(mut pending) = state.pending_focus.lock() {
            if !pending.contains(&label) {
                pending.push(label.clone());
            }
        }
        if !restore_main {
            if let Ok(mut startup) = state.startup_focus.lock() {
                if !startup.contains(&label) {
                    startup.push(label.clone());
                }
            }
        }
        focus_document_window(app, &label);
    }
    if restore_main && !opened && !had_target_arg {
        if app.get_webview_window("main").is_some() {
            focus_main_window(app);
        } else {
            let _ = build_main_window(app, true);
        }
    }
}

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct Entry {
    name: String,
    path: String,
    directory: bool,
    kind: String,
    ext: String,
    size: u64,
    modified_ms: u64,
    previewable: bool,
    executable: bool,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SearchEntry {
    #[serde(flatten)]
    entry: Entry,
    relative_path: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Folder {
    directory: String,
    parent: Option<String>,
    entries: Vec<Entry>,
    can_link: bool,
    linked: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    linked_root: Option<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Document {
    path: String,
    markdown: String,
    version: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    base64: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    binary: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    encoding: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    mime: Option<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LinkResolution {
    status: String,
    entry: Entry,
    #[serde(skip_serializing_if = "Option::is_none")]
    linked_root: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    common_ancestor: Option<String>,
    can_grant_ancestor: bool,
}

fn modified_ms_of(metadata: &fs::Metadata) -> u64 {
    metadata
        .modified()
        .ok()
        .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

fn entry_from_path(canonical: &Path, display_name: Option<String>) -> Option<Entry> {
    let metadata = fs::metadata(canonical).ok()?;
    let is_dir = metadata.is_dir();
    if !is_dir && !metadata.is_file() {
        return None;
    }
    let name = display_name.unwrap_or_else(|| {
        canonical
            .file_name()
            .map(|n| n.to_string_lossy().into_owned())
            .unwrap_or_else(|| clean_display_path(canonical))
    });
    let ext = if is_dir { String::new() } else { extension_lower(canonical) };
    let (kind, previewable, executable) = if is_dir {
        ("directory", false, false)
    } else if is_document(canonical) {
        ("document", true, false)
    } else if is_image(canonical) {
        ("image", true, false)
    } else {
        ("other", false, is_executable(canonical))
    };
    Some(Entry {
        name,
        path: canonical.to_string_lossy().into_owned(),
        directory: is_dir,
        kind: kind.to_owned(),
        ext,
        size: if is_dir { 0 } else { metadata.len() },
        modified_ms: modified_ms_of(&metadata),
        previewable,
        executable,
    })
}

fn version_of(path: &Path) -> Result<String, String> {
    let metadata = fs::metadata(path).map_err(|_| "无法读取文件信息")?;
    let stamp = metadata
        .modified()
        .ok()
        .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
        .map(|d| d.as_nanos())
        .unwrap_or(0);
    Ok(format!("{}-{}", stamp, metadata.len()))
}

fn list(directory: &Path, scope: &Scope, show_hidden: bool) -> Result<Folder, String> {
    let directory = scoped(scope, directory)?;
    let mut entries = Vec::new();
    for item in fs::read_dir(&directory).map_err(|_| "无法读取文件夹")? {
        let Ok(item) = item else { continue };
        let name = item.file_name().to_string_lossy().into_owned();
        if is_noise_entry(&name, show_hidden) {
            continue;
        }
        let path = item.path();
        let Ok(canonical) = fs::canonicalize(&path) else { continue };
        let is_dir = canonical.is_dir();
        if is_dir && !canonical.parent().is_some_and(|p| path_eq(p, &directory)) && !scope.directory(&canonical) {
            continue;
        }
        if !is_dir && !scope.file(&canonical) {
            continue;
        }
        if let Some(entry) = entry_from_path(&canonical, Some(name)) {
            entries.push(entry);
        }
    }
    entries.sort_by(|a, b| {
        b.directory
            .cmp(&a.directory)
            .then_with(|| a.name.to_lowercase().cmp(&b.name.to_lowercase()))
    });
    let parent = directory.parent().map(|p| p.to_string_lossy().into_owned());
    let can_link = !is_dangerous_root(&directory);
    Ok(Folder {
        directory: directory.to_string_lossy().into_owned(),
        parent,
        can_link,
        entries,
        linked: false,
        linked_root: None,
    })
}

#[tauri::command]
pub async fn local_markdown_pick(app: tauri::AppHandle, window: tauri::Window, folder: bool) -> Result<Option<String>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let mut dialog = app
            .dialog()
            .file()
            .set_title(if folder { "打开本地文件夹" } else { "打开本地文档" })
            .set_parent(&window);
        if let Ok(scope) = roots(&app.state::<LocalMarkdownState>(), window.label()) {
            if let Some(dir) = scope.roots.first().or(scope.linked.first()).or(scope.direct.first()) {
                dialog = dialog.set_directory(dir);
            }
        }
        let extensions = [DOC_TEXT_EXTENSIONS, PREVIEW_EXTENSIONS, IMAGE_EXTENSIONS].concat();
        let selection = if folder {
            dialog.blocking_pick_folder()
        } else {
            dialog
                .add_filter("支持的文档与图片", &extensions)
                .add_filter("所有文件", &["*"])
                .blocking_pick_file()
        };
        let Some(selection) = selection else { return Ok(None) };
        let path = selection.into_path().map_err(|_| "无法打开此路径")?;
        let path = fs::canonicalize(path).map_err(|_| "无法打开此路径")?;
        if !folder && (!path.is_file() || !is_previewable(&path)) {
            return Err("请选择支持的文档或图片格式".into());
        }
        let directory = if folder {
            path.clone()
        } else {
            path.parent().map(Path::to_path_buf).unwrap_or_else(|| path.clone())
        };
        let state = app.state::<LocalMarkdownState>();
        grant(&state, window.label(), directory)?;
        grant_matching_linked(&app, &state, window.label(), &path);
        Ok(Some(path.to_string_lossy().into_owned()))
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn local_markdown_list(window: tauri::Window, directory: String, show_hidden: Option<bool>) -> Result<Folder, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let state = window.state::<LocalMarkdownState>();
        let allowed = roots(&state, window.label())?;
        let dir = scoped(&allowed, Path::new(&directory))?;
        folder_info(&window, &dir, &allowed, show_hidden.unwrap_or(false))
    })
    .await
    .map_err(|e| e.to_string())?
}

fn registry_path_from_app(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    Ok(app
        .path()
        .app_local_data_dir()
        .map_err(|_| "本地关联目录不可用")?
        .join("linked-folders.registry"))
}

fn registry_path(window: &tauri::Window) -> Result<PathBuf, String> {
    registry_path_from_app(window.app_handle())
}

fn read_registry(path: &Path) -> Result<Vec<PathBuf>, String> {
    match fs::read(path) {
        Ok(data) => serde_json::from_slice(&data).map_err(|_| "本地文件夹关联记录损坏".into()),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(Vec::new()),
        Err(_) => Err("无法读取本地文件夹关联记录".into()),
    }
}

fn update_registry(registry: &Path, dir: &Path, linked: bool) -> Result<(), String> {
    let mut dirs = read_registry(registry)?;
    let exists = dirs.iter().any(|entry| path_eq(entry, dir));
    if exists == linked {
        return Ok(());
    }
    if linked {
        dirs.push(dir.to_owned());
    } else {
        dirs.retain(|entry| !path_eq(entry, dir));
    }
    fs::create_dir_all(registry.parent().ok_or("本地关联目录不可用")?).map_err(|_| "无法创建本地关联目录")?;
    let data = serde_json::to_vec(&dirs).map_err(|_| "无法记录关联")?;
    replace_file(registry, &data, || Ok(()))
}

fn outermost_linked_root(dirs: &[PathBuf], target: &Path) -> Option<PathBuf> {
    dirs.iter()
        .filter(|dir| path_starts_with(target, dir))
        .min_by_key(|dir| dir.components().count())
        .cloned()
}

fn folder_info(window: &tauri::Window, dir: &Path, scope: &Scope, show_hidden: bool) -> Result<Folder, String> {
    let mut folder = list(dir, scope, show_hidden)?;
    let dirs = read_registry(&registry_path(window)?)?;
    folder.linked = dirs.iter().any(|p| path_eq(p, dir));
    folder.linked_root = outermost_linked_root(&dirs, dir).map(|p| p.to_string_lossy().into_owned());
    Ok(folder)
}

#[tauri::command]
pub async fn local_markdown_navigate(
    window: tauri::Window,
    directory: String,
    target: String,
    show_hidden: Option<bool>,
) -> Result<Folder, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let state = window.state::<LocalMarkdownState>();
        let scope = roots(&state, window.label())?;
        let from = scoped(&scope, Path::new(&directory))?;
        let target = PathBuf::from(target);
        if !from.is_dir() || !are_adjacent(&from, &target) {
            return Err("只能切换到相邻文件夹".into());
        }
        let canonical = fs::canonicalize(&target).map_err(|_| "文件夹已移动或不可访问".to_string())?;
        if !canonical.is_dir() || !path_eq(&canonical, &target) {
            return Err("文件夹已移动或不可访问".into());
        }
        let scope = grant_adjacent(&state, window.label(), &from, &canonical)?;
        folder_info(&window, &canonical, &scope, show_hidden.unwrap_or(false))
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn local_markdown_linked_folders(window: tauri::Window) -> Result<Vec<PathBuf>, String> {
    tauri::async_runtime::spawn_blocking(move || read_registry(&registry_path(&window)?))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn local_markdown_is_linked(window: tauri::Window, path: String) -> Result<bool, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let scope = roots(&window.state::<LocalMarkdownState>(), window.label())?;
        let target = scoped(&scope, Path::new(&path))?;
        let dirs = read_registry(&registry_path(&window)?)?;
        Ok(dirs.iter().any(|dir| {
            let canonical = fs::canonicalize(dir).unwrap_or_else(|_| dir.clone());
            path_starts_with(&target, &canonical)
        }))
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn local_markdown_set_linked(window: tauri::Window, directory: String, linked: bool) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        let state = window.state::<LocalMarkdownState>();
        let dir = PathBuf::from(&directory);
        let registry = registry_path(&window)?;
        let _lock = state.registry_lock.lock().map_err(|_| "文件夹状态不可用")?;
        if linked {
            let scope = roots(&state, window.label())?;
            let canonical = scoped(&scope, &dir)?;
            if !canonical.is_dir() || is_dangerous_root(&canonical) {
                return Err("不能关联系统根目录或无效文件夹".into());
            }
            update_registry(&registry, &canonical, true)?;
            grant_linked_scope(&state, window.label(), canonical)?;
        } else {
            let canonical = fs::canonicalize(&dir).unwrap_or_else(|_| dir.clone());
            update_registry(&registry, &dir, false)?;
            if !path_eq(&canonical, &dir) {
                update_registry(&registry, &canonical, false)?;
            }
            for scope in state.roots.lock().map_err(|_| "文件夹状态不可用")?.values_mut() {
                scope.linked.retain(|path| !path_eq(path, &dir) && !path_eq(path, &canonical));
            }
        }
        Ok(())
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn local_markdown_open_linked(
    window: tauri::Window,
    directory: String,
    subdir: Option<String>,
    show_hidden: Option<bool>,
) -> Result<Folder, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let state = window.state::<LocalMarkdownState>();
        let requested = PathBuf::from(&directory);
        let _lock = state.registry_lock.lock().map_err(|_| "文件夹状态不可用")?;
        let dirs = read_registry(&registry_path(&window)?)?;
        let Some(registered) = dirs.iter().find(|entry| path_eq(entry, &requested)).cloned() else {
            return Err("本地关联已解除，请重新选择文件夹".into());
        };
        let Ok(canonical_root) = fs::canonicalize(&registered) else {
            return Err("关联目录已移动或不可访问，请重新选择文件夹".into());
        };
        if !canonical_root.is_dir() {
            return Err("关联目录已移动或不可访问，请重新选择文件夹".into());
        }
        let scope = {
            let mut map = state.roots.lock().map_err(|_| "文件夹状态不可用")?;
            let scope = map.entry(window.label().to_owned()).or_default();
            if !scope.linked.iter().any(|existing| path_eq(existing, &canonical_root)) {
                scope.linked.push(canonical_root.clone());
            }
            scope.clone()
        };
        let target_dir = if let Some(sub) = subdir.filter(|s| !s.is_empty()) {
            let sub_path = PathBuf::from(&sub);
            let candidate = if sub_path.is_absolute() {
                sub_path
            } else {
                canonical_root.join(sub_path)
            };
            let canonical_sub = scoped(&scope, &candidate)?;
            if !canonical_sub.is_dir() || !path_starts_with(&canonical_sub, &canonical_root) {
                return Err("目标子文件夹不在已关联目录内".into());
            }
            canonical_sub
        } else {
            canonical_root.clone()
        };
        let mut folder = list(&target_dir, &scope, show_hidden.unwrap_or(false))?;
        folder.linked = path_eq(&target_dir, &canonical_root);
        folder.linked_root = Some(canonical_root.to_string_lossy().into_owned());
        Ok(folder)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn local_markdown_search(
    window: tauri::Window,
    directory: String,
    query: String,
    show_hidden: Option<bool>,
) -> Result<Vec<SearchEntry>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let needle = query.trim().to_lowercase();
        if needle.is_empty() {
            return Ok(Vec::new());
        }
        let state = window.state::<LocalMarkdownState>();
        let scope = roots(&state, window.label())?;
        let root = scoped(&scope, Path::new(&directory))?;
        if !root.is_dir() {
            return Err("请选择有效的文件夹".into());
        }
        let hidden = show_hidden.unwrap_or(false);
        let mut results = Vec::new();
        let mut queue = VecDeque::new();
        queue.push_back((root.clone(), 0usize));
        let mut visited = 0usize;
        const MAX_DEPTH: usize = 10;
        const MAX_VISITED: usize = 8000;
        const MAX_RESULTS: usize = 200;

        while let Some((dir, depth)) = queue.pop_front() {
            if visited >= MAX_VISITED || results.len() >= MAX_RESULTS {
                break;
            }
            let Ok(items) = fs::read_dir(&dir) else { continue };
            for item in items {
                if visited >= MAX_VISITED || results.len() >= MAX_RESULTS {
                    break;
                }
                let Ok(item) = item else { continue };
                let name = item.file_name().to_string_lossy().into_owned();
                if is_noise_entry(&name, hidden) {
                    continue;
                }
                let path = item.path();
                let Ok(canonical) = fs::canonicalize(&path) else { continue };
                if !path_starts_with(&canonical, &root) {
                    continue;
                }
                visited += 1;
                let is_dir = canonical.is_dir();
                if is_dir && SEARCH_SKIP_DIRS.iter().any(|skip| name.eq_ignore_ascii_case(skip)) {
                    continue;
                }
                let rel = canonical
                    .strip_prefix(&root)
                    .map(|p| p.to_string_lossy().replace('\\', "/"))
                    .unwrap_or_else(|_| name.clone());
                if name.to_lowercase().contains(&needle) || rel.to_lowercase().contains(&needle) {
                    if let Some(entry) = entry_from_path(&canonical, Some(name)) {
                        results.push(SearchEntry {
                            entry,
                            relative_path: rel,
                        });
                    }
                }
                if is_dir && depth < MAX_DEPTH && scope.directory(&canonical) {
                    queue.push_back((canonical, depth + 1));
                }
            }
        }
        results.sort_by(|a, b| {
            b.entry
                .directory
                .cmp(&a.entry.directory)
                .then_with(|| a.relative_path.to_lowercase().cmp(&b.relative_path.to_lowercase()))
        });
        Ok(results)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn local_markdown_resolve_link(
    window: tauri::Window,
    base_file: String,
    target: String,
) -> Result<LinkResolution, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let state = window.state::<LocalMarkdownState>();
        let scope = roots(&state, window.label())?;
        let base = scoped(&scope, Path::new(&base_file))?;
        let canonical = fs::canonicalize(Path::new(&target))
            .map_err(|_| "链接指向的文件或文件夹不存在、已移动或无法访问".to_string())?;
        let entry = entry_from_path(&canonical, None).ok_or("无法读取链接目标信息")?;
        let in_scope = if canonical.is_dir() {
            scope.directory(&canonical)
        } else {
            scope.file(&canonical)
        };
        if in_scope {
            let linked_root = read_registry(&registry_path(&window)?)
                .ok()
                .and_then(|dirs| outermost_linked_root(&dirs, &canonical))
                .map(|p| p.to_string_lossy().into_owned());
            return Ok(LinkResolution {
                status: "allowed".into(),
                entry,
                linked_root,
                common_ancestor: None,
                can_grant_ancestor: false,
            });
        }
        // 目标虽不在当前单文件作用域内，但若属于已关联文件夹子树，自动继承关联根授权
        if let Ok(dirs) = read_registry(&registry_path(&window)?) {
            if let Some(matched) = outermost_linked_root(&dirs, &canonical) {
                let canonical_root = fs::canonicalize(&matched).unwrap_or(matched);
                if canonical_root.is_dir() && path_starts_with(&canonical, &canonical_root) {
                    grant_linked_scope(&state, window.label(), canonical_root.clone())?;
                    return Ok(LinkResolution {
                        status: "allowed".into(),
                        entry,
                        linked_root: Some(canonical_root.to_string_lossy().into_owned()),
                        common_ancestor: None,
                        can_grant_ancestor: false,
                    });
                }
            }
        }
        let base_dir = if base.is_dir() { &base } else { base.parent().unwrap_or(&base) };
        let target_dir = if canonical.is_dir() {
            &canonical
        } else {
            canonical.parent().unwrap_or(&canonical)
        };
        let ancestor = common_ancestor(base_dir, target_dir);
        let can_grant_ancestor = ancestor.is_some();
        Ok(LinkResolution {
            status: "needs_grant".into(),
            entry,
            linked_root: None,
            common_ancestor: ancestor.map(|p| p.to_string_lossy().into_owned()),
            can_grant_ancestor,
        })
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn local_markdown_grant_link(
    window: tauri::Window,
    base_file: String,
    target: String,
    grant_scope: String,
    persist_link: bool,
) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let state = window.state::<LocalMarkdownState>();
        let scope = roots(&state, window.label())?;
        let base = scoped(&scope, Path::new(&base_file))?;
        let canonical = fs::canonicalize(Path::new(&target))
            .map_err(|_| "链接指向的文件或文件夹不存在或无法访问".to_string())?;
        let base_dir = if base.is_dir() { &base } else { base.parent().unwrap_or(&base) };
        let target_dir = if canonical.is_dir() {
            canonical.clone()
        } else {
            canonical.parent().map(Path::to_path_buf).ok_or("无法解析目标目录")?
        };
        if grant_scope == "ancestor" {
            let ancestor = common_ancestor(base_dir, &target_dir)
                .ok_or("公共上级目录为系统或磁盘根目录，请改用「仅授权目标所在文件夹」")?;
            grant(&state, window.label(), ancestor.clone())?;
            if persist_link {
                let _lock = state.registry_lock.lock().map_err(|_| "文件夹状态不可用")?;
                let registry = registry_path(&window)?;
                update_registry(&registry, &ancestor, true)?;
                grant_linked_scope(&state, window.label(), ancestor)?;
            }
        } else {
            grant(&state, window.label(), target_dir)?;
        }
        Ok(canonical.to_string_lossy().into_owned())
    })
    .await
    .map_err(|e| e.to_string())?
}

/// 读文件只使用当前窗口已有的授权；正文链接和普通 list 均不能扩大范围。
#[tauri::command]
pub async fn local_markdown_read(
    app: tauri::AppHandle,
    window: tauri::Window,
    path: String,
    known_version: Option<String>,
) -> Result<Option<Document>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let roots = roots(&app.state::<LocalMarkdownState>(), window.label())?;
        let path = scoped(&roots, Path::new(&path))?;
        read_document(&path, known_version.as_deref())
    })
    .await
    .map_err(|e| e.to_string())?
}

/// 二进制预览文件（PDF/DOCX/PPTX/EPUB/图片）走原始字节 IPC，避免 base64 膨胀并支持更大文件。
#[tauri::command]
pub async fn local_markdown_read_binary(
    app: tauri::AppHandle,
    window: tauri::Window,
    path: String,
) -> Result<tauri::ipc::Response, String> {
    let data = tauri::async_runtime::spawn_blocking(move || {
        let roots = roots(&app.state::<LocalMarkdownState>(), window.label())?;
        let path = scoped(&roots, Path::new(&path))?;
        if !path.is_file() {
            return Err("无法读取目标文件".into());
        }
        let limit = if is_image(&path) {
            IMAGE_LIMIT
        } else if has_extension(&path, PREVIEW_EXTENSIONS) {
            PREVIEW_LIMIT
        } else {
            return Err("不支持的二进制预览格式".into());
        };
        read_bytes(&path, limit)
    })
    .await
    .map_err(|e| e.to_string())??;
    Ok(tauri::ipc::Response::new(data))
}

fn read_bytes(path: &Path, limit: usize) -> Result<Vec<u8>, String> {
    let file = fs::File::open(path).map_err(|_| "无法读取文件")?;
    let mut data = Vec::new();
    file.take(limit as u64 + 1)
        .read_to_end(&mut data)
        .map_err(|_| "读取文件失败")?;
    if data.len() > limit {
        return Err(format!("文件超过 {} MB，无法在内置阅读器打开", limit / (1024 * 1024)));
    }
    Ok(data)
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum TextEncoding {
    Utf8,
    Utf8Bom,
    Utf16Le,
    Utf16Be,
    Gb18030,
}

impl TextEncoding {
    fn label(self) -> &'static str {
        match self {
            TextEncoding::Utf8 | TextEncoding::Utf8Bom => "utf-8",
            TextEncoding::Utf16Le | TextEncoding::Utf16Be => "utf-16",
            TextEncoding::Gb18030 => "gb18030",
        }
    }
}

fn decode_text_with_encoding(data: &[u8]) -> Result<(String, TextEncoding), String> {
    if data.starts_with(&[0xff, 0xfe]) || data.starts_with(&[0xfe, 0xff]) {
        let little_endian = data[0] == 0xff;
        if data.len() % 2 != 0 {
            return Err("UTF-16 文件不完整".into());
        }
        let units = data[2..]
            .chunks_exact(2)
            .map(|pair| {
                let bytes = [pair[0], pair[1]];
                if little_endian {
                    u16::from_le_bytes(bytes)
                } else {
                    u16::from_be_bytes(bytes)
                }
            })
            .collect::<Vec<_>>();
        let text = String::from_utf16(&units).map_err(|_| "UTF-16 文件无法解码")?;
        return Ok((
            text,
            if little_endian { TextEncoding::Utf16Le } else { TextEncoding::Utf16Be },
        ));
    }
    if let Some(rest) = data.strip_prefix(&[0xef, 0xbb, 0xbf]) {
        if let Ok(text) = std::str::from_utf8(rest) {
            return Ok((text.to_owned(), TextEncoding::Utf8Bom));
        }
    }
    if let Ok(text) = std::str::from_utf8(data) {
        return Ok((text.to_owned(), TextEncoding::Utf8));
    }
    if let Some(decoded) = encoding_rs::GB18030.decode_without_bom_handling_and_without_replacement(data) {
        return Ok((decoded.into_owned(), TextEncoding::Gb18030));
    }
    Err("无法识别此文本编码，请另存为 UTF-8、UTF-16 或 GBK/GB18030".into())
}

#[cfg(test)]
fn decode_text(data: &[u8]) -> Result<String, String> {
    decode_text_with_encoding(data).map(|(text, _)| text)
}

fn read_document(path: &Path, known_version: Option<&str>) -> Result<Option<Document>, String> {
    if !path.is_file() || !is_previewable(path) {
        return Err("不支持在内置阅读器预览此格式，可用系统默认应用打开".into());
    }
    let version = version_of(path)?;
    if known_version == Some(&version) {
        return Ok(None);
    }
    if let Some(mime) = image_mime(path) {
        let len = fs::metadata(path).map_err(|_| "无法读取图片信息")?.len() as usize;
        if len > IMAGE_LIMIT {
            return Err(format!("图片超过 {} MB，无法在内置阅读器打开", IMAGE_LIMIT / (1024 * 1024)));
        }
        return Ok(Some(Document {
            path: path.to_string_lossy().into_owned(),
            markdown: String::new(),
            version,
            base64: None,
            binary: Some(true),
            encoding: None,
            mime: Some(mime.to_owned()),
        }));
    }
    if has_extension(path, PREVIEW_EXTENSIONS) {
        let len = fs::metadata(path).map_err(|_| "无法读取文件信息")?.len() as usize;
        if len > PREVIEW_LIMIT {
            return Err(format!("文件超过 {} MB，无法在本地文档窗口打开", PREVIEW_LIMIT / (1024 * 1024)));
        }
        return Ok(Some(Document {
            path: path.to_string_lossy().into_owned(),
            markdown: String::new(),
            version,
            base64: None,
            binary: Some(true),
            encoding: None,
            mime: None,
        }));
    }
    let data = read_bytes(path, TEXT_LIMIT)?;
    let (markdown, enc) = decode_text_with_encoding(&data)?;
    Ok(Some(Document {
        path: path.to_string_lossy().into_owned(),
        markdown,
        version,
        base64: None,
        binary: None,
        encoding: Some(enc.label().to_owned()),
        mime: None,
    }))
}

/// 写回原文件：expected_version 不符说明磁盘已被外部修改，拒绝覆盖，由前端决定刷新或强制保存。
fn write_document(path: &Path, markdown: &str, expected_version: Option<&str>) -> Result<Document, String> {
    if !is_text_document(path) {
        return Err("此格式需要用其他应用编辑".into());
    }
    if markdown.len() > TEXT_LIMIT * 2 {
        return Err("内容超过 8 MB，无法保存".into());
    }
    let check_version = || {
        if let Some(expected) = expected_version {
            if version_of(path)? != expected {
                return Err("文件已被外部修改，请刷新后重试".into());
            }
        }
        Ok(())
    };
    check_version()?;
    let original = read_bytes(path, TEXT_LIMIT)?;
    let (old_text, enc) = decode_text_with_encoding(&original)?;
    let text = if old_text.contains("\r\n") && !old_text.replace("\r\n", "").contains('\n') {
        markdown.replace("\r\n", "\n").replace('\n', "\r\n")
    } else {
        markdown.to_owned()
    };
    let mut data = Vec::new();
    let final_enc = match enc {
        TextEncoding::Utf16Le | TextEncoding::Utf16Be => {
            let little_endian = enc == TextEncoding::Utf16Le;
            data.extend_from_slice(&original[..2]);
            for unit in text.encode_utf16() {
                data.extend_from_slice(&if little_endian {
                    unit.to_le_bytes()
                } else {
                    unit.to_be_bytes()
                });
            }
            enc
        }
        TextEncoding::Utf8Bom => {
            data.extend_from_slice(&original[..3]);
            data.extend_from_slice(text.as_bytes());
            enc
        }
        TextEncoding::Utf8 => {
            data.extend_from_slice(text.as_bytes());
            enc
        }
        TextEncoding::Gb18030 => {
            let (encoded, _, had_errors) = encoding_rs::GB18030.encode(&text);
            if had_errors {
                data.extend_from_slice(text.as_bytes());
                TextEncoding::Utf8
            } else {
                data.extend_from_slice(&encoded);
                TextEncoding::Gb18030
            }
        }
    };
    if data.len() > TEXT_LIMIT {
        return Err("内容超过 8 MB，无法保存".into());
    }
    replace_file(path, &data, check_version)?;
    let version = version_of(path)?;
    Ok(Document {
        path: path.to_string_lossy().into_owned(),
        markdown: markdown.to_owned(),
        version,
        base64: None,
        binary: None,
        encoding: Some(final_enc.label().to_owned()),
        mime: None,
    })
}

// Only replace after the temporary file is complete and the caller's version check still passes.
fn replace_file(path: &Path, data: &[u8], check: impl FnOnce() -> Result<(), String>) -> Result<(), String> {
    let tmp = {
        let stamp = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_nanos())
            .unwrap_or(0);
        let name = path.file_name().and_then(|n| n.to_str()).unwrap_or("doc");
        path.with_file_name(format!(".{name}.kairos-tmp-{}-{stamp}", std::process::id()))
    };
    let mut file = fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(&tmp)
        .map_err(|_| "无法创建保存用的临时文件")?;
    let written = file.write_all(data).and_then(|_| file.flush());
    drop(file);
    let result = written
        .map_err(|_| "写入临时文件失败".to_string())
        .and_then(|_| check())
        .and_then(|_| {
            fs::rename(&tmp, path).map_err(|_| "无法替换文件，可能被其他程序占用或设为只读".to_string())
        });
    if result.is_err() {
        let _ = fs::remove_file(&tmp);
    }
    result
}

#[tauri::command]
pub async fn local_markdown_write(
    app: tauri::AppHandle,
    window: tauri::Window,
    path: String,
    markdown: String,
    expected_version: Option<String>,
) -> Result<Document, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<LocalMarkdownState>();
        let _write = state.write_lock.lock().map_err(|_| "文件写入状态不可用")?;
        let roots = roots(&state, window.label())?;
        let path = scoped(&roots, Path::new(&path))?;
        write_document(&path, &markdown, expected_version.as_deref())
    })
    .await
    .map_err(|e| e.to_string())?
}

fn authorized_or_linked(window: &tauri::Window, raw_path: &Path) -> Result<PathBuf, String> {
    let state = window.state::<LocalMarkdownState>();
    if let Ok(scope) = roots(&state, window.label()) {
        if let Ok(canonical) = scoped(&scope, raw_path) {
            return Ok(canonical);
        }
    }
    let canonical = fs::canonicalize(raw_path).map_err(|_| "文件已移动、删除或无法访问".to_string())?;
    let dirs = read_registry(&registry_path(window)?)?;
    if dirs.iter().any(|dir| {
        let dir_canon = fs::canonicalize(dir).unwrap_or_else(|_| dir.clone());
        path_starts_with(&canonical, &dir_canon)
    }) {
        return Ok(canonical);
    }
    Err("此路径超出已打开的文件夹范围".into())
}

fn reveal_path(path: &Path, open_folder: bool) -> Result<(), String> {
    #[cfg(target_os = "windows")]
    let status = {
        let clean = clean_display_path(path);
        if path.is_dir() && open_folder {
            std::process::Command::new("explorer").arg(&clean).spawn()
        } else {
            std::process::Command::new("explorer")
                .arg(format!("/select,{clean}"))
                .spawn()
        }
    };
    #[cfg(target_os = "macos")]
    let status = if path.is_dir() && open_folder {
        std::process::Command::new("open").arg(path).spawn()
    } else {
        std::process::Command::new("open").arg("-R").arg(path).spawn()
    };
    #[cfg(all(unix, not(target_os = "macos")))]
    let status = {
        let dir = if path.is_dir() { path } else { path.parent().unwrap_or(path) };
        std::process::Command::new("xdg-open").arg(dir).spawn()
    };
    status.map_err(|_| "无法打开系统文件管理器".to_string())?;
    Ok(())
}

#[cfg(windows)]
fn open_with_default_app(path: &Path) -> Result<(), String> {
    use std::{ffi::c_void, os::windows::ffi::OsStrExt};

    #[link(name = "shell32")]
    extern "system" {
        fn ShellExecuteW(
            hwnd: *mut c_void,
            operation: *const u16,
            file: *const u16,
            parameters: *const u16,
            directory: *const u16,
            show_cmd: i32,
        ) -> isize;
    }

    let display = clean_display_path(path);
    let verb: Vec<u16> = std::ffi::OsStr::new("open").encode_wide().chain([0]).collect();
    let file: Vec<u16> = std::ffi::OsStr::new(&display).encode_wide().chain([0]).collect();
    let result = unsafe {
        ShellExecuteW(
            std::ptr::null_mut(),
            verb.as_ptr(),
            file.as_ptr(),
            std::ptr::null(),
            std::ptr::null(),
            1,
        )
    };
    if result > 32 {
        Ok(())
    } else {
        Err("无法用系统默认应用打开此文件".into())
    }
}

#[cfg(not(windows))]
fn open_with_default_app(path: &Path) -> Result<(), String> {
    #[cfg(target_os = "macos")]
    let status = std::process::Command::new("open").arg(path).spawn();
    #[cfg(not(target_os = "macos"))]
    let status = std::process::Command::new("xdg-open").arg(path).spawn();
    status.map_err(|_| "无法用系统默认应用打开此文件".to_string())?;
    Ok(())
}

#[tauri::command]
pub async fn local_markdown_reveal(
    window: tauri::Window,
    path: String,
    open_folder: Option<bool>,
) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        let target = authorized_or_linked(&window, Path::new(&path))?;
        reveal_path(&target, open_folder.unwrap_or(false))
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn local_markdown_open_default(window: tauri::Window, path: String) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let target = authorized_or_linked(&window, Path::new(&path))?;
        if target.is_dir() {
            reveal_path(&target, true)?;
            return Ok("revealed".into());
        }
        if !target.is_file() {
            return Err("无法打开此目标".into());
        }
        // 可执行文件/脚本绝不直接执行，降级为在文件资源管理器中定位
        if is_executable(&target) {
            reveal_path(&target, false)?;
            return Ok("revealed".into());
        }
        open_with_default_app(&target)?;
        Ok("opened".into())
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn local_document_open_with(window: tauri::Window, path: String) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        let path = authorized_or_linked(&window, Path::new(&path))?;
        if !path.is_file() {
            return Err("不支持用其他应用打开此目标".into());
        }
        if is_executable(&path) {
            return reveal_path(&path, false);
        }
        #[cfg(windows)]
        {
            let (send, receive) = std::sync::mpsc::sync_channel(1);
            let parent = window.clone();
            window
                .run_on_main_thread(move || {
                    let _ = send.send(show_open_with(&parent, &path));
                })
                .map_err(|e| e.to_string())?;
            receive.recv().map_err(|_| "无法打开应用选择窗口".to_string())?
        }
        #[cfg(not(windows))]
        {
            Err("请通过系统文件管理器选择编辑应用".into())
        }
    })
    .await
    .map_err(|e| e.to_string())?
}

#[cfg(windows)]
fn show_open_with(window: &tauri::Window, path: &Path) -> Result<(), String> {
    use std::{ffi::c_void, os::windows::ffi::OsStrExt};

    #[repr(C)]
    struct OpenAsInfo {
        file: *const u16,
        class: *const u16,
        flags: u32,
    }

    #[link(name = "shell32")]
    extern "system" {
        fn SHOpenWithDialog(parent: *mut c_void, info: *const OpenAsInfo) -> i32;
    }

    let display_path = clean_display_path(path);
    let filename: Vec<u16> = std::ffi::OsStr::new(&display_path).encode_wide().chain([0]).collect();
    let info = OpenAsInfo {
        file: filename.as_ptr(),
        class: std::ptr::null(),
        flags: 0x04, // OAIF_EXEC
    };
    let parent = window.hwnd().map_err(|e| e.to_string())?;
    // The filename buffer remains valid throughout the system dialog call.
    let result = unsafe { SHOpenWithDialog(parent.0 as *mut c_void, &info) };
    if result >= 0 || result as u32 == 0x800704c7 {
        Ok(())
    } else {
        Err("无法打开应用选择窗口".into())
    }
}

#[tauri::command]
pub async fn local_markdown_focus_main(app: tauri::AppHandle, route: Option<String>) -> Result<(), String> {
    let safe_route = route.filter(|r| r.starts_with('/'));
    if let Some(main) = app.get_webview_window("main") {
        focus_main_window(&app);
        if let Some(target) = safe_route {
            let _ = main.emit_to("main", "kairos-navigate", target);
        }
        return Ok(());
    }
    if let Some(target) = safe_route {
        if let Ok(mut pending) = app.state::<LocalMarkdownState>().pending_main_route.lock() {
            *pending = Some(target);
        }
    }
    build_main_window(&app, true).map_err(|_| "无法打开主窗口".to_string())?;
    focus_main_window(&app);
    Ok(())
}

#[tauri::command]
pub async fn local_markdown_image(app: tauri::AppHandle, window: tauri::Window, path: String) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let roots = roots(&app.state::<LocalMarkdownState>(), window.label())?;
        let path = scoped(&roots, Path::new(&path))?;
        let Some(mime) = image_mime(&path) else {
            return Err("不支持的本地图片格式".into());
        };
        let data = read_bytes(&path, IMAGE_LIMIT)?;
        Ok(format!("data:{};base64,{}", mime, STANDARD.encode(data)))
    })
    .await
    .map_err(|e| e.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn accepts_supported_extensions_and_flags_executables() {
        assert!(is_document(Path::new("中文.MD")));
        assert!(is_document(Path::new("readme.markdown")));
        assert!(is_document(Path::new("报告.DOCX")));
        assert!(is_document(Path::new("表格.csv")));
        assert!(is_document(Path::new("train.py")));
        assert!(is_document(Path::new("paper.tex")));
        assert!(is_image(Path::new("fig1.png")));
        assert!(is_image(Path::new("diagram.SVG")));
        assert!(is_image(Path::new("raw.bmp")));
        assert!(!is_document(Path::new("readme.md.exe")));
        assert!(is_executable(Path::new("readme.md.exe")));
        assert!(is_executable(Path::new("run.ps1")));
        assert!(!is_executable(Path::new("paper.pdf")));
    }

    #[test]
    fn detects_existing_document_image_and_folder_arguments() {
        let dir = std::env::temp_dir().join(format!("kairos-doc-args-{}-{}", std::process::id(), line!()));
        fs::create_dir_all(&dir).unwrap();
        let md = dir.join("note.md");
        fs::write(&md, "# hello").unwrap();
        let png = dir.join("fig.png");
        fs::write(&png, b"\x89PNG").unwrap();
        assert!(has_document_args(&["kairos.exe".into(), "note.md".into()], &dir));
        assert!(has_document_args(&["kairos.exe".into(), "fig.png".into()], &dir));
        assert!(has_document_args(&["kairos.exe".into(), dir.to_string_lossy().into_owned()], &dir));
        assert!(!has_document_args(&["kairos.exe".into(), "missing.md".into()], &dir));
        assert!(!has_document_args(&["kairos.exe".into()], &dir));
        fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn cannot_escape_granted_folder() {
        let root = fs::canonicalize(std::env::current_dir().unwrap()).unwrap();
        let roots = Scope {
            roots: vec![root.clone()],
            ..Scope::default()
        };
        assert!(scoped(&roots, &root.join("src")).is_ok());
        assert!(scoped(&roots, &root.join("..")).is_err());
    }

    #[test]
    fn list_shows_all_visible_files_and_subfolders_while_skipping_os_noise() {
        let base = std::env::temp_dir().join(format!("kairos-md-list-{}-{}", std::process::id(), line!()));
        let child = base.join("开题准备");
        fs::create_dir_all(&child).unwrap();
        fs::write(child.join("a.md"), "# a").unwrap();
        fs::write(child.join("data.xlsx"), "sheet").unwrap();
        fs::write(child.join("fig.png"), "png").unwrap();
        fs::write(child.join("setup.exe"), "bin").unwrap();
        fs::write(child.join("desktop.ini"), "noise").unwrap();
        fs::write(child.join("~$report.docx"), "lock").unwrap();
        fs::write(child.join(".hidden"), "dot").unwrap();

        let canonical_base = fs::canonicalize(&base).unwrap();
        let allowed = Scope {
            roots: vec![canonical_base.clone()],
            ..Scope::default()
        };
        let root_folder = list(&base, &allowed, false).unwrap();
        assert!(root_folder.can_link);
        assert_eq!(root_folder.entries.len(), 1);
        assert!(root_folder.entries[0].directory);
        assert_eq!(root_folder.entries[0].name, "开题准备");

        let child_folder = list(&child, &allowed, false).unwrap();
        let names: Vec<_> = child_folder.entries.iter().map(|e| e.name.as_str()).collect();
        assert_eq!(names, ["a.md", "data.xlsx", "fig.png", "setup.exe"]);
        assert!(child_folder.entries.iter().find(|e| e.name == "a.md").unwrap().previewable);
        assert!(child_folder.entries.iter().find(|e| e.name == "fig.png").unwrap().previewable);
        assert!(!child_folder.entries.iter().find(|e| e.name == "data.xlsx").unwrap().previewable);
        assert!(child_folder.entries.iter().find(|e| e.name == "setup.exe").unwrap().executable);

        // show_hidden=true shows dot-files and desktop.ini, still hides lock/temp files
        let child_with_hidden = list(&child, &allowed, true).unwrap();
        assert!(child_with_hidden.entries.iter().any(|e| e.name == ".hidden"));
        assert!(!child_with_hidden.entries.iter().any(|e| e.name.starts_with("~$")));

        // Boundary still enforced outside granted root
        let parent = root_folder.parent.unwrap();
        assert!(list(Path::new(&parent), &allowed, false).is_err());

        // Shallow direct grant does not expose child subtree
        let shallow = Scope {
            direct: vec![canonical_base.clone()],
            ..Scope::default()
        };
        assert!(list(&base, &shallow, false).is_ok());
        assert!(list(&child, &shallow, false).is_err());
        assert!(scoped(&shallow, &child.join("a.md")).is_err());

        fs::remove_dir_all(&base).ok();
    }

    #[test]
    fn linked_scope_covers_full_subtree_and_revokes_cleanly() {
        let base = std::env::temp_dir().join(format!("kairos-linked-tree-{}-{}", std::process::id(), line!()));
        let sub_a = base.join("开题准备");
        let sub_b = base.join("参考文献");
        let imgs = sub_a.join("手册配图");
        fs::create_dir_all(&imgs).unwrap();
        fs::create_dir_all(&sub_b).unwrap();
        let note = sub_a.join("手册.md");
        let pdf = sub_b.join("paper2.pdf");
        let fig = imgs.join("fig1.png");
        fs::write(&note, "# 手册").unwrap();
        fs::write(&pdf, "%PDF").unwrap();
        fs::write(&fig, "png").unwrap();

        let canonical_base = fs::canonicalize(&base).unwrap();
        let mut scope = Scope {
            linked: vec![canonical_base.clone()],
            ..Scope::default()
        };
        assert!(scoped(&scope, &note).is_ok());
        assert!(scoped(&scope, &pdf).is_ok());
        assert!(scoped(&scope, &fig).is_ok());

        // Unlinking removes the entire linked subtree immediately
        scope.linked.retain(|p| !path_eq(p, &canonical_base));
        assert!(scoped(&scope, &note).is_err());
        assert!(scoped(&scope, &pdf).is_err());
        fs::remove_dir_all(&base).ok();
    }

    #[test]
    fn navigating_up_stays_shallow_while_entering_child_grants_subtree() {
        let state = LocalMarkdownState::default();
        let base = std::env::temp_dir().join(format!("kairos-nav-dir-{}-{}", std::process::id(), line!()));
        let opened = base.join("chapters");
        let sibling = base.join("papers");
        let sibling_imgs = sibling.join("imgs");
        let unrelated = base.join("private");
        fs::create_dir_all(&opened).unwrap();
        fs::create_dir_all(&sibling_imgs).unwrap();
        fs::create_dir_all(&unrelated).unwrap();
        let base = fs::canonicalize(&base).unwrap();
        let opened = base.join("chapters");
        let sibling = base.join("papers");
        let sibling_imgs = sibling.join("imgs");
        let unrelated = base.join("private");

        grant(&state, "a", opened.clone()).unwrap();
        assert!(grant_adjacent(&state, "b", &opened, &base).is_err());
        assert!(grant_adjacent(&state, "a", &opened, &sibling).is_err());

        // Stepping UP to parent is shallow: parent files allowed, sibling subtree NOT allowed yet
        let scope = grant_adjacent(&state, "a", &opened, &base).unwrap();
        assert!(scope.file(&base.join("index.md")));
        assert!(!scope.file(&sibling.join("article.txt")));
        assert!(!scope.file(&unrelated.join("secret.md")));

        // Stepping DOWN into chosen sibling grants that sibling's subtree (so imgs work), still blocks unrelated
        let scope = grant_adjacent(&state, "a", &base, &sibling).unwrap();
        assert!(scope.file(&sibling.join("article.txt")));
        assert!(scope.file(&sibling_imgs.join("fig.png")));
        assert!(!scope.file(&unrelated.join("secret.md")));

        revoke_window(&state, "a");
        assert!(grant_adjacent(&state, "a", &base, &sibling).is_err());
        fs::remove_dir_all(&base).ok();
    }

    #[test]
    fn common_ancestor_finds_project_root_and_rejects_drive_root() {
        #[cfg(windows)]
        {
            let a = PathBuf::from(r"\\?\D:\AAA-resource\毕业设计\开题准备");
            let b = PathBuf::from(r"\\?\D:\AAA-resource\毕业设计\参考文献");
            let other = PathBuf::from(r"\\?\D:\其他目录");
            assert_eq!(common_ancestor(&a, &b), Some(PathBuf::from(r"\\?\D:\AAA-resource\毕业设计")));
            assert_eq!(common_ancestor(&a, &other), None); // D:\ is dangerous root
        }
        #[cfg(not(windows))]
        {
            let a = PathBuf::from("/tmp/project/subA");
            let b = PathBuf::from("/tmp/project/subB");
            let other = PathBuf::from("/var/other");
            assert_eq!(common_ancestor(&a, &b), Some(PathBuf::from("/tmp/project")));
            assert_eq!(common_ancestor(&a, &other), None);
        }
    }

    #[test]
    fn grants_are_per_window_and_merge_nested() {
        #[cfg(windows)]
        let (a, b, wide) = (PathBuf::from("C:\\notes"), PathBuf::from("C:\\other"), PathBuf::from("C:\\"));
        #[cfg(not(windows))]
        let (a, b, wide) = (PathBuf::from("/notes"), PathBuf::from("/other"), PathBuf::from("/"));
        let state = LocalMarkdownState::default();
        grant(&state, "md-a", a.clone()).unwrap();
        grant(&state, "md-b", b.clone()).unwrap();
        grant(&state, "md-a", a.join("sub")).unwrap();
        let map = state.roots.lock().unwrap();
        assert_eq!(map["md-a"].roots, [a.clone()]);
        assert_eq!(map["md-b"].roots, [b.clone()]);
        assert!(map["md-a"].file(&a.join("sub").join("x.md")));
        assert!(!map["md-a"].file(&b.join("x.md")));
        drop(map);
        grant(&state, "md-a", wide.clone()).unwrap();
        assert_eq!(state.roots.lock().unwrap()["md-a"].roots, [wide]);
    }

    #[test]
    fn folder_registry_is_idempotent_and_unlink_preserves_the_original() {
        let base = std::env::temp_dir().join(format!("kairos-links-{}-{}", std::process::id(), line!()));
        let books = base.join("书");
        fs::create_dir_all(&books).unwrap();
        let original = books.join("一.txt");
        fs::write(&original, "本地正文").unwrap();
        let registry = base.join("private").join("folders.registry");
        for _ in 0..2 {
            update_registry(&registry, &books, true).unwrap();
        }
        assert_eq!(read_registry(&registry).unwrap(), [books.clone()]);
        update_registry(&registry, &books, false).unwrap();
        assert!(read_registry(&registry).unwrap().is_empty());
        assert_eq!(fs::read_to_string(&original).unwrap(), "本地正文");
        fs::remove_dir_all(base).unwrap();
    }

    #[test]
    fn file_urls_encode_reserved_bytes() {
        assert_eq!(
            encode_component("C:\\我的 笔记#a?.md"),
            "C%3A%5C%E6%88%91%E7%9A%84%20%E7%AC%94%E8%AE%B0%23a%3F.md"
        );
        assert_eq!(encode_component("a-b_c.~d"), "a-b_c.~d");
        assert_eq!(window_label(Path::new("C:/x/a.md")), window_label(Path::new("C:/x/a.md")));
        assert_ne!(window_label(Path::new("C:/x/a.md")), window_label(Path::new("C:/x/b.md")));
    }

    #[test]
    fn write_back_detects_external_change() {
        let dir = std::env::temp_dir().join(format!("kairos-md-write-{}-{}", std::process::id(), line!()));
        fs::create_dir_all(&dir).unwrap();
        let file = dir.join("note.md");
        fs::write(&file, "# old").unwrap();
        let version = version_of(&file).unwrap();
        let saved = write_document(&file, "# new content", Some(&version)).unwrap();
        assert_eq!(fs::read_to_string(&file).unwrap(), "# new content");
        assert_ne!(saved.version, version);
        fs::write(&file, "# external change").unwrap();
        assert!(write_document(&file, "# mine", Some(&saved.version)).is_err());
        assert_eq!(fs::read_to_string(&file).unwrap(), "# external change");
        assert!(write_document(&file, "# mine", None).is_ok());
        assert!(write_document(&dir.join("note.pdf"), "x", None).is_err());
        fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn text_write_preserves_utf16_bom_gbk_and_crlf() {
        let dir = std::env::temp_dir().join(format!("kairos-local-text-{}-{}", std::process::id(), line!()));
        fs::create_dir_all(&dir).unwrap();

        let file = dir.join("notes.txt");
        let mut original = vec![0xff, 0xfe];
        original.extend("原文\r\n".encode_utf16().flat_map(u16::to_le_bytes));
        fs::write(&file, original).unwrap();
        let opened = read_document(&file, None).unwrap().unwrap();
        assert_eq!(opened.markdown, "原文\r\n");
        write_document(&file, "修改\n正文", Some(&opened.version)).unwrap();
        let saved = fs::read(&file).unwrap();
        assert!(saved.starts_with(&[0xff, 0xfe]));
        assert_eq!(decode_text(&saved).unwrap(), "修改\r\n正文");

        // GBK / GB18030 decoding and round-trip write
        let gbk_file = dir.join("legacy.txt");
        let (gbk_bytes, _, _) = encoding_rs::GB18030.encode("中文GBK测试\r\n第二行");
        fs::write(&gbk_file, &gbk_bytes).unwrap();
        let gbk_doc = read_document(&gbk_file, None).unwrap().unwrap();
        assert_eq!(gbk_doc.markdown, "中文GBK测试\r\n第二行");
        assert_eq!(gbk_doc.encoding.as_deref(), Some("gb18030"));
        write_document(&gbk_file, "更新GBK内容\n续行", Some(&gbk_doc.version)).unwrap();
        let gbk_saved = fs::read(&gbk_file).unwrap();
        assert!(std::str::from_utf8(&gbk_saved).is_err()); // Still GB18030
        assert_eq!(decode_text(&gbk_saved).unwrap(), "更新GBK内容\r\n续行");

        fs::remove_dir_all(&dir).ok();
    }
}
