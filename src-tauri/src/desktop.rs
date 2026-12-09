use crate::error::{Error, Result};
use serde_json::{Value, json};
#[cfg(target_os = "macos")]
pub(crate) fn capture_rgba(value: &Value) -> Result<image::RgbaImage> {
    let width = integer(value, "width")?;
    let height = integer(value, "height")?;
    if width <= 0 || height <= 0 { return Err(Error::invalid("截图尺寸无效")); }
    crate::platform::macos::capture(integer(value, "x")?, integer(value, "y")?, width as u32, height as u32)
}

#[cfg(target_os = "macos")]
pub(crate) fn color(value: &Value) -> Result<Value> {
    let image = crate::platform::macos::capture(integer(value, "x")?, integer(value, "y")?, 1, 1)?;
    let pixel = image.get_pixel(0, 0);
    Ok(json!({"r":pixel[0],"g":pixel[1],"b":pixel[2]}))
}
#[cfg(windows)]
pub(crate) fn color(value: &Value) -> Result<Value> {
    use windows::Win32::Graphics::Gdi::{GetDC, GetPixel, ReleaseDC};
    let x = integer(value, "x")?;
    let y = integer(value, "y")?;
    let rgb = unsafe {
        let dc = GetDC(None);
        let pixel = GetPixel(dc, x, y);
        ReleaseDC(None, dc);
        pixel.0
    };
    if rgb == u32::MAX {
        return Err(Error::invalid("坐标不在屏幕范围内"));
    }
    Ok(json!({"r":rgb&255,"g":(rgb>>8)&255,"b":(rgb>>16)&255}))
}
fn integer(value: &Value, name: &str) -> Result<i32> {
    value
        .get(name)
        .and_then(Value::as_i64)
        .and_then(|v| i32::try_from(v).ok())
        .ok_or_else(|| Error::invalid(format!("缺少整数 {name}")))
}

#[cfg(windows)]
pub(crate) fn capture_rgba(value: &Value) -> Result<image::RgbaImage> {
    let started = std::time::Instant::now();
    let timing = |stage: &str| {
        if std::env::var_os("BSHOT_SCREENSHOT_TIMINGS").is_some() {
            eprintln!(
                "screenshot-pixels {stage}: {} ms",
                started.elapsed().as_millis()
            );
        }
    };
    use windows::Win32::Graphics::Gdi::*;
    let x = integer(value, "x")?;
    let y = integer(value, "y")?;
    let width = integer(value, "width")?;
    let height = integer(value, "height")?;
    if width <= 0 || height <= 0 || i64::from(width) * i64::from(height) > 16 * 1024 * 1024 {
        return Err(Error::limit("截图区域最多1600万像素"));
    }
    unsafe {
        let screen = GetDC(None);
        let memory = CreateCompatibleDC(Some(screen));
        let bitmap = CreateCompatibleBitmap(screen, width, height);
        let previous = SelectObject(memory, bitmap.into());
        let copied = BitBlt(
            memory,
            0,
            0,
            width,
            height,
            Some(screen),
            x,
            y,
            SRCCOPY | CAPTUREBLT,
        );
        SelectObject(memory, previous);
        let mut info = BITMAPINFO::default();
        info.bmiHeader.biSize = std::mem::size_of::<BITMAPINFOHEADER>() as u32;
        info.bmiHeader.biWidth = width;
        info.bmiHeader.biHeight = -height;
        info.bmiHeader.biPlanes = 1;
        info.bmiHeader.biBitCount = 32;
        info.bmiHeader.biCompression = BI_RGB.0;
        let mut pixels = vec![0u8; (width as usize) * (height as usize) * 4];
        let rows = GetDIBits(
            memory,
            bitmap,
            0,
            height as u32,
            Some(pixels.as_mut_ptr().cast()),
            &mut info,
            DIB_RGB_COLORS,
        );
        let _ = DeleteObject(bitmap.into());
        let _ = DeleteDC(memory);
        ReleaseDC(None, screen);
        copied.map_err(|e| Error::new("IO_ERROR", e.to_string()))?;
        timing("gdi");
        if rows != height {
            return Err(Error::new("IO_ERROR", "屏幕像素读取失败"));
        }
        crate::screenshot::pixels::opaque_rgba(&mut pixels);
        timing("rgba");
        image::RgbaImage::from_raw(width as u32, height as u32, pixels)
            .ok_or_else(|| Error::invalid("截图尺寸无效"))
    }
}
