use crate::sync_ext::MutexExt;
use crate::{capture_image::CapturedImage, ocr_plugins, error::Result};
use std::{
    collections::HashMap,
    sync::{Arc, Mutex},
};
use tauri::{AppHandle, Manager, Webview, WebviewUrl, WebviewWindowBuilder};

#[derive(Default)]
pub struct OcrImages(Mutex<HashMap<String, Arc<CapturedImage>>>);

// Existing window lifecycle callers can keep this hook. Optional OCR workers
// now exit after each request and retain no inference buffers in the host.
pub(crate) fn release_if_unused(_app: &AppHandle) {}

pub fn open(app: &AppHandle, image: Arc<CapturedImage>) -> Result<()> {
    let label = format!("screenshot-ocr-{}", uuid::Uuid::new_v4().simple());
    let images = app.state::<OcrImages>();
    images.0.lock_unpoisoned().insert(label.clone(), image);
    let result = WebviewWindowBuilder::new(
        app,
        &label,
        WebviewUrl::App("index.html?window=screenshot-ocr".into()),
    )
    .title("文字识别 · bShot")
    .inner_size(500.0, 360.0)
    .min_inner_size(320.0, 200.0)
    .always_on_top(true)
    .center()
    .shadow(false)
    .disable_drag_drop_handler()
    .build();
    if let Err(error) = result {
        images.0.lock_unpoisoned().remove(&label);
        return Err(crate::error::Error::io(error));
    }
    Ok(())
}

pub fn on_window_event(window: &tauri::Window, event: &tauri::WindowEvent) -> bool {
    if !window.label().starts_with("screenshot-ocr-") {
        return false;
    }
    if matches!(event, tauri::WindowEvent::Destroyed) {
        window
            .state::<OcrImages>()
            .0
            .lock()
            .unwrap()
            .remove(window.label());
    }
    true
}

pub async fn copy_text(
    image: Arc<CapturedImage>,
    validate: impl Fn() -> Result<()> + Send + 'static,
) -> Result<()> {
    tauri::async_runtime::spawn_blocking(move || {
        let text = recognize_image(|| {
            validate()?;
            Ok(image)
        })?;
        if text.trim().is_empty() {
            return Err("未识别到文字".into());
        }
        validate()?;
        crate::commands::write_clipboard(&text)
    })
    .await
    .map_err(crate::error::Error::io)?
}

// Preserve the entry point used by image translation and history indexing.
pub(crate) fn recognize_image(
    source: impl FnOnce() -> Result<Arc<CapturedImage>>,
) -> Result<String> {
    Ok(ocr_plugins::recognize(source, false, false)?.text)
}

#[tauri::command]
pub async fn recognize_pin_text(
    app: AppHandle,
    webview: Webview,
) -> Result<Vec<Vec<bshot_ocr_plugin_api::Glyph>>> {
    let state = app.state::<crate::state::AppState>();
    let generation = state.pin_ocr_generation.load(std::sync::atomic::Ordering::SeqCst);
    if !state.settings.lock_unpoisoned().pin_auto_ocr { return Ok(Vec::new()); }
    tauri::async_runtime::spawn_blocking(move || {
        let cancelled = || {
            let state = app.state::<crate::state::AppState>();
            state.pin_ocr_generation.load(std::sync::atomic::Ordering::SeqCst) != generation
                || !state.settings.lock_unpoisoned().pin_auto_ocr
        };
        let result = ocr_plugins::recognize_cancellable(
            || {
                crate::image_preview::current(
                    &webview,
                    &app.state::<crate::image_preview::PreviewState>(),
                )
            },
            true,
            true,
            cancelled,
        );
        if cancelled() { return Ok(Vec::new()); }
        Ok(result?.lines)
    })
    .await
    .map_err(crate::error::Error::io)?
}

#[tauri::command]
pub async fn recognize_screenshot(app: AppHandle, webview: Webview) -> Result<String> {
    let label = webview.label().to_owned();
    tauri::async_runtime::spawn_blocking(move || {
        recognize_image(|| {
            app.state::<OcrImages>()
                .0
                .lock()
                .unwrap()
                .get(&label)
                .cloned()
                .ok_or("识别窗口已关闭".into())
        })
    })
    .await
    .map_err(crate::error::Error::io)?
}
