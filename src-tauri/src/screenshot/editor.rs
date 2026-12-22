use crate::sync_ext::MutexExt;
use super::{document::Document, history};
use crate::{capture_image::CapturedImage, state::AppState, error::Result};
use serde::{Deserialize, Serialize};
use std::{
    collections::HashMap,
    sync::{Arc, Mutex, atomic::{AtomicU64, Ordering}},
};
use tauri::{AppHandle, Manager, Webview, WebviewUrl, WebviewWindowBuilder, Window};

#[derive(Default)]
pub struct ScreenshotState {
    sessions: Mutex<HashMap<String, Session>>,
    pub history_mutation: Mutex<()>,
    pub recent: Mutex<Option<Arc<CapturedImage>>>,
    pub(crate) inline_output: Mutex<bool>,
    history_index_generation: AtomicU64,
}

#[derive(Clone)]
struct Session {
    id: String,
    original: Arc<CapturedImage>,
    document: Document,
    exporting: bool,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct EditorInfo {
    id: String,
    width: u32,
    height: u32,
    document: Document,
}

fn current(app: &AppHandle, webview: &Webview) -> Result<Session> {
    app.state::<ScreenshotState>()
        .sessions
        .lock()
        .unwrap()
        .get(webview.label())
        .cloned()
        .ok_or("截图编辑会话已失效".into())
}

pub fn attach_pin(app: &AppHandle, label: &str, original: Arc<CapturedImage>, document: Document) {
    app.state::<ScreenshotState>()
        .sessions
        .lock()
        .unwrap()
        .insert(
            label.into(),
            Session {
                id: uuid::Uuid::new_v4().simple().to_string(),
                original,
                document,
                exporting: false,
            },
        );
}

pub fn detach_pin(app: &AppHandle, label: &str) {
    app.state::<ScreenshotState>()
        .sessions
        .lock()
        .unwrap()
        .remove(label);
}

pub(crate) fn pin_snapshot(app: &AppHandle, label: &str) -> Result<(Arc<CapturedImage>, Document)> {
    let state=app.state::<ScreenshotState>();
    let sessions=state.sessions.lock_unpoisoned();
    let session=sessions.get(label).ok_or("贴图编辑会话已失效")?;
    Ok((session.original.clone(),session.document.clone()))
}

fn history_authorize(webview: &Webview) -> Result<()> {
    if webview.label() == "screenshot-history" {
        Ok(())
    } else {
        crate::commands::main_only(webview)
    }
}

pub fn open(app: &AppHandle, original: Arc<CapturedImage>, document: Document) -> Result<()> {
    document.validate(original.summary.width, original.summary.height)?;
    let id = uuid::Uuid::new_v4().simple().to_string();
    let label = format!("screenshot-editor-{id}");
    app.state::<ScreenshotState>()
        .sessions
        .lock()
        .unwrap()
        .insert(
            label.clone(),
            Session {
                id,
                original,
                document,
                exporting: false,
            },
        );
    let result = WebviewWindowBuilder::new(
        app,
        &label,
        WebviewUrl::App("index.html?window=screenshot-editor".into()),
    )
    .title("截图编辑 · bShot")
    .inner_size(1050.0, 720.0)
    .min_inner_size(660.0, 460.0)
    .shadow(false)
    .disable_drag_drop_handler()
    .center()
    .build();
    if let Err(error) = result {
        app.state::<ScreenshotState>()
            .sessions
            .lock()
            .unwrap()
            .remove(&label);
        return Err(crate::error::Error::io(error));
    }
    Ok(())
}

pub fn open_history(app: &AppHandle) -> Result<()> {
    if let Some(window) = app.get_webview_window("screenshot-history") {
        // A hidden history window is still preparing its first frame. Repeated
        // requests must not expose it before the page sends the ready action.
        if !window.is_visible().map_err(crate::error::Error::io)? {
            return Ok(());
        }
        window.unminimize().map_err(crate::error::Error::io)?;
        window.set_focus().map_err(crate::error::Error::io)?;
        return window.as_ref().set_focus().map_err(crate::error::Error::io);
    }
    WebviewWindowBuilder::new(
        app,
        "screenshot-history",
        WebviewUrl::App("index.html?window=screenshot-history".into()),
    )
    .title("截图历史 · bShot")
    .inner_size(920.0, 650.0)
    .min_inner_size(600.0, 420.0)
    .visible(false)
    .focused(false)
    .shadow(false)
    .disable_drag_drop_handler()
    .center()
    .build()
    .map_err(crate::error::Error::io)?;
    Ok(())
}

pub async fn import(app: &AppHandle, source: &str) -> Result<()> {
    let path = if source == "file" {
        let owner = app.get_window("main").ok_or("主窗口不存在")?;

        let Some(file) = rfd::AsyncFileDialog::new()
            .set_parent(&owner)
            .set_title("打开图片进行标注")
            .add_filter("图片", &["png", "jpg", "jpeg", "webp", "bmp", "gif"])
            .pick_file()
            .await
        else {
            return Ok(());
        };
        Some(file.path().to_path_buf())
    } else {
        None
    };
    let image = tauri::async_runtime::spawn_blocking(move || -> Result<_> {
        let rgba = if let Some(path) = path {
            if std::fs::metadata(&path).map_err(crate::error::Error::io)?.len()
                > crate::image_file::MAX_BYTES as u64
            {
                return Err("图片文件不能超过 32 MiB".into());
            }
            crate::image_file::decode(
                &std::fs::read(path).map_err(crate::error::Error::io)?,
                "image/png",
            )
            ?
        } else {
            crate::clipboard_image::read()
                ?
                .ok_or("剪贴板中没有图片")?
        };
        CapturedImage::from_rgba(rgba)
            .map(Arc::new)

    })
    .await
    .map_err(crate::error::Error::io)??;
    open(app, image, Document::default())
}

#[tauri::command]
pub fn get_screenshot_editor(app: AppHandle, webview: Webview) -> Result<EditorInfo> {
    let session = current(&app, &webview)?;
    Ok(EditorInfo {
        id: session.id,
        width: session.original.summary.width,
        height: session.original.summary.height,
        document: session.document,
    })
}

#[tauri::command]
pub fn read_screenshot_image(app: AppHandle, webview: Webview) -> Result<tauri::ipc::Response> {
    Ok(tauri::ipc::Response::new(
        current(&app, &webview)?.original.png.as_ref().clone(),
    ))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Output {
    action: String,
    document: Document,
    #[serde(default)]
    selection: Option<InlineSelection>,
}

#[derive(Clone, Deserialize)]
#[serde(deny_unknown_fields)]
struct InlineSelection {
    id: String,
    rectangle: [u32; 4],
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OutputResult {
    cancelled: bool,
    history_saved: bool,
    warning: Option<String>,
}

struct OutputGuard {
    app: AppHandle,
    label: String,
    inline: bool,
}
impl Drop for OutputGuard {
    fn drop(&mut self) {
        if self.inline {
            *self
                .app
                .state::<ScreenshotState>()
                .inline_output
                .lock()
                .unwrap() = false;
            return;
        }
        if let Some(session) = self
            .app
            .state::<ScreenshotState>()
            .sessions
            .lock()
            .unwrap()
            .get_mut(&self.label)
        {
            session.exporting = false;
        }
    }
}

fn parse_output(bytes: &[u8]) -> Result<(Output, &[u8])> {
    if bytes.len() < 4 || bytes.len() > 36 * 1024 * 1024 {
        return Err("截图输出数据大小无效".into());
    }
    let size = u32::from_le_bytes(bytes[..4].try_into().unwrap()) as usize;
    if size > 4 * 1024 * 1024 || size + 4 > bytes.len() {
        return Err("截图输出数据不完整".into());
    }
    let output: Output = serde_json::from_slice(&bytes[4..4 + size]).map_err(crate::error::Error::io)?;
    if !["copy", "png", "jpeg", "pin", "ocr", "ocr-copy", "translate"].contains(&output.action.as_str()) {
        return Err("不支持的截图输出方式".into());
    }
    Ok((output, &bytes[4 + size..]))
}

#[tauri::command]
pub async fn output_screenshot(
    app: AppHandle,
    webview: Webview,
    request: tauri::ipc::Request<'_>,
) -> Result<OutputResult> {
    let tauri::ipc::InvokeBody::Raw(bytes) = request.body() else {
        return Err("截图输出需要二进制数据".into());
    };
    let (output, png) = parse_output(bytes)?;
    let generation = super::capture_generation();
    let (session, _guard, original_pixels) = if let Some(selection) = &output.selection {
        super::require_generation(&app, generation)?;
        let rect = selection.rectangle;
        {
            let state = app.state::<ScreenshotState>();
            let mut active = state.inline_output.lock_unpoisoned();
            if *active {
                return Err("正在输出截图，请稍候".into());
            }
            *active = true;
        }
        let guard = OutputGuard {
            app: app.clone(),
            label: webview.label().into(),
            inline: true,
        };
        // Reserve output before reading the source so refresh cannot replace it
        // between authorization and cropping. The guard also releases on errors.
        let source = crate::screen_selection::frozen_source(&app, &webview, &selection.id)?;
        if rect[2] == 0
            || rect[3] == 0
            || u64::from(rect[0]) + u64::from(rect[2]) > u64::from(source.width())
            || u64::from(rect[1]) + u64::from(rect[3]) > u64::from(source.height())
        {
            return Err("截图选区超出屏幕".into());
        }
        let keep_pixels = png.is_empty() && output.document.objects.is_empty();
        let (original, original_pixels) = tauri::async_runtime::spawn_blocking(move || -> Result<_> {
            let [x, y, width, height] = rect;
            let row_bytes = width as usize * 4;
            let mut pixels = Vec::with_capacity(row_bytes * height as usize);
            for row in y..y + height {
                let start = (row as usize * source.width() as usize + x as usize) * 4;
                pixels.extend_from_slice(&source.as_raw()[start..start + row_bytes]);
            }
            let crop = image::RgbaImage::from_raw(width, height, pixels).ok_or("截图尺寸无效")?;
            let original = CapturedImage::from_capture_pixels(&crop).map(Arc::new)?;
            Ok((original, keep_pixels.then_some(crop)))
        })
        .await
        .map_err(crate::error::Error::io)??;
        (
            Session {
                id: selection.id.clone(),
                original,
                document: Document::default(),
                exporting: true,
            },
            guard,
            original_pixels,
        )
    } else {
        let session = current(&app, &webview)?;
        let state = app.state::<ScreenshotState>();
        let mut sessions = state.sessions.lock_unpoisoned();
        let current = sessions
            .get_mut(webview.label())
            .ok_or("截图编辑会话已关闭")?;
        if current.exporting {
            return Err("正在输出图片，请稍候".into());
        }
        current.exporting = true;
        (
            session,
            OutputGuard {
                app: app.clone(),
                label: webview.label().into(),
                inline: false,
            },
            None,
        )
    };
    output.document.validate(
        session.original.summary.width,
        session.original.summary.height,
    )?;
    if output.document.revision < session.document.revision {
        return Err("图片已更新，请重新输出".into());
    }
    let padding = output.document.appearance.padding() as i32;
    let original = session.original.clone();
    let appearance = output.document.appearance.clone();
    let use_original = png.is_empty() && output.document.objects.is_empty();
    let png = if use_original { Vec::new() } else { png.to_vec() };
    let keep_pixels = output.action == "copy";
    let (rendered, copy_pixels) = tauri::async_runtime::spawn_blocking(move || -> Result<_> {
        let (mut rendered, mut pixels) = if use_original {
            (original.clone(), original_pixels)
        } else if !keep_pixels && appearance.radius == 0 && appearance.padding() == 0 {
            (Arc::new(CapturedImage::from_png(png)?), None)
        } else {
            let (image, pixels) = CapturedImage::from_png_pixels(png)?;
            (Arc::new(image), Some(pixels))
        };
        if rendered.summary.width != original.summary.width || rendered.summary.height != original.summary.height {
            return Err(format!("截图输出尺寸与原图不一致：{}×{} / {}×{}",rendered.summary.width,rendered.summary.height,original.summary.width,original.summary.height).into());
        }
        if appearance.radius > 0 || appearance.padding() > 0 {
            let source = match pixels.take() { Some(pixels) => pixels, None => rendered.rgba()? };
            let styled = appearance.apply(source)?;
            rendered = Arc::new(CapturedImage::from_capture_pixels(&styled)?);
            pixels = Some(styled);
        }
        Ok((rendered, if keep_pixels { pixels } else { None }))
    }).await.map_err(crate::error::Error::io)??;
    // Revalidate after every asynchronous preparation, including native dialogs.
    let validate =
        || validate_output_session(&app, &webview, output.selection.as_ref(), generation);
    validate()?;
    match output.action.as_str() {
        "ocr" | "ocr-copy" | "translate" => {
            if output.action == "ocr-copy" {
                let handle = app.clone(); let view = webview.clone(); let selection = output.selection.clone();
                super::ocr::copy_text(rendered, move || validate_output_session(&handle, &view, selection.as_ref(), generation)).await?;
                validate()?;
            }
            else if output.action == "translate" { crate::translation::open_image(&app, rendered)?; }
            else { super::ocr::open(&app, rendered)?; }
            if let Some(selection) = &output.selection {
                crate::screen_selection::mark_output_complete(&app, &webview, &selection.id)?;
            }
            return Ok(OutputResult {
                cancelled: false,
                history_saved: false,
                warning: None,
            });
        }
        "copy" => {
            let image = rendered.clone();
            let handle = app.clone();
            let view = webview.clone();
            let selection = output.selection.clone();
            tauri::async_runtime::spawn_blocking(move || {
                validate_output_session(&handle, &view, selection.as_ref(), generation)?;
                match copy_pixels { Some(pixels) => copy_pixels_to_clipboard(pixels), None => copy(&image) }
            })
            .await
            .map_err(crate::error::Error::io)??;
        }
        "pin" => {
            if webview.label().starts_with("image-preview-") {
                crate::image_preview::update(&app, &webview, rendered.clone())?;
            } else {
                let position = if let Some(selection) = &output.selection {
                    let origin =
                        crate::screen_selection::frozen_origin(&app, &webview, &selection.id)?;
                    Some(tauri::PhysicalPosition::new(
                        origin.x + selection.rectangle[0] as i32 - padding,
                        origin.y + selection.rectangle[1] as i32 - padding,
                    ))
                } else {
                    None
                };
                let label = crate::image_preview::open_at(
                    &app,
                    rendered.clone(),
                    session.original.clone(),
                    output.document.clone(),
                    position,
                )?;
                crate::image_preview::wait_ready(&app, &label).await?;
            }
            *app.state::<ScreenshotState>().recent.lock_unpoisoned() = Some(rendered.clone());
        }
        format => {
            if !export(&app, &webview.window(), rendered.clone(), format, validate).await? {
                return Ok(OutputResult {
                    cancelled: true,
                    history_saved: false,
                    warning: None,
                });
            }
        }
    }
    if let Some(current) = app
        .state::<ScreenshotState>()
        .sessions
        .lock()
        .unwrap()
        .get_mut(webview.label())
    {
        current.document = output.document.clone();
    }
    if webview.label().starts_with("image-preview-") {
        crate::image_preview::update(&app, &webview, rendered.clone())?;
    }
    let original = session.original;
    let id = session.id;
    let result = save_history(&app, id, original, rendered, output.document).await;
    if let Some(selection) = &output.selection {
        crate::screen_selection::mark_output_complete(&app, &webview, &selection.id)?;
    }
    Ok(OutputResult {
        cancelled: false,
        history_saved: result.as_ref().is_ok_and(|saved| *saved),
        warning: result
            .err()
            .map(|error| format!("图片已输出，但历史保存失败：{error}")),
    })
}

fn validate_output_session(
    app: &AppHandle,
    webview: &Webview,
    selection: Option<&InlineSelection>,
    generation: u64,
) -> Result<()> {
    if let Some(selection) = selection {
        super::require_generation(app, generation)?;
        crate::screen_selection::frozen_source(app, webview, &selection.id)?;
    } else {
        current(app, webview)?;
    }
    Ok(())
}

pub fn copy(image: &CapturedImage) -> Result<()> {
    copy_pixels_to_clipboard(image.rgba()?)
}

fn copy_pixels_to_clipboard(rgba: image::RgbaImage) -> Result<()> {
    arboard::Clipboard::new()
        .map_err(crate::error::Error::io)?
        .set_image(arboard::ImageData {
            width: rgba.width() as usize,
            height: rgba.height() as usize,
            bytes: std::borrow::Cow::Owned(rgba.into_raw()),
        })
        .map_err(crate::error::Error::io)
}

pub(crate) async fn export(
    app: &AppHandle,
    owner: &Window,
    image: Arc<CapturedImage>,
    format: &str,
    validate: impl Fn() -> Result<()>,
) -> Result<bool> {
    let jpeg = format == "jpeg";

    let extension = if jpeg { "jpg" } else { "png" };
    let Some(file) = crate::saving::dialog(app,owner,image.summary.width,image.summary.height,extension,"保存截图")?
        .save_file()
        .await
    else {
        return Ok(false);
    };
    let mut path = file.path().to_path_buf();
    if path.extension().is_none() {
        path.set_extension(extension);
    }
    let bytes = tauri::async_runtime::spawn_blocking(move || -> Result<Vec<u8>> {
        if jpeg {
            let rgba = image.rgba()?;
            let rgb = image::RgbImage::from_fn(rgba.width(), rgba.height(), |x, y| {
                let p = rgba.get_pixel(x, y).0;
                let a = u32::from(p[3]);
                image::Rgb(
                    [0, 1, 2].map(|i| ((u32::from(p[i]) * a + 255 * (255 - a) + 127) / 255) as u8),
                )
            });
            let mut bytes = vec![];
            image::codecs::jpeg::JpegEncoder::new_with_quality(&mut bytes, 92)
                .encode_image(&rgb)
                .map_err(crate::error::Error::io)?;
            Ok(bytes)
        } else {
            Ok(image.png.to_vec())
        }
    })
    .await
    .map_err(crate::error::Error::io)??;
    validate()?;
    tauri::async_runtime::spawn_blocking(move || crate::storage::atomic_write(&path, &bytes))
        .await
        .map_err(crate::error::Error::io)??;
    Ok(true)
}

pub async fn save_history(
    app: &AppHandle,
    id: String,
    original: Arc<CapturedImage>,
    rendered: Arc<CapturedImage>,
    document: Document,
) -> Result<bool> {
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
        history::save(
            &app.state::<AppState>().data_dir.join("screenshots"),
            &id,
            &original,
            &rendered,
            document,
            &settings,
        )
    })
    .await
    .map_err(crate::error::Error::io)?
}

#[tauri::command]
pub async fn screenshot_history(app: AppHandle, webview: Webview, query: Option<String>) -> Result<Vec<history::Entry>> {
    history_authorize(&webview)?;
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
        let root = app.state::<AppState>().data_dir.join("screenshots");
        if let Some(query) = query { return history::search(&root, &query); }
        history::list_cleaned(&root, &settings)
    })
    .await
    .map_err(crate::error::Error::io)?
}

#[tauri::command]
pub async fn read_screenshot_thumbnail(
    app: AppHandle,
    webview: Webview,
    id: String,
) -> Result<tauri::ipc::Response> {
    history_authorize(&webview)?;
    tauri::async_runtime::spawn_blocking(move || {
        history::read(
            &app.state::<AppState>().data_dir.join("screenshots"),
            &id,
            "thumbnail",
        )
        .map(|(_, bytes)| tauri::ipc::Response::new(bytes))
    })
    .await
    .map_err(crate::error::Error::io)?
}

#[tauri::command]
pub async fn screenshot_history_action(
    app: AppHandle,
    webview: Webview,
    action: String,
    id: Option<String>,
    note: Option<String>,
    favorite: Option<bool>,
) -> Result<()> {
    history_authorize(&webview)?;
    if action == "cancel-index" {
        app.state::<ScreenshotState>().history_index_generation.fetch_add(1, Ordering::SeqCst);
        return Ok(());
    }
    if action == "index" {
        let id = id.ok_or("缺少截图历史标识")?;
        let generation = app.state::<ScreenshotState>().history_index_generation.load(Ordering::SeqCst);
        return tauri::async_runtime::spawn_blocking(move || {
            let validate = || {
                if app.get_webview_window(webview.label()).is_none()
                    || app.state::<ScreenshotState>().history_index_generation.load(Ordering::SeqCst) != generation {
                    Err(crate::error::Error::from("文字索引已取消"))
                } else { Ok(()) }
            };
            let root = app.state::<AppState>().data_dir.join("screenshots");
            let mut record = None;
            let text = super::ocr::recognize_image(|| {
                validate()?;
                let state = app.state::<ScreenshotState>();
                let _guard = state.history_mutation.lock_unpoisoned();
                let (metadata, bytes) = history::read(&root, &id, "rendered")?;
                record = Some(metadata);
                CapturedImage::from_png(bytes).map(Arc::new)
            })?;
            let state = app.state::<ScreenshotState>();
            let _guard = state.history_mutation.lock_unpoisoned();
            validate()?;
            history::save_index(&root, &id, &record.ok_or("截图索引读取失败")?, text)
        }).await.map_err(crate::error::Error::io)?;
    }
    if action == "ready" {
        if webview.label() != "screenshot-history" {
            return Err("仅历史窗口可以报告页面就绪".into());
        }
        webview.window().show().map_err(crate::error::Error::io)?;
        webview.window().set_focus().map_err(crate::error::Error::io)?;
        // The hidden window was created without initial WebView focus.
        return webview.set_focus().map_err(crate::error::Error::io);
    }
    let handle = app.clone();
    let result = tauri::async_runtime::spawn_blocking(
        move || -> Result<Option<HistoryOpen>> {
            let state = handle.state::<ScreenshotState>();
            let _guard = state.history_mutation.lock_unpoisoned();
            let root = handle.state::<AppState>().data_dir.join("screenshots");
            if action == "clear" {
                for entry in history::list(&root)? {
                    history::remove(&root, &entry.id)?;
                }
                return Ok(None);
            }
            let id = id.ok_or("缺少截图历史标识")?;
            if action == "metadata" {
                history::update_metadata(&root, &id, note, favorite)?;
                return Ok(None);
            }
            if action == "delete" {
                history::remove(&root, &id)?;
                return Ok(None);
            }
            load_history_item(&root, &id, &action).map(Some)
        },
    )
    .await
    .map_err(crate::error::Error::io)??;
    match result {
        Some(HistoryOpen::Edit { original, document }) => open(&app, original, document)?,
        Some(HistoryOpen::Pin {
            rendered,
            original,
            document,
        }) => {
            crate::image_preview::open_at(&app, rendered, original, document, None)?;
        }
        None => (),
    }
    Ok(())
}

enum HistoryOpen {
    Edit {
        original: Arc<CapturedImage>,
        document: Document,
    },
    Pin {
        rendered: Arc<CapturedImage>,
        original: Arc<CapturedImage>,
        document: Document,
    },
}

fn load_history_item(root: &std::path::Path, id: &str, action: &str) -> Result<HistoryOpen> {
    match action {
        "edit" => {
            let (record, bytes) = history::read(root, id, "original")?;
            let original = Arc::new(CapturedImage::from_png(bytes)?);
            Ok(HistoryOpen::Edit {
                original,
                document: record.document,
            })
        }
        "pin" => {
            let (record, rendered_bytes) = history::read(root, id, "rendered")?;
            let (_, original_bytes) = history::read(root, id, "original")?;
            let rendered = Arc::new(CapturedImage::from_png(rendered_bytes.clone())?);
            let original = if original_bytes == rendered_bytes {
                rendered.clone()
            } else {
                Arc::new(CapturedImage::from_png(original_bytes)?)
            };
            Ok(HistoryOpen::Pin {
                rendered,
                original,
                document: record.document,
            })
        }
        _ => Err("不支持的历史操作".into()),
    }
}

pub fn restore_pin(app: &AppHandle) -> Result<()> {
    let image = app
        .state::<ScreenshotState>()
        .recent
        .lock()
        .unwrap()
        .clone()
        .ok_or("本次运行尚无可恢复的贴图，可从截图历史重新打开")?;
    crate::image_preview::open(app, image)
}

pub fn on_window_event(window: &Window, event: &tauri::WindowEvent) -> bool {
    if window.label() == "screenshot-history" && matches!(event, tauri::WindowEvent::Destroyed) {
        window.state::<ScreenshotState>().history_index_generation.fetch_add(1, Ordering::SeqCst);
    }
    if !window.label().starts_with("screenshot-editor-") && window.label() != "screenshot-history" {
        return false;
    }
    if matches!(event, tauri::WindowEvent::Destroyed) {
        window
            .app_handle()
            .state::<ScreenshotState>()
            .sessions
            .lock()
            .unwrap()
            .remove(window.label());
    }
    true
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn output_rejects_truncated_and_oversized_binary_headers() {
        for bytes in [
            vec![],
            vec![0, 0, 0, 0],
            vec![255, 255, 255, 255, 0],
            vec![5, 0, 0, 0, 0],
        ] {
            assert!(parse_output(&bytes).is_err());
        }
        let metadata = serde_json::to_vec(&serde_json::json!({"action":"copy","document":{"version":1,"revision":3,"objects":[]}})).unwrap();
        let mut bytes = (metadata.len() as u32).to_le_bytes().to_vec();
        bytes.extend_from_slice(&metadata);
        bytes.extend_from_slice(b"png");
        let (output, png) = parse_output(&bytes).unwrap();
        assert_eq!(output.document.revision, 3);
        assert_eq!(png, b"png");
    }

    #[test]
    fn history_pin_preserves_original_and_editable_document_and_deduplicates_plain_shots() {
        let dir = tempfile::tempdir().unwrap();
        let settings = crate::screenshot::ScreenshotSettings::default();
        let original = Arc::new(
            CapturedImage::from_rgba(image::RgbaImage::from_pixel(
                16,
                16,
                image::Rgba([10, 20, 30, 255]),
            ))
            .unwrap(),
        );
        let rendered = Arc::new(
            CapturedImage::from_rgba(image::RgbaImage::from_pixel(
                24,
                24,
                image::Rgba([200, 40, 50, 255]),
            ))
            .unwrap(),
        );
        let document: Document = serde_json::from_value(serde_json::json!({
            "version": 1,
            "revision": 4,
            "appearance": { "radius": 8, "border": 4 },
            "objects": [{
                "id": "r1",
                "kind": "rect",
                "x": 1.0,
                "y": 1.0,
                "w": 8.0,
                "h": 8.0,
                "color": "#ff0000",
                "width": 2.0,
                "text": "",
                "points": []
            }]
        }))
        .unwrap();
        let annotated_id = "a".repeat(32);
        history::save(
            dir.path(),
            &annotated_id,
            &original,
            &rendered,
            document,
            &settings,
        )
        .unwrap();
        let HistoryOpen::Pin {
            rendered: pin_rendered,
            original: pin_original,
            document: pin_doc,
        } = load_history_item(dir.path(), &annotated_id, "pin").unwrap()
        else {
            panic!("expected pin");
        };
        assert!(!Arc::ptr_eq(&pin_rendered, &pin_original));
        assert_eq!((pin_rendered.summary.width, pin_rendered.summary.height), (24, 24));
        assert_eq!((pin_original.summary.width, pin_original.summary.height), (16, 16));
        assert_eq!(pin_doc.revision, 4);
        assert_eq!(pin_doc.objects.len(), 1);
        assert_eq!(pin_doc.appearance.radius, 8);

        let plain_id = "b".repeat(32);
        history::save(
            dir.path(),
            &plain_id,
            &original,
            &original,
            Document::default(),
            &settings,
        )
        .unwrap();
        let HistoryOpen::Pin {
            rendered: plain_rendered,
            original: plain_original,
            document: plain_doc,
        } = load_history_item(dir.path(), &plain_id, "pin").unwrap()
        else {
            panic!("expected pin");
        };
        assert!(Arc::ptr_eq(&plain_rendered, &plain_original));
        assert!(plain_doc.objects.is_empty());
    }
}
