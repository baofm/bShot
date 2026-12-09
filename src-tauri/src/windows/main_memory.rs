//! Keep the main page alive while releasing idle WebView2 resources on Windows.
//! Auxiliary windows retain their own loading, visibility and retirement policy.
use crate::sync_ext::MutexExt;
use std::{sync::Mutex, time::Duration};
use tauri::{AppHandle, Manager};
use webview2_com::Microsoft::Web::WebView2::Win32::{
    COREWEBVIEW2_MEMORY_USAGE_TARGET_LEVEL_LOW, COREWEBVIEW2_MEMORY_USAGE_TARGET_LEVEL_NORMAL,
    ICoreWebView2_19, ICoreWebView2Controller,
};
use windows::Win32::{
    Foundation::HWND,
    UI::WindowsAndMessaging::{IsIconic, IsWindowVisible},
};
use windows_core::Interface;

const IDLE_DELAY: Duration = Duration::from_secs(10);

#[derive(Default)]
pub(crate) struct MainMemory(Mutex<Visibility>);

#[derive(Default)]
struct Visibility {
    active: Option<bool>,
    revision: u64,
}

impl Visibility {
    fn invalidate(&mut self) {
        self.active = None;
        self.revision = self.revision.wrapping_add(1);
    }

    fn change(&mut self, active: bool) -> Option<u64> {
        if self.active == Some(active) {
            return None;
        }
        self.active = Some(active);
        self.revision = self.revision.wrapping_add(1);
        Some(self.revision)
    }

    fn current(&self, revision: u64) -> bool {
        self.revision == revision && self.active == Some(false)
    }
}

// Invalidate before enqueueing show/unminimize. Even a show followed immediately
// by hide must cancel the old deadline if all queued callbacks see only "hidden".
pub(crate) fn will_show(app: &AppHandle) {
    if let Some(state) = app.try_state::<MainMemory>() {
        state.0.lock_unpoisoned().invalidate();
    }
}

// Only called on the UI thread. Native visibility and WebView2 visibility are
// independent; a minimized HWND still reports IsWindowVisible == true.
fn active(handle: usize) -> bool {
    unsafe {
        let hwnd = HWND(handle as *mut _);
        IsWindowVisible(hwnd).as_bool() && !IsIconic(hwnd).as_bool()
    }
}

fn memory_target(controller: &ICoreWebView2Controller, low: bool) -> windows_core::Result<()> {
    unsafe {
        let core = controller.CoreWebView2()?;
        if let Ok(memory) = core.cast::<ICoreWebView2_19>() {
            memory.SetMemoryUsageTargetLevel(if low {
                COREWEBVIEW2_MEMORY_USAGE_TARGET_LEVEL_LOW
            } else {
                COREWEBVIEW2_MEMORY_USAGE_TARGET_LEVEL_NORMAL
            })?;
        }
    }
    // Older runtimes retain their behavior. Do not suspend scripts or IPC.
    Ok(())
}

pub(crate) fn refresh(app: &AppHandle) {
    if app.try_state::<MainMemory>().is_none() {
        return;
    }
    let Some(window) = app.get_webview_window("main") else {
        return;
    };
    let Ok(hwnd) = window.hwnd() else { return };
    let handle = hwnd.0 as usize;
    let app = app.clone();
    let _ = window.with_webview(move |platform| {
        // Read the latest HWND state here, not when enqueueing this callback.
        // An older hide callback must never hide a newly restored page.
        let visible = active(handle);
        let revision = app.state::<MainMemory>().0.lock_unpoisoned().change(visible);
        let controller = platform.controller();
        if revision.is_some() {
            // A best-effort memory hint must never prevent showing the page.
            // Also start hidden launches at Normal until the idle deadline.
            if let Err(error) = memory_target(&controller, false) {
                crate::host_error!("恢复主窗口 WebView2 内存目标失败：{error}");
            }
        }
        let result = (|| unsafe {
            let mut current = Default::default();
            controller.IsVisible(&mut current)?;
            if current.as_bool() != visible {
                controller.SetIsVisible(visible)?;
            }
            Ok::<_, windows_core::Error>(())
        })();
        if let Err(error) = result {
            crate::host_error!("同步主窗口 WebView2 状态失败：{error}");
        }
        #[cfg(feature = "desktop-review")]
        observe(&app, &controller);
        if let Some(revision) = revision.filter(|_| !visible) {
            tauri::async_runtime::spawn(async move {
                tokio::time::sleep(IDLE_DELAY).await;
                lower_if_idle(&app, revision);
            });
        }
    });
}

fn lower_if_idle(app: &AppHandle, revision: u64) {
    let Some(window) = app.get_webview_window("main") else {
        return;
    };
    let Ok(hwnd) = window.hwnd() else { return };
    let handle = hwnd.0 as usize;
    let app = app.clone();
    let _ = window.with_webview(move |platform| {
        // Check both the generation and the HWND on the UI thread immediately
        // before COM. Repeated resize/focus events do not restart the deadline.
        if !app
            .state::<MainMemory>()
            .0
            .lock()
            .unwrap()
            .current(revision)
            || active(handle)
        {
            return;
        }
        let controller = platform.controller();
        if let Err(error) = memory_target(&controller, true) {
            crate::host_error!("降低主窗口 WebView2 内存目标失败：{error}");
        }
        #[cfg(feature = "desktop-review")]
        observe(&app, &controller);
    });
}

// Native readback for isolated review builds; no new production IPC command.
#[cfg(feature = "desktop-review")]
fn observe(app: &AppHandle, controller: &ICoreWebView2Controller) {
    if app.config().identifier != "dev.baofm.bshot.review"
        || std::env::var_os("BSHOT_DATA_DIR").is_none()
    {
        return;
    }
    let result = (|| unsafe {
        let mut visible = Default::default();
        controller.IsVisible(&mut visible)?;
        let core = controller.CoreWebView2()?;
        let level = if let Ok(memory) = core.cast::<ICoreWebView2_19>() {
            let mut level = COREWEBVIEW2_MEMORY_USAGE_TARGET_LEVEL_NORMAL;
            memory.MemoryUsageTargetLevel(&mut level)?;
            Some(level.0)
        } else {
            None
        };
        Ok::<_, windows_core::Error>(serde_json::json!({
            "visible": visible.as_bool(), "level": level,
            "revision": app.state::<MainMemory>().0.lock_unpoisoned().revision,
        }))
    })();
    if let Ok(value) = result {
        let path = app
            .state::<crate::state::AppState>()
            .data_dir
            .join("main-webview-memory.json");
        let _ = crate::storage::atomic_write(&path, value.to_string().as_bytes());
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn hidden_start_and_duplicate_events_keep_the_original_deadline() {
        let mut state = Visibility::default();
        let hidden = state.change(false).unwrap();
        for _ in 0..20 {
            assert_eq!(state.change(false), None);
        }
        assert!(state.current(hidden));
    }

    #[test]
    fn restore_invalidates_delayed_requests_even_after_hiding_again() {
        let mut state = Visibility::default();
        let first_hide = state.change(false).unwrap();
        state.change(true).unwrap();
        assert!(!state.current(first_hide));
        assert_eq!(state.change(true), None);
        let second_hide = state.change(false).unwrap();
        assert!(!state.current(first_hide));
        assert!(state.current(second_hide));
    }

    #[test]
    fn showing_then_hiding_before_ui_callbacks_cancels_the_old_deadline() {
        let mut state = Visibility::default();
        let old = state.change(false).unwrap();
        state.invalidate();
        assert!(!state.current(old));
        let new = state.change(false).unwrap();
        assert!(!state.current(old));
        assert!(state.current(new));
    }
}
