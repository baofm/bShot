use crate::{error::{Error, Result}, sync_ext::MutexExt};
use serde::Serialize;
use std::{sync::{Arc, Mutex}, time::Duration};
use tauri::{AppHandle, Manager, Webview};
use tauri_plugin_updater::{Update, UpdaterExt};
use tokio_util::sync::CancellationToken;

const MAX_DOWNLOAD: u64 = 256 * 1024 * 1024;

#[derive(Clone, Copy, Default, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
enum Phase { #[default] Idle, Checking, Current, Available, Downloading, Ready, Installing }

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct Release { version: String, notes: String }

#[derive(Default)]
struct Inner {
    phase: Phase,
    release: Option<Release>,
    update: Option<Update>,
    bytes: Option<Arc<Vec<u8>>>,
    downloaded: u64,
    total: Option<u64>,
    message: String,
    cancel: CancellationToken,
}

#[derive(Default)]
pub struct Updates {
    operation: tokio::sync::Mutex<()>,
    inner: Mutex<Inner>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Status {
    phase: Phase,
    release: Option<Release>,
    downloaded: u64,
    total: Option<u64>,
    message: String,
    install_disabled_reason: Option<&'static str>,
}

fn install_disabled_reason(app: &AppHandle) -> Option<&'static str> {
    if cfg!(feature = "desktop-review") || app.config().identifier.ends_with(".review") || std::env::var_os("BSHOT_DATA_DIR").is_some() {
        Some("测试版本可以检查和下载更新，请使用正式安装版完成升级。")
    } else if !cfg!(any(windows, target_os = "macos")) {
        Some("此平台暂不支持应用内安装更新。")
    } else { None }
}

fn snapshot(app: &AppHandle) -> Status {
    let state = app.state::<Updates>();
    let inner = state.inner.lock_unpoisoned();
    Status { phase: inner.phase, release: inner.release.clone(), downloaded: inner.downloaded,
        total: inner.total, message: inner.message.clone(), install_disabled_reason: install_disabled_reason(app) }
}

fn readable_error(error: tauri_plugin_updater::Error) -> String {
    use tauri_plugin_updater::Error as E;
    match error {
        E::ReleaseNotFound => "暂时无法获取更新清单。可能尚未发布支持应用内更新的版本，请稍后重试。".into(),
        E::TargetNotFound(_) | E::TargetsNotFound(_) => "当前版本尚未提供适用于此系统的更新包。".into(),
        E::Minisign(_) | E::Base64(_) | E::SignatureUtf8(_) | E::SignedVersionMismatch { .. } | E::MissingSignedVersion =>
            "更新包签名校验失败，已阻止安装。请重新检查更新并下载。".into(),
        E::Reqwest(_) | E::Network(_) => "无法连接更新服务，请检查网络或系统代理后重试。".into(),
        other => format!("更新失败：{other}"),
    }
}

fn update_repository(endpoint: &reqwest::Url) -> Result<String> {
    let parts: Vec<_> = endpoint.path().trim_start_matches('/').split('/').collect();
    if endpoint.scheme() != "https" || endpoint.host_str() != Some("github.com")
        || !endpoint.username().is_empty() || endpoint.password().is_some() || endpoint.port().is_some()
        || endpoint.query().is_some() || endpoint.fragment().is_some()
        || parts.len() != 6 || parts[2..] != ["releases", "latest", "download", "latest.json"]
        || !parts[..2].iter().all(|part| !part.is_empty() && *part != "." && *part != ".."
            && part.bytes().all(|byte| byte.is_ascii_alphanumeric() || b"-_.".contains(&byte))) {
        return Err(Error::invalid("应用更新仓库配置无效。"));
    }
    Ok(format!("{}/{}", parts[0], parts[1]))
}

fn validate_url(url: &reqwest::Url, version: &str, signature: &str, endpoint: &reqwest::Url) -> Result<()> {
    // Trust the repository embedded in this build, never a repository supplied
    // by the downloaded manifest. Forks can use their own signed update channel.
    let repository = update_repository(endpoint)?;
    let expected = format!("/{repository}/releases/download/v{version}/");
    if url.scheme() != "https" || url.host_str() != Some("github.com")
        || !url.username().is_empty() || url.password().is_some() || url.port().is_some()
        || !url.path().strip_prefix(&expected).is_some_and(|asset| !asset.is_empty() && !asset.contains('/'))
        || url.query().is_some() || url.fragment().is_some() || signature.is_empty() {
        return Err(Error::invalid("更新包地址或签名无效，请稍后重试。"));
    }
    Ok(())
}

fn validate_update(app: &AppHandle, update: &Update) -> Result<()> {
    #[cfg(feature = "desktop-review")]
    if review_endpoint().is_some() && update.download_url.scheme() == "http" && update.download_url.host_str() == Some("127.0.0.1") {
        return Ok(());
    }
    let endpoints = app.config().plugins.0.get("updater")
        .and_then(|value| value.get("endpoints")).and_then(|value| value.as_array())
        .filter(|values| values.len() == 1).ok_or("应用更新仓库配置无效。")?;
    let endpoint = endpoints[0].as_str().ok_or("应用更新仓库配置无效。")?
        .parse().map_err(Error::io)?;
    validate_url(&update.download_url, &update.version, &update.signature, &endpoint)
}

#[cfg(feature = "desktop-review")]
fn review_endpoint() -> Option<reqwest::Url> {
    let url: reqwest::Url = std::env::var("BSHOT_UPDATE_REVIEW_ENDPOINT").ok()?.parse().ok()?;
    (url.scheme() == "http" && url.host_str() == Some("127.0.0.1")).then_some(url)
}

fn updater_builder(app: &AppHandle) -> Result<tauri_plugin_updater::UpdaterBuilder> {
    // Keep reqwest's automatic system proxy detection for both the update check
    // and package download, including redirects. Do not force a direct connection.
    let builder = app.updater_builder().timeout(Duration::from_secs(30))
        .configure_client(|client| client.connect_timeout(Duration::from_secs(15)))
        .version_comparator(|current, remote| remote.version > current && remote.version.pre.is_empty());
    #[cfg(feature = "desktop-review")]
    let builder = if let Some(url) = review_endpoint() {
        builder.endpoints(vec![url]).map_err(Error::io)?
            .pubkey(std::env::var("BSHOT_UPDATE_REVIEW_PUBKEY").map_err(Error::io)?)
    } else { builder };
    Ok(builder)
}

#[tauri::command]
pub fn app_update_status(app: AppHandle, webview: Webview) -> Result<Status> {
    crate::commands::main_only(&webview)?;
    Ok(snapshot(&app))
}

#[tauri::command]
pub async fn check_app_update(app: AppHandle, webview: Webview) -> Result<Status> {
    crate::commands::main_only(&webview)?;
    let state = app.state::<Updates>();
    let _operation = state.operation.try_lock().map_err(|_| Error::invalid("更新操作正在进行，请稍候。"))?;
    let cancel = {
        let mut inner = state.inner.lock_unpoisoned();
        *inner = Inner { phase: Phase::Checking, ..Default::default() };
        inner.cancel.clone()
    };
    let result = async {
        let updater = updater_builder(&app).map_err(|e| e.to_string())?.build().map_err(readable_error)?;
        let update = updater.check().await.map_err(readable_error)?;
        if let Some(update) = &update { validate_update(&app, update).map_err(|e| e.to_string())?; }
        Ok::<_, String>(update)
    };
    let result = tokio::select! { biased;
        _ = cancel.cancelled() => Err("已取消检查更新。".into()),
        result = result => result,
    };
    {
        let mut inner = state.inner.lock_unpoisoned();
        match result {
            Ok(Some(mut update)) => {
                update.timeout = Some(Duration::from_secs(15 * 60));
                inner.release = Some(Release { version: update.version.clone(), notes: update.body.clone().unwrap_or_default() });
                inner.update = Some(update);
                inner.phase = Phase::Available;
            }
            Ok(None) => { inner.phase = Phase::Current; inner.message = "当前已是最新版本。".into(); }
            Err(message) => { inner.phase = Phase::Idle; inner.message = message; }
        }
    }
    Ok(snapshot(&app))
}

#[tauri::command]
pub async fn download_app_update(app: AppHandle, webview: Webview) -> Result<Status> {
    crate::commands::main_only(&webview)?;
    let state = app.state::<Updates>();
    let _operation = state.operation.try_lock().map_err(|_| Error::invalid("更新操作正在进行，请稍候。"))?;
    let (update, cancel) = {
        let mut inner = state.inner.lock_unpoisoned();
        if inner.phase != Phase::Available { return Err(Error::invalid("请先检查更新。")); }
        let update = inner.update.take().ok_or("请先检查更新。")?;
        inner.phase = Phase::Downloading;
        inner.downloaded = 0; inner.total = None; inner.message.clear(); inner.bytes = None;
        inner.cancel = CancellationToken::new();
        (update, inner.cancel.clone())
    };
    let download = update.download(|chunk, total| {
        let mut inner = state.inner.lock_unpoisoned();
        inner.downloaded = inner.downloaded.saturating_add(chunk as u64);
        inner.total = total;
        if inner.downloaded > MAX_DOWNLOAD || total.is_some_and(|n| n > MAX_DOWNLOAD) { cancel.cancel(); }
    }, || {});
    let result = tokio::select! { biased;
        _ = cancel.cancelled() => Err("下载已取消，可重新下载。".into()),
        result = download => result.map_err(readable_error),
    };
    {
        let mut inner = state.inner.lock_unpoisoned();
        inner.update = Some(update);
        match result {
            Ok(bytes) if !cancel.is_cancelled() => { inner.bytes = Some(Arc::new(bytes)); inner.phase = Phase::Ready; }
            Ok(_) => { inner.phase = Phase::Available; inner.message = "下载已取消，可重新下载。".into(); }
            Err(message) => { inner.phase = Phase::Available; inner.message = message; }
        }
        if inner.downloaded > MAX_DOWNLOAD || inner.total.is_some_and(|n| n > MAX_DOWNLOAD) {
            inner.bytes = None; inner.phase = Phase::Available; inner.message = "更新包超过允许的大小，已停止下载。".into();
        }
    }
    Ok(snapshot(&app))
}

#[tauri::command]
pub fn cancel_app_update(app: AppHandle, webview: Webview) -> Result<()> {
    crate::commands::main_only(&webview)?;
    let state = app.state::<Updates>();
    let inner = state.inner.lock_unpoisoned();
    if matches!(inner.phase, Phase::Checking | Phase::Downloading) { inner.cancel.cancel(); }
    Ok(())
}

fn unfinished_work(app: &AppHandle) -> bool {
    crate::commands::capture_active() || crate::recording::has_session(app) || crate::image_preview::has_editing(app)
        || app.webview_windows().iter().any(|(label, window)| label.starts_with("screenshot-editor-")
            || (label.starts_with("screen-") && window.is_visible().unwrap_or(false)))
}

pub(crate) fn installing(app: &AppHandle) -> bool {
    app.state::<Updates>().inner.lock_unpoisoned().phase == Phase::Installing
}

#[tauri::command]
pub async fn install_app_update(app: AppHandle, webview: Webview) -> Result<Status> {
    crate::commands::main_only(&webview)?;
    if let Some(reason) = install_disabled_reason(&app) { return Err(Error::invalid(reason)); }
    let state = app.state::<Updates>();
    let _operation = state.operation.try_lock().map_err(|_| Error::invalid("更新操作正在进行，请稍候。"))?;
    if unfinished_work(&app) { return Err(Error::invalid("请先完成或关闭截图、贴图编辑和录屏，再安装更新。")); }
    let (update, bytes) = {
        let mut inner = state.inner.lock_unpoisoned();
        if inner.phase != Phase::Ready { return Err(Error::invalid("请先下载并校验更新。")); }
        let bytes = inner.bytes.clone().ok_or("请重新下载更新。")?;
        let update = inner.update.take().ok_or("请重新检查更新。")?;
        inner.phase = Phase::Installing; inner.message.clear();
        (update, bytes)
    };
    let result: std::result::Result<(), String> = async {
        crate::image_preview::session::flush(&app).await.map_err(|e| e.to_string())?;
        if unfinished_work(&app) { return Err("请先完成截图、贴图编辑和录屏，再安装更新。".into()); }
        // Windows updater exits only after the installer has launched successfully.
        update.install(bytes.as_slice()).map_err(readable_error)?;
        #[cfg(target_os = "macos")]
        app.restart();
        #[cfg(not(target_os = "macos"))]
        Ok(())
    }.await;
    {
        let mut inner = state.inner.lock_unpoisoned();
        inner.update = Some(update);
        inner.phase = Phase::Ready;
        if let Err(message) = result { inner.message = message; }
    }
    Ok(snapshot(&app))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn downloads_must_come_from_the_exact_release_and_repository() {
        let endpoint = "https://github.com/baofm/bShot/releases/latest/download/latest.json".parse().unwrap();
        let good = "https://github.com/baofm/bShot/releases/download/v0.2.0/bShot_0.2.0_x64-setup.exe";
        assert!(validate_url(&good.parse().unwrap(), "0.2.0", "signature", &endpoint).is_ok());
        for bad in [good.replace("https:", "http:"), good.replace("github.com", "github.com.evil.test"),
            good.replace("/baofm/", "/someone/"), good.replace("v0.2.0/", "v0.1.0/"),
            good.replace("github.com", "user@github.com"), format!("{good}?redirect=elsewhere"),
            format!("{good}#fragment"), good.replace("bShot_0.2.0_x64-setup.exe", "") ] {
            assert!(validate_url(&bad.parse().unwrap(), "0.2.0", "signature", &endpoint).is_err(), "{bad}");
        }
        assert!(validate_url(&good.parse().unwrap(), "0.2.0", "", &endpoint).is_err());
    }
    #[test]
    fn forks_trust_only_the_repository_in_their_embedded_endpoint() {
        let endpoint = "https://github.com/example-owner/capture-fork/releases/latest/download/latest.json".parse().unwrap();
        let own = "https://github.com/example-owner/capture-fork/releases/download/v0.2.0/bShot_0.2.0_x64-setup.exe";
        assert!(validate_url(&own.parse().unwrap(), "0.2.0", "signature", &endpoint).is_ok());
        let upstream = own.replace("example-owner/capture-fork", "baofm/bShot");
        assert!(validate_url(&upstream.parse().unwrap(), "0.2.0", "signature", &endpoint).is_err());
        for invalid in ["https://github.com/example-owner/capture-fork/releases/latest/download/latest.json?repo=other",
            "http://github.com/example-owner/capture-fork/releases/latest/download/latest.json",
            "https://github.com.evil.test/example-owner/capture-fork/releases/latest/download/latest.json",
            "https://github.com/example-owner/capture-fork/releases/latest/download/other.json",
            "https://github.com/example-owner%2Fother/capture-fork/releases/latest/download/latest.json",
            "https://github.com/"] {
            assert!(update_repository(&invalid.parse().unwrap()).is_err(), "{invalid}");
        }
    }
    #[test]
    fn invalid_signatures_and_missing_platforms_are_actionable_errors() {
        assert!(readable_error(tauri_plugin_updater::Error::MissingSignedVersion).contains("已阻止安装"));
        assert!(readable_error(tauri_plugin_updater::Error::TargetNotFound("darwin-aarch64".into())).contains("此系统"));
        assert!(!readable_error(tauri_plugin_updater::Error::ReleaseNotFound).contains("最新版本"));
    }
}
