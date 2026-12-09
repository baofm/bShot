use super::plugins::{self, SettingsInfo};
use crate::error::Result;
use serde::Deserialize;
use tauri::{AppHandle, Emitter, Webview};

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SettingsChange {
    default_engine: Option<String>,
}

#[tauri::command]
pub async fn get_translation_settings(webview: Webview) -> Result<SettingsInfo> {
    if webview.label() != "main" && !webview.label().starts_with("translation-") {
        return Err("此窗口不能读取翻译设置".into());
    }
    tauri::async_runtime::spawn_blocking(plugins::info)
        .await
        .map_err(crate::error::Error::io)?
}
#[tauri::command]
pub async fn save_translation_settings(
    app: AppHandle,
    webview: Webview,
    settings: SettingsChange,
) -> Result<SettingsInfo> {
    crate::commands::main_only(&webview)?;
    plugins::change(app, move |store| store.select(settings.default_engine)).await
}
#[tauri::command]
pub fn open_translation_settings(app: AppHandle, webview: Webview) -> Result<()> {
    if !webview.label().starts_with("translation-") {
        return Err("仅翻译窗口可以执行此操作".into());
    }
    webview
        .window()
        .set_always_on_top(false)
        .map_err(|_| "无法切换到翻译设置")?;
    crate::windows::show(&app)?;
    app.emit_to("main", "open-settings-page", "translation")
        .map_err(|_| "无法打开翻译设置".into())
}
