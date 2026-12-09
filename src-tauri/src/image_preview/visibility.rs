//! Temporary desktop visibility. Images and editor sessions stay alive.
use crate::sync_ext::MutexExt;
use super::{menu, position_toolbar, toolbar_label, PreviewState, Result};
use crate::windows;
use tauri::{AppHandle, Manager};

pub(super) async fn on_main<T: Send + 'static>(
    app: &AppHandle,
    action: impl FnOnce(&AppHandle) -> Result<T> + Send + 'static,
) -> Result<T> {
    let (sender, receiver) = tokio::sync::oneshot::channel();
    let handle = app.clone();
    app.run_on_main_thread(move || { let _ = sender.send(action(&handle)); })
        .map_err(crate::error::Error::io)?;
    receiver.await.map_err(|_| "窗口操作已取消".to_string())?
}

pub(super) fn is_hidden(app: &AppHandle, pin: &str) -> bool {
    app.state::<PreviewState>().0.lock_unpoisoned().get(pin).is_none_or(|p| p.hidden)
}

pub(super) async fn ready(app: &AppHandle, pin: String) -> Result<()> {
    on_main(app, move |app| {
        let window = app.get_webview_window(&pin).ok_or("贴图已关闭")?;
        if !is_hidden(app, &pin) {
            window.show().map_err(crate::error::Error::io)?;
            windows::focus(&window)?;
        }
        app.state::<PreviewState>().0.lock_unpoisoned().get(&pin)
            .ok_or("贴图已关闭")?.ready.send_replace(true);
        Ok(())
    }).await
}

pub async fn toggle_all(app: &AppHandle) -> Result<serde_json::Value> {
    // Run toggles and first-show on the UI thread, so late page/toolbar readiness
    // cannot reveal a pin that was hidden while it was still loading.
    on_main(app, |app| {
        let (labels, hide) = {
            let state = app.state::<PreviewState>();
            let pins = state.0.lock_unpoisoned();
            (pins.keys().cloned().collect::<Vec<_>>(), !pins.values().any(|p| p.hidden))
        };
        let mut count = 0;
        let mut errors = Vec::new();
        for pin in labels {
            let Some(window) = app.get_webview_window(&pin) else { continue; };
            let (was_hidden, ready, editing) = {
                let state = app.state::<PreviewState>();
                let mut pins = state.0.lock_unpoisoned();
                let Some(preview) = pins.get_mut(&pin) else { continue; };
                let previous = preview.hidden;
                preview.hidden = hide;
                (previous, *preview.ready.borrow(), preview.edit.is_some())
            };
            if was_hidden == hide { continue; }
            let result = (|| -> Result<()> {
                if hide {
                    if let Some(dialog) = app.get_webview_window(&super::close_confirmation::label(&pin)) {
                        dialog.destroy().map_err(crate::error::Error::io)?;
                    }
                    menu::dismiss(app, &pin, false)?;
                    if let Some(toolbar) = app.get_webview_window(&toolbar_label(&pin)) {
                        toolbar.hide().map_err(crate::error::Error::io)?;
                        windows::set_webview_active(&toolbar, false);
                    }
                    window.hide().map_err(crate::error::Error::io)?;
                    windows::set_webview_active(&window, false);
                } else {
                    windows::set_webview_active(&window, true);
                    if ready { window.show().map_err(crate::error::Error::io)?; }
                    if editing { position_toolbar(app, &pin, true)?; }
                }
                Ok(())
            })();
            if let Err(error) = result {
                // Keep a failed hide/restore recoverable by the next toggle.
                if let Some(preview) = app.state::<PreviewState>().0.lock_unpoisoned().get_mut(&pin) {
                    preview.hidden = was_hidden;
                }
                errors.push(error.to_string());
            } else { count += 1; }
        }
        super::session::request(app);
        if !errors.is_empty() { return Err(format!("部分贴图未能切换显示：{}", errors.join("；")).into()); }
        Ok(serde_json::json!({"kind":"completed","hidden":hide,"count":count}))
    }).await
}
