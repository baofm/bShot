//! Translation windows own a snapshot of their text/image. Images stay local;
//! only the explicit translate command sends text to the selected service.
use crate::sync_ext::MutexExt;
use crate::{capture_image::CapturedImage, error::Result};
use serde::Serialize;
use std::{
    collections::HashMap,
    sync::{Arc, Mutex},
};
use tauri::{AppHandle, Emitter, Manager, State, Webview, WebviewUrl, WebviewWindowBuilder};
use tokio::sync::Semaphore;
use tokio_util::sync::CancellationToken;

pub mod plugins;
mod secrets;
pub mod settings;

const MAX_CHARACTERS: usize = 5_000;
pub(crate) use bshot_translation_plugin_api::LANGUAGES;
static REQUESTS: Semaphore = Semaphore::const_new(3);
enum Source {
    Image(Arc<CapturedImage>),
    Text(String),
}
struct Session {
    plugin: String,
    source: Mutex<Source>,
    cancel: CancellationToken,
    request: Mutex<Option<CancellationToken>>,
}
#[derive(Default)]
pub struct Sessions(Mutex<HashMap<String, Arc<Session>>>);

fn session(state: &Sessions, label: &str) -> Result<Arc<Session>> {
    state
        .0
        .lock()
        .unwrap()
        .get(label)
        .cloned()
        .ok_or("翻译窗口已关闭".into())
}

pub fn open_image(app: &AppHandle, image: Arc<CapturedImage>) -> Result<()> {
    open(app, Source::Image(image))
}

pub fn open_text(app: &AppHandle, text: String) -> Result<()> {
    if text.trim().is_empty() {
        return Err("没有可翻译的文字".into());
    }
    if text.len() > 1024 * 1024 {
        return Err("选中文字过长，请缩小选区".into());
    }
    open(app, Source::Text(text))
}

fn open(app: &AppHandle, source: Source) -> Result<()> {
    let (plugin, manifest) = match plugins::selected() {
        Ok(value) => value,
        Err(error) => {
            let _ = crate::windows::show(app);
            let _ = app.emit_to("main", "open-settings-page", "translation");
            return Err(error);
        }
    };
    let label = format!("translation-{}", uuid::Uuid::new_v4().simple());
    let state = app.state::<Sessions>();
    state.0.lock_unpoisoned().insert(
        label.clone(),
        Arc::new(Session {
            plugin,
            source: Mutex::new(source),
            cancel: CancellationToken::new(),
            request: Mutex::new(None),
        }),
    );
    let result = WebviewWindowBuilder::new(
        app,
        &label,
        WebviewUrl::App("index.html?window=translation".into()),
    )
    .title(format!("{} · bShot", manifest.name))
    .inner_size(manifest.window.width as f64, manifest.window.height as f64)
    .min_inner_size(
        manifest.window.min_width as f64,
        manifest.window.min_height as f64,
    )
    .always_on_top(true)
    .center()
    .shadow(false)
    .disable_drag_drop_handler()
    .build();
    if let Err(error) = result {
        if let Some(session) = state.0.lock_unpoisoned().remove(&label) {
            session.cancel.cancel();
        }
        return Err(crate::error::Error::io(error));
    }
    Ok(())
}

pub(super) fn window_plugin(app: &AppHandle, label: &str) -> Result<String> {
    Ok(session(&app.state::<Sessions>(), label)?.plugin.clone())
}

pub(super) fn close_plugin_windows(app: &AppHandle, id: &str) {
    let labels: Vec<_> = app
        .state::<Sessions>()
        .0
        .lock()
        .unwrap()
        .iter()
        .filter(|(_, session)| session.plugin == id)
        .map(|(label, session)| {
            session.cancel.cancel();
            label.clone()
        })
        .collect();
    for label in labels {
        if let Some(window) = app.get_webview_window(&label) {
            let _ = window.close();
        }
    }
}

#[tauri::command]
pub async fn get_translation_page(app: AppHandle, webview: Webview) -> Result<plugins::WindowInfo> {
    let id = window_plugin(&app, webview.label())?;
    tauri::async_runtime::spawn_blocking(move || plugins::window_info(&id))
        .await
        .map_err(crate::error::Error::io)?
}

#[tauri::command]
pub fn copy_translation(webview: Webview, state: State<'_, Sessions>, text: String) -> Result<()> {
    session(&state, webview.label())?;
    if text.len() > 1024 * 1024 {
        return Err("译文过长".into());
    }
    arboard::Clipboard::new()
        .and_then(|mut clipboard| clipboard.set_text(text))
        .map_err(|_| "复制译文失败".into())
}

pub fn on_window_event(window: &tauri::Window, event: &tauri::WindowEvent) -> bool {
    if !window.label().starts_with("translation-") {
        return false;
    }
    if matches!(event, tauri::WindowEvent::Focused(true)) {
        let _ = window.set_always_on_top(true);
    }
    if matches!(event, tauri::WindowEvent::Destroyed) {
        if let Some(session) = window
            .state::<Sessions>()
            .0
            .lock()
            .unwrap()
            .remove(window.label())
        {
            session.cancel.cancel();
        }
        crate::screenshot::ocr::release_if_unused(window.app_handle());
    }
    true
}

#[tauri::command]
pub async fn translation_source(webview: Webview, state: State<'_, Sessions>) -> Result<String> {
    let session = session(&state, webview.label())?;
    tauri::async_runtime::spawn_blocking(move || {
        let image = match &*session.source.lock_unpoisoned() {
            Source::Text(text) => return Ok(text.clone()),
            Source::Image(image) => image.clone(),
        };
        let text = crate::screenshot::ocr::recognize_image(|| {
            if session.cancel.is_cancelled() {
                return Err("翻译窗口已关闭".into());
            }
            Ok(image)
        })
        .map_err(|error| crate::error::Error::io(format!("文字识别失败：{error}")))?;
        if session.cancel.is_cancelled() {
            return Err("翻译窗口已关闭".into());
        }
        // Drop the image after recognition and retain only the editable text.
        *session.source.lock_unpoisoned() = Source::Text(text.clone());
        Ok(text)
    })
    .await
    .map_err(crate::error::Error::io)?
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Translation {
    text: String,
    detected_language: Option<String>,
}

fn validate(text: &str, source: &str, target: &str) -> Result<()> {
    if text.trim().is_empty() {
        return Err("请输入需要翻译的文字".into());
    }
    if text.chars().count() > MAX_CHARACTERS {
        return Err("单次最多翻译 5000 个字符，请缩短原文后重试".into());
    }
    if (source != "auto" && !LANGUAGES.contains(&source)) || !LANGUAGES.contains(&target) {
        return Err("不支持的翻译语言".into());
    }
    Ok(())
}

// Each window can switch engines while a network request is in flight.
// The old worker is killed and reaped, releasing its concurrency permit.
fn begin_request(session: &Session) -> CancellationToken {
    let next = session.cancel.child_token();
    if let Some(previous) = session.request.lock_unpoisoned().replace(next.clone()) {
        previous.cancel();
    }
    next
}

#[tauri::command]
pub fn cancel_translation(webview: Webview, state: State<'_, Sessions>) -> Result<()> {
    let session = session(&state, webview.label())?;
    if let Some(request) = session.request.lock_unpoisoned().take() {
        request.cancel();
    }
    Ok(())
}

#[tauri::command]
pub async fn translate_text(
    app: AppHandle,
    webview: Webview,
    state: State<'_, Sessions>,
    text: String,
    source: String,
    target: String,
    engine: Option<String>,
) -> Result<Translation> {
    validate(&text, &source, &target)?;
    let session = session(&state, webview.label())?;
    let cancel = begin_request(&session);
    let permit = tokio::select! {
        _ = cancel.cancelled() => return Err("翻译请求已取消".into()),
        permit = REQUESTS.acquire() => permit.map_err(|_| "翻译服务已关闭")?,
    };
    let data_dir = app.state::<crate::state::AppState>().data_dir.clone();
    let result = plugins::translate(
        data_dir,
        session.plugin.clone(),
        engine,
        text,
        source,
        target,
        cancel,
    )
    .await;
    drop(permit);
    result
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn validates_unicode_length_and_languages_before_network() {
        assert!(validate(" \n\t", "auto", "en").is_err());
        assert!(validate(&"中🐈".repeat(2500), "auto", "zh-CN").is_ok());
        assert!(validate(&"中🐈".repeat(2501), "auto", "zh-CN").is_err());
        assert!(validate("Hello", "bogus", "en").is_err());
        assert!(validate("Hello", "en", "auto").is_err());
        for language in LANGUAGES {
            assert!(validate("Hello", "auto", language).is_ok());
        }
    }
    #[test]
    fn switching_cancels_old_request_and_closing_cancels_new_request() {
        let session = Session {
            plugin: "fixture".into(),
            source: Mutex::new(Source::Text("Hello".into())),
            cancel: CancellationToken::new(),
            request: Mutex::new(None),
        };
        let first = begin_request(&session);
        let second = begin_request(&session);
        assert!(first.is_cancelled());
        assert!(!second.is_cancelled());
        session.cancel.cancel();
        assert!(second.is_cancelled());
    }
}
