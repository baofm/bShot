//! Built-in and externally installed OCR executables share a protocol client.
#[cfg(test)]
use crate::plugin_host::relative_file;
use crate::plugin_host::{self, Config, Host};
use crate::plugin_host::{checked_file, read_limited, valid_id};
use crate::{capture_image::CapturedImage, error::Result, storage};
use bshot_ocr_plugin_api::{Manifest, PROTOCOL_VERSION, Request, Response};
use serde::Serialize;
use std::{
    fs,
    path::{Path, PathBuf},
    process::{Child, Command, Stdio},
    sync::{
        Arc, Mutex, OnceLock,
        atomic::{AtomicU64, Ordering},
    },
    time::{Duration, Instant},
};
use tauri::{AppHandle, Emitter, Manager, Webview};

mod builtin;
pub mod models;
pub mod settings;

static ROOT: OnceLock<PathBuf> = OnceLock::new();
static EXECUTION: Mutex<()> = Mutex::new(());
static MUTATION: Mutex<()> = Mutex::new(());
static GENERATION: AtomicU64 = AtomicU64::new(0);
const MAX_RESPONSE: u64 = 16 * 1024 * 1024;
const MISSING: &str = "尚未启用 OCR 插件，请在“文字识别”设置中选择引擎";

pub fn init(data_dir: &Path) -> Result<()> {
    let root = data_dir.join("ocr");
    fs::create_dir_all(root.join("plugins")).map_err(crate::error::Error::io)?;
    builtin::prepare(&Store { root: root.clone() })?;
    ROOT.set(root)
        .map_err(|_| "OCR 插件管理器重复初始化".into())
}

fn store() -> Result<Store> {
    Ok(Store {
        root: ROOT.get().ok_or("OCR 插件管理器未初始化")?.clone(),
    })
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PluginInfo {
    id: String,
    name: String,
    version: String,
    offline: bool,
    characters: bool,
    has_settings: bool,
    builtin: bool,
    error: Option<String>,
}
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SettingsInfo {
    active: Option<String>,
    directory: String,
    plugins: Vec<PluginInfo>,
}

fn read_manifest(directory: &Path) -> Result<Manifest> {
    let path = checked_file(directory, "plugin.json")?;
    let manifest: Manifest = serde_json::from_slice(&read_limited(&path, 64 * 1024)?)
        .map_err(|e| crate::error::Error::io(format!("插件描述文件无效：{e}")))?;
    if manifest.protocol_version != PROTOCOL_VERSION {
        return Err("OCR 插件协议版本不兼容".into());
    }
    plugin_host::validate_identity(
        &manifest.id,
        &manifest.name,
        &manifest.version,
        &manifest.platform,
    )?;
    if !manifest.capabilities.iter().any(|c| c == "text")
        || manifest
            .capabilities
            .iter()
            .any(|c| c != "text" && c != "characters")
    {
        return Err("OCR 插件能力声明无效".into());
    }
    plugin_host::validate_files(directory, &manifest.files, &manifest.executable, "OCR")?;
    if let Some(settings) = &manifest.settings {
        plugin_host::validate_settings_page(directory, &manifest.files, &settings.page)?;
    }
    Ok(manifest)
}

struct Store {
    root: PathBuf,
}
impl Store {
    fn host(&self) -> Host<'_> {
        Host {
            root: &self.root,
            builtin: &[builtin::ID],
            kind: "OCR",
        }
    }
    fn config(&self) -> Result<Config> {
        self.host().config()
    }
    fn directory(&self, id: &str) -> Result<PathBuf> {
        self.host().directory(id)
    }
    fn load(&self, id: &str) -> Result<(PathBuf, Manifest)> {
        let directory = self.directory(id)?;
        let manifest = read_manifest(&directory)?;
        if manifest.id != id {
            return Err("插件目录与标识不一致".into());
        }
        Ok((directory, manifest))
    }
    fn select(&self, active: Option<String>) -> Result<()> {
        if let Some(id) = &active {
            self.load(id)?;
        }
        self.host().select(active)
    }
    fn info(&self) -> Result<SettingsInfo> {
        let mut plugins = Vec::new();
        let ids = self.host().ids()?;
        for id in ids {
            let builtin = id == builtin::ID;
            plugins.push(match self.load(&id) {
                Ok((_, m)) => PluginInfo {
                    id,
                    name: m.name,
                    version: m.version,
                    offline: m.offline,
                    characters: m.capabilities.iter().any(|c| c == "characters"),
                    has_settings: m.settings.is_some(),
                    builtin,
                    error: None,
                },
                Err(error) => PluginInfo {
                    name: id.clone(),
                    id,
                    version: String::new(),
                    offline: false,
                    characters: false,
                    has_settings: false,
                    builtin,
                    error: Some(error.to_string()),
                },
            });
        }
        plugins.sort_by(|a, b| a.id.cmp(&b.id));
        Ok(SettingsInfo {
            active: self.config()?.active,
            directory: self.root.join("plugins").to_string_lossy().into_owned(),
            plugins,
        })
    }
    fn install(&self, source: &Path) -> Result<()> {
        let manifest = read_manifest(source)?;
        if manifest.id == builtin::ID {
            return Err("PaddleOCR 已作为内置插件提供，随 bShot 更新，无需单独安装".into());
        }
        self.host().install(
            source,
            &manifest.id,
            &manifest.files,
            &manifest,
            read_manifest,
        )
    }
    fn remove(&self, id: &str) -> Result<()> {
        if id == builtin::ID {
            return Err("内置 PaddleOCR 不能卸载，可在默认 OCR 引擎中停用".into());
        }
        self.directory(id)?;
        if self.config()?.active.as_deref() == Some(id) {
            self.select(None)?;
        }
        self.host().remove_files(id, || Ok(()))
    }
}

struct Running(Child);
impl Drop for Running {
    fn drop(&mut self) {
        let _ = self.0.kill();
        let _ = self.0.wait();
    }
}

fn run_process(
    command: &mut Command,
    response: &Path,
    timeout: Duration,
    cancelled: impl Fn() -> bool,
) -> Result<()> {
    if cancelled() {
        return Err("OCR 引擎已切换或停用，请重试".into());
    }
    command
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        command.creation_flags(0x08000000);
    }
    let mut child = Running(
        command
            .spawn()
            .map_err(|e| crate::error::Error::io(format!("无法启动 OCR 插件：{e}")))?,
    );
    let started = Instant::now();
    loop {
        if cancelled() {
            return Err("OCR 引擎已切换或停用，请重试".into());
        }
        if started.elapsed() >= timeout {
            return Err("OCR 插件识别超时（60 秒）".into());
        }
        if fs::metadata(response)
            .map(|m| m.len() > MAX_RESPONSE)
            .unwrap_or(false)
        {
            return Err("OCR 插件返回的数据过大".into());
        }
        if let Some(status) = child.0.try_wait().map_err(crate::error::Error::io)? {
            return if status.success() {
                Ok(())
            } else {
                Err(format!("OCR 插件异常退出：{status}").into())
            };
        }
        std::thread::sleep(Duration::from_millis(20));
    }
}

fn validate_response(bytes: &[u8], width: u32, height: u32) -> Result<Response> {
    let response: Response =
        serde_json::from_slice(bytes).map_err(|_| "OCR 插件返回了无效的结果")?;
    if response.protocol_version != PROTOCOL_VERSION {
        return Err("OCR 插件返回的协议版本不兼容".into());
    }
    if let Some(error) = &response.error {
        return Err(error.chars().take(1000).collect::<String>().into());
    }
    if response.text.len() > 1024 * 1024
        || response.lines.iter().map(Vec::len).sum::<usize>() > 100_000
    {
        return Err("OCR 插件返回的文字过多".into());
    }
    for glyph in response.lines.iter().flatten() {
        if glyph.points.iter().any(|[x, y]| {
            !x.is_finite()
                || !y.is_finite()
                || *x < 0.0
                || *y < 0.0
                || *x > width as f32
                || *y > height as f32
        }) {
            return Err("OCR 插件返回了超出图片范围的字符坐标".into());
        }
    }
    Ok(response)
}

pub fn recognize(
    source: impl FnOnce() -> Result<Arc<CapturedImage>>,
    characters: bool,
    automatic: bool,
) -> Result<Response> {
    recognize_cancellable(source, characters, automatic, || false)
}

pub(crate) fn recognize_cancellable(
    source: impl FnOnce() -> Result<Arc<CapturedImage>>,
    characters: bool,
    automatic: bool,
    cancelled: impl Fn() -> bool,
) -> Result<Response> {
    let generation = GENERATION.load(Ordering::SeqCst);
    if cancelled() {
        return Err("OCR 识别已取消，请重试".into());
    }
    let _serial = EXECUTION.lock().map_err(|_| "OCR 插件运行状态不可用")?;
    if cancelled() {
        return Err("OCR 识别已取消，请重试".into());
    }
    let store = store()?;
    let empty = || Response {
        protocol_version: PROTOCOL_VERSION,
        text: String::new(),
        lines: Vec::new(),
        error: None,
    };
    let Some(id) = store.config()?.active else {
        return if automatic {
            Ok(empty())
        } else {
            Err(MISSING.into())
        };
    };
    let (directory, manifest) = store.load(&id)?;
    // A cloud plugin is only used by an explicit recognition action. Automatic
    // pin selection also requires real character coordinates.
    if automatic && (!manifest.offline || !manifest.capabilities.iter().any(|c| c == "characters"))
    {
        return Ok(empty());
    }
    if GENERATION.load(Ordering::SeqCst) != generation {
        return Err("OCR 引擎已切换，请重试".into());
    }
    let image = source()?;
    let started = Instant::now();
    let trace = std::env::var_os("BSHOT_OCR_TIMINGS").is_some();
    if trace {
        eprintln!("ocr: request acquired engine");
    }
    let temporary = tempfile::tempdir().map_err(crate::error::Error::io)?;
    let input = temporary.path().join("image.png");
    let request_path = temporary.path().join("request.json");
    let response_path = temporary.path().join("response.json");
    fs::write(&input, image.png.as_slice()).map_err(crate::error::Error::io)?;
    let request = Request {
        protocol_version: PROTOCOL_VERSION,
        image: input,
        characters,
        settings: if manifest.settings.is_some() {
            Some(store.plugin_settings(&id)?)
        } else {
            None
        },
    };
    fs::write(
        &request_path,
        serde_json::to_vec(&request).map_err(crate::error::Error::io)?,
    )
    .map_err(crate::error::Error::io)?;
    let mut command = Command::new(checked_file(&directory, &manifest.executable)?);
    // Only the built-in worker receives the host-managed language model cache.
    if id == builtin::ID {
        let (model_root, active) =
            models::validate_settings(&store, request.settings.as_ref().ok_or("缺少 OCR 设置")?)?;
        command.env(
            bshot_ocr_plugin_api::paddle_models::MODEL_DIRECTORY_ENV,
            model_root,
        );
        command.env(
            bshot_ocr_plugin_api::paddle_models::ACTIVE_MODELS_ENV,
            serde_json::to_string(&active).map_err(crate::error::Error::io)?,
        );
    } else {
        command.env_remove(bshot_ocr_plugin_api::paddle_models::MODEL_DIRECTORY_ENV);
        command.env_remove(bshot_ocr_plugin_api::paddle_models::ACTIVE_MODELS_ENV);
    }
    command
        .current_dir(&directory)
        .arg("--request")
        .arg(&request_path)
        .arg("--response")
        .arg(&response_path);
    run_process(
        &mut command,
        &response_path,
        Duration::from_secs(60),
        || GENERATION.load(Ordering::SeqCst) != generation || cancelled(),
    )?;
    let result = validate_response(
        &read_limited(&response_path, MAX_RESPONSE)?,
        image.summary.width,
        image.summary.height,
    );
    if trace {
        eprintln!(
            "ocr: request finished in {} ms; worker exited",
            started.elapsed().as_millis()
        );
    }
    result
}

#[tauri::command]
pub async fn get_ocr_plugins(webview: Webview) -> Result<SettingsInfo> {
    crate::commands::main_only(&webview)?;
    tauri::async_runtime::spawn_blocking(|| {
        let _mutation = MUTATION.lock().map_err(|_| "OCR 插件管理器不可用")?;
        store()?.info()
    })
    .await
    .map_err(crate::error::Error::io)?
}

async fn change(
    app: AppHandle,
    operation: impl FnOnce(&Store) -> Result<()> + Send + 'static,
) -> Result<SettingsInfo> {
    let info = tauri::async_runtime::spawn_blocking(move || {
        let _mutation = MUTATION.lock().map_err(|_| "OCR 插件管理器不可用")?;
        GENERATION.fetch_add(1, Ordering::SeqCst);
        let _execution = EXECUTION.lock().map_err(|_| "OCR 插件运行状态不可用")?;
        let store = store()?;
        operation(&store)?;
        store.info()
    })
    .await
    .map_err(crate::error::Error::io)??;
    let _ = app.emit("ocr-settings-changed", ());
    Ok(info)
}

#[tauri::command]
pub async fn install_ocr_plugin(
    app: AppHandle,
    webview: Webview,
    path: Option<String>,
) -> Result<SettingsInfo> {
    crate::commands::main_only(&webview)?;
    let path = if let Some(path) = path {
        PathBuf::from(path)
    } else {
        let Some(folder) = rfd::AsyncFileDialog::new()
            .set_title("选择包含 plugin.json 的 OCR 插件文件夹")
            .pick_folder()
            .await
        else {
            return tauri::async_runtime::spawn_blocking(|| {
                let _guard = MUTATION.lock().map_err(|_| "OCR 插件管理器不可用")?;
                store()?.info()
            })
            .await
            .map_err(crate::error::Error::io)?;
        };
        folder.path().to_path_buf()
    };
    change(app, move |store| store.install(&path)).await
}

#[tauri::command]
pub async fn select_ocr_plugin(
    app: AppHandle,
    webview: Webview,
    id: Option<String>,
) -> Result<SettingsInfo> {
    crate::commands::main_only(&webview)?;
    change(app, move |store| store.select(id)).await
}

#[tauri::command]
pub async fn remove_ocr_plugin(
    app: AppHandle,
    webview: Webview,
    id: String,
) -> Result<SettingsInfo> {
    crate::commands::main_only(&webview)?;
    let window_id = settings::window_label(&id);
    let info = change(app.clone(), move |store| store.remove(&id)).await?;
    if let Some(window) = app.get_webview_window(&window_id) {
        let _ = window.close();
    }
    Ok(info)
}

#[tauri::command]
pub fn open_ocr_settings(app: AppHandle, webview: Webview) -> Result<()> {
    if !webview.label().starts_with("screenshot-ocr-") {
        return Err("仅文字识别窗口可以执行此操作".into());
    }
    webview
        .window()
        .set_always_on_top(false)
        .map_err(crate::error::Error::io)?;
    crate::windows::show(&app)?;
    app.emit_to("main", "open-settings-page", "ocr")
        .map_err(crate::error::Error::io)
}

#[cfg(test)]
mod tests;
