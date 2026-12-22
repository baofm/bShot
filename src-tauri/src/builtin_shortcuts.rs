#[cfg(test)]
use crate::sync_ext::MutexExt;
use crate::{state::Settings, error::Result};
use serde::Deserialize;
use std::{collections::BTreeMap, sync::LazyLock};

pub type Overrides = BTreeMap<String, Vec<String>>;
#[derive(Deserialize)]
pub struct Action {
    pub id: String,
    #[cfg(windows)]
    pub group: String,
    action: String,
    keys: Vec<String>,
    contexts: Vec<String>,
    #[serde(default)]
    kind: String,
    #[serde(default)]
    family: String,
    #[serde(default)]
    inherit: String,
}
#[derive(Deserialize)]
struct Catalog {
    actions: Vec<Action>,
}
static CATALOG: LazyLock<Catalog> = LazyLock::new(|| {
    let mut catalog: Catalog = serde_json::from_str(include_str!("../../src/builtin-shortcuts.json"))
        .expect("valid builtin shortcuts");
    if cfg!(target_os = "macos") {
        for action in &mut catalog.actions {
            for key in &mut action.keys {
                *key = match action.id.as_str() {
                    "annotation.redo" => "Shift+Super+Z".into(),
                    "annotation.clear" => "Alt+Shift+Super+Backspace".into(),
                    _ => crate::platform::default_shortcut(key),
                };
            }
        }
    }
    catalog
});
pub fn actions() -> &'static [Action] {
    &CATALOG.actions
}
pub fn keys<'a>(action: &'a Action, overrides: &'a Overrides) -> &'a [String] {
    overrides
        .get(&action.id)
        .or_else(|| overrides.get(&action.inherit))
        .unwrap_or(&action.keys)
}

// Keep the primary shortcut from old settings and backups, including disabled actions.
pub fn migrate_single_binding(settings: &mut Settings) -> bool {
    let mut changed = false;
    for keys in settings.builtin_shortcuts.values_mut() {
        if keys.len() > 1 {
            keys.truncate(1);
            changed = true;
        }
    }
    changed
}

// New default bindings must yield to keys the user already assigned.
pub fn migrate_recording_default(settings: &mut Settings) {
    if settings.builtin_shortcuts.contains_key("capture.record") { return; }
    let record = actions().iter().find(|a| a.id == "capture.record").unwrap();
    let occupied = actions().iter().any(|a| a.id != record.id
        && a.contexts.iter().any(|c| record.contexts.contains(c))
        && keys(a, &settings.builtin_shortcuts).iter().any(|key| key == "G"));
    if occupied { settings.builtin_shortcuts.insert(record.id.clone(), vec![]); }
}

pub fn migrate_pin_shadow_default(settings: &mut Settings) {
    if settings.builtin_shortcuts.contains_key("pin.shadow") { return; }
    let shadow=actions().iter().find(|action|action.id=="pin.shadow").unwrap();
    let occupied=actions().iter().any(|action|action.id!=shadow.id
        && action.contexts.iter().any(|context|shadow.contexts.contains(context))
        && keys(action,&settings.builtin_shortcuts).iter().any(|key|key=="Y"));
    if occupied {settings.builtin_shortcuts.insert(shadow.id.clone(),vec![]);}
}

pub fn migrate_close_all_default(settings: &mut Settings) {
    let Ok(candidate) = parse(&settings.close_all_pins_shortcut, "") else {
        return;
    };
    let candidate = candidate.normalized(settings.builtin_numpad_mixed);
    let occupied = [
        &settings.capture_shortcut,
        &settings.screen_record_shortcut,
        &settings.pin_shortcut,
        &settings.clipboard_shortcut,
        &settings.restore_pin_shortcut,
        &settings.toggle_pins_shortcut,
        &settings.restore_pin_input_shortcut,
        &settings.color_shortcut,
        &settings.history_shortcut,
        &settings.open_file_shortcut,
        &settings.edit_clipboard_shortcut,
        &settings.show_main_shortcut,
    ]
    .into_iter()
    .any(|key| {
        parse(key, "").is_ok_and(|key| key.normalized(settings.builtin_numpad_mixed) == candidate)
    }) || actions().iter().any(|action| {
        keys(action, &settings.builtin_shortcuts).iter().any(|key| {
            parse(key, &action.kind)
                .is_ok_and(|key| key.normalized(settings.builtin_numpad_mixed) == candidate)
        })
    });
    if occupied {
        settings.close_all_pins_shortcut.clear();
    }
}

// Earlier editable bindings used separate contexts and distinguished the keypad.
// Preserve explicit choices when loading that format; new defaults yield to them.
pub fn migrate_legacy(settings: &mut Settings) {
    if settings.builtin_shortcuts.is_empty() {
        return;
    }
    settings.builtin_numpad_mixed = false;
    for action in actions() {
        if settings.builtin_shortcuts.contains_key(&action.id) {
            continue;
        }
        let available = action
            .keys
            .iter()
            .filter(|key| {
                let chord = parse(key, &action.kind).ok();
                !actions().iter().any(|other| {
                    other.id != action.id
                        && (action.family.is_empty() || action.family != other.family)
                        && action
                            .contexts
                            .iter()
                            .any(|context| other.contexts.contains(context))
                        && settings
                            .builtin_shortcuts
                            .get(&other.id)
                            .is_some_and(|keys| {
                                keys.iter().any(|key| parse(key, &other.kind).ok() == chord)
                            })
                })
            })
            .cloned()
            .collect::<Vec<_>>();
        // Older child actions kept independent defaults. Only pin those
        // defaults after checking for conflicts with explicit legacy choices.
        if available != action.keys || settings.builtin_shortcuts.contains_key(&action.inherit) {
            settings
                .builtin_shortcuts
                .insert(action.id.clone(), available);
        }
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Chord {
    pub modifiers: u8,
    pub vk: u32,
    pub extended: Option<bool>,
}
impl Chord {
    #[cfg(target_os = "macos")]
    pub fn is_held(&self) -> bool { crate::platform::macos::key_held(self.vk, self.modifiers) }
    #[cfg(windows)]
    pub fn is_held(&self) -> bool {
        use windows::Win32::UI::Input::KeyboardAndMouse::GetAsyncKeyState;
        let down = |vk: u32| unsafe { GetAsyncKeyState(vk as i32) } < 0;
        let mods = u8::from(down(0x11))
            | (u8::from(down(0x12)) << 1)
            | (u8::from(down(0x10)) << 2)
            | (u8::from(down(0x5b) || down(0x5c)) << 3);
        mods == self.modifiers && (self.vk == 0 || down(self.vk))
    }
    pub fn normalized(mut self, mixed: bool) -> Self {
        if mixed {
            self.vk = match self.vk {
                0x60..=0x69 => self.vk - 0x60 + 0x30,
                0x6b => 0xbb,
                0x6d => 0xbd,
                0x6e => 0xbe,
                0x6f => 0xbf,
                value => value,
            };
            if self.vk == 0x0d {
                self.extended = None;
            }
        }
        self
    }
}
// Shared with the Windows scroll hook: Ctrl, Alt, Shift, Super.
pub fn parse(value: &str, kind: &str) -> Result<Chord> {
    if value.is_empty() || value.len() > 64 {
        return Err("快捷键不能为空或超过 64 字节".into());
    }
    let mut modifiers = 0u8;
    let mut key = None;
    for part in value.split('+') {
        let bit = match part {
            "Ctrl" | "Control" => 1,
            "Alt" => 2,
            "Shift" => 4,
            "Super" | "Meta" => 8,
            _ => 0,
        };
        if bit != 0 {
            if modifiers & bit != 0 || key.is_some() {
                return Err("快捷键修饰键无效".into());
            }
            modifiers |= bit;
        } else if key.replace(part).is_some() {
            return Err("每组快捷键只能包含一个主键".into());
        }
    }
    let Some(key) = key else {
        return if kind != "wheel" && modifiers != 0 {
            Ok(Chord {
                modifiers,
                vk: 0,
                extended: None,
            })
        } else {
            Err("请设置一个主键".into())
        };
    };
    if kind == "wheel" {
        return if key == "Wheel" {
            Ok(Chord {
                modifiers,
                vk: 0x100,
                extended: None,
            })
        } else {
            Err("滚轮操作请使用滚轮或修饰键加滚轮".into())
        };
    }
    let (vk, extended) = match key {
        "Enter" => (0x0d, Some(false)),
        "NumpadEnter" => (0x0d, Some(true)),
        "Escape" => (0x1b, None),
        "Space" => (0x20, None),
        "Tab" => (0x09, None),
        "Backspace" => (0x08, None),
        "Delete" => (0x2e, None),
        "Insert" => (0x2d, None),
        "Home" => (0x24, None),
        "End" => (0x23, None),
        "PageUp" => (0x21, None),
        "PageDown" => (0x22, None),
        "ArrowLeft" => (0x25, None),
        "ArrowUp" => (0x26, None),
        "ArrowRight" => (0x27, None),
        "ArrowDown" => (0x28, None),
        "ContextMenu" => (0x5d, None),
        "PrintScreen" => (0x2c, None),
        "Pause" => (0x13, None),
        "CapsLock" => (0x14, None),
        "NumLock" => (0x90, None),
        "ScrollLock" => (0x91, None),
        "Semicolon" => (0xba, None),
        "Equal" => (0xbb, None),
        "Comma" => (0xbc, None),
        "Minus" => (0xbd, None),
        "Period" => (0xbe, None),
        "Slash" => (0xbf, None),
        "Backquote" => (0xc0, None),
        "BracketLeft" => (0xdb, None),
        "Backslash" => (0xdc, None),
        "BracketRight" => (0xdd, None),
        "Quote" => (0xde, None),
        "NumpadMultiply" => (0x6a, None),
        "NumpadAdd" => (0x6b, None),
        "NumpadSubtract" => (0x6d, None),
        "NumpadDecimal" => (0x6e, None),
        "NumpadDivide" => (0x6f, None),
        key if key.len() == 1 && key.as_bytes()[0].is_ascii_alphanumeric() => {
            (u32::from(key.as_bytes()[0].to_ascii_uppercase()), None)
        }
        key if key
            .strip_prefix('F')
            .and_then(|n| n.parse::<u32>().ok())
            .is_some_and(|n| (1..=24).contains(&n)) =>
        {
            (0x6f + key[1..].parse::<u32>().unwrap(), None)
        }
        key if key.starts_with("Numpad")
            && key.len() == 7
            && key.as_bytes()[6].is_ascii_digit() =>
        {
            (0x60 + u32::from(key.as_bytes()[6] - b'0'), None)
        }
        _ => return Err(format!("不支持的快捷键：{key}").into()),
    };
    Ok(Chord {
        modifiers,
        vk,
        extended,
    })
}
pub fn validate(settings: &Settings, previous: Option<&Settings>) -> Result<()> {
    for id in settings.builtin_shortcuts.keys() {
        if !actions().iter().any(|action| &action.id == id) {
            return Err(format!("未知内置快捷键：{id}").into());
        }
    }
    let globals = |settings: &Settings| {
        [
            &settings.capture_shortcut,
            &settings.screen_record_shortcut,
            &settings.pin_shortcut,
            &settings.clipboard_shortcut,
            &settings.restore_pin_shortcut,
            &settings.close_all_pins_shortcut,
            &settings.toggle_pins_shortcut,
            &settings.restore_pin_input_shortcut,
            &settings.color_shortcut,
            &settings.history_shortcut,
            &settings.open_file_shortcut,
            &settings.edit_clipboard_shortcut,
            &settings.show_main_shortcut,
        ]
        .into_iter()
        .filter(|value| !value.is_empty())
        .filter_map(|value| {
            parse(value, "")
                .ok()
                .map(|chord| chord.normalized(settings.builtin_numpad_mixed))
        })
        .collect::<Vec<_>>()
    };
    let mut assigned: Vec<(&Action, Chord)> = vec![];
    for action in actions() {
        let bindings = keys(action, &settings.builtin_shortcuts);
        if bindings.len() > 1 {
            return Err(format!("{}只能设置一组按键", action.action).into());
        }
        for value in bindings {
            let chord = parse(value, &action.kind)
                .map_err(|error| crate::error::Error::io(format!("{}：{error}", action.action)))?
                .normalized(settings.builtin_numpad_mixed);
            // Old versions allowed globals to shadow built-in defaults. Keep those
            // existing pairs readable and editable; reject newly introduced conflicts.
            let existing = previous.is_some_and(|old| {
                globals(old).contains(&chord)
                    && keys(action, &old.builtin_shortcuts).iter().any(|key| {
                        parse(key, &action.kind)
                            .ok()
                            .map(|chord| chord.normalized(old.builtin_numpad_mixed))
                            .as_ref()
                            == Some(&chord)
                    })
            });
            if globals(settings).contains(&chord) && !existing {
                return Err(format!("{}的按键 {value} 与全局快捷键冲突", action.action).into());
            }
            for (other, used) in &assigned {
                if used != &chord {
                    continue;
                }
                if other.id == action.id {
                    return Err(format!("{}的按键重复", action.action).into());
                }
                if !action.family.is_empty() && action.family == other.family {
                    continue;
                }
                if action
                    .contexts
                    .iter()
                    .any(|context| other.contexts.contains(context))
                {
                    return Err(format!(
                        "{value} 在同一场景中同时用于“{}”和“{}”",
                        other.action, action.action
                    ).into());
                }
            }
            assigned.push((action, chord));
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::platform::default_shortcut;
    #[test]
    fn old_settings_keep_primary_bindings_and_disabled_actions_on_load() {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("settings.json");
        std::fs::write(&path, r#"{"builtinNumpadMixed":true,"builtinShortcuts":{"capture.copy":["F6","G"],"capture.cancel":["F10","F11"],"pin.copy":[],"pin.rotateLeft":["2","Y"]}}"#).unwrap();
        let state = crate::state::AppState::load(directory.path().into()).unwrap();
        let mut settings = state.settings.lock_unpoisoned().clone();
        assert_eq!(settings.builtin_shortcuts["capture.copy"], ["F6"]);
        assert_eq!(settings.builtin_shortcuts["capture.cancel"], ["F10"]);
        assert!(settings.builtin_shortcuts["pin.copy"].is_empty());
        assert_eq!(settings.builtin_shortcuts["pin.rotateLeft"], ["2"]);
        assert!(!settings.builtin_shortcuts.contains_key("capture.record"));
        assert!(!settings.builtin_shortcuts.contains_key("pin.shadow"));
        let inherited = actions().iter().find(|action| action.id == "scroll.copy").unwrap();
        assert_eq!(keys(inherited, &settings.builtin_shortcuts), ["F6"]);
        assert!(!migrate_single_binding(&mut settings));
        std::fs::write(&path, serde_json::to_vec(&settings).unwrap()).unwrap();
        let reloaded = crate::state::AppState::load(directory.path().into()).unwrap();
        assert_eq!(reloaded.settings.lock_unpoisoned().builtin_shortcuts, settings.builtin_shortcuts);
    }
    #[test]
    fn reject_secondary_bindings_on_save() {
        assert!(actions().iter().all(|action| action.keys.len() <= 1));
        let mut settings = Settings::default();
        settings.builtin_shortcuts.insert("capture.copy".into(), vec!["F6".into(), "F7".into()]);
        assert!(validate(&settings, None).unwrap_err().message.contains("只能设置一组按键"));
        assert!(migrate_single_binding(&mut settings));
        validate(&settings, None).unwrap();
    }
    #[test]
    fn close_all_default_yields_to_existing_global_and_builtin_bindings() {
        let mut settings = Settings::default();
        migrate_close_all_default(&mut settings);
        assert_eq!(settings.close_all_pins_shortcut, default_shortcut("Ctrl+Alt+Shift+W"));
        settings.history_shortcut = settings.close_all_pins_shortcut.replace("Ctrl", "Control");
        migrate_close_all_default(&mut settings);
        assert!(settings.close_all_pins_shortcut.is_empty());
        assert_eq!(settings.history_shortcut, default_shortcut("Ctrl+Alt+Shift+W").replace("Ctrl", "Control"));
        let mut settings = Settings::default();
        settings
            .builtin_shortcuts
            .insert("pin.close".into(), vec![default_shortcut("Ctrl+Alt+Shift+W")]);
        assert!(validate(&settings, None).is_err());
        migrate_close_all_default(&mut settings);
        validate(&settings, None).unwrap();
        assert!(settings.close_all_pins_shortcut.is_empty());
        assert_eq!(
            settings.builtin_shortcuts["pin.close"],
            [default_shortcut("Ctrl+Alt+Shift+W")]
        );
    }
    #[test]
    fn defaults_and_legacy_settings_remain_valid() {
        let settings: Settings = serde_json::from_str("{}").unwrap();
        assert!(settings.builtin_shortcuts.is_empty());
        validate(&settings, None).unwrap();
        let ids = actions()
            .iter()
            .map(|action| &action.id)
            .collect::<std::collections::BTreeSet<_>>();
        assert_eq!(ids.len(), actions().len());
    }
    #[test]
    fn recording_default_yields_to_existing_selection_binding() {
        let mut settings=Settings::default();
        settings.builtin_shortcuts.insert("capture.copy".into(),vec!["G".into()]);
        migrate_recording_default(&mut settings);
        assert_eq!(settings.builtin_shortcuts.get("capture.record"),Some(&vec![]));
        validate(&settings,Some(&settings)).unwrap();
    }
    #[test]
    fn reject_overlapping_actions_but_allow_separate_contexts_and_clear() {
        let mut settings = Settings::default();
        settings
            .builtin_shortcuts
            .insert("capture.copy".into(), vec!["F6".into()]);
        settings
            .builtin_shortcuts
            .insert("pin.copy".into(), vec!["F6".into()]);
        validate(&settings, None).unwrap();
        settings
            .builtin_shortcuts
            .insert("annotation.undo".into(), vec!["F6".into()]);
        assert!(validate(&settings, None).is_err());
        settings
            .builtin_shortcuts
            .insert("annotation.undo".into(), vec![]);
        validate(&settings, None).unwrap();
        settings
            .builtin_shortcuts
            .insert("scroll.copy".into(), vec![settings.capture_shortcut.clone()]);
        assert!(validate(&settings, None).is_err());
    }
    #[test]
    fn validate_key_grammar_and_distinguish_keypad() {
        assert_ne!(
            parse("Enter", "").unwrap(),
            parse("NumpadEnter", "").unwrap()
        );
        assert_ne!(parse("1", "").unwrap(), parse("Numpad1", "").unwrap());
        assert!(parse("Ctrl+Alt", "drag").is_ok());
        assert!(parse("Ctrl+Wheel", "wheel").is_ok());
        for key in ["", "F25", "A+B", "Ctrl+Ctrl+A", "NoSuchKey", "Ctrl+Wheel"] {
            assert!(parse(key, "").is_err(), "{key}");
        }
    }
    #[test]
    fn legacy_global_overlap_does_not_block_loading_or_unrelated_saves() {
        let old = Settings {
            capture_shortcut: default_shortcut("Ctrl+C"),
            ..Settings::default()
        };
        validate(&old, Some(&old)).unwrap();
        let mut next = old.clone();
        next.builtin_shortcuts
            .insert("pin.reset".into(), vec!["F6".into()]);
        validate(&next, Some(&old)).unwrap();
        next.pin_shortcut = default_shortcut("Ctrl+Z");
        assert!(validate(&next, Some(&old)).is_err());
    }
    #[test]
    fn inheritance_modifiers_and_keypad_mixing() {
        let mut settings = Settings::default();
        settings
            .builtin_shortcuts
            .insert("capture.copy".into(), vec!["F6".into()]);
        let copy = actions()
            .iter()
            .find(|action| action.id == "scroll.copy")
            .unwrap();
        assert_eq!(keys(copy, &settings.builtin_shortcuts), ["F6"]);
        settings
            .builtin_shortcuts
            .insert("scroll.copy".into(), vec![]);
        assert!(keys(copy, &settings.builtin_shortcuts).is_empty());
        assert!(parse("Ctrl+Alt", "").is_ok());
        settings
            .builtin_shortcuts
            .insert("pin.rotateLeft".into(), vec!["Numpad1".into()]);
        assert!(validate(&settings, None).is_err());
        settings.builtin_numpad_mixed = false;
        validate(&settings, None).unwrap();
        for (main, pad) in [
            ("Enter", "NumpadEnter"),
            ("1", "Numpad1"),
            ("Equal", "NumpadAdd"),
        ] {
            assert_eq!(
                parse(main, "").unwrap().normalized(true),
                parse(pad, "").unwrap().normalized(true)
            );
        }
    }
    #[test]
    fn legacy_inherited_defaults_yield_to_explicit_keys_on_startup() {
        let dir = tempfile::tempdir().unwrap();
        std::fs::write(
            dir.path().join("settings.json"),
            br#"{"builtinShortcuts":{"capture.copy":["F6"],"scroll.auto":["Enter"]}}"#,
        )
        .unwrap();
        let app = crate::state::AppState::load(dir.path().to_path_buf()).unwrap();
        let settings = app.settings.lock_unpoisoned();
        assert_eq!(settings.builtin_shortcuts["scroll.auto"], ["Enter"]);
        assert!(settings.builtin_shortcuts["scroll.copy"].is_empty());
        assert_eq!(settings.builtin_shortcuts["capture.copy"], ["F6"]);
        assert_eq!(settings.builtin_shortcuts["pin.copy"], [default_shortcut("Ctrl+C")]);
    }
    #[test]
    fn migrate_keeps_legacy_overrides_and_independent_contexts() {
        let mut settings = Settings::default();
        settings
            .builtin_shortcuts
            .insert("capture.copy".into(), vec!["F6".into()]);
        settings
            .builtin_shortcuts
            .insert("scroll.pause".into(), vec!["L".into()]);
        settings
            .builtin_shortcuts
            .insert("pin.reset".into(), vec!["1".into()]);
        migrate_legacy(&mut settings);
        validate(&settings, Some(&settings)).unwrap();
        assert!(!settings.builtin_numpad_mixed);
        assert_eq!(settings.builtin_shortcuts["capture.copy"], ["F6"]);
        assert_eq!(settings.builtin_shortcuts["pin.copy"], [default_shortcut("Ctrl+C")]);
        assert!(settings.builtin_shortcuts["scroll.toggle"].is_empty());
        assert!(settings.builtin_shortcuts["pin.rotateRight"].is_empty());
    }
}
