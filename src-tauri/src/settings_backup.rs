use crate::sync_ext::MutexExt;
use crate::{
    state::{AppState, Settings},
    error::Result,
    translation,
};
use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Manager, Webview};

const MAX_BYTES: u64 = 1024 * 1024;
#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct WatermarkPreferences {
    style: crate::screenshot::document::WatermarkStyle,
    auto: bool,
    time_format: String,
}
#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Preferences {
    watermark: WatermarkPreferences,
    translation_target: String,
}
impl Preferences {
    fn validate(&self) -> Result<()> {
        if !self.watermark.style.valid()
            || !["date", "time", "iso"].contains(&self.watermark.time_format.as_str())
            || !translation::LANGUAGES.contains(&self.translation_target.as_str())
        {
            return Err("水印或翻译目标语言设置无效".into());
        }
        Ok(())
    }
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Backup {
    format: String,
    version: u32,
    app_version: String,
    created_at: i64,
    settings: Settings,
    preferences: Preferences,
    translation_engine: Option<String>,
}
impl Backup {
    fn validate_format(&self) -> Result<()> {
        if self.format != "bShot.settings" || self.version != 1 || self.app_version.len() > 128 {
            return Err("不支持此设置备份格式或版本".into());
        }
        if self.translation_engine.as_deref().is_some_and(|id| !crate::plugin_host::valid_id(id)) { return Err("翻译插件标识无效".into()); }
        self.preferences.validate()
    }
}
fn decode(bytes: &[u8]) -> Result<Backup> {
    if bytes.len() as u64 > MAX_BYTES {
        return Err("设置备份不能超过 1 MiB".into());
    }
    let value: Backup =
        serde_json::from_slice(bytes).map_err(|_| "设置备份格式无效，原设置未修改")?;
    value.validate_format()?;
    Ok(value)
}

fn prepare(app: &AppHandle, mut backup: Backup) -> Result<serde_json::Value> {
    backup.validate_format()?;
    let mut warnings = Vec::new();
    if crate::builtin_shortcuts::migrate_single_binding(&mut backup.settings) {
        warnings.push("内置快捷键现仅支持一组按键，备份中的每项操作将保留第一组按键。".into());
    }
    if !backup.settings.save.directory.is_empty()
        && backup.settings.save.existing_directory().is_none()
    {
        backup.settings.save.directory.clear();
        warnings
            .push("备份中的保存目录在本机不可用，恢复时将清除默认目录，可重新选择。".to_string());
    }
    let state = app.state::<AppState>();
    let _guard = state.settings_mutation.lock_unpoisoned();
    backup.translation_engine = translation::plugins::migrate_backup_id(backup.translation_engine);
    if !translation::plugins::backup_ready(&state.data_dir, backup.translation_engine.as_deref()) {
        warnings.push("本机缺少备份中的翻译插件或完整配置，恢复时将停用翻译，请安装并配置插件后重新选择。".into());
        backup.translation_engine = None;
    }
    crate::commands::validate_settings(&backup.settings, Some(&state.settings.lock_unpoisoned()))?;
    Ok(serde_json::json!({"backup":backup,"warnings":warnings}))
}

#[tauri::command]
pub async fn settings_backup(
    app: AppHandle,
    webview: Webview,
    action: String,
    preferences: Option<Preferences>,
    backup: Option<Backup>,
) -> Result<serde_json::Value> {
    crate::commands::main_only(&webview)?;
    match action.as_str() {
        "export" => {
            let preferences = preferences.ok_or("缺少本地偏好设置")?;
            preferences.validate()?;
            let handle = app.clone();
            let bytes = tauri::async_runtime::spawn_blocking(move || -> Result<Vec<u8>> {
                let state = handle.state::<AppState>();
                let _guard = state.settings_mutation.lock_unpoisoned();
                let mut settings = state.settings.lock_unpoisoned().clone();
                settings.start_at_login = crate::startup::enabled(&handle)?;
                let backup = Backup {
                    format: "bShot.settings".into(),
                    version: 1,
                    app_version: env!("CARGO_PKG_VERSION").into(),
                    created_at: chrono::Utc::now().timestamp_millis(),
                    settings,
                    preferences,
                    translation_engine: translation::plugins::default_engine(&state.data_dir)?,
                };
                serde_json::to_vec_pretty(&backup).map_err(crate::error::Error::io)
            })
            .await
            .map_err(crate::error::Error::io)??;
            if bytes.len() as u64 > MAX_BYTES {
                return Err("设置备份不能超过 1 MiB".into());
            }
            let file = rfd::AsyncFileDialog::new()
                .set_parent(&webview.window())
                .set_title("导出 bShot 设置")
                .set_file_name(format!(
                    "bShot-settings-{}.json",
                    chrono::Local::now().format("%Y%m%d")
                ))
                .add_filter("bShot 设置备份", &["json"])
                .save_file()
                .await;
            let Some(file) = file else {
                return Ok(serde_json::json!({"cancelled":true}));
            };
            let path = file.path().to_path_buf();
            let saved = path.to_string_lossy().into_owned();
            tauri::async_runtime::spawn_blocking(move || crate::storage::atomic_write(&path, &bytes))
                .await
                .map_err(crate::error::Error::io)??;
            Ok(serde_json::json!({"path":saved}))
        }
        "read" => {
            let file = rfd::AsyncFileDialog::new()
                .set_parent(&webview.window())
                .set_title("选择 bShot 设置备份")
                .add_filter("bShot 设置备份", &["json"])
                .pick_file()
                .await;
            let Some(file) = file else {
                return Ok(serde_json::json!({"cancelled":true}));
            };
            let path = file.path().to_path_buf();
            tauri::async_runtime::spawn_blocking(move || {
                if std::fs::metadata(&path)
                    .map_err(crate::error::Error::io)?
                    .len()
                    > MAX_BYTES
                {
                    return Err("设置备份不能超过 1 MiB".into());
                }
                prepare(
                    &app,
                    decode(&std::fs::read(&path).map_err(crate::error::Error::io)?)?,
                )
            })
            .await
            .map_err(crate::error::Error::io)?
        }
        "apply" => {
            let mut backup = backup.ok_or("缺少待恢复设置")?;
            backup.validate_format()?;
            crate::builtin_shortcuts::migrate_single_binding(&mut backup.settings);
            if !backup.settings.save.directory.is_empty()
                && backup.settings.save.existing_directory().is_none()
            {
                backup.settings.save.directory.clear();
            }
            tauri::async_runtime::spawn_blocking(move || {
                crate::commands::apply_settings(
                    &app,
                    backup.settings,
                    Some(backup.translation_engine),
                )
            })
            .await
            .map_err(crate::error::Error::io)??;
            Ok(serde_json::json!({"completed":true}))
        }
        _ => Err("未知备份操作".into()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn validates_backup_schema_version_and_preferences() {
        let prefs = serde_json::json!({"watermark":{"auto":true,"timeFormat":"iso","style":{"content":"review","position":"tile","opacity":30,"size":18,"spacing":20,"color":"#ffffff","outline":false,"family":"Arial"}},"translationTarget":"zh-CN"});
        let value = serde_json::json!({"format":"bShot.settings","version":1,"appVersion":"0.1.0","createdAt":0,"settings":Settings::default(),"preferences":prefs,"translationEngine":"google"});
        assert!(decode(&serde_json::to_vec(&value).unwrap()).is_ok());
        for (pointer, change) in [
            ("/version", serde_json::json!(2)),
            (
                "/preferences/watermark/style/opacity",
                serde_json::json!(900),
            ),
            (
                "/preferences/translationTarget",
                serde_json::json!("unknown"),
            ),
        ] {
            let mut bad = value.clone();
            *bad.pointer_mut(pointer).unwrap() = change;
            assert!(decode(&serde_json::to_vec(&bad).unwrap()).is_err());
        }
        let mut bad = value;
        bad["secret"] = serde_json::json!("not allowed");
        assert!(decode(&serde_json::to_vec(&bad).unwrap()).is_err());
        assert!(decode(&vec![b' '; MAX_BYTES as usize + 1]).is_err());
    }
}
