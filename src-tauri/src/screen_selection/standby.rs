use crate::sync_ext::MutexExt;
use super::{Selection, build_window};
use std::sync::Mutex;
use tauri::{AppHandle, Manager, State, Webview, WebviewWindow};
use tokio::sync::oneshot;

struct Slot {
    label: String,
    activate: Option<oneshot::Sender<String>>,
}

#[derive(Default)]
pub(super) struct Standby {
    slot: Mutex<Option<Slot>>,
    // Serialize background creation and disposal across settings changes.
    maintenance: Mutex<()>,
}

impl Standby {
    pub(super) fn take(&self, app: &AppHandle) -> Option<(WebviewWindow, oneshot::Sender<String>)> {
        let mut slot = self.slot.lock_unpoisoned();
        let sender = slot.as_mut()?.activate.take()?;
        let label = slot.take()?.label;
        drop(slot);
        Some((app.get_webview_window(&label)?, sender))
    }

    pub(super) fn forget(&self, label: &str) {
        let mut slot = self.slot.lock_unpoisoned();
        if slot.as_ref().is_some_and(|s| s.label == label) {
            slot.take();
        }
    }
}

// A spare contains only the editor code. Each actual capture gets a unique
// window and request; destroying it also releases all pixels and scroll state.
pub fn prepare_frozen_window(app: &AppHandle) {
    let app = app.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<Selection>();
        let standby = &state.standby;
        let _guard = standby.maintenance.lock_unpoisoned();
        if !crate::screenshot::enabled(&app) {
            let idle = standby.slot.lock_unpoisoned().take();
            if let Some(window) = idle.and_then(|s| app.get_webview_window(&s.label)) {
                let _ = window.destroy();
            }
            return;
        }
        let label = format!("screen-standby-{}", uuid::Uuid::new_v4().simple());
        {
            let mut slot = standby.slot.lock_unpoisoned();
            if slot.is_some() {
                return;
            }
            *slot = Some(Slot {
                label: label.clone(),
                activate: None,
            });
        }
        if let Err(error) = build_window(&app, &label, "index.html?window=capture-standby".into()) {
            standby.forget(&label);
            crate::host_error!("截图窗口预加载失败：{error}");
        }
    });
}

#[tauri::command]
pub async fn wait_for_frozen_capture(
    webview: Webview,
    state: State<'_, Selection>,
) -> crate::error::Result<String> {
    let (sender, receiver) = oneshot::channel();
    {
        let mut slot = state.standby.slot.lock_unpoisoned();
        let spare = slot
            .as_mut()
            .filter(|s| s.label == webview.label() && s.activate.is_none())
            .ok_or("截图预加载窗口已失效")?;
        spare.activate = Some(sender);
    }
    receiver.await.map_err(|_| "截图预加载已取消".into())
}
