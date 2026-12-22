//! The plugin owns its HTML; a trusted shell gives it only its own settings.
use super::*;
use serde_json::Value;
use tauri::{WebviewUrl, WebviewWindowBuilder};

const PREFIX: &str = "ocr-plugin-settings-";
const MAX_SETTINGS: usize = 64 * 1024;

pub(super) fn window_label(id: &str) -> String {
    format!("{PREFIX}{id}")
}

fn window_plugin(label: &str) -> Result<&str> {
    let id = label.strip_prefix(PREFIX).ok_or("此窗口不能访问插件设置")?;
    if !valid_id(id) {
        return Err("插件设置窗口标识无效".into());
    }
    Ok(id)
}

fn validate_values(values: &Value) -> Result<()> {
    if !values.is_object()
        || serde_json::to_vec(values).map_err(crate::error::Error::io)?.len() > MAX_SETTINGS
    {
        return Err("插件设置必须是 JSON 对象，且不能超过 64 KiB".into());
    }
    Ok(())
}

impl Store {
    pub(super) fn plugin_settings(&self, id: &str) -> Result<Value> {
        if !valid_id(id) {
            return Err("OCR 插件标识无效".into());
        }
        let path = self.root.join("plugin-settings").join(format!("{id}.json"));
        if !path.try_exists().map_err(crate::error::Error::io)? {
            return Ok(serde_json::json!({}));
        }
        let values = serde_json::from_slice(&read_limited(&path, MAX_SETTINGS as u64)?)
            .map_err(|_| "插件设置文件无效")?;
        validate_values(&values)?;
        Ok(values)
    }

    pub(super) fn save_plugin_settings(&self, id: &str, values: &Value) -> Result<()> {
        let (_, manifest) = self.load(id)?;
        if manifest.settings.is_none() {
            return Err("此插件未提供设置页".into());
        }
        validate_values(values)?;
        if id == builtin::ID { models::validate_settings(self, values)?; }
        let directory = self.root.join("plugin-settings");
        fs::create_dir_all(&directory).map_err(crate::error::Error::io)?;
        storage::atomic_write(
            &directory.join(format!("{id}.json")),
            &serde_json::to_vec(values).map_err(crate::error::Error::io)?,
        )
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Page {
    name: String,
    version: String,
    url_path: String,
    values: Value,
}

#[tauri::command]
pub async fn open_ocr_plugin_settings(app: AppHandle, webview: Webview, id: String) -> Result<()> {
    crate::commands::main_only(&webview)?;
    let plugin_id = id.clone();
    let manifest = tauri::async_runtime::spawn_blocking(move || -> Result<_> {
        let _mutation = MUTATION.lock().map_err(|_| "OCR 插件管理器不可用")?;
        Ok(store()?.load(&plugin_id)?.1)
    })
    .await
    .map_err(crate::error::Error::io)??;
    if manifest.settings.is_none() {
        return Err("此插件未提供设置页，请安装包含设置页的新版插件".into());
    }
    let label = window_label(&id);
    if let Some(window) = app.get_webview_window(&label) {
        // A hidden window is still preparing its settings and first frame.
        if !window.is_visible().map_err(crate::error::Error::io)? { return Ok(()); }
        window.unminimize().map_err(crate::error::Error::io)?;
        return crate::windows::focus(&window);
    }
    WebviewWindowBuilder::new(
        &app,
        &label,
        WebviewUrl::App("index.html?window=ocr-plugin-settings".into()),
    )
    .title(format!("{} 设置 · bShot", manifest.name))
    .inner_size(600.0, if id == builtin::ID { 660.0 } else { 490.0 })
    .min_inner_size(420.0, 360.0)
    .visible(false)
    .focused(false)
    .center()
    .shadow(false)
    .disable_drag_drop_handler()
    .build()
    .map_err(crate::error::Error::io)?;
    Ok(())
}

#[tauri::command]
pub async fn get_ocr_plugin_settings(webview: Webview) -> Result<Page> {
    let id = window_plugin(webview.label())?.to_string();
    tauri::async_runtime::spawn_blocking(move || {
        let _mutation = MUTATION.lock().map_err(|_| "OCR 插件管理器不可用")?;
        let store = store()?;
        let (_, manifest) = store.load(&id)?;
        if manifest.settings.is_none() {
            return Err("此插件未提供设置页".into());
        }
        Ok(Page {
            name: manifest.name,
            version: manifest.version,
            url_path: id.clone(),
            values: store.plugin_settings(&id)?,
        })
    })
    .await
    .map_err(crate::error::Error::io)?
}

pub fn page_response(
    label: &str,
    request: tauri::http::Request<Vec<u8>>,
) -> tauri::http::Response<Vec<u8>> {
    let result = (|| -> Result<Vec<u8>> {
        let id = window_plugin(label)?;
        if request.method() != tauri::http::Method::GET || request.uri().path() != format!("/{id}")
        {
            return Err("无效的插件设置页请求".into());
        }
        let _mutation = MUTATION.lock().map_err(|_| "OCR 插件管理器不可用")?;
        let (directory, manifest) = store()?.load(id)?;
        let settings = manifest.settings.ok_or("此插件未提供设置页")?;
        read_limited(&checked_file(&directory, &settings.page)?, 512 * 1024)
    })();
    crate::plugin_host::html_response(result)
}

#[tauri::command]
pub async fn save_ocr_plugin_settings(
    app: AppHandle,
    webview: Webview,
    values: Value,
) -> Result<()> {
    // The caller cannot supply a plugin id: it is bound to its native window.
    let id = window_plugin(webview.label())?.to_owned();
    validate_values(&values)?;
    change(app, move |store| store.save_plugin_settings(&id, &values)).await?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn only_settings_windows_can_select_their_own_plugin() {
        assert_eq!(
            window_plugin("ocr-plugin-settings-paddle-ocr").unwrap(),
            "paddle-ocr"
        );
        for label in [
            "main",
            "screenshot-ocr-123",
            "ocr-plugin-settings-../escape",
            "ocr-plugin-settings-",
        ] {
            assert!(window_plugin(label).is_err());
        }
        let request = || {
            tauri::http::Request::builder()
                .uri("http://ocr-settings.localhost/other-plugin")
                .body(Vec::new())
                .unwrap()
        };
        assert_eq!(page_response("main", request()).status(), 403);
        assert_eq!(
            page_response("ocr-plugin-settings-paddle-ocr", request()).status(),
            403
        );
    }
    #[test]
    fn settings_are_separate_persistent_and_size_limited() {
        let root = tempfile::tempdir().unwrap();
        let source = root.path().join("package");
        let mut manifest = super::super::tests::package(&source);
        fs::write(
            source.join("settings.html"),
            "<!doctype html><title>设置</title>",
        )
        .unwrap();
        manifest.files.push("settings.html".into());
        manifest.settings = Some(bshot_ocr_plugin_api::SettingsPage {
            page: "settings.html".into(),
        });
        super::super::tests::write_manifest(&source, &manifest);
        let store = super::super::tests::test_store(root.path());
        store.install(&source).unwrap();
        assert_eq!(
            store.plugin_settings(&manifest.id).unwrap(),
            serde_json::json!({})
        );
        let values = serde_json::json!({"threads":2,"endpoint":"本地"});
        store.save_plugin_settings(&manifest.id, &values).unwrap();
        assert_eq!(
            Store {
                root: store.root.clone()
            }
            .plugin_settings(&manifest.id)
            .unwrap(),
            values
        );
        assert!(
            store
                .save_plugin_settings(&manifest.id, &serde_json::json!([]))
                .is_err()
        );
        assert!(
            store
                .save_plugin_settings(
                    &manifest.id,
                    &serde_json::json!({"large":"x".repeat(MAX_SETTINGS)})
                )
                .is_err()
        );
        assert_eq!(store.plugin_settings(&manifest.id).unwrap(), values);
        // A compact value below the limit must remain readable after saving;
        // pretty-printing this many array elements would exceed that limit.
        let large_values = serde_json::json!({"entries": vec![0; 20_000]});
        assert!(serde_json::to_vec_pretty(&large_values).unwrap().len() > MAX_SETTINGS);
        store
            .save_plugin_settings(&manifest.id, &large_values)
            .unwrap();
        assert_eq!(store.plugin_settings(&manifest.id).unwrap(), large_values);
        assert_eq!(
            store.plugin_settings("another-plugin").unwrap(),
            serde_json::json!({})
        );
        store.remove(&manifest.id).unwrap();
        assert_eq!(
            store.plugin_settings(&manifest.id).unwrap(),
            serde_json::json!({})
        );
        assert!(store.save_plugin_settings(&manifest.id, &values).is_err());
    }
}
