//! Capture policy and editable screenshot history settings.
use crate::sync_ext::MutexExt;
use crate::{state::AppState, error::Result};
use serde::{Deserialize, Serialize};
use std::sync::atomic::{AtomicU64, Ordering};
use tauri::{AppHandle, Manager};
static CAPTURE_GENERATION: AtomicU64 = AtomicU64::new(0);

pub mod capture_visibility;
pub mod appearance;
pub mod desktop;
pub(crate) mod document;
pub mod editor;
pub mod history_batch;
pub mod collage;
mod history;
pub mod ocr;
#[cfg(any(windows, test))]
pub(crate) mod pixels;
pub mod scroll;
#[cfg(windows)]
pub mod scroll_keys;
pub mod windows;
pub use editor::ScreenshotState;

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase", deny_unknown_fields)]
pub struct ScreenshotSettings {
    pub enabled: bool,
    pub window_snapping: bool,
    pub border_width: u32,
    pub history_enabled: bool,
    pub history_limit: u32,
    pub history_max_mb: u32,
}

impl Default for ScreenshotSettings {
    fn default() -> Self {
        Self {
            enabled: true,
            window_snapping: true,
            border_width: 0,
            history_enabled: true,
            history_limit: 100,
            history_max_mb: 256,
        }
    }
}

impl ScreenshotSettings {
    pub fn validate(&self) -> Result<()> {
        if self.border_width > 8 {
            return Err("截图边框宽度应为 0–8 px，0 表示不添加边框".into());
        }
        if !(1..=1000).contains(&self.history_limit) {
            return Err("截图历史保留条数应为 1–1000".into());
        }
        if !(16..=2048).contains(&self.history_max_mb) {
            return Err("截图历史容量应为 16–2048 MiB".into());
        }
        Ok(())
    }
}

pub fn enabled(app: &AppHandle) -> bool {
    app.state::<AppState>()
        .settings
        .lock()
        .unwrap()
        .screenshot
        .enabled
}

pub fn require_enabled(app: &AppHandle) -> Result<()> {
    if enabled(app) {
        Ok(())
    } else {
        Err("bShot 截图已关闭，请在设置中启用".into())
    }
}

pub fn settings_changed(app: &AppHandle) {
    crate::screen_selection::prepare_frozen_window(app);
    if !enabled(app) {
        CAPTURE_GENERATION.fetch_add(1, Ordering::SeqCst);
        crate::screen_selection::cancel_host(app);
    }
    let app = app.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<ScreenshotState>();
        let _guard = state.history_mutation.lock_unpoisoned();
        let settings = app
            .state::<AppState>()
            .settings
            .lock()
            .unwrap()
            .screenshot
            .clone();
        if let Err(error) = history::cleanup(
            &app.state::<AppState>().data_dir.join("screenshots"),
            &settings,
        ) {
            crate::host_error!("截图历史清理失败：{error}");
            use tauri::Emitter;
            let _ = app.emit_to(
                "main",
                "input-error",
                format!("截图设置已保存，但历史清理失败：{error}"),
            );
        }
    });
}

pub fn capture_generation() -> u64 {
    CAPTURE_GENERATION.load(Ordering::SeqCst)
}
pub fn require_generation(app: &AppHandle, generation: u64) -> Result<()> {
    require_enabled(app)?;
    if generation != capture_generation() {
        return Err("截图已取消，请重新开始".into());
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn old_configuration_defaults_to_existing_capture_behavior() {
        let settings: crate::state::Settings = serde_json::from_str("{}").unwrap();
        assert_eq!(settings.screenshot, ScreenshotSettings::default());
        let disabled: ScreenshotSettings = serde_json::from_str(r#"{"enabled":false}"#).unwrap();
        assert!(!disabled.enabled);
        assert_eq!(disabled.border_width, 0);
        assert_eq!(disabled.history_limit, 100);
        assert!(serde_json::from_str::<ScreenshotSettings>(r#"{"unknown":true}"#).is_err());
    }
    #[test]
    fn history_configuration_rejects_unbounded_storage() {
        for settings in [
            ScreenshotSettings {
                history_limit: 0,
                ..Default::default()
            },
            ScreenshotSettings {
                history_limit: 1001,
                ..Default::default()
            },
            ScreenshotSettings {
                history_max_mb: 15,
                ..Default::default()
            },
            ScreenshotSettings {
                history_max_mb: 2049,
                ..Default::default()
            },
        ] {
            assert!(settings.validate().is_err());
        }
        assert!(ScreenshotSettings::default().validate().is_ok());
    }
}
