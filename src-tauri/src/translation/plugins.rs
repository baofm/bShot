//! Executable translation plugins: installation, discovery and bounded requests.
#[cfg(test)]
use crate::plugin_host::relative_file;
use crate::plugin_host::{self, Config, Host};
use crate::{
    error::Result,
    plugin_host::{checked_file, read_limited, valid_id},
    storage,
};
use bshot_translation_plugin_api::{Manifest, PROTOCOL_VERSION, Request, Response};
use serde::Serialize;
use std::{
    collections::HashSet,
    fs,
    path::{Path, PathBuf},
    process::Stdio,
    sync::{
        Mutex, OnceLock,
        atomic::{AtomicU64, Ordering},
    },
    time::Duration,
};
use tauri::{AppHandle, Emitter, Manager, Webview};
use tokio_util::sync::CancellationToken;

mod builtin;
mod config;
pub mod settings;
static ROOT: OnceLock<PathBuf> = OnceLock::new();
static MUTATION: Mutex<()> = Mutex::new(());
static EXECUTION: tokio::sync::RwLock<()> = tokio::sync::RwLock::const_new(());
static GENERATION: AtomicU64 = AtomicU64::new(0);
const MAX_RESPONSE: u64 = 1024 * 1024;

pub fn init(data_dir: &Path) -> Result<()> {
    let root = data_dir.join("translation");
    fs::create_dir_all(root.join("plugins")).map_err(crate::error::Error::io)?;
    let store = Store { root: root.clone() };
    builtin::prepare(&store)?;
    store.migrate(data_dir)?;
    ROOT.set(root)
        .map_err(|_| "翻译插件管理器重复初始化".into())
}
fn store() -> Result<Store> {
    Ok(Store {
        root: ROOT.get().ok_or("翻译插件管理器未初始化")?.clone(),
    })
}

pub(super) fn selected() -> Result<(String, Manifest)> {
    let _mutation = MUTATION.lock().map_err(|_| "翻译插件管理器不可用")?;
    let store = store()?;
    let id = store
        .config()?
        .active
        .ok_or("尚未启用翻译插件，请在翻译设置中选择插件")?;
    let (_, manifest) = store.load(&id)?;
    if !store.ready(&id, &manifest)? {
        return Err("请先在插件设置中填写完整配置".into());
    }
    Ok((id, manifest))
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WindowInfo {
    name: String,
    url_path: String,
    values: serde_json::Value,
    secrets: std::collections::BTreeMap<String, bool>,
}
pub(super) fn window_info(id: &str) -> Result<WindowInfo> {
    let _mutation = MUTATION.lock().map_err(|_| "翻译插件管理器不可用")?;
    let store = store()?;
    let (_, manifest) = store.load(id)?;
    let (values, secrets) = store.public_settings(id)?;
    Ok(WindowInfo {
        name: manifest.name,
        url_path: id.into(),
        values,
        secrets,
    })
}

pub fn page_response(
    app: &AppHandle,
    label: &str,
    request: tauri::http::Request<Vec<u8>>,
) -> tauri::http::Response<Vec<u8>> {
    let result = (|| -> Result<Vec<u8>> {
        let id = super::window_plugin(app, label)?;
        if request.method() != tauri::http::Method::GET || request.uri().path() != format!("/{id}")
        {
            return Err("无效的插件窗口请求".into());
        }
        let _mutation = MUTATION.lock().map_err(|_| "翻译插件管理器不可用")?;
        let (directory, manifest) = store()?.load(&id)?;
        read_limited(
            &checked_file(&directory, &manifest.window.page)?,
            512 * 1024,
        )
    })();
    settings::html_response(result)
}
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PluginInfo {
    id: String,
    name: String,
    version: String,
    offline: bool,
    ready: bool,
    has_settings: bool,
    builtin: bool,
    error: Option<String>,
}
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SettingsInfo {
    default_engine: Option<String>,
    directory: String,
    plugins: Vec<PluginInfo>,
}
fn valid_field(field: &str) -> bool {
    !field.is_empty()
        && field.len() <= 80
        && field
            .bytes()
            .all(|c| c.is_ascii_alphanumeric() || c == b'_')
        && !["__proto__", "constructor", "prototype"].contains(&field)
}
fn read_manifest(directory: &Path) -> Result<Manifest> {
    let path = checked_file(directory, "plugin.json")?;
    let manifest: Manifest = serde_json::from_slice(&read_limited(&path, 64 * 1024)?)
        .map_err(|e| crate::error::Error::io(format!("插件描述文件无效：{e}")))?;
    if manifest.protocol_version != PROTOCOL_VERSION {
        return Err("翻译插件协议版本不兼容".into());
    }
    plugin_host::validate_identity(
        &manifest.id,
        &manifest.name,
        &manifest.version,
        &manifest.platform,
    )?;
    if manifest.kind != "translation" {
        return Err("不是翻译插件".into());
    }
    plugin_host::validate_files(directory, &manifest.files, &manifest.executable, "翻译")?;
    let window = &manifest.window;
    if !(320..=1600).contains(&window.min_width)
        || !(240..=1200).contains(&window.min_height)
        || !(window.min_width..=2000).contains(&window.width)
        || !(window.min_height..=1600).contains(&window.height)
        || !manifest.files.contains(&window.page)
        || !window.page.ends_with(".html")
    {
        return Err("插件翻译窗口声明无效".into());
    }
    String::from_utf8(read_limited(
        &checked_file(directory, &window.page)?,
        512 * 1024,
    )?)
    .map_err(|_| "插件翻译页面必须使用 UTF-8 编码")?;
    if let Some(settings) = &manifest.settings {
        plugin_host::validate_settings_page(directory, &manifest.files, &settings.page)?;
    }
    if let Some(settings) = &manifest.settings {
        let mut fields = HashSet::new();
        for field in &settings.secret_fields {
            if !valid_field(field) || !fields.insert(field) {
                return Err("插件密钥字段声明无效".into());
            }
        }
        if settings
            .required_fields
            .iter()
            .any(|field| !valid_field(field))
        {
            return Err("插件必填字段声明无效".into());
        }
    }
    Ok(manifest)
}

pub(crate) struct Store {
    root: PathBuf,
}
impl Store {
    fn host(&self) -> Host<'_> {
        Host {
            root: &self.root,
            builtin: builtin::IDS,
            kind: "翻译",
        }
    }
    pub(crate) fn config(&self) -> Result<Config> {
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
    pub(crate) fn select(&self, active: Option<String>) -> Result<()> {
        if let Some(id) = &active {
            let (_, manifest) = self.load(id)?;
            if !self.ready(id, &manifest)? {
                return Err("请先在插件设置中填写完整配置".into());
            }
        }
        self.host().select(active)
    }
    pub(crate) fn info(&self) -> Result<SettingsInfo> {
        let mut plugins = Vec::new();
        let ids = self.host().ids()?;
        for id in ids {
            let builtin = builtin::IDS.contains(&id.as_str());
            plugins.push(
                match self.load(&id).and_then(|(_, manifest)| {
                    self.ready(&id, &manifest).map(|ready| (manifest, ready))
                }) {
                    Ok((m, ready)) => PluginInfo {
                        id: id.clone(),
                        name: m.name.clone(),
                        version: m.version.clone(),
                        offline: m.offline,
                        ready,
                        has_settings: m.settings.is_some(),
                        builtin,
                        error: None,
                    },
                    Err(error) => PluginInfo {
                        name: id.clone(),
                        id,
                        version: String::new(),
                        offline: false,
                        ready: false,
                        has_settings: false,
                        builtin,
                        error: Some(error.to_string()),
                    },
                },
            );
        }
        plugins.sort_by(|a, b| a.id.cmp(&b.id));
        Ok(SettingsInfo {
            default_engine: self.config()?.active,
            directory: self.root.join("plugins").to_string_lossy().into_owned(),
            plugins,
        })
    }
    fn install(&self, source: &Path) -> Result<()> {
        let manifest = read_manifest(source)?;
        if builtin::IDS.contains(&manifest.id.as_str()) {
            return Err("内置翻译插件随 bShot 更新，无需单独安装".into());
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
        if builtin::IDS.contains(&id) {
            return Err("内置翻译插件不能卸载，可在默认引擎中停用".into());
        }
        self.directory(id)?;
        if self.config()?.active.as_deref() == Some(id) {
            self.select(None)?;
        }
        self.host().remove_files(id, || self.discard_secrets(id))
    }
}

pub async fn translate(
    data_dir: PathBuf,
    id: String,
    engine: Option<String>,
    text: String,
    source: String,
    target: String,
    cancel: CancellationToken,
) -> Result<super::Translation> {
    let generation = GENERATION.load(Ordering::SeqCst);
    let _execution = tokio::select! {
        _ = cancel.cancelled() => return Err("翻译请求已取消".into()),
        lock = EXECUTION.read() => lock,
    };
    if generation != GENERATION.load(Ordering::SeqCst) {
        return Err("翻译插件配置已改变，请重试".into());
    }
    let (directory, manifest, values) = {
        let root = data_dir.join("translation");
        let plugin_id = id.clone();
        tauri::async_runtime::spawn_blocking(move || -> Result<_> {
            let _mutation = MUTATION.lock().map_err(|_| "翻译插件管理器不可用")?;
            let store = Store { root };
            let (directory, manifest) = store.load(&plugin_id)?;
            if !store.ready(&plugin_id, &manifest)? {
                return Err("请先在插件设置中填写完整配置".into());
            }
            let values = store.request_settings(&plugin_id, &manifest)?;
            Ok((directory, manifest, values))
        })
        .await
        .map_err(crate::error::Error::io)??
    };
    let request = Request {
        protocol_version: PROTOCOL_VERSION,
        text,
        source,
        target,
        engine,
        settings: values,
    };
    let bytes = serde_json::to_vec(&request).map_err(|_| "无法生成翻译请求")?;
    if bytes.len() as u64 > bshot_translation_plugin_api::MAX_REQUEST {
        return Err("翻译请求过大".into());
    }
    let temporary = tempfile::tempdir().map_err(crate::error::Error::io)?;
    let response = temporary.path().join("response.json");
    let mut command = tokio::process::Command::new(checked_file(&directory, &manifest.executable)?);
    command
        .current_dir(directory)
        .arg("--response")
        .arg(&response)
        .stdin(Stdio::piped())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .kill_on_drop(true);
    #[cfg(windows)]
    command.creation_flags(0x08000000);
    let mut child = command
        .spawn()
        .map_err(|e| crate::error::Error::io(format!("无法启动翻译插件：{e}")))?;
    let mut input = child.stdin.take().ok_or("无法连接翻译插件")?;
    let result = tokio::select! {
        biased;
        _ = cancel.cancelled() => Err("翻译请求已取消".into()),
        _ = async {
            loop {
                if generation != GENERATION.load(Ordering::SeqCst) { break; }
                tokio::time::sleep(Duration::from_millis(20)).await;
            }
        } => Err("翻译插件配置已改变，请重试".into()),
        _ = tokio::time::sleep(Duration::from_secs(30)) => Err("翻译插件请求超时（30 秒）".into()),
        result = async {
            use tokio::io::AsyncWriteExt;
            input.write_all(&bytes).await.map_err(|_| "无法发送翻译请求")?;
            drop(input);
            loop {
                if fs::metadata(&response).is_ok_and(|m| m.len() > MAX_RESPONSE) { return Err("翻译插件返回的数据过大".into()); }
                if let Some(status) = child.try_wait().map_err(crate::error::Error::io)? {
                    if !status.success() { return Err(format!("翻译插件异常退出：{status}").into()); }
                    break;
                }
                tokio::time::sleep(Duration::from_millis(20)).await;
            }
            validate_response(&read_limited(&checked_file(temporary.path(), "response.json")?, MAX_RESPONSE)?)
        } => result,
    };
    // Reap the process before dropping its response directory or allowing removal.
    let _ = child.kill().await;
    let _ = child.wait().await;
    result
}
fn validate_response(bytes: &[u8]) -> Result<super::Translation> {
    let response: Response =
        serde_json::from_slice(bytes).map_err(|_| "翻译插件返回了无效的结果")?;
    if response.protocol_version != PROTOCOL_VERSION {
        return Err("翻译插件返回的协议版本不兼容".into());
    }
    if let Some(error) = response.error {
        return Err(error.chars().take(1000).collect::<String>().into());
    }
    if response.text.trim().is_empty() {
        return Err("翻译插件未返回译文".into());
    }
    if response
        .detected_language
        .as_ref()
        .is_some_and(|s| s.len() > 80)
    {
        return Err("翻译插件返回的语言无效".into());
    }
    Ok(super::Translation {
        text: response.text,
        detected_language: response.detected_language,
    })
}

pub(crate) async fn change(
    app: AppHandle,
    operation: impl FnOnce(&Store) -> Result<()> + Send + 'static,
) -> Result<SettingsInfo> {
    GENERATION.fetch_add(1, Ordering::SeqCst);
    let _execution = EXECUTION.write().await;
    let info = tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<crate::state::AppState>();
        let _settings = state.settings_mutation.lock().map_err(|_| "设置不可用")?;
        let _mutation = MUTATION.lock().map_err(|_| "翻译插件管理器不可用")?;
        let store = store()?;
        operation(&store)?;
        let info = store.info()?;
        let _ = app.emit("translation-settings-changed", &info);
        Ok::<_, crate::error::Error>(info)
    })
    .await
    .map_err(crate::error::Error::io)??;
    Ok(info)
}
#[tauri::command]
pub async fn install_translation_plugin(
    app: AppHandle,
    webview: Webview,
    path: Option<String>,
) -> Result<SettingsInfo> {
    crate::commands::main_only(&webview)?;
    let path = if let Some(path) = path {
        PathBuf::from(path)
    } else {
        let Some(folder) = rfd::AsyncFileDialog::new()
            .set_title("选择包含 plugin.json 的翻译插件文件夹")
            .pick_folder()
            .await
        else {
            return tauri::async_runtime::spawn_blocking(|| {
                let _guard = MUTATION.lock().map_err(|_| "翻译插件管理器不可用")?;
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
pub async fn remove_translation_plugin(
    app: AppHandle,
    webview: Webview,
    id: String,
) -> Result<SettingsInfo> {
    crate::commands::main_only(&webview)?;
    let label = settings::window_label(&id);
    let removed = id.clone();
    let info = change(app.clone(), move |store| store.remove(&id)).await?;
    super::close_plugin_windows(&app, &removed);
    if let Some(window) = app.get_webview_window(&label) {
        let _ = window.close();
    }
    Ok(info)
}
pub(crate) fn migrate_backup_id(active: Option<String>) -> Option<String> {
    active.map(|id| {
        if ["google", "baidu", "youdao"].contains(&id.as_str()) {
            "online-translation".into()
        } else {
            id
        }
    })
}
pub(crate) fn backup_config(
    data_dir: &Path,
    active: Option<String>,
) -> Result<(Vec<u8>, SettingsInfo)> {
    let active = migrate_backup_id(active);
    let store = Store {
        root: data_dir.join("translation"),
    };
    if let Some(id) = &active {
        let (_, manifest) = store.load(id)?;
        if !store.ready(id, &manifest)? {
            return Err("默认翻译插件尚未配置".into());
        }
    }
    let mut info = store.info()?;
    info.default_engine = active.clone();
    Ok((
        serde_json::to_vec(&Config { active }).map_err(crate::error::Error::io)?,
        info,
    ))
}
pub(crate) fn backup_ready(data_dir: &Path, active: Option<&str>) -> bool {
    let Some(id) = active else {
        return true;
    };
    let store = Store {
        root: data_dir.join("translation"),
    };
    store
        .load(id)
        .and_then(|(_, manifest)| store.ready(id, &manifest))
        .unwrap_or(false)
}
pub(crate) fn default_engine(data_dir: &Path) -> Result<Option<String>> {
    Store {
        root: data_dir.join("translation"),
    }
    .config()
    .map(|c| c.active)
}

#[cfg(test)]
mod tests;

pub(super) fn info() -> Result<SettingsInfo> {
    let _mutation = MUTATION.lock().map_err(|_| "翻译插件管理器不可用")?;
    store()?.info()
}
