use crate::error::{Error, Result};
use base64::Engine;
use serde::Serialize;
use std::sync::Arc;

fn canvas_dimensions(bytes: &[u8]) -> crate::error::Result<(u32, u32)> {
    if bytes.len() < 8 || bytes.len() > crate::clipboard_image::MAX_PIXELS * 4 + 8 { return Err("画布像素大小无效".into()); }
    let width = u32::from_le_bytes(bytes[..4].try_into().unwrap());
    let height = u32::from_le_bytes(bytes[4..8].try_into().unwrap());
    let pixels = u64::from(width) * u64::from(height);
    if pixels == 0 || pixels > crate::clipboard_image::MAX_PIXELS as u64 || pixels * 4 != (bytes.len()-8) as u64 {
        return Err("画布尺寸与像素不一致".into());
    }
    Ok((width, height))
}

/// Encode a bounded RGBA canvas off the WebView thread. WKWebView can return
/// empty or differently sized PNGs when a live canvas changes during toBlob.
#[tauri::command]
pub async fn encode_canvas_png(webview: tauri::Webview, request: tauri::ipc::Request<'_>) -> crate::error::Result<tauri::ipc::Response> {
    let label = webview.label();
    if !(label.starts_with("screen-") || label.starts_with("screenshot-editor-") || label.starts_with("image-preview-") || label == "recording-border") {
        return Err("此窗口不能编码标注图像".into());
    }
    let tauri::ipc::InvokeBody::Raw(bytes) = request.body() else { return Err("画布需要二进制像素".into()); };
    let (width, height) = canvas_dimensions(bytes)?;
    let pixels = bytes[8..].to_vec();
    tauri::async_runtime::spawn_blocking(move || {
        let image = image::RgbaImage::from_raw(width, height, pixels).ok_or("画布尺寸无效")?;
        let png = encode_png_mode(&image, true).map_err(crate::error::Error::io)?;
        if png.len() > crate::image_file::MAX_BYTES { return Err("PNG 图片超过 32 MiB".into()); }
        Ok(tauri::ipc::Response::new(png))
    }).await.map_err(crate::error::Error::io)?
}
#[derive(Clone, Serialize)]
pub struct ImageSummary {
    pub width: u32,
    pub height: u32,
    pub thumbnail: String,
}
pub struct CapturedImage {
    pub png: Arc<Vec<u8>>,
    pub summary: ImageSummary,
    // Screenshot history uses a larger thumbnail than the launcher's input chip.
    pub(crate) history_thumbnail: Option<image::RgbaImage>,
}

impl CapturedImage {
    pub fn from_rgba(image: image::RgbaImage) -> Result<Self> {
        Self::from_rgba_encoding(&image, false)
    }

    pub fn from_capture(image: image::RgbaImage) -> Result<Self> {
        Self::from_capture_pixels(&image)
    }

    /// Borrow pixels only for this output; decoded images never enter the cache.
    pub(crate) fn from_capture_pixels(image: &image::RgbaImage) -> Result<Self> {
        Self::from_rgba_encoding(image, true)
    }

    fn from_rgba_encoding(image: &image::RgbaImage, fast: bool) -> Result<Self> {
        let width = image.width();
        let height = image.height();
        if width == 0
            || height == 0
            || u64::from(width) * u64::from(height) > crate::clipboard_image::MAX_PIXELS as u64
        {
            return Err(Error::limit("剪贴板图片最多 1600 万像素"));
        }
        let mut png = encode_png_mode(image, fast)?;
        // Fast compression may be larger; keep the existing 32 MiB policy.
        if fast && png.len() > 32 * 1024 * 1024 {
            png = encode_png(image)?;
        }
        Self::with_png(image, png, fast)
    }

    /// Validate browser-generated PNG once and retain its lossless encoded bytes.
    pub fn from_png(png: Vec<u8>) -> Result<Self> {
        Self::from_png_pixels(png).map(|(image, _)| image)
    }

    pub(crate) fn from_png_pixels(png: Vec<u8>) -> Result<(Self, image::RgbaImage)> {
        if png.len() > 32 * 1024 * 1024 {
            return Err(Error::limit("PNG 图片超过 32 MiB"));
        }
        if !png.starts_with(b"\x89PNG\r\n\x1a\n") {
            return Err(Error::invalid("截图输出必须是 PNG 图片"));
        }
        let image = crate::image_file::decode(&png, "image/png")?;
        let captured = Self::with_png(&image, png, true)?;
        Ok((captured, image))
    }

    fn with_png(image: &image::RgbaImage, png: Vec<u8>, screenshot: bool) -> Result<Self> {
        let (width, height) = image.dimensions();
        if png.len() > 32 * 1024 * 1024 {
            return Err(Error::limit("剪贴板 PNG 图片超过 32 MiB"));
        }
        let thumbnail = |pixels: &image::RgbaImage, w, h| {
            let (width, height) = pixels.dimensions();
            let scale = (w as f64 / width as f64).min(h as f64 / height as f64);
            image::imageops::thumbnail(pixels, (width as f64 * scale).round().max(1.0) as u32, (height as f64 * scale).round().max(1.0) as u32)
        };
        let history_thumbnail = screenshot.then(|| thumbnail(image, 240, 160));
        let thumbnail = thumbnail(history_thumbnail.as_ref().unwrap_or(image), 128, 128);
        let thumbnail = format!(
            "data:image/png;base64,{}",
            base64::engine::general_purpose::STANDARD.encode(encode_png(&thumbnail)?)
        );
        Ok(Self {
            png: Arc::new(png),
            history_thumbnail,
            summary: ImageSummary {
                width,
                height,
                thumbnail,
            },
        })
    }

    pub fn rgba(&self) -> Result<image::RgbaImage> {
        image::load_from_memory_with_format(&self.png, image::ImageFormat::Png)
            .map(image::DynamicImage::into_rgba8)
            .map_err(|error| Error::new("IO_ERROR", error.to_string()))
    }
}

fn encode_png(image: &image::RgbaImage) -> Result<Vec<u8>> {
    encode_png_mode(image, false)
}
pub(crate) fn encode_png_mode(image: &image::RgbaImage, fast: bool) -> Result<Vec<u8>> {
    let mut bytes = Vec::new();
    {
        let mut encoder = png::Encoder::new(&mut bytes, image.width(), image.height());
        if fast {
            encoder.set_compression(png::Compression::Fastest);
        }
        encoder.set_color(png::ColorType::Rgba);
        encoder.set_depth(png::BitDepth::Eight);
        let mut writer = encoder
            .write_header()
            .map_err(|error| Error::new("IO_ERROR", error.to_string()))?;
        writer
            .write_image_data(image.as_raw())
            .map_err(|error| Error::new("IO_ERROR", error.to_string()))?;
    }
    Ok(bytes)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn canvas_input_rejects_truncation_zero_overflow_and_mismatched_pixels() {
        let input = |width: u32, height: u32, length: usize| {
            let mut bytes = Vec::from(width.to_le_bytes());
            bytes.extend_from_slice(&height.to_le_bytes());
            bytes.resize(8 + length, 0);
            bytes
        };
        assert_eq!(canvas_dimensions(&input(2, 3, 24)).unwrap(), (2, 3));
        for bytes in [vec![], vec![0; 7], input(0, 2, 0), input(2, 3, 20), input(2, 3, 28), input(u32::MAX, u32::MAX, 0)] {
            assert!(canvas_dimensions(&bytes).is_err());
        }
    }

    #[test]
    fn borrowed_output_retains_exact_pixels_and_thumbnail_dimensions() {
        for (w, h) in [(1, 1), (17, 89), (641, 359)] {
            let pixels = image::RgbaImage::from_fn(w, h, |x,y| image::Rgba([x as u8,y as u8,157,(x+y) as u8]));
            let captured = CapturedImage::from_capture_pixels(&pixels).unwrap();
            let expected = image::DynamicImage::ImageRgba8(pixels.clone()).thumbnail(240,160).into_rgba8();
            assert_eq!(captured.history_thumbnail.as_ref().unwrap(), &expected);
            let png = captured.png.as_ref().clone();
            let (decoded, retained) = CapturedImage::from_png_pixels(png.clone()).unwrap();
            assert_eq!(retained, pixels);
            assert_eq!(decoded.png.as_slice(), png);
            assert_eq!(decoded.rgba().unwrap(), pixels);
            assert_eq!(decoded.summary.thumbnail, captured.summary.thumbnail);
        }
        assert!(CapturedImage::from_png_pixels(b"not a PNG".to_vec()).is_err());
    }
}
