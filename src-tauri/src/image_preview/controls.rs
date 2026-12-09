use crate::sync_ext::MutexExt;
use super::{PreviewState, Result};
use serde::{Serialize,Deserialize};
use tauri::{AppHandle, Emitter, Manager};

#[derive(Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WindowState {
    pub locked: bool,
    pub click_through: bool,
    pub collapsed: bool,
}

pub(super) fn toggle_lock(app: &AppHandle, pin: &str) -> Result<WindowState> {
    let (mut value, editing) = {
        let state = app.state::<PreviewState>();
        let pins = state.0.lock_unpoisoned();
        let preview = pins.get(pin).ok_or("贴图已关闭")?;
        (preview.window_state.clone(), preview.edit.is_some())
    };
    value.locked = !value.locked;
    app.get_window(pin).ok_or("贴图已关闭")?
        .set_resizable(!value.locked && !value.collapsed && !editing).map_err(crate::error::Error::io)?;
    app.state::<PreviewState>().0.lock_unpoisoned().get_mut(pin)
        .ok_or("贴图已关闭")?.window_state = value.clone();
    app.emit_to(pin, "pin-window-state-changed", &value).map_err(crate::error::Error::io)?;
    super::session::request(app);
    Ok(value)
}

pub(super) fn set_click_through(app: &AppHandle, pin: &str, enabled: bool) -> Result<WindowState> {
    let mut value = {
        let state = app.state::<PreviewState>();
        let pins = state.0.lock_unpoisoned();
        let preview = pins.get(pin).ok_or("贴图已关闭")?;
        if enabled && preview.edit.is_some() { return Err("请先结束标注，再开启鼠标穿透".into()); }
        preview.window_state.clone()
    };
    if enabled {
        super::menu::dismiss(app, pin, false)?;
        if let Some(toolbar) = app.get_webview_window(&super::toolbar_label(pin)) {
            toolbar.hide().map_err(crate::error::Error::io)?;
            crate::windows::set_webview_active(&toolbar, false);
        }
    }
    app.get_window(pin).ok_or("贴图已关闭")?
        .set_ignore_cursor_events(enabled).map_err(crate::error::Error::io)?;
    value.click_through = enabled;
    app.state::<PreviewState>().0.lock_unpoisoned().get_mut(pin)
        .ok_or("贴图已关闭")?.window_state = value.clone();
    app.emit_to(pin, "pin-window-state-changed", &value).map_err(crate::error::Error::io)?;
    super::session::request(app);
    Ok(value)
}

pub async fn restore_input(app: &AppHandle) -> Result<serde_json::Value> {
    super::visibility::on_main(app, |app| {
        let labels = app.state::<PreviewState>().0.lock_unpoisoned().iter()
            .filter(|(_,p)| p.window_state.click_through).map(|(label,_)| label.clone()).collect::<Vec<_>>();
        let mut count = 0;
        let mut errors = Vec::new();
        for pin in labels {
            match set_click_through(app, &pin, false) {
                Ok(_) => count += 1,
                Err(error) => errors.push(error.to_string()),
            }
        }
        if !errors.is_empty() { return Err(format!("部分贴图未能恢复鼠标操作：{}",errors.join("；")).into()); }
        Ok(serde_json::json!({"kind":"completed","count":count}))
    }).await
}

pub(super) fn toggle_collapse(app: &AppHandle, pin: &str) -> Result<WindowState> {
    let (mut value, expanded) = {
        let state = app.state::<PreviewState>();
        let pins = state.0.lock_unpoisoned();
        let preview = pins.get(pin).ok_or("贴图已关闭")?;
        if preview.edit.is_some() { return Err("请先结束标注，再折叠贴图".into()); }
        (preview.window_state.clone(), preview.expanded_size)
    };
    let window = app.get_window(pin).ok_or("贴图已关闭")?;
    let before = window.inner_size().map_err(crate::error::Error::io)?;
    value.collapsed = !value.collapsed;
    let desired = if value.collapsed {
        let scale = window.scale_factor().map_err(crate::error::Error::io)?;
        let width = before.width.saturating_sub(2 * super::MARGIN).max(1) as f64;
        let height = before.height.saturating_sub(2 * super::MARGIN).max(1) as f64;
        let ratio = (132.0 * scale / width).min(84.0 * scale / height).min(1.0);
        tauri::PhysicalSize::new((width * ratio).round().max(1.0) as u32 + 2 * super::MARGIN,
            (height * ratio).round().max(1.0) as u32 + 2 * super::MARGIN)
    } else { expanded.ok_or("贴图展开尺寸已丢失")? };
    super::menu::dismiss(app, pin, false)?;
    if let Some(toolbar) = app.get_webview_window(&super::toolbar_label(pin)) {
        toolbar.hide().map_err(crate::error::Error::io)?;
        crate::windows::set_webview_active(&toolbar, false);
    }
    window.set_resizable(!value.locked && !value.collapsed).map_err(crate::error::Error::io)?;
    if let Err(error) = window.set_size(desired) {
        let _ = window.set_resizable(!value.locked && value.collapsed);
        return Err(crate::error::Error::io(error));
    }
    {
        let state = app.state::<PreviewState>();
        let mut pins = state.0.lock_unpoisoned();
        let preview = pins.get_mut(pin).ok_or("贴图已关闭")?;
        preview.expanded_size = value.collapsed.then_some(before);
        preview.selection_anchor = None;
        preview.window_state = value.clone();
    }
    app.emit_to(pin, "pin-window-state-changed", &value).map_err(crate::error::Error::io)?;
    super::session::request(app);
    Ok(value)
}

pub(super) async fn expand(app: &AppHandle, pin: String) -> Result<()> {
    super::visibility::on_main(app, move |app| {
        let collapsed = app.state::<PreviewState>().0.lock_unpoisoned().get(&pin)
            .ok_or("贴图已关闭")?.window_state.collapsed;
        if collapsed { toggle_collapse(app, &pin)?; }
        Ok(())
    }).await
}
