//! Suppress DWM's hide animation before freezing desktop pixels.
use crate::error::Result;
use tauri::AppHandle;
#[cfg(windows)]
use tauri::Manager;

pub struct Transitions {
    #[cfg(windows)]
    windows: Vec<(tauri::Window, i32)>,
}

impl Transitions {
    pub fn new(app: &AppHandle) -> Result<Self> {
        #[cfg(windows)]
        {
            use windows::Win32::Graphics::Dwm::{
                DWMWA_TRANSITIONS_FORCEDISABLED, DwmSetWindowAttribute,
            };
            let mut guard = Self { windows: vec![] };
            for label in ["main", "floating-ball"] {
                if let Some(window) = app.get_window(label) {
                    let hwnd = windows::Win32::Foundation::HWND(
                        window.hwnd().map_err(crate::error::Error::io)?.0,
                    );
                    // This DWM attribute is write-only. These host windows use
                    // the default (enabled) transitions outside a capture.
                    let previous = 0i32;
                    unsafe {
                        let disabled = 1i32;
                        DwmSetWindowAttribute(
                            hwnd,
                            DWMWA_TRANSITIONS_FORCEDISABLED,
                            std::ptr::from_ref(&disabled).cast(),
                            4,
                        )
                        .map_err(crate::error::Error::io)?;
                    }
                    guard.windows.push((window, previous));
                }
            }
            Ok(guard)
        }
        #[cfg(not(windows))]
        {
            let _ = app;
            Ok(Self {})
        }
    }
}

impl Drop for Transitions {
    fn drop(&mut self) {
        #[cfg(windows)]
        for (window, previous) in &self.windows {
            if let Ok(hwnd) = window.hwnd() {
                unsafe {
                    let _ = windows::Win32::Graphics::Dwm::DwmSetWindowAttribute(
                        windows::Win32::Foundation::HWND(hwnd.0),
                        windows::Win32::Graphics::Dwm::DWMWA_TRANSITIONS_FORCEDISABLED,
                        std::ptr::from_ref(previous).cast(),
                        4,
                    );
                }
            }
        }
    }
}

pub async fn flush(app: &AppHandle) -> Result<()> {
    // Run after queued window.hide calls, then wait for the compositor to apply
    // them. A fixed sleep alone can still capture a partially faded launcher.
    let (sender, receiver) = tokio::sync::oneshot::channel();
    app.run_on_main_thread(move || {
        #[cfg(windows)]
        let result =
            unsafe { windows::Win32::Graphics::Dwm::DwmFlush() }.map_err(crate::error::Error::io);
        #[cfg(not(windows))]
        let result = Ok(());
        let _ = sender.send(result);
    })
    .map_err(crate::error::Error::io)?;
    receiver.await.map_err(crate::error::Error::io)?
}
