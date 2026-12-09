//! A separate popup keeps rounded corners and compact spacing independent of
//! native menu metrics, and can extend beyond even a very small pinned image.
use crate::sync_ext::MutexExt;
use super::{PreviewState, Result};
use tauri::{
    AppHandle, Emitter, LogicalPosition, Manager, PhysicalPosition, PhysicalSize, Webview,
    WebviewUrl, WebviewWindowBuilder, Window,
};

#[derive(Default)]
pub(super) struct State {
    generation: u64,
    anchor: Option<PhysicalPosition<f64>>,
    idle: crate::windows::IdlePopup,
}
pub(super) fn label(pin: &str) -> String {
    pin.replacen("image-preview-", "pin-menu-", 1)
}

pub(super) fn dismiss(app: &AppHandle, pin: &str, restore_focus: bool) -> Result<()> {
    if let Some(preview) = app.state::<PreviewState>().0.lock_unpoisoned().get_mut(pin) {
        preview.menu.anchor = None;
    }
    if let Some(menu) = app.get_webview_window(&label(pin)) {
        menu.hide().map_err(crate::error::Error::io)?;
        if let Some(preview) = app.state::<PreviewState>().0.lock_unpoisoned().get(pin) {
            preview.menu.idle.retire(&menu);
        }
    }
    if restore_focus && !super::visibility::is_hidden(app, pin)
        && let Some(owner) = app.get_webview_window(pin) {
            owner.set_focus().map_err(crate::error::Error::io)?;
            owner.as_ref().set_focus().map_err(crate::error::Error::io)?;
        }
    Ok(())
}

pub(super) fn open(
    app: &AppHandle,
    webview: &Webview,
    position: Option<LogicalPosition<f64>>,
) -> Result<()> {
    let window = webview.window();
    let origin = window.inner_position().map_err(crate::error::Error::io)?;
    let scale = window.scale_factor().map_err(crate::error::Error::io)?;
    let anchor = if let Some(position) = position {
        PhysicalPosition::new(
            f64::from(origin.x) + position.x * scale,
            f64::from(origin.y) + position.y * scale,
        )
    } else {
        window.cursor_position().map_err(crate::error::Error::io)?
    };
    for (_, menu) in app.webview_windows() {
        if let Some(id) = menu.label().strip_prefix("pin-menu-") {
            dismiss(app, &format!("image-preview-{id}"), false)?;
        }
    }
    let generation = {
        let state = app.state::<PreviewState>();
        let mut previews = state.0.lock_unpoisoned();
        let preview = previews.get_mut(webview.label()).ok_or("贴图已关闭")?;
        if preview.hidden || preview.window_state.click_through || preview.edit.is_some() {
            return Ok(());
        }
        preview.menu.generation += 1;
        preview.menu.anchor = Some(anchor);
        preview.menu.idle.activate();
        preview.menu.generation
    };
    let label = label(webview.label());
    if let Some(menu) = app.get_webview_window(&label) {
        crate::windows::set_webview_active(&menu, true);
        menu.emit("pin-menu-open", generation)
            .map_err(crate::error::Error::io)?;
    } else {
        let _owner = app
            .get_webview_window(webview.label())
            .ok_or("贴图已关闭")?;
        let builder = WebviewWindowBuilder::new(
            app,
            &label,
            WebviewUrl::App("index.html?window=pin-menu".into()),
        )
        .title("贴图菜单 · bShot")
        .decorations(false)
        .shadow(false)
        .transparent(true)
        .background_color(tauri::window::Color(0, 0, 0, 0))
        .always_on_top(true)
        .skip_taskbar(true)
        .resizable(false)
        .visible(false)
        .focused(false)
        .inner_size(160., 290.)
        .disable_drag_drop_handler();
        #[cfg(windows)]
        let builder = builder.owner(&_owner).map_err(crate::error::Error::io)?;
        let _menu = match builder.build() {
            Ok(menu) => menu,
            Err(error) => {
                let _ = dismiss(app, webview.label(), false);
                return Err(crate::error::Error::io(error));
            }
        };
        #[cfg(target_os = "macos")]
        crate::platform::macos::configure_window(&_menu)?;
    }
    Ok(())
}

#[tauri::command]
pub fn image_preview_menu(
    app: AppHandle,
    webview: Webview,
    action: String,
    generation: Option<u64>,
    size: Option<[f64; 2]>,
    shadow: Option<super::shadow::PinShadow>,
) -> Result<serde_json::Value> {
    let id = webview
        .label()
        .strip_prefix("pin-menu-")
        .ok_or("无效的贴图菜单窗口")?;
    let pin = format!("image-preview-{id}");
    let (current, anchor, current_shadow, window_state) = {
        let state = app.state::<PreviewState>();
        let previews = state.0.lock_unpoisoned();
        let preview = previews.get(&pin).ok_or("贴图已关闭")?;
        (preview.menu.generation, preview.menu.anchor, preview.shadow.clone(), preview.window_state.clone())
    };
    if action == "ready" {
        return Ok(serde_json::json!({"generation":current,"active":anchor.is_some(),"shadow":current_shadow,"windowState":window_state}));
    }
    if generation != Some(current) || anchor.is_none() {
        return Ok(serde_json::Value::Bool(false));
    }
    if action == "state" { return Ok(serde_json::json!({"shadow":current_shadow,"windowState":window_state})); }
    if action == "toggle-lock" {
        return Ok(serde_json::json!({"windowState":super::controls::toggle_lock(&app,&pin)?}));
    }
    if action == "toggle-click-through" {
        return Ok(serde_json::json!({"windowState":super::controls::set_click_through(&app,&pin,!window_state.click_through)?}));
    }
    if action == "toggle-collapse" {
        return Ok(serde_json::json!({"windowState":super::controls::toggle_collapse(&app,&pin)?}));
    }
    if action == "shadow" {
        super::shadow::update(&app,&pin,shadow.ok_or("缺少贴图阴影设置")?)?;
        return Ok(serde_json::Value::Bool(true));
    }
    if action == "show" || action == "resize" {
        let size = size.ok_or("缺少菜单尺寸")?;
        if !size
            .iter()
            .all(|v| v.is_finite() && (24. ..=800.).contains(v))
        {
            return Err("菜单尺寸无效".into());
        }
        let anchor = anchor.unwrap();
        let menu = webview.window();
        let monitor = menu
            .monitor_from_point(anchor.x, anchor.y)
            .map_err(crate::error::Error::io)?
            .ok_or("显示器不存在")?;
        let area = monitor.work_area();
        let scale = monitor.scale_factor();
        let size = PhysicalSize::new(
            (size[0] * scale).ceil() as u32,
            (size[1] * scale).ceil() as u32,
        );
        let point = PhysicalPosition::new(
            (anchor.x.round() as i32 - (5. * scale).round() as i32).clamp(
                area.position.x,
                area.position.x + area.size.width.saturating_sub(size.width) as i32,
            ),
            (anchor.y.round() as i32 - (5. * scale).round() as i32).clamp(
                area.position.y,
                area.position.y + area.size.height.saturating_sub(size.height) as i32,
            ),
        );
        menu.set_position(point).map_err(crate::error::Error::io)?;
        menu.set_size(size).map_err(crate::error::Error::io)?;
        if let Some(menu) = app.get_webview_window(webview.label()) {
            crate::windows::set_webview_active(&menu, true);
        }
        if action == "show" {
            menu.show().map_err(crate::error::Error::io)?;
            menu.set_focus().map_err(crate::error::Error::io)?;
            webview.set_focus().map_err(crate::error::Error::io)?;
        }
    } else if action == "dismiss" {
        dismiss(&app, &pin, true)?;
    } else if [
        "edit",
        "ocr",
        "rotate-left",
        "rotate-right",
        "copy",
        "save",
        "close",
        "close-all",
    ]
    .contains(&action.as_str())
    {
        dismiss(&app, &pin, true)?;
        app.emit_to(&pin, "image-preview-menu", action)
            .map_err(crate::error::Error::io)?;
    } else {
        return Err("无效的贴图菜单操作".into());
    }
    Ok(serde_json::Value::Bool(true))
}

pub(super) fn on_window_event(window: &Window, event: &tauri::WindowEvent) -> bool {
    let Some(id) = window.label().strip_prefix("pin-menu-") else {
        return false;
    };
    if matches!(event, tauri::WindowEvent::Focused(false)) && !window.is_focused().unwrap_or(false)
    {
        let _ = dismiss(window.app_handle(), &format!("image-preview-{id}"), false);
    }
    if matches!(event, tauri::WindowEvent::Focused(_)) {
        super::sync_selection(window.app_handle());
    }
    true
}
