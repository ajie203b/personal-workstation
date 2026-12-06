use base64::{engine::general_purpose::STANDARD, Engine};
use serde::Serialize;
use std::{collections::HashMap, fs, io::{Read, Write}, path::{Path, PathBuf}, sync::Mutex};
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
}

const TEXT_EXTENSIONS: &[&str] = &["md", "markdown", "txt", "csv", "tsv", "json", "html", "htm"];
const PREVIEW_EXTENSIONS: &[&str] = &["pdf", "docx", "pptx", "epub"];
const TEXT_LIMIT: usize = 8 * 1024 * 1024;
const PREVIEW_LIMIT: usize = 32 * 1024 * 1024;

fn has_extension(path: &Path, extensions: &[&str]) -> bool {
    path.extension().and_then(|ext| ext.to_str())
        .is_some_and(|ext| extensions.iter().any(|allowed| ext.eq_ignore_ascii_case(allowed)))
}

fn is_document(path: &Path) -> bool {
    has_extension(path, TEXT_EXTENSIONS) || has_extension(path, PREVIEW_EXTENSIONS)
}

fn covered(roots: &[PathBuf], path: &Path) -> bool {
    roots.iter().any(|root| path.starts_with(root))
}

#[derive(Clone, Default)]
struct Scope {
    roots: Vec<PathBuf>,
    // 侧栏逐级浏览和持久关联均只授权该层，不连带兄弟目录的子树。
    direct: Vec<PathBuf>,
    linked: Vec<PathBuf>,
}

impl Scope {
    fn directory(&self, path: &Path) -> bool {
        covered(&self.roots, path) || self.direct.iter().chain(&self.linked).any(|dir| dir == path)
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
    state.roots.lock().map_err(|_| "文件夹状态不可用")?.get(label).cloned().ok_or_else(|| "请先打开本地文件或文件夹".into())
}

fn grant(state: &LocalMarkdownState, label: &str, directory: PathBuf) -> Result<(), String> {
    let mut map = state.roots.lock().map_err(|_| "文件夹状态不可用")?;
    let roots = &mut map.entry(label.to_owned()).or_default().roots;
    // 只保留最宽的授权：新目录里的旧授权被它取代，已被更宽授权覆盖的新目录不再追加
    roots.retain(|root| !root.starts_with(&directory));
    if !roots.iter().any(|root| directory.starts_with(root)) { roots.push(directory); }
    Ok(())
}

fn grant_adjacent(state: &LocalMarkdownState, label: &str, from: &Path, directory: &Path) -> Result<Scope, String> {
    let mut map = state.roots.lock().map_err(|_| "文件夹状态不可用")?;
    let scope = map.get_mut(label).ok_or("窗口授权已结束")?;
    if !scope.directory(from) || !are_adjacent(from, directory) {
        return Err("只能从已打开的目录切换到相邻文件夹".into());
    }
    if !scope.directory(directory) { scope.direct.push(directory.to_owned()); }
    Ok(scope.clone())
}

fn are_adjacent(from: &Path, target: &Path) -> bool {
    from.parent() == Some(target) || target.parent() == Some(from)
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
        let path = PathBuf::from(arg);
        let path = if path.is_absolute() { path } else { cwd.join(path) };
        is_document(&path) && fs::canonicalize(&path).is_ok_and(|p| p.is_file() && is_document(&p))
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
        let labels = state.startup_focus.lock().map(|mut pending| std::mem::take(&mut *pending)).unwrap_or_default();
        for doc_label in labels.iter().rev() {
            focus_document_window(window.app_handle(), doc_label);
        }
        return;
    }
    let should_focus = state.pending_focus.lock().map(|mut pending| {
        if let Some(pos) = pending.iter().position(|item| item == label) {
            pending.remove(pos);
            true
        } else {
            false
        }
    }).unwrap_or(false);
    if should_focus {
        focus_document_window(window.app_handle(), label);
    }
}

/// 资源管理器递入的每个文件各开一个独立窗口；同一文件复用已有窗口，并把文档窗口置顶于主窗口之上。
/// restore_main 只在运行中的单实例回调里开：没带文件而主窗口已被关闭时，把主窗口找回来。
pub fn open_files(app: &tauri::AppHandle, args: &[String], cwd: &Path, restore_main: bool) {
    let mut opened = false;
    for arg in args.iter().skip(1) {
        let path = PathBuf::from(arg);
        let path = if path.is_absolute() { path } else { cwd.join(path) };
        if !is_document(&path) { continue; }
        let Ok(path) = fs::canonicalize(&path) else { continue };
        if !path.is_file() || !is_document(&path) { continue; }
        let label = window_label(&path);
        if let Some(window) = app.get_webview_window(&label) {
            focus_document_window(app, &label);
            let _ = window.emit_to(window.label(), "kairos-open-original", path.to_string_lossy().into_owned());
            opened = true;
            continue;
        }
        let state = app.state::<LocalMarkdownState>();
        if grant(&state, &label, path.parent().map(Path::to_path_buf).unwrap_or_else(|| path.clone())).is_err() { continue; }
        let title = format!("{} — Kairos", path.file_name().map(|s| s.to_string_lossy().into_owned()).unwrap_or_else(|| "Markdown".into()));
        let url = format!("index.html#/local-markdown?file={}", encode_component(&path.to_string_lossy()));
        let window = WebviewWindowBuilder::new(app, &label, WebviewUrl::App(url.into()))
            .title(title).inner_size(1100.0, 800.0).min_inner_size(380.0, 560.0).center().focused(true).build();
        if window.is_err() { continue; }
        opened = true;
        if let Ok(mut pending) = state.pending_focus.lock() {
            if !pending.contains(&label) { pending.push(label.clone()); }
        }
        if !restore_main {
            if let Ok(mut startup) = state.startup_focus.lock() {
                if !startup.contains(&label) { startup.push(label.clone()); }
            }
        }
        focus_document_window(app, &label);
    }
    if restore_main && !opened && !args.iter().skip(1).any(|arg| is_document(Path::new(arg))) {
        if app.get_webview_window("main").is_some() {
            focus_main_window(app);
        } else {
            let _ = build_main_window(app, true);
        }
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Entry { name: String, path: String, directory: bool }

impl Entry {
    fn is_direct_document(&self, directory: &Path) -> bool {
        let path = Path::new(&self.path);
        !self.directory && path.parent() == Some(directory)
            && path.file_name() == Some(std::ffi::OsStr::new(&self.name))
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Folder { directory: String, parent: Option<String>, entries: Vec<Entry>, can_link: bool, linked: bool }
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Document {
    path: String,
    markdown: String,
    version: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    base64: Option<String>,
}

fn version_of(path: &Path) -> Result<String, String> {
    let metadata = fs::metadata(path).map_err(|_| "无法读取文件信息")?;
    let stamp = metadata.modified().ok().and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok()).map(|d| d.as_nanos()).unwrap_or(0);
    Ok(format!("{}-{}", stamp, metadata.len()))
}

fn list(directory: &Path, scope: &Scope) -> Result<Folder, String> {
    let directory = scoped(scope, directory)?;
    let mut entries = Vec::new();
    for item in fs::read_dir(&directory).map_err(|_| "无法读取文件夹")? {
        let Ok(item) = item else { continue };
        let path = item.path();
        let Ok(canonical) = fs::canonicalize(&path) else { continue };
        let is_dir = canonical.is_dir();
        if is_dir && canonical.parent() != Some(directory.as_path()) && !scope.directory(&canonical) { continue; }
        if !is_dir && !scope.file(&canonical) { continue; }
        if !is_dir && (!canonical.is_file() || !is_document(&canonical)) { continue; }
        entries.push(Entry { name: item.file_name().to_string_lossy().into_owned(), path: canonical.to_string_lossy().into_owned(), directory: is_dir });
    }
    entries.sort_by(|a, b| b.directory.cmp(&a.directory).then_with(|| a.name.to_lowercase().cmp(&b.name.to_lowercase())));
    let parent = directory.parent().map(|p| p.to_string_lossy().into_owned());
    let can_link = entries.iter().any(|entry| entry.is_direct_document(&directory));
    Ok(Folder { directory: directory.to_string_lossy().into_owned(), parent, can_link, entries, linked: false })
}

#[tauri::command]
pub async fn local_markdown_pick(app: tauri::AppHandle, window: tauri::Window, folder: bool) -> Result<Option<String>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let mut dialog = app.dialog().file().set_title(if folder { "打开本地文件夹" } else { "打开本地文档" }).set_parent(&window);
        if let Ok(scope) = roots(&app.state::<LocalMarkdownState>(), window.label()) {
            if let Some(dir) = scope.roots.first().or(scope.direct.first()).or(scope.linked.first()) { dialog = dialog.set_directory(dir); }
        }
        let extensions = [TEXT_EXTENSIONS, PREVIEW_EXTENSIONS].concat();
        let selection = if folder { dialog.blocking_pick_folder() } else { dialog.add_filter("支持的文档", &extensions).blocking_pick_file() };
        let Some(selection) = selection else { return Ok(None) };
        let path = selection.into_path().map_err(|_| "无法打开此路径")?;
        let path = fs::canonicalize(path).map_err(|_| "无法打开此路径")?;
        if !folder && (!path.is_file() || !is_document(&path)) { return Err("请选择支持的文档格式".into()); }
        let directory = if folder { path.clone() } else { path.parent().map(Path::to_path_buf).unwrap_or_else(|| path.clone()) };
        grant(&app.state::<LocalMarkdownState>(), window.label(), directory)?;
        Ok(Some(path.to_string_lossy().into_owned()))
    }).await.map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn local_markdown_list(window: tauri::Window, directory: String) -> Result<Folder, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let state = window.state::<LocalMarkdownState>();
        let allowed = roots(&state, window.label())?;
        let dir = scoped(&allowed, Path::new(&directory))?;
        folder_info(&window, &dir, &allowed)
    }).await.map_err(|e| e.to_string())?
}

fn registry_path(window: &tauri::Window) -> Result<PathBuf, String> {
    Ok(window.path().app_local_data_dir().map_err(|_| "本地关联目录不可用")?.join("linked-folders.registry"))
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
    if dirs.iter().any(|entry| entry == dir) == linked { return Ok(()); }
    if linked { dirs.push(dir.to_owned()); } else { dirs.retain(|entry| entry != dir); }
    fs::create_dir_all(registry.parent().ok_or("本地关联目录不可用")?).map_err(|_| "无法创建本地关联目录")?;
    let data = serde_json::to_vec(&dirs).map_err(|_| "无法记录关联")?;
    replace_file(registry, &data, || Ok(()))
}

fn folder_info(window: &tauri::Window, dir: &Path, scope: &Scope) -> Result<Folder, String> {
    let mut folder = list(dir, scope)?;
    folder.linked = read_registry(&registry_path(window)?)?.iter().any(|p| p == dir);
    Ok(folder)
}

#[tauri::command]
pub async fn local_markdown_navigate(window: tauri::Window, directory: String, target: String) -> Result<Folder, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let state = window.state::<LocalMarkdownState>();
        let scope = roots(&state, window.label())?;
        let from = scoped(&scope, Path::new(&directory))?;
        let target = PathBuf::from(target);
        if !from.is_dir() || !are_adjacent(&from, &target) { return Err("只能切换到相邻文件夹".into()); }
        if !target.is_dir() || fs::canonicalize(&target).ok().as_ref() != Some(&target) { return Err("文件夹已移动或不可访问".into()); }
        let scope = grant_adjacent(&state, window.label(), &from, &target)?;
        folder_info(&window, &target, &scope)
    }).await.map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn local_markdown_linked_folders(window: tauri::Window) -> Result<Vec<PathBuf>, String> {
    tauri::async_runtime::spawn_blocking(move || read_registry(&registry_path(&window)?)).await.map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn local_markdown_is_linked(window: tauri::Window, path: String) -> Result<bool, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let scope = roots(&window.state::<LocalMarkdownState>(), window.label())?;
        let file = scoped(&scope, Path::new(&path))?;
        if !file.is_file() { return Err("请选择已打开的文档".into()); }
        let dirs = read_registry(&registry_path(&window)?)?;
        Ok(file.parent().is_some_and(|parent| dirs.iter().any(|dir| dir == parent)))
    }).await.map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn local_markdown_set_linked(window: tauri::Window, directory: String, linked: bool) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        let state = window.state::<LocalMarkdownState>();
        let dir = PathBuf::from(directory);
        let registry = registry_path(&window)?;
        let _lock = state.registry_lock.lock().map_err(|_| "文件夹状态不可用")?;
        if linked {
            let scope = roots(&state, window.label())?;
            if scoped(&scope, &dir)? != dir || !list(&dir, &scope)?.can_link { return Err("文件夹中没有可转入的文档，请刷新后重试".into()); }
        }
        update_registry(&registry, &dir, linked)?;
        if !linked {
            for scope in state.roots.lock().map_err(|_| "文件夹状态不可用")?.values_mut() {
                scope.linked.retain(|path| path != &dir);
            }
        }
        Ok(())
    }).await.map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn local_markdown_open_linked(window: tauri::Window, directory: String) -> Result<Folder, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let state = window.state::<LocalMarkdownState>();
        let dir = PathBuf::from(directory);
        let _lock = state.registry_lock.lock().map_err(|_| "文件夹状态不可用")?;
        if !read_registry(&registry_path(&window)?)?.contains(&dir) { return Err("本地关联已解除，请重新选择文件夹".into()); }
        if !dir.is_dir() || fs::canonicalize(&dir).ok().as_ref() != Some(&dir) { return Err("关联目录已移动或不可访问，请重新选择文件夹".into()); }
        let scope = {
            let mut map = state.roots.lock().map_err(|_| "文件夹状态不可用")?;
            let scope = map.entry(window.label().to_owned()).or_default();
            if !scope.linked.contains(&dir) { scope.linked.push(dir.clone()); }
            scope.clone()
        };
        let mut folder = list(&dir, &scope)?;
        folder.entries.retain(|entry| entry.is_direct_document(&dir));
        folder.linked = true;
        Ok(folder)
    }).await.map_err(|e| e.to_string())?
}

/// 读文件只使用当前窗口已有的授权；正文链接和普通 list 均不能扩大范围。
#[tauri::command]
pub async fn local_markdown_read(app: tauri::AppHandle, window: tauri::Window, path: String, known_version: Option<String>) -> Result<Option<Document>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let roots = roots(&app.state::<LocalMarkdownState>(), window.label())?;
        let path = scoped(&roots, Path::new(&path))?;
        read_document(&path, known_version.as_deref())
    }).await.map_err(|e| e.to_string())?
}

fn read_bytes(path: &Path, limit: usize) -> Result<Vec<u8>, String> {
    let file = fs::File::open(path).map_err(|_| "无法读取文件")?;
    let mut data = Vec::new();
    file.take(limit as u64 + 1).read_to_end(&mut data).map_err(|_| "读取文件失败")?;
    if data.len() > limit { return Err(format!("文件超过 {} MB，无法在本地文档窗口打开", limit / (1024 * 1024))); }
    Ok(data)
}

fn decode_text(data: &[u8]) -> Result<String, String> {
    if data.starts_with(&[0xff, 0xfe]) || data.starts_with(&[0xfe, 0xff]) {
        let little_endian = data[0] == 0xff;
        if data.len() % 2 != 0 { return Err("UTF-16 文件不完整".into()); }
        let units = data[2..].chunks_exact(2).map(|pair| {
            let bytes = [pair[0], pair[1]];
            if little_endian { u16::from_le_bytes(bytes) } else { u16::from_be_bytes(bytes) }
        }).collect::<Vec<_>>();
        return String::from_utf16(&units).map_err(|_| "UTF-16 文件无法解码".into());
    }
    std::str::from_utf8(data.strip_prefix(&[0xef, 0xbb, 0xbf]).unwrap_or(data))
        .map(str::to_owned).map_err(|_| "请将文本文件另存为 UTF-8 或带 BOM 的 UTF-16".into())
}

fn read_document(path: &Path, known_version: Option<&str>) -> Result<Option<Document>, String> {
    if !path.is_file() || !is_document(path) { return Err("不支持此文档格式".into()); }
    let version = version_of(path)?;
    if known_version == Some(&version) { return Ok(None); }
    let binary = has_extension(path, PREVIEW_EXTENSIONS);
    let data = read_bytes(path, if binary { PREVIEW_LIMIT } else { TEXT_LIMIT })?;
    let (markdown, base64) = if binary { (String::new(), Some(STANDARD.encode(data))) } else { (decode_text(&data)?, None) };
    Ok(Some(Document { path: path.to_string_lossy().into_owned(), markdown, version, base64 }))
}

/// 写回原文件：expected_version 不符说明磁盘已被外部修改，拒绝覆盖，由前端决定刷新或强制保存。
fn write_document(path: &Path, markdown: &str, expected_version: Option<&str>) -> Result<Document, String> {
    if !has_extension(path, TEXT_EXTENSIONS) { return Err("此格式需要用其他应用编辑".into()); }
    if markdown.len() > TEXT_LIMIT * 2 { return Err("内容超过 8 MB，无法保存".into()); }
    let check_version = || {
        if let Some(expected) = expected_version {
            if version_of(path)? != expected { return Err("文件已被外部修改，请刷新后重试".into()); }
        }
        Ok(())
    };
    check_version()?;
    let original = read_bytes(path, TEXT_LIMIT)?;
    let old_text = decode_text(&original)?;
    let text = if old_text.contains("\r\n") && !old_text.replace("\r\n", "").contains('\n') {
        markdown.replace("\r\n", "\n").replace('\n', "\r\n")
    } else { markdown.to_owned() };
    let mut data = Vec::new();
    if original.starts_with(&[0xff, 0xfe]) || original.starts_with(&[0xfe, 0xff]) {
        let little_endian = original[0] == 0xff;
        data.extend_from_slice(&original[..2]);
        for unit in text.encode_utf16() {
            data.extend_from_slice(&if little_endian { unit.to_le_bytes() } else { unit.to_be_bytes() });
        }
    } else {
        if original.starts_with(&[0xef, 0xbb, 0xbf]) { data.extend_from_slice(&original[..3]); }
        data.extend_from_slice(text.as_bytes());
    }
    if data.len() > TEXT_LIMIT { return Err("内容超过 8 MB，无法保存".into()); }
    replace_file(path, &data, check_version)?;
    let version = version_of(path)?;
    Ok(Document { path: path.to_string_lossy().into_owned(), markdown: markdown.to_owned(), version, base64: None })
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
    let mut file = fs::OpenOptions::new().write(true).create_new(true).open(&tmp).map_err(|_| "无法创建保存用的临时文件")?;
    let written = file.write_all(data).and_then(|_| file.flush());
    drop(file);
    let result = written.map_err(|_| "写入临时文件失败".to_string())
        .and_then(|_| check())
        .and_then(|_| fs::rename(&tmp, path).map_err(|_| "无法替换文件，可能被其他程序占用或设为只读".to_string()));
    if result.is_err() { let _ = fs::remove_file(&tmp); }
    result
}

#[tauri::command]
pub async fn local_markdown_write(app: tauri::AppHandle, window: tauri::Window, path: String, markdown: String, expected_version: Option<String>) -> Result<Document, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<LocalMarkdownState>();
        let _write = state.write_lock.lock().map_err(|_| "文件写入状态不可用")?;
        let roots = roots(&state, window.label())?;
        let path = scoped(&roots, Path::new(&path))?;
        write_document(&path, &markdown, expected_version.as_deref())
    }).await.map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn local_document_open_with(window: tauri::Window, path: String) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        let path = scoped(&roots(&window.state::<LocalMarkdownState>(), window.label())?, Path::new(&path))?;
        if !path.is_file() || !is_document(&path) { return Err("不支持用其他应用打开此文件".into()); }
        #[cfg(windows)]
        {
            let (send, receive) = std::sync::mpsc::sync_channel(1);
            let parent = window.clone();
            window.run_on_main_thread(move || {
                let _ = send.send(show_open_with(&parent, &path));
            }).map_err(|e| e.to_string())?;
            receive.recv().map_err(|_| "无法打开应用选择窗口".to_string())?
        }
        #[cfg(not(windows))]
        { Err("请通过系统文件管理器选择编辑应用".into()) }
    }).await.map_err(|e| e.to_string())?
}

#[cfg(windows)]
fn show_open_with(window: &tauri::Window, path: &Path) -> Result<(), String> {
    use std::{ffi::c_void, os::windows::ffi::OsStrExt};

    #[repr(C)]
    struct OpenAsInfo { file: *const u16, class: *const u16, flags: u32 }

    #[link(name = "shell32")]
    extern "system" { fn SHOpenWithDialog(parent: *mut c_void, info: *const OpenAsInfo) -> i32; }

    let path_str = path.to_string_lossy();
    let display_path = if let Some(unc) = path_str.strip_prefix(r"\\?\UNC\") { format!(r"\\{}", unc) }
        else { path_str.strip_prefix(r"\\?\").unwrap_or(&path_str).to_owned() };
    let filename: Vec<u16> = std::ffi::OsStr::new(&display_path).encode_wide().chain([0]).collect();
    let info = OpenAsInfo { file: filename.as_ptr(), class: std::ptr::null(), flags: 0x04 }; // OAIF_EXEC
    let parent = window.hwnd().map_err(|e| e.to_string())?;
    // The filename buffer remains valid throughout the system dialog call.
    let result = unsafe { SHOpenWithDialog(parent.0 as *mut c_void, &info) };
    if result >= 0 || result as u32 == 0x800704c7 { Ok(()) } else { Err("无法打开应用选择窗口".into()) }
}

#[tauri::command]
pub async fn local_markdown_image(app: tauri::AppHandle, window: tauri::Window, path: String) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let roots = roots(&app.state::<LocalMarkdownState>(), window.label())?;
        let path = scoped(&roots, Path::new(&path))?;
        let mime = match path.extension().and_then(|s| s.to_str()).unwrap_or("").to_ascii_lowercase().as_str() {
            "png" => "image/png", "jpg" | "jpeg" => "image/jpeg", "gif" => "image/gif", "webp" => "image/webp", "avif" => "image/avif", _ => return Err("不支持的本地图片格式".into()),
        };
        let file = fs::File::open(path).map_err(|_| "图片不存在或无法访问")?;
        let mut data = Vec::new();
        file.take(12 * 1024 * 1024 + 1).read_to_end(&mut data).map_err(|_| "读取图片失败")?;
        if data.len() > 12 * 1024 * 1024 { return Err("图片超过 12 MB".into()); }
        Ok(format!("data:{};base64,{}", mime, STANDARD.encode(data)))
    }).await.map_err(|e| e.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn accepts_supported_document_extensions_only() {
        assert!(is_document(Path::new("中文.MD")));
        assert!(is_document(Path::new("readme.markdown")));
        assert!(is_document(Path::new("报告.DOCX")));
        assert!(is_document(Path::new("表格.csv")));
        assert!(!is_document(Path::new("readme.md.exe")));
    }
    #[test]
    fn detects_existing_document_arguments_only() {
        let dir = std::env::temp_dir().join(format!("kairos-doc-args-{}-{}", std::process::id(), line!()));
        fs::create_dir_all(&dir).unwrap();
        let md = dir.join("note.md");
        fs::write(&md, "# hello").unwrap();
        assert!(has_document_args(&["kairos.exe".into(), "note.md".into()], &dir));
        assert!(!has_document_args(&["kairos.exe".into(), "missing.md".into()], &dir));
        assert!(!has_document_args(&["kairos.exe".into()], &dir));
        fs::remove_dir_all(&dir).ok();
    }
    #[test]
    fn cannot_escape_granted_folder() {
        let root = fs::canonicalize(std::env::current_dir().unwrap()).unwrap();
        let roots = Scope { roots: vec![root.clone()], ..Scope::default() };
        assert!(scoped(&roots, &root.join("src")).is_ok());
        assert!(scoped(&roots, &root.join("..")).is_err());
    }
    #[test]
    fn list_respects_granted_root_boundary() {
        let base = std::env::temp_dir().join(format!("kairos-md-list-{}-{}", std::process::id(), line!()));
        let child = base.join("child");
        fs::create_dir_all(&child).unwrap();
        fs::write(child.join("a.md"), "# a").unwrap();
        fs::write(child.join("b.exe"), "ignored").unwrap();
        let canonical_base = fs::canonicalize(&base).unwrap();
        let allowed = Scope { roots: vec![canonical_base.clone()], ..Scope::default() };
        let folder = list(&child, &allowed).unwrap();
        // 授权根目录之内的子目录允许返回上一级
        assert_eq!(folder.parent.as_deref(), Some(canonical_base.to_string_lossy().as_ref()));
        assert_eq!(folder.entries.len(), 1);
        assert_eq!(folder.entries[0].name, "a.md");
        assert!(folder.can_link); // 无关文件不影响转入
        let parent = list(&base, &allowed).unwrap().parent.unwrap();
        assert!(list(Path::new(&parent), &allowed).is_err());
        let shallow = Scope { direct: vec![canonical_base.clone()], ..Scope::default() };
        assert!(list(&base, &shallow).is_ok());
        assert!(list(&child, &shallow).is_err());
        assert!(scoped(&shallow, &child.join("a.md")).is_err());
        fs::remove_dir_all(&base).ok();
    }
    #[test]
    fn linking_includes_pdf_and_other_supported_documents_at_the_current_level() {
        let base = std::env::temp_dir().join(format!("kairos-link-docs-{}-{}", std::process::id(), line!()));
        let child = base.join("附件");
        fs::create_dir_all(&child).unwrap();
        fs::write(child.join("readme.txt"), "appendix").unwrap();
        fs::write(base.join("desktop.ini"), "metadata").unwrap();
        let base = fs::canonicalize(&base).unwrap();
        let scope = Scope { roots: vec![base.clone()], ..Scope::default() };
        assert!(!list(&base, &scope).unwrap().can_link);
        fs::write(base.join("论文.pdf"), "%PDF").unwrap();
        fs::write(base.join("报告.docx"), "preview").unwrap();
        let mut folder = list(&base, &scope).unwrap();
        assert!(folder.can_link);
        folder.entries.retain(|entry| entry.is_direct_document(&base));
        let names: Vec<_> = folder.entries.iter().map(|entry| entry.name.as_str()).collect();
        assert_eq!(names, ["报告.docx", "论文.pdf"]);
        fs::remove_dir_all(base).unwrap();
    }
    #[test]
    fn grants_are_per_window_and_merge_nested() {
        // starts_with 按路径组件比较：Windows 的盘符相对路径（C:/x）首组件是盘符前缀，
        // 与根目录路径互不为前缀，测试必须用各平台的原生绝对路径（生产里全是 canonicalize 产物）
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
    fn navigating_up_only_adds_direct_access_for_the_requesting_window() {
        let state = LocalMarkdownState::default();
        let parent = std::env::temp_dir();
        let opened = parent.join("chapters");
        let sibling = parent.join("papers");
        grant(&state, "a", opened.clone()).unwrap();
        assert!(grant_adjacent(&state, "b", &opened, &parent).is_err());
        assert!(grant_adjacent(&state, "a", &opened, &sibling).is_err());
        let scope = grant_adjacent(&state, "a", &opened, &parent).unwrap();
        assert!(scope.file(&parent.join("index.md")));
        assert!(!scope.file(&sibling.join("article.txt")));
        revoke_window(&state, "a");
        assert!(grant_adjacent(&state, "a", &parent, &sibling).is_err());
    }
    #[test]
    fn folder_registry_is_idempotent_and_unlink_preserves_the_original() {
        let base = std::env::temp_dir().join(format!("kairos-links-{}-{}", std::process::id(), line!()));
        let books = base.join("书");
        fs::create_dir_all(&books).unwrap();
        let original = books.join("一.txt");
        fs::write(&original, "本地正文").unwrap();
        let registry = base.join("private").join("folders.registry");
        for _ in 0..2 { update_registry(&registry, &books, true).unwrap(); }
        assert_eq!(read_registry(&registry).unwrap(), [books.clone()]);
        update_registry(&registry, &books, false).unwrap();
        assert!(read_registry(&registry).unwrap().is_empty());
        assert_eq!(fs::read_to_string(&original).unwrap(), "本地正文");
        fs::remove_dir_all(base).unwrap();
    }
    #[test]
    fn file_urls_encode_reserved_bytes() {
        assert_eq!(encode_component("C:\\我的 笔记#a?.md"), "C%3A%5C%E6%88%91%E7%9A%84%20%E7%AC%94%E8%AE%B0%23a%3F.md");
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
    fn text_write_preserves_utf16_bom_and_crlf() {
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
        fs::remove_dir_all(&dir).ok();
    }
}
