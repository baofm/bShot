//! Long screenshot orchestration and preview output.
use super::*;

// A failed start must release its native region and keyboard hook without
// cancelling the parent selection. Retrying uses a fresh child token.
struct ScrollStart {
    app: AppHandle,
    id: String,
    window: tauri::Window,
    cancellation: tokio_util::sync::CancellationToken,
    committed: bool,
}
impl Drop for ScrollStart {
    fn drop(&mut self) {
        if !self.committed {
            self.cancellation.cancel();
            let _ =
                crate::screenshot::windows::scroll_region(&self.window, [0, 0], [0; 4], &[], false);
        }
        if let Some(item) = self
            .app
            .state::<Selection>()
            .pending
            .lock_unpoisoned()
            .get_mut(&self.id)
        {
            item.scroll_starting = false;
        }
    }
}
fn validate_scroll_regions(
    regions: &[[i32; 4]],
    width: u32,
    height: u32,
) -> crate::error::Result<()> {
    if regions.is_empty()
        || regions.len() > 8
        || regions.iter().any(|r| {
            r[0] < 0
                || r[1] < 0
                || r[2] <= 0
                || r[3] <= 0
                || i64::from(r[0]) + i64::from(r[2]) > i64::from(width)
                || i64::from(r[1]) + i64::from(r[3]) > i64::from(height)
        })
    {
        return Err("长截图工具栏位置无效".into());
    }
    Ok(())
}

fn reserve_inline_output(active: &Mutex<bool>) -> crate::error::Result<()> {
    let mut active = active.lock_unpoisoned();
    if *active {
        return Err("正在输出截图，请稍候".into());
    }
    *active = true;
    Ok(())
}

struct InlineOutputGuard(AppHandle);
impl Drop for InlineOutputGuard {
    fn drop(&mut self) {
        *self
            .0
            .state::<crate::screenshot::ScreenshotState>()
            .inline_output
            .lock_unpoisoned() = false;
    }
}

#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub async fn screenshot_scroll(
    app: AppHandle,
    webview: Webview,
    id: String,
    action: String,
    rectangle: Option<[u32; 4]>,
    panel: Option<[i32; 4]>,
    regions: Option<Vec<[i32; 4]>>,
    horizontal: Option<bool>,
    delta: Option<i32>,
) -> crate::error::Result<Value> {
    let generation = crate::screenshot::capture_generation();
    crate::screenshot::require_generation(&app, generation)?;
    let source = frozen_source(&app, &webview, &id)?;
    if action == "start" {
        let rect = rectangle.ok_or("缺少长截图选区")?;
        if rect[2] < 48
            || rect[3] < 48
            || u64::from(rect[0]) + u64::from(rect[2]) > u64::from(source.width())
            || u64::from(rect[1]) + u64::from(rect[3]) > u64::from(source.height())
        {
            return Err("长截图选区无效或过小".into());
        }
        let (screen, target, cancellation) = {
            let state = app.state::<Selection>();
            let mut pending = state.pending.lock_unpoisoned();
            let item = pending.get_mut(&id).ok_or("截图已结束")?;
            if item.scroll.is_some()
                || item.scroll_starting
                || item.refreshing
                || *app
                    .state::<crate::screenshot::ScreenshotState>()
                    .inline_output
                    .lock_unpoisoned()
            {
                return Err("长截图已开始".into());
            }
            let screen = item
                .windows
                .iter()
                .find(|s| s.label == webview.label())
                .ok_or("截图来源无效")?
                .clone();
            let x = screen.position.x + rect[0] as i32;
            let y = screen.position.y + rect[1] as i32;
            let target = item
                .targets
                .iter()
                .find(|t| {
                    crate::screenshot::windows::contains(
                        t.rectangle,
                        x + rect[2] as i32 / 2,
                        y + rect[3] as i32 / 2,
                    )
                })
                .cloned()
                .ok_or("请选择需要滚动的窗口内容")?;
            item.scroll_starting = true;
            (screen, target, item.scroll_cancel.child_token())
        };
        let mut start = ScrollStart {
            app: app.clone(),
            id: id.clone(),
            window: webview.window(),
            cancellation: cancellation.clone(),
            committed: false,
        };
        let local = [
            rect[0] as i32,
            rect[1] as i32,
            rect[2] as i32,
            rect[3] as i32,
        ];
        let controls = regions.unwrap_or_else(|| panel.into_iter().collect());
        validate_scroll_regions(&controls, screen.size.width, screen.size.height)?;
        crate::screenshot::windows::scroll_region(
            &webview.window(),
            [screen.size.width as i32, screen.size.height as i32],
            local,
            &controls,
            true,
        )?;
        let absolute = [
            screen.position.x + local[0],
            screen.position.y + local[1],
            local[2],
            local[3],
        ];
        tokio::time::sleep(Duration::from_millis(100)).await;
        let capture = tauri::async_runtime::spawn_blocking(move || {
            crate::screenshot::scroll::Capture::new(
                absolute,
                target,
                horizontal.unwrap_or(false),
                cancellation,
            )
        })
        .await
        .map_err(crate::error::Error::io)??;
        crate::screenshot::require_generation(&app, generation)?;
        if start.cancellation.is_cancelled() {
            return Err("截图已结束".into());
        }
        #[cfg(windows)]
        crate::screenshot::scroll_keys::start(
            app.clone(),
            webview.label().to_string(),
            start.cancellation.clone(),
        )?;
        app.state::<Selection>()
            .pending
            .lock_unpoisoned()
            .get_mut(&id)
            .ok_or("截图已结束")?
            .scroll = Some(Arc::new(Mutex::new(capture)));
        start.committed = true;
        return Ok(json!({"started":true}));
    }
    let capture = app
        .state::<Selection>()
        .pending
        .lock_unpoisoned()
        .get(&id)
        .and_then(|p| p.scroll.clone())
        .ok_or("长截图尚未开始")?;
    if action == "stop" {
        if *app
            .state::<crate::screenshot::ScreenshotState>()
            .inline_output
            .lock_unpoisoned()
        {
            return Err("正在输出截图，请稍候".into());
        }
        capture.lock_unpoisoned().cancellation.cancel();
        #[cfg(windows)]
        crate::screenshot::scroll_keys::wait_stopped().await?;
        crate::screenshot::windows::scroll_region(&webview.window(), [0, 0], [0; 4], &[], false)?;
        app.state::<Selection>()
            .pending
            .lock_unpoisoned()
            .get_mut(&id)
            .ok_or("截图已结束")?
            .scroll = None;
        webview
            .window()
            .set_focus()
            .map_err(crate::error::Error::io)?;
        return Ok(json!({"stopped":true}));
    }
    if action == "layout" {
        let controls = regions.ok_or("缺少长截图工具栏位置")?;
        let state = app.state::<Selection>();
        let pending = state.pending.lock_unpoisoned();
        let screen = pending
            .get(&id)
            .and_then(|p| p.windows.iter().find(|s| s.label == webview.label()))
            .ok_or("截图已结束")?;
        validate_scroll_regions(&controls, screen.size.width, screen.size.height)?;
        let r = rectangle.ok_or("缺少长截图选区")?;
        if r[2] == 0
            || r[3] == 0
            || u64::from(r[0]) + u64::from(r[2]) > u64::from(screen.size.width)
            || u64::from(r[1]) + u64::from(r[3]) > u64::from(screen.size.height)
        {
            return Err("长截图选区无效".into());
        }
        crate::screenshot::windows::scroll_region(
            &webview.window(),
            [screen.size.width as i32, screen.size.height as i32],
            r.map(|v| v as i32),
            &controls,
            true,
        )?;
        return Ok(json!({"updated":true}));
    }
    if ["step", "restart", "trim-start", "trim-end"].contains(&action.as_str()) {
        if *app
            .state::<crate::screenshot::ScreenshotState>()
            .inline_output
            .lock_unpoisoned()
        {
            return Err("正在输出截图，请稍候".into());
        }
        let handle = app.clone();
        return tauri::async_runtime::spawn_blocking(move || {
            let mut capture=capture.try_lock().map_err(|_|"正在处理上一帧")?;
            crate::screenshot::require_generation(&handle,generation)?;
            if action=="restart" { *capture=crate::screenshot::scroll::Capture::new(capture.rectangle,capture.target.clone(),horizontal.unwrap_or(capture.horizontal),capture.cancellation.clone())?; }
            else if action.starts_with("trim-") { if !capture.matched { return Err("请先回滚到预览绿框位置再裁剪".into()); } capture.stitcher.trim(action=="trim-start"); }
            else if let Err(e)=capture.step(delta.unwrap_or(0)) { capture.message=e.to_string(); capture.stop_auto=true; }
            let (width,height)=capture.dimensions();
            Ok(json!({"width":width,"height":height,"frames":capture.stitcher.frames,"message":capture.message,"stopAuto":capture.stop_auto,"waiting":capture.waiting,"matched":capture.matched,"viewport":capture.stitcher.viewport(),"direction":capture.stitcher.direction}))
        }).await.map_err(crate::error::Error::io)?;
    }
    if ["finish", "pin", "copy", "png", "ocr-copy"].contains(&action.as_str()) {
        reserve_inline_output(&app.state::<crate::screenshot::ScreenshotState>().inline_output)?;
        let _output_guard = InlineOutputGuard(app.clone());
        let snapshot = capture.clone();
        let image = tauri::async_runtime::spawn_blocking(move || {
            let capture = snapshot.lock_unpoisoned();
            crate::capture_image::CapturedImage::from_capture(capture.image()).map(Arc::new)
        })
        .await
        .map_err(crate::error::Error::io)??;
        crate::screenshot::require_generation(&app, generation)?;
        frozen_source(&app, &webview, &id)?;
        match action.as_str() {
            "ocr-copy" => {
                let handle = app.clone();
                let view = webview.clone();
                let request_id = id.clone();
                crate::screenshot::ocr::copy_text(image.clone(), move || {
                    crate::screenshot::require_generation(&handle, generation)?;
                    frozen_source(&handle, &view, &request_id).map(|_| ())
                })
                .await?;
                crate::screenshot::require_generation(&app, generation)?;
                frozen_source(&app, &webview, &id)?;
                return Ok(json!({"cancelled":true,"textCopied":true}));
            }
            "finish" => crate::screenshot::editor::open(&app, image.clone(), Default::default())?,
            "pin" => {
                let label = crate::image_preview::open_at(
                    &app,
                    image.clone(),
                    image.clone(),
                    Default::default(),
                    None,
                )?;
                crate::image_preview::wait_ready(&app, &label).await?;
            }
            "copy" => {
                let image = image.clone();
                tauri::async_runtime::spawn_blocking(move || {
                    crate::screenshot::editor::copy(&image)
                })
                .await
                .map_err(crate::error::Error::io)??;
            }
            "png" => {
                #[cfg(windows)]
                let _keys = crate::screenshot::scroll_keys::suspend_for_dialog();
                if !crate::screenshot::editor::export(
                    &app,
                    &webview.window(),
                    image.clone(),
                    "png",
                    || {
                        crate::screenshot::require_generation(&app, generation)?;
                        frozen_source(&app, &webview, &id).map(|_| ())
                    },
                )
                .await?
                {
                    return Ok(json!({"cancelled":true}));
                }
            }
            _ => unreachable!(),
        }
        if action != "finish" {
            let result = crate::screenshot::editor::save_history(
                &app,
                id.clone(),
                image.clone(),
                image,
                Default::default(),
            )
            .await;
            if let Err(error) = result {
                crate::screen_selection::mark_output_complete(&app, &webview, &id)?;
                capture.lock_unpoisoned().cancellation.cancel();
                return Ok(
                    json!({"completed":true,"warning":format!("图片已输出，但历史保存失败：{error}")}),
                );
            }
        }
        capture.lock_unpoisoned().cancellation.cancel();
        mark_output_complete(&app, &webview, &id)?;
        return Ok(json!({"completed":true}));
    }
    Err("不支持的长截图操作".into())
}

#[tauri::command]
pub async fn read_scroll_preview(
    app: AppHandle,
    webview: Webview,
    id: String,
) -> crate::error::Result<tauri::ipc::Response> {
    frozen_source(&app, &webview, &id)?;
    let capture = app
        .state::<Selection>()
        .pending
        .lock_unpoisoned()
        .get(&id)
        .and_then(|p| p.scroll.clone())
        .ok_or("长截图尚未开始")?;
    tauri::async_runtime::spawn_blocking(move || {
        let image = capture.try_lock().map_err(|_| "正在处理上一帧")?.preview();
        // The preview does not need a second thumbnail or CapturedImage metadata.
        let png = crate::capture_image::encode_png_mode(&image, true)?;
        Ok(tauri::ipc::Response::new(png))
    })
    .await
    .map_err(crate::error::Error::io)?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn inline_output_reservation_rejects_concurrent_scroll_exports() {
        let active = Mutex::new(false);
        reserve_inline_output(&active).expect("first output acquires lock");
        assert!(reserve_inline_output(&active).is_err());
        *active.lock_unpoisoned() = false;
        reserve_inline_output(&active).expect("released lock allows next output");
    }
}
