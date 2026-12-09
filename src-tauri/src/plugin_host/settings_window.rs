use crate::error::{Error, Result};
use tauri::{AppHandle, Manager, Webview};

/// Only the trusted settings shell may reveal its own window after rendering.
#[tauri::command]
pub fn plugin_settings_ready(app: AppHandle, webview: Webview) -> Result<()> {
    let label = webview.label();
    let id = label.strip_prefix("ocr-plugin-settings-")
        .or_else(|| label.strip_prefix("translate-plugin-settings-"))
        .ok_or("此窗口不能显示插件设置")?;
    if !super::valid_id(id) { return Err("插件设置窗口标识无效".into()); }
    let window = app.get_webview_window(label).ok_or("插件设置窗口已关闭")?;
    if window.is_visible().map_err(Error::io)? { return Ok(()); }
    let theme = crate::commands::get_theme(app).native()
        .unwrap_or(window.theme().map_err(Error::io)?);
    let color = if theme == tauri::Theme::Dark {
        tauri::window::Color(21, 29, 43, 255)
    } else { tauri::window::Color(247, 249, 253, 255) };
    window.set_background_color(Some(color)).map_err(Error::io)?;
    window.show().map_err(Error::io)?;
    crate::windows::focus(&window)
}
