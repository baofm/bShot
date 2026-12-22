//! Pin image commands, clipboard and export.
use super::*;

pub async fn save(
    app: &AppHandle,
    owner: &Window,
    image: Arc<CapturedImage>,
) -> Result<Option<String>> {
    let file = crate::saving::dialog(
        app,
        owner,
        image.summary.width,
        image.summary.height,
        "png",
        "保存为图片文件",
    )?
    .save_file()
    .await;
    let Some(file) = file else {
        return Ok(None);
    };
    file.write(&image.png)
        .await
        .map_err(|error| crate::error::Error::io(format!("无法保存图片：{error}")))?;
    Ok(Some(file.path().to_string_lossy().into_owned()))
}

#[tauri::command]
pub fn get_image_preview(webview: Webview, state: State<'_, PreviewState>) -> Result<ImageSize> {
    Ok(dimensions(current(&webview, &state)?.as_ref()))
}

#[tauri::command]
pub fn read_image_preview(
    webview: Webview,
    state: State<'_, PreviewState>,
) -> Result<tauri::ipc::Response> {
    Ok(tauri::ipc::Response::new(
        current(&webview, &state)?.png.as_ref().clone(),
    ))
}

#[tauri::command]
pub async fn show_image_preview_menu(
    app: AppHandle,
    webview: Webview,
    x: Option<f64>,
    y: Option<f64>,
) -> Result<()> {
    current(&webview, &app.state::<PreviewState>())?;
    let position = match (x, y) {
        (Some(x), Some(y)) if x.is_finite() && y.is_finite() => Some(LogicalPosition::new(x, y)),
        (None, None) => None,
        _ => return Err("菜单位置无效".into()),
    };
    menu::open(&app, &webview, position)
}

#[tauri::command]
pub async fn preview_image_action(
    app: AppHandle,
    webview: Webview,
    state: State<'_, PreviewState>,
    action: String,
) -> Result<ImageSize> {
    let image = current(&webview, &state)?;
    if matches!(
        action.as_str(),
        "zoom-in" | "zoom-out" | "zoom-reset" | "rotate-left" | "rotate-right"
    ) {
        controls::expand(&app, webview.label().to_owned()).await?;
    }
    match action.as_str() {
        "toggle-collapse" => {
            let pin = webview.label().to_owned();
            let value =
                visibility::on_main(&app, move |app| controls::toggle_collapse(app, &pin)).await?;
            let mut size = dimensions(&image);
            size.window_state = Some(value);
            return Ok(size);
        }
        "window-state" => {
            let mut size = dimensions(&image);
            size.window_state = state
                .0
                .lock_unpoisoned()
                .get(webview.label())
                .map(|p| p.window_state.clone());
            return Ok(size);
        }
        "ocr-settings" => {
            let mut size = dimensions(&image);
            size.pin_auto_ocr = Some(
                app.state::<crate::state::AppState>()
                    .settings
                    .lock_unpoisoned()
                    .pin_auto_ocr,
            );
            return Ok(size);
        }
        "toggle-lock" => {
            let pin = webview.label().to_owned();
            let value =
                visibility::on_main(&app, move |app| controls::toggle_lock(app, &pin)).await?;
            let mut size = dimensions(&image);
            size.window_state = Some(value);
            return Ok(size);
        }
        "toggle-click-through" => {
            let pin = webview.label().to_owned();
            let value = visibility::on_main(&app, move |app| {
                let enabled = !app
                    .state::<PreviewState>()
                    .0
                    .lock_unpoisoned()
                    .get(&pin)
                    .ok_or("贴图已关闭")?
                    .window_state
                    .click_through;
                controls::set_click_through(app, &pin, enabled)
            })
            .await?;
            let mut size = dimensions(&image);
            size.window_state = Some(value);
            return Ok(size);
        }
        "shadow-settings" => {
            let mut size = dimensions(&image);
            size.shadow = state
                .0
                .lock_unpoisoned()
                .get(webview.label())
                .map(|preview| preview.shadow.clone());
            return Ok(size);
        }
        "toggle-shadow" => {
            let mut value = state
                .0
                .lock_unpoisoned()
                .get(webview.label())
                .ok_or("贴图已关闭")?
                .shadow
                .clone();
            value.enabled = !value.enabled;
            shadow::update(&app, webview.label(), value)?;
        }
        "content-size" => {
            let size = webview
                .window()
                .inner_size()
                .map_err(crate::error::Error::io)?;
            let zoom = state
                .0
                .lock_unpoisoned()
                .get(webview.label())
                .and_then(|preview| preview.zoom)
                .filter(|(bounds, _)| *bounds == size)
                .map(|(_, ratio)| ratio);
            return Ok(ImageSize {
                width: size.width.saturating_sub(MARGIN * 2).max(1),
                height: size.height.saturating_sub(MARGIN * 2).max(1),
                zoom,
                shadow: None,
                window_state: None,
                pin_auto_ocr: None,
            });
        }
        "ocr" => crate::screenshot::ocr::open(&app, image.clone())?,
        "ocr-copy" => {
            let handle = app.clone();
            let view = webview.clone();
            crate::screenshot::ocr::copy_text(image.clone(), move || {
                current(&view, &handle.state::<PreviewState>()).map(|_| ())
            })
            .await?;
        }
        "ready" => {
            visibility::ready(&app, webview.label().to_owned()).await?;
        }
        "save" => {
            save(&app, &webview.window(), image.clone()).await?;
        }
        "zoom-in" | "zoom-out" | "zoom-reset" => {
            let window = webview.window();
            let bounds = window.inner_size().map_err(crate::error::Error::io)?;
            // Keep the requested ratio separately from rounded native pixels,
            // so even tiny images can leave the 10% bound on the next wheel.
            let old = state
                .0
                .lock_unpoisoned()
                .get(webview.label())
                .and_then(|preview| preview.zoom)
                .filter(|(size, _)| *size == bounds)
                .map(|(_, ratio)| ratio)
                .unwrap_or_else(|| {
                    (f64::from(bounds.width.saturating_sub(MARGIN * 2).max(1))
                        / f64::from(image.summary.width))
                    .min(
                        f64::from(bounds.height.saturating_sub(MARGIN * 2).max(1))
                            / f64::from(image.summary.height),
                    )
                });
            let factor = if action == "zoom-in" { 1.1 } else { 1.0 / 1.1 };
            let ratio = if action == "zoom-reset" {
                1.0
            } else {
                (old * factor).clamp(0.1, 5.0)
            };
            let original = [image.summary.width, image.summary.height];
            let content = zoom_size(original, ratio);
            let maximum = zoom_size(original, 5.0);
            window
                .set_max_size(Some(PhysicalSize::new(
                    maximum.width + MARGIN * 2,
                    maximum.height + MARGIN * 2,
                )))
                .map_err(crate::error::Error::io)?;
            window
                .set_min_size(Some(PhysicalSize::new(MARGIN * 2 + 1, MARGIN * 2 + 1)))
                .map_err(crate::error::Error::io)?;
            let physical =
                PhysicalSize::new(content.width + MARGIN * 2, content.height + MARGIN * 2);
            // Resize from the existing top-left. Crossing a work-area edge
            // must not move the pin; the toolbar positions itself separately.
            window.set_size(physical).map_err(crate::error::Error::io)?;
            state
                .0
                .lock_unpoisoned()
                .get_mut(webview.label())
                .ok_or("贴图已关闭")?
                .zoom = Some((physical, ratio));
        }
        "request-close" => close_confirmation::request(&app, &webview.window())?,
        "close" => webview.window().close().map_err(crate::error::Error::io)?,
        "close-all" => close_all(&app)?,
        "drag" => {
            let locked = state
                .0
                .lock_unpoisoned()
                .get(webview.label())
                .is_some_and(|p| p.window_state.locked);
            if !locked {
                webview
                    .window()
                    .start_dragging()
                    .map_err(crate::error::Error::io)?;
            }
        }
        "show-main" => windows::show(&app)?,
        "copy" => {
            let image = image.clone();
            tauri::async_runtime::spawn_blocking(move || {
                let image = image.rgba()?;
                arboard::Clipboard::new()
                    .and_then(|mut clipboard| {
                        clipboard.set_image(arboard::ImageData {
                            width: image.width() as usize,
                            height: image.height() as usize,
                            bytes: std::borrow::Cow::Owned(image.into_raw()),
                        })
                    })
                    .map_err(|error| crate::error::Error::io(format!("无法复制图片：{error}")))
            })
            .await
            .map_err(crate::error::Error::io)??;
        }
        "rotate-left" | "rotate-right" => {
            let left = action == "rotate-left";
            let previous_image = image.clone();
            let rotated = tauri::async_runtime::spawn_blocking(move || {
                let rgba = image.rgba()?;
                CapturedImage::from_rgba(if left {
                    image::imageops::rotate270(&rgba)
                } else {
                    image::imageops::rotate90(&rgba)
                })
            })
            .await
            .map_err(crate::error::Error::io)??;
            let size = dimensions(&rotated);
            let window = webview.window();
            let monitor = window
                .current_monitor()
                .map_err(crate::error::Error::io)?
                .ok_or("显示器不存在")?;
            let area = monitor.work_area();
            let position = window.outer_position().map_err(crate::error::Error::io)?;
            let old = window.inner_size().map_err(crate::error::Error::io)?;
            let physical = PhysicalSize::new(old.height, old.width);
            let x = (position.x + (old.width as i32 - physical.width as i32) / 2).clamp(
                area.position.x,
                area.position.x + (area.size.width as i32 - physical.width as i32).max(0),
            );
            let y = (position.y + (old.height as i32 - physical.height as i32) / 2).clamp(
                area.position.y,
                area.position.y + (area.size.height as i32 - physical.height as i32).max(0),
            );
            let mut previews = state.0.lock_unpoisoned();
            let current = previews.get_mut(webview.label()).ok_or("图片预览已关闭")?;
            current.zoom = current
                .zoom
                .filter(|(bounds, _)| *bounds == old)
                .map(|(_, ratio)| (physical, ratio));
            current.image = Arc::new(rotated);
            let updated = current.image.clone();
            drop(previews);
            crate::screenshot::editor::attach_pin(
                &app,
                webview.label(),
                updated.clone(),
                Document::default(),
            );
            let recent_state = app.state::<crate::screenshot::ScreenshotState>();
            let mut recent = recent_state.recent.lock_unpoisoned();
            if recent
                .as_ref()
                .is_some_and(|recent| Arc::ptr_eq(recent, &previous_image))
            {
                *recent = Some(updated);
            }
            drop(recent);
            // The 500% native limit follows the new image orientation too.
            let maximum = zoom_size([size.width, size.height], 5.0);
            window
                .set_max_size(Some(PhysicalSize::new(
                    maximum.width + MARGIN * 2,
                    maximum.height + MARGIN * 2,
                )))
                .map_err(crate::error::Error::io)?;
            window.set_size(physical).map_err(crate::error::Error::io)?;
            window
                .set_position(PhysicalPosition::new(x, y))
                .map_err(crate::error::Error::io)?;
            super::session::request(&app);
            return Ok(size);
        }
        _ => return Err("不支持的图片操作".into()),
    }
    Ok(dimensions(&image))
}
