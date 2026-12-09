use crate::sync_ext::MutexExt;
use super::{Result, Session, session};
use std::sync::Arc;
use tauri::{AppHandle, Emitter, Manager, Webview};

#[derive(Default)]
pub(super) struct Layer {
    pub generation: u32,
    pub pixels: Option<Arc<Raster>>,
    pub state: Option<serde_json::Value>,
}
pub(super) struct Raster {
    pub pixels: image::RgbaImage,
    pub x: u32,
    pub y: u32,
}
fn trim(pixels: image::RgbaImage) -> Option<Raster> {
    let (mut left, mut top, mut right, mut bottom) = (pixels.width(), pixels.height(), 0, 0);
    for (x, y, pixel) in pixels.enumerate_pixels() {
        if pixel[3] == 0 {
            continue;
        }
        left = left.min(x);
        top = top.min(y);
        right = right.max(x + 1);
        bottom = bottom.max(y + 1);
    }
    (right > left && bottom > top).then(|| Raster {
        pixels: image::imageops::crop_imm(&pixels, left, top, right - left, bottom - top)
            .to_image(),
        x: left,
        y: top,
    })
}
fn overlay_session(app: &AppHandle, webview: &Webview) -> Result<Arc<Session>> {
    if webview.label() != "recording-border" {
        return Err("绘制操作来源无效".into());
    }
    app.state::<super::Recording>()
        .session
        .lock()
        .unwrap()
        .clone()
        .ok_or("录屏会话已结束".into())
}

#[tauri::command]
pub fn recording_annotation(
    app: AppHandle,
    webview: Webview,
    command: serde_json::Value,
) -> Result<()> {
    let s = session(&app, &webview)?;
    if command.to_string().len() > 4096 {
        return Err("绘制指令过长".into());
    }
    if command["action"] == "sync" {
        if let Some(state) = &s.layer.lock_unpoisoned().state {
            app.emit_to("recording", "recording-annotation-state", state)
                .map_err(crate::error::Error::io)?;
        }
        return Ok(());
    }
    if !matches!(
        s.data.lock_unpoisoned().phase.as_str(),
        "ready" | "countdown" | "recording" | "paused"
    ) {
        return Err("当前不能绘制".into());
    }
    if command["value"]
        .as_str()
        .is_some_and(|v| v.starts_with("mosaic"))
    {
        return Err("录屏不支持马赛克".into());
    }
    app.emit_to("recording-border", "recording-annotation-command", command)
        .map_err(crate::error::Error::io)
}

#[tauri::command]
pub fn recording_annotation_state(
    app: AppHandle,
    webview: Webview,
    state: serde_json::Value,
    interactive: bool,
) -> Result<()> {
    let s = overlay_session(&app, &webview)?;
    if state.to_string().len() > 8192 {
        return Err("绘制状态过长".into());
    }
    let (first, was_interactive) = {
        let mut layer = s.layer.lock_unpoisoned();
        let first = layer.state.is_none();
        let was_interactive = layer
            .state
            .as_ref()
            .is_some_and(|s| s["interactive"] == true);
        layer.state = Some(state.clone());
        (first, was_interactive)
    };
    if let Some(w) = app.get_webview_window("recording-border") {
        if first || interactive != was_interactive {
            w.set_ignore_cursor_events(!interactive)
                .map_err(crate::error::Error::io)?;
        }
        if first {
            w.show().map_err(crate::error::Error::io)?;
        }
        if interactive && !was_interactive {
            let _ = crate::windows::focus(&w);
        }
    }
    app.emit_to("recording", "recording-annotation-state", state)
        .map_err(crate::error::Error::io)
}

#[tauri::command]
pub async fn recording_overlay(
    app: AppHandle,
    webview: Webview,
    request: tauri::ipc::Request<'_>,
) -> Result<()> {
    let s = overlay_session(&app, &webview)?;
    let tauri::ipc::InvokeBody::Raw(bytes) = request.body() else {
        return Err("绘制画面需要二进制数据".into());
    };
    // Prefix generation prevents a pending canvas encode from restoring old drawings after rerecord.
    if bytes.len() < 4 || bytes.len() > 80_000_000 {
        return Err("绘制画面大小无效".into());
    }
    let generation = u32::from_le_bytes(bytes[..4].try_into().unwrap());
    if generation != s.layer.lock_unpoisoned().generation {
        return Ok(());
    }
    let png = bytes[4..].to_vec();
    tauri::async_runtime::spawn_blocking(move || {
        use image::ImageDecoder;
        let decoder = image::codecs::png::PngDecoder::new(std::io::Cursor::new(png))
            .map_err(crate::error::Error::io)?;
        if decoder.dimensions() != (s.region.width, s.region.height) {
            return Err("绘制画面尺寸不匹配".into());
        }
        let pixels = image::DynamicImage::from_decoder(decoder)
            .map_err(crate::error::Error::io)?
            .into_rgba8();
        let raster = trim(pixels).map(Arc::new);
        let mut layer = s.layer.lock_unpoisoned();
        if generation == layer.generation {
            layer.pixels = raster;
        }
        Ok(())
    })
    .await
    .map_err(crate::error::Error::io)?
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn trim_preserves_alpha_and_coordinates_without_empty_composite() {
        let mut image = image::RgbaImage::new(100, 80);
        assert!(trim(image.clone()).is_none());
        image.put_pixel(40, 20, image::Rgba([255, 0, 0, 102]));
        image.put_pixel(70, 35, image::Rgba([255, 0, 0, 255]));
        let raster = trim(image).unwrap();
        assert_eq!(
            (raster.x, raster.y, raster.pixels.dimensions()),
            (40, 20, (31, 16))
        );
        let mut target = image::RgbaImage::from_pixel(100, 80, image::Rgba([0, 0, 0, 255]));
        image::imageops::overlay(
            &mut target,
            &raster.pixels,
            raster.x.into(),
            raster.y.into(),
        );
        assert_eq!(target.get_pixel(40, 20)[0], 102);
        assert_eq!(target.get_pixel(70, 35)[0], 255);
    }
}
