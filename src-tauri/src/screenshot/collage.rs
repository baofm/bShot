use crate::sync_ext::MutexExt;
use super::{document::Document, editor, history};
use crate::{capture_image::CapturedImage, state::AppState, error::Result};
use base64::Engine;
use serde::Deserialize;
use std::{collections::HashSet, io::Cursor, sync::Arc};
use tauri::{AppHandle, Manager, Webview};

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Layout {
    vertical: bool,
    align: String,
    gap: u32,
    background: String,
}

type CollageGeometry = (u32, u32, Vec<(u32, u32)>);

fn geometry(sizes: &[(u32, u32)], layout: &Layout) -> Result<CollageGeometry> {
    if !(2..=20).contains(&sizes.len())
        || layout.gap > 200
        || !["start", "center", "end"].contains(&layout.align.as_str())
        || !["transparent", "white", "black"].contains(&layout.background.as_str())
    {
        return Err("请选择 2–20 张图片，间距为 0–200 px".into());
    }
    let mut main = u64::from(layout.gap) * (sizes.len() - 1) as u64;
    let mut cross = 0;
    for &(w, h) in sizes {
        if w == 0 || h == 0 {
            return Err("图片尺寸无效".into());
        }
        main += u64::from(if layout.vertical { h } else { w });
        cross = cross.max(if layout.vertical { w } else { h });
    }
    if main.checked_mul(u64::from(cross)).is_none_or(|pixels| pixels > crate::clipboard_image::MAX_PIXELS as u64) {
        return Err("拼接结果超过 1600 万像素，请减少图片数量或间距".into());
    }
    let mut position = 0;
    let offsets = sizes
        .iter()
        .map(|&(w, h)| {
            let extra = cross - if layout.vertical { w } else { h };
            let offset = match layout.align.as_str() {
                "center" => extra / 2,
                "end" => extra,
                _ => 0,
            };
            let point = if layout.vertical {
                (offset, position)
            } else {
                (position, offset)
            };
            position += if layout.vertical { h } else { w };
            position += layout.gap;
            point
        })
        .collect();
    Ok(if layout.vertical {
        (cross, main as u32, offsets)
    } else {
        (main as u32, cross, offsets)
    })
}

fn compose(pngs: &[Vec<u8>], sizes: &[(u32, u32)], layout: &Layout) -> Result<CapturedImage> {
    let (width, height, offsets) = geometry(sizes, layout)?;
    let color = match layout.background.as_str() {
        "white" => [255, 255, 255, 255],
        "black" => [0, 0, 0, 255],
        _ => [0, 0, 0, 0],
    };
    let mut output = image::RgbaImage::from_pixel(width, height, image::Rgba(color));
    for (png, (x, y)) in pngs.iter().zip(offsets) {
        let image = crate::image_file::decode(png, "image/png")?;
        image::imageops::overlay(&mut output, &image, x.into(), y.into());
    }
    CapturedImage::from_capture_pixels(&output)
}

#[tauri::command]
pub async fn screenshot_collage(
    app: AppHandle,
    webview: Webview,
    action: String,
    ids: Vec<String>,
    layout: Option<Layout>,
) -> Result<serde_json::Value> {
    if webview.label() != "screenshot-history" {
        return Err("请从截图历史选择图片进行拼接".into());
    }
    if !(2..=20).contains(&ids.len()) || !["sources", "create"].contains(&action.as_str()) {
        return Err("请选择 2–20 张图片进行拼接".into());
    }
    tauri::async_runtime::spawn_blocking(move || {
        let root = app.state::<AppState>().data_dir.join("screenshots");
        let state = app.state::<editor::ScreenshotState>();
        let mut seen = HashSet::new(); let mut pngs = Vec::new(); let mut sizes = Vec::new(); let mut sources = Vec::new();
        let mut total_bytes = 0;
        for id in &ids {
            if !seen.insert(id) { return Err("拼接图片重复".into()); }
            let _guard = state.history_mutation.lock_unpoisoned();
            let (_,png) = history::read(&root,id,"rendered")?;
            let (w,h) = image::ImageReader::new(Cursor::new(&png)).with_guessed_format().map_err(crate::error::Error::io)?.into_dimensions().map_err(crate::error::Error::io)?;
            sizes.push((w,h));
            if action == "sources" {
                let (_,thumb) = history::read(&root,id,"thumbnail")?;
                sources.push(serde_json::json!({"id":id,"width":w,"height":h,"url":format!("data:image/png;base64,{}",base64::engine::general_purpose::STANDARD.encode(thumb))}));
            } else {
                total_bytes += png.len();
                if total_bytes > 128 * 1024 * 1024 { return Err("所选图片数据超过 128 MiB，请减少数量".into()); }
                pngs.push(png);
            }
        }
        if action == "sources" { return Ok(serde_json::json!(sources)); }
        let image = compose(&pngs,&sizes,&layout.ok_or("缺少拼接布局")?)?;
        let summary = serde_json::json!({"width":image.summary.width,"height":image.summary.height});
        editor::open(&app,Arc::new(image),Document::default())?;
        Ok(summary)
    }).await.map_err(crate::error::Error::io)?
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn collage_preserves_order_alignment_gap_and_pixels() {
        let a = CapturedImage::from_rgba(image::RgbaImage::from_pixel(
            2,
            3,
            image::Rgba([255, 0, 0, 255]),
        ))
        .unwrap();
        let b = CapturedImage::from_rgba(image::RgbaImage::from_pixel(
            3,
            1,
            image::Rgba([0, 255, 0, 255]),
        ))
        .unwrap();
        let mut layout = Layout {
            vertical: false,
            align: "center".into(),
            gap: 2,
            background: "transparent".into(),
        };
        let result = compose(
            &[a.png.as_ref().clone(), b.png.as_ref().clone()],
            &[(2, 3), (3, 1)],
            &layout,
        )
        .unwrap()
        .rgba()
        .unwrap();
        assert_eq!(result.dimensions(), (7, 3));
        assert_eq!(result.get_pixel(0, 0).0, [255, 0, 0, 255]);
        assert_eq!(result.get_pixel(3, 1).0, [0, 0, 0, 0]);
        assert_eq!(result.get_pixel(4, 1).0, [0, 255, 0, 255]);
        assert_eq!(result.get_pixel(4, 0).0, [0, 0, 0, 0]);
        layout.vertical = true;
        layout.align = "end".into();
        layout.background = "white".into();
        let result = compose(
            &[b.png.as_ref().clone(), a.png.as_ref().clone()],
            &[(3, 1), (2, 3)],
            &layout,
        )
        .unwrap()
        .rgba()
        .unwrap();
        assert_eq!(result.dimensions(), (3, 6));
        assert_eq!(result.get_pixel(0, 0).0, [0, 255, 0, 255]);
        assert_eq!(result.get_pixel(0, 3).0, [255, 255, 255, 255]);
        assert_eq!(result.get_pixel(1, 3).0, [255, 0, 0, 255]);
        assert!(geometry(&[(4000, 4000), (4000, 4000)], &layout).is_err());
    }
}
