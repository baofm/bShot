use crate::error::Result;
use tauri::{AppHandle, Manager};
use std::sync::{Arc, atomic::{AtomicU64, Ordering}};

#[cfg(windows)]
pub(crate) mod main_memory;

/// Keep a small popup warm for rapid reuse, then dispose of its hidden WebView.
/// The generation also cancels retirement while a reused popup is still loading.
#[derive(Default)]
pub(crate) struct IdlePopup(Arc<AtomicU64>);

impl IdlePopup {
    pub fn activate(&self) {
        self.0.fetch_add(1, Ordering::Relaxed);
    }

    pub fn retire(&self, window: &tauri::WebviewWindow) {
        set_webview_active(window, false);
        let generation = self.0.fetch_add(1, Ordering::Relaxed).wrapping_add(1);
        let serial = self.0.clone();
        let app = window.app_handle().clone();
        let label = window.label().to_owned();
        tauri::async_runtime::spawn(async move {
            tokio::time::sleep(std::time::Duration::from_secs(5)).await;
            let handle = app.clone();
            let _ = app.run_on_main_thread(move || {
                if serial.load(Ordering::Relaxed) != generation { return; }
                if let Some(window) = handle.get_webview_window(&label)
                    && !window.is_visible().unwrap_or(true) {
                        let _ = window.destroy();
                    }
            });
        });
    }
}

pub(crate) fn set_webview_active(window: &tauri::WebviewWindow, active: bool) {
    #[cfg(not(windows))]
    let _ = (window, active);
    #[cfg(windows)]
    let _ = window.with_webview(move |platform| {
        use webview2_com::Microsoft::Web::WebView2::Win32::{
            COREWEBVIEW2_MEMORY_USAGE_TARGET_LEVEL_LOW,
            COREWEBVIEW2_MEMORY_USAGE_TARGET_LEVEL_NORMAL, ICoreWebView2_19,
        };
        use windows_core::Interface;
        unsafe {
            let controller = platform.controller();
            // Hiding the native owner alone leaves WebView2 marked visible,
            // retaining compositor resources even while the app is in the tray.
            let _ = controller.SetIsVisible(active);
            if let Ok(core) = controller.CoreWebView2()
                && let Ok(core) = core.cast::<ICoreWebView2_19>() {
                    // Keep IPC/scripts running; a suspended main window could
                    // not finish an in-flight screenshot or settings command.
                    let _ = core.SetMemoryUsageTargetLevel(if active {
                        COREWEBVIEW2_MEMORY_USAGE_TARGET_LEVEL_NORMAL
                    } else {
                        COREWEBVIEW2_MEMORY_USAGE_TARGET_LEVEL_LOW
                    });
                }
        }
    });
}

/// A hidden macOS window can become key while its WebView is not the first
/// responder. Focus both when bringing an interactive window to the front.
pub(crate) fn focus(window: &tauri::WebviewWindow) -> Result<()> {
    window.set_focus().map_err(crate::error::Error::io)?;
    #[cfg(target_os = "macos")]
    window.as_ref().set_focus().map_err(crate::error::Error::io)?;
    Ok(())
}

pub fn show(app: &AppHandle) -> Result<()> {
    let window = app.get_webview_window("main").ok_or("主窗口不存在")?;
    #[cfg(windows)]
    main_memory::will_show(app);
    window.unminimize().map_err(crate::error::Error::io)?;
    window.show().map_err(crate::error::Error::io)?;
    #[cfg(windows)]
    main_memory::refresh(app);
    focus(&window)
}

pub fn hide(app: &AppHandle) -> Result<()> {
    let window = app.get_webview_window("main").ok_or("主窗口不存在")?;
    window.hide().map_err(crate::error::Error::io)?;
    #[cfg(windows)]
    main_memory::refresh(app);
    Ok(())
}
