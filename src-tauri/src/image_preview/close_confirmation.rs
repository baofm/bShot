use crate::sync_ext::MutexExt;
use super::{PreviewState, Result};
use crate::state::AppState;
use tauri::{AppHandle, Emitter, Manager, PhysicalPosition, Webview, WebviewUrl, WebviewWindowBuilder, Window};

pub(super) fn label(pin: &str) -> String {
    pin.replacen("image-preview-", "pin-close-", 1)
}

fn release(app: &AppHandle, pin: &str) {
    if let Some(preview) = app.state::<PreviewState>().0.lock_unpoisoned().get_mut(pin) {
        preview.close_confirming = false;
    }
    if let Some(owner) = app.get_window(pin) { let _ = owner.set_enabled(true); }
}

pub(super) fn request(app: &AppHandle, owner: &Window) -> Result<()> {
    let dialog_label = label(owner.label());
    if let Some(dialog) = app.get_webview_window(&dialog_label) {
        return dialog.set_focus().map_err(crate::error::Error::io);
    }
    if !app.state::<AppState>().settings.lock_unpoisoned().confirm_pin_close {
        return owner.close().map_err(crate::error::Error::io);
    }
    {
        let state = app.state::<PreviewState>();
        let mut previews = state.0.lock_unpoisoned();
        let preview = previews.get_mut(owner.label()).ok_or("贴图已关闭")?;
        if preview.close_confirming { return Ok(()); }
        preview.close_confirming = true;
    }
    let result = (|| {
        let parent = app.get_webview_window(owner.label()).ok_or("贴图已关闭")?;
        let builder = WebviewWindowBuilder::new(app, &dialog_label, WebviewUrl::App("index.html?window=pin-close".into()))
            .title("关闭贴图 · bShot")
            .inner_size(360., 210.)
            .resizable(false).minimizable(false).maximizable(false)
            .always_on_top(true).skip_taskbar(true).visible(false).focused(false)
            .parent(&parent).map_err(crate::error::Error::io)?;
        let dialog = builder.build().map_err(crate::error::Error::io)?;
        // Position using physical pixels after creation so tiny pins and mixed
        // DPI displays cannot clip the confirmation or place it off-screen.
        let pos = owner.outer_position().map_err(crate::error::Error::io)?;
        let size = owner.outer_size().map_err(crate::error::Error::io)?;
        let bounds = dialog.outer_size().map_err(crate::error::Error::io)?;
        let monitor = owner.current_monitor().map_err(crate::error::Error::io)?.ok_or("显示器不存在")?;
        let area = monitor.work_area();
        let x = (pos.x + (size.width as i32 - bounds.width as i32) / 2).clamp(area.position.x, area.position.x + (area.size.width as i32 - bounds.width as i32).max(0));
        let y = (pos.y + (size.height as i32 - bounds.height as i32) / 2).clamp(area.position.y, area.position.y + (area.size.height as i32 - bounds.height as i32).max(0));
        dialog.set_position(PhysicalPosition::new(x, y)).map_err(crate::error::Error::io)?;
        Ok(())
    })();
    if result.is_err() {
        if let Some(dialog) = app.get_webview_window(&dialog_label) { let _ = dialog.destroy(); }
        release(app, owner.label());
    }
    result
}

fn remember(state: &AppState) -> Result<()> {
    let _mutation = state.settings_mutation.lock_unpoisoned();
    let mut settings = state.settings.lock_unpoisoned().clone();
    settings.confirm_pin_close = false;
    // Persist only this preference against the latest settings. A failed write
    // leaves both the current preference and the pinned image intact.
    let bytes = serde_json::to_vec_pretty(&settings).map_err(crate::error::Error::io)?;
    crate::storage::atomic_write(&state.data_dir.join("settings.json"), &bytes)?;
    *state.settings.lock_unpoisoned() = settings;
    Ok(())
}

#[tauri::command]
pub async fn pin_close_confirmation(app: AppHandle, webview: Webview, action: String, skip: Option<bool>) -> Result<()> {
    let id = webview.label().strip_prefix("pin-close-").ok_or("无效的贴图确认窗口")?;
    let pin = format!("image-preview-{id}");
    if !app.state::<PreviewState>().0.lock_unpoisoned().get(&pin).is_some_and(|p| p.close_confirming) {
        return Err("贴图确认已结束".into());
    }
    let owner = app.get_window(&pin).ok_or("贴图已关闭")?;
    match action.as_str() {
        "ready" => {
            owner.set_enabled(false).map_err(crate::error::Error::io)?;
            let result = webview.window().show()
                .and_then(|_| webview.window().set_focus())
                .and_then(|_| webview.set_focus());
            if let Err(error) = result {
                release(&app, &pin);
                let _ = webview.window().destroy();
                return Err(crate::error::Error::io(error));
            }
        }
        "cancel" => {
            webview.window().destroy().map_err(crate::error::Error::io)?;
            release(&app, &pin);
            let _ = owner.set_focus();
        }
        "confirm" => {
            if skip == Some(true) {
                remember(&app.state::<AppState>())?;
                let _ = app.emit("pin-close-confirmation-changed", false);
            }
            // The pin's Destroyed handler disposes its owned confirmation too.
            owner.close().map_err(crate::error::Error::io)?;
        }
        _ => return Err("未知的贴图确认操作".into()),
    }
    Ok(())
}

pub(super) fn on_window_event(window: &Window, event: &tauri::WindowEvent) -> bool {
    let Some(id) = window.label().strip_prefix("pin-close-") else { return false };
    if matches!(event, tauri::WindowEvent::Destroyed) {
        let app = window.app_handle();
        let pin = format!("image-preview-{id}");
        release(app, &pin);
        // Closing through the native title bar also cancels. Windows cannot
        // reactivate a disabled owner until we enable it again here.
        if !super::visibility::is_hidden(app, &pin)
            && let Some(owner) = app.get_webview_window(&pin) { let _ = crate::windows::focus(&owner); }
    }
    true
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn defaults_on_and_remembers_only_this_preference() {
        let directory = tempfile::tempdir().unwrap();
        std::fs::write(directory.path().join("settings.json"), br#"{"pinAutoOcr":false}"#).unwrap();
        let state = AppState::load(directory.path().into()).unwrap();
        assert!(state.settings.lock_unpoisoned().confirm_pin_close);
        remember(&state).unwrap();
        let reloaded = AppState::load(directory.path().into()).unwrap();
        let settings = reloaded.settings.lock_unpoisoned();
        assert!(!settings.confirm_pin_close);
        assert!(!settings.pin_auto_ocr);
    }
    #[test]
    fn failed_write_keeps_confirmation_enabled() {
        let directory = tempfile::tempdir().unwrap();
        let state = AppState::load(directory.path().into()).unwrap();
        std::fs::create_dir(directory.path().join("settings.json")).unwrap();
        assert!(remember(&state).is_err());
        assert!(state.settings.lock_unpoisoned().confirm_pin_close);
    }
}
