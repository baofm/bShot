#[cfg(test)]
use crate::sync_ext::MutexExt;
use crate::{screenshot::ScreenshotSettings, error::Result};
use serde::{Deserialize, Serialize};
use std::{
    path::PathBuf,
    sync::{Mutex, atomic::{AtomicBool, AtomicU64}},
};

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Theme {
    #[default]
    Light,
    Dark,
    System,
}

impl Theme {
    pub fn native(self) -> Option<tauri::Theme> {
        match self {
            Self::Light => Some(tauri::Theme::Light),
            Self::Dark => Some(tauri::Theme::Dark),
            Self::System => None,
        }
    }
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase", deny_unknown_fields)]
pub struct Settings {
    pub theme: Theme,
    pub start_at_login: bool,
    pub start_hidden: bool,
    pub restore_pins: bool,
    pub pin_auto_ocr: bool,
    pub confirm_pin_close: bool,
    pub save: crate::saving::SaveSettings,
    pub builtin_shortcuts: crate::builtin_shortcuts::Overrides,
    pub builtin_numpad_mixed: bool,
    pub screenshot: ScreenshotSettings,
    pub pin_shadow: crate::image_preview::shadow::PinShadow,
    pub capture_shortcut: String,
    pub screen_record_shortcut: String,
    pub pin_shortcut: String,
    pub clipboard_shortcut: String,
    pub restore_pin_shortcut: String,
    pub close_all_pins_shortcut: String,
    pub toggle_pins_shortcut: String,
    pub restore_pin_input_shortcut: String,
    pub color_shortcut: String,
    pub history_shortcut: String,
    pub open_file_shortcut: String,
    pub edit_clipboard_shortcut: String,
    pub show_main_shortcut: String,
}

impl Default for Settings {
    fn default() -> Self {
        Self {
            theme: Theme::default(),
            start_at_login: false,
            start_hidden: false,
            restore_pins: false,
            pin_auto_ocr: true,
            confirm_pin_close: true,
            save: Default::default(),
            builtin_shortcuts: Default::default(),
            builtin_numpad_mixed: true,
            screenshot: ScreenshotSettings::default(),
            pin_shadow: Default::default(),
            capture_shortcut: crate::platform::default_shortcut("Ctrl+Alt+A"),
            screen_record_shortcut: String::new(),
            pin_shortcut: crate::platform::default_shortcut("Ctrl+Alt+T"),
            clipboard_shortcut: crate::platform::default_shortcut("Ctrl+Alt+V"),
            restore_pin_shortcut: String::new(),
            close_all_pins_shortcut: crate::platform::default_shortcut("Ctrl+Alt+Shift+W"),
            toggle_pins_shortcut: String::new(),
            restore_pin_input_shortcut: String::new(),
            color_shortcut: String::new(),
            history_shortcut: String::new(),
            open_file_shortcut: String::new(),
            edit_clipboard_shortcut: String::new(),
            show_main_shortcut: String::new(),
        }
    }
}

pub struct AppState {
    pub data_dir: PathBuf,
    pub settings: Mutex<Settings>,
    pub settings_mutation: Mutex<()>,
    pub shortcut_errors: Mutex<Vec<String>>,
    pub recording_shortcut: AtomicBool,
    pub pin_ocr_generation: AtomicU64,
}

impl AppState {
    pub fn load(data_dir: PathBuf) -> Result<Self> {
        std::fs::create_dir_all(&data_dir).map_err(crate::error::Error::io)?;
        let path = data_dir.join("settings.json");
        let settings = match std::fs::read(&path) {
            Ok(bytes) => {
                let mut settings = serde_json::from_slice::<Settings>(&bytes)
                    .map_err(|e| crate::error::Error::io(format!("无法读取设置 {}：{e}", path.display())))?;
                let raw: serde_json::Value = serde_json::from_slice(&bytes).map_err(crate::error::Error::io)?;
                crate::builtin_shortcuts::migrate_single_binding(&mut settings);
                if raw.get("builtinNumpadMixed").is_none() { crate::builtin_shortcuts::migrate_legacy(&mut settings); }
                if raw.get("closeAllPinsShortcut").is_none() { crate::builtin_shortcuts::migrate_close_all_default(&mut settings); }
                crate::builtin_shortcuts::migrate_recording_default(&mut settings);
                crate::builtin_shortcuts::migrate_pin_shadow_default(&mut settings);
                // All legacy border widths predate the display-only shadow. Clear
                // those frames on upgrade; choices saved with pinShadow stay intact.
                if raw.get("pinShadow").is_none() {
                    settings.screenshot.border_width=0;
                }
                settings
            },
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => Settings::default(),
            Err(e) => return Err(crate::error::Error::io(e)),
        };
        settings.screenshot.validate()?;
        settings.pin_shadow.validate()?;
        crate::builtin_shortcuts::validate(&settings, Some(&settings))?;
        Ok(Self {
            data_dir,
            settings: Mutex::new(settings),
            settings_mutation: Mutex::new(()),
            shortcut_errors: Mutex::new(Vec::new()),
            recording_shortcut: AtomicBool::new(false),
            pin_ocr_generation: AtomicU64::new(0),
        })
    }
}

#[cfg(test)]
mod pin_auto_ocr_tests {
    use super::*;
    #[test]
    fn defaults_on_for_old_settings_and_preserves_disabled_choice() {
        let directory = tempfile::tempdir().unwrap();
        assert!(AppState::load(directory.path().into()).unwrap().settings.lock_unpoisoned().pin_auto_ocr);
        let path = directory.path().join("settings.json");
        std::fs::write(&path, b"{}").unwrap();
        assert!(AppState::load(directory.path().into()).unwrap().settings.lock_unpoisoned().pin_auto_ocr);
        std::fs::write(&path, br#"{"pinAutoOcr":false}"#).unwrap();
        let state = AppState::load(directory.path().into()).unwrap();
        let settings = state.settings.lock_unpoisoned();
        assert!(!settings.pin_auto_ocr);
        assert_eq!(serde_json::to_value(&*settings).unwrap()["pinAutoOcr"], false);
    }
}

#[cfg(test)]
mod pin_shadow_tests {
    use super::*;
    #[test]
    fn migrates_all_legacy_frames_once_and_preserves_new_border_choices() {
        let path=std::env::temp_dir().join(format!("bshot-shadow-{}",uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&path).unwrap();
        for (raw,border) in [
            (r#"{"screenshot":{"borderWidth":4}}"#,0),
            (r#"{"screenshot":{"borderWidth":2}}"#,0),
            (r#"{"screenshot":{"borderWidth":6}}"#,0),
            (r#"{"screenshot":{"borderWidth":6},"pinShadow":{}}"#,6),
            (r#"{"screenshot":{"borderWidth":4},"pinShadow":{"enabled":false}}"#,4),
        ] {
            std::fs::write(path.join("settings.json"),raw).unwrap();
            let state=AppState::load(path.clone()).unwrap();
            assert_eq!(state.settings.lock_unpoisoned().screenshot.border_width,border);
        }
        std::fs::write(path.join("settings.json"),r#"{"builtinNumpadMixed":true,"builtinShortcuts":{"pin.rotateLeft":["Y"]}}"#).unwrap();
        let state=AppState::load(path.clone()).unwrap();
        let settings=state.settings.lock_unpoisoned();
        assert_eq!(settings.builtin_shortcuts.get("pin.rotateLeft").unwrap(),&vec!["Y".to_string()]);
        assert!(settings.builtin_shortcuts.get("pin.shadow").unwrap().is_empty());
        drop(settings);
        std::fs::remove_dir_all(path).unwrap();
    }
}
