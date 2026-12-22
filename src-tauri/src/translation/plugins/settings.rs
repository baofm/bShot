//! The plugin owns its HTML; a trusted shell gives it only its own settings.
use super::*;
use serde_json::Value;
use tauri::{WebviewUrl, WebviewWindowBuilder};

const PREFIX: &str = "translate-plugin-settings-";
pub(super) fn window_label(id: &str) -> String {
    format!("{PREFIX}{id}")
}

fn window_plugin(label: &str) -> Result<&str> {
    let id = label.strip_prefix(PREFIX).ok_or("此窗口不能访问插件设置")?;
    if !valid_id(id) {
        return Err("插件设置窗口标识无效".into());
    }
    Ok(id)
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Page {
    name: String,
    version: String,
    url_path: String,
    values: Value,
    secrets: std::collections::BTreeMap<String, bool>,
}

#[tauri::command]
pub async fn open_translation_plugin_settings(
    app: AppHandle,
    webview: Webview,
    id: String,
) -> Result<()> {
    if webview.label() != "main" && super::super::window_plugin(&app, webview.label())? != id {
        return Err("此窗口只能打开自己的插件设置".into());
    }
    let plugin_id = id.clone();
    let manifest = tauri::async_runtime::spawn_blocking(move || -> Result<_> {
        let _mutation = MUTATION.lock().map_err(|_| "翻译插件管理器不可用")?;
        Ok(store()?.load(&plugin_id)?.1)
    })
    .await
    .map_err(crate::error::Error::io)??;
    if manifest.settings.is_none() {
        return Err("此插件未提供设置页，请安装包含设置页的新版插件".into());
    }
    if webview.label() != "main" {
        webview
            .window()
            .set_always_on_top(false)
            .map_err(crate::error::Error::io)?;
    }
    let label = window_label(&id);
    if let Some(window) = app.get_webview_window(&label) {
        if !window.is_visible().map_err(crate::error::Error::io)? { return Ok(()); }
        window.unminimize().map_err(crate::error::Error::io)?;
        return crate::windows::focus(&window);
    }
    WebviewWindowBuilder::new(
        &app,
        &label,
        WebviewUrl::App("index.html?window=translate-plugin-settings".into()),
    )
    .title(format!("{} 设置 · bShot", manifest.name))
    .inner_size(600.0, 490.0)
    .min_inner_size(420.0, 360.0)
    .visible(false)
    .focused(false)
    .center()
    .shadow(false)
    .disable_drag_drop_handler()
    .build()
    .map_err(crate::error::Error::io)?;
    Ok(())
}

#[tauri::command]
pub async fn get_translation_plugin_settings(webview: Webview) -> Result<Page> {
    let id = window_plugin(webview.label())?.to_string();
    tauri::async_runtime::spawn_blocking(move || {
        let _mutation = MUTATION.lock().map_err(|_| "翻译插件管理器不可用")?;
        let store = store()?;
        let (_, manifest) = store.load(&id)?;
        if manifest.settings.is_none() {
            return Err("此插件未提供设置页".into());
        }
        let (values, secrets) = store.public_settings(&id)?;
        Ok(Page {
            name: manifest.name,
            version: manifest.version,
            url_path: id,
            values,
            secrets,
        })
    })
    .await
    .map_err(crate::error::Error::io)?
}

pub fn page_response(
    label: &str,
    request: tauri::http::Request<Vec<u8>>,
) -> tauri::http::Response<Vec<u8>> {
    let result = (|| -> Result<Vec<u8>> {
        let id = window_plugin(label)?;
        if request.method() != tauri::http::Method::GET || request.uri().path() != format!("/{id}")
        {
            return Err("无效的插件设置页请求".into());
        }
        let _mutation = MUTATION.lock().map_err(|_| "翻译插件管理器不可用")?;
        let (directory, manifest) = store()?.load(id)?;
        let settings = manifest.settings.ok_or("此插件未提供设置页")?;
        read_limited(&checked_file(&directory, &settings.page)?, 512 * 1024)
    })();
    html_response(result)
}

pub(super) fn html_response(result: Result<Vec<u8>>) -> tauri::http::Response<Vec<u8>> {
    crate::plugin_host::html_response(result)
}

#[tauri::command]
pub async fn save_translation_plugin_settings(
    app: AppHandle,
    webview: Webview,
    values: Value,
    secrets: Option<std::collections::BTreeMap<String, String>>,
) -> Result<()> {
    // The caller cannot supply a plugin id: it is bound to its native window.
    let id = window_plugin(webview.label())?.to_owned();
    change(app, move |store| {
        store.save_values(&id, &values, &secrets.unwrap_or_default())
    })
    .await?;
    Ok(())
}
