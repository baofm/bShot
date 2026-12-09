//! Keep GDI resources for the recording's lifetime and pass native BGR pixels
//! directly to WIC. Screenshot capture remains independent of this hot path.
use super::{Result, annotation::Raster, jpeg::Encoder, model::Region};
use std::{ptr::NonNull, sync::Arc};
use windows::Win32::Graphics::Gdi::*;

struct Screen(HDC);
impl Drop for Screen {
    fn drop(&mut self) {
        unsafe {
            ReleaseDC(None, self.0);
        }
    }
}
struct Surface {
    dc: HDC,
    bitmap: HBITMAP,
    previous: HGDIOBJ,
    bits: NonNull<u8>,
    width: u32,
    height: u32,
}
impl Surface {
    fn new(screen: HDC, width: u32, height: u32) -> Result<Self> {
        if width == 0 || height == 0 || u64::from(width) * u64::from(height) > 16 * 1024 * 1024 {
            return Err("录制画面尺寸无效".into());
        }
        unsafe {
            let dc = CreateCompatibleDC(Some(screen));
            if dc.is_invalid() {
                return Err("无法创建录制画布".into());
            }
            let info = BITMAPINFO {
                bmiHeader: BITMAPINFOHEADER {
                    biSize: std::mem::size_of::<BITMAPINFOHEADER>() as u32,
                    biWidth: width as i32,
                    biHeight: -(height as i32),
                    biPlanes: 1,
                    biBitCount: 32,
                    biCompression: BI_RGB.0,
                    ..Default::default()
                },
                ..Default::default()
            };
            let mut bits = std::ptr::null_mut();
            let bitmap =
                match CreateDIBSection(Some(screen), &info, DIB_RGB_COLORS, &mut bits, None, 0) {
                    Ok(value) => value,
                    Err(error) => {
                        let _ = DeleteDC(dc);
                        return Err(crate::error::Error::io(error));
                    }
                };
            let previous = SelectObject(dc, bitmap.into());
            if previous.is_invalid() || bits.is_null() {
                let _ = DeleteObject(bitmap.into());
                let _ = DeleteDC(dc);
                return Err("无法初始化录制画布".into());
            }
            Ok(Self {
                dc,
                bitmap,
                previous,
                bits: NonNull::new(bits.cast()).expect("DIB pixels"),
                width,
                height,
            })
        }
    }
    fn bytes(&self) -> &[u8] {
        // The DIB owns exactly width * height BGRA pixels and outlives this slice.
        unsafe {
            std::slice::from_raw_parts(
                self.bits.as_ptr(),
                self.width as usize * self.height as usize * 4,
            )
        }
    }
    fn bytes_mut(&mut self) -> &mut [u8] {
        unsafe {
            std::slice::from_raw_parts_mut(
                self.bits.as_ptr(),
                self.width as usize * self.height as usize * 4,
            )
        }
    }
    fn blend(&mut self, layer: &Surface, x: u32, y: u32) -> Result<()> {
        unsafe {
            AlphaBlend(
                self.dc,
                x as i32,
                y as i32,
                layer.width as i32,
                layer.height as i32,
                layer.dc,
                0,
                0,
                layer.width as i32,
                layer.height as i32,
                BLENDFUNCTION {
                    BlendOp: AC_SRC_OVER as u8,
                    BlendFlags: 0,
                    SourceConstantAlpha: 255,
                    AlphaFormat: AC_SRC_ALPHA as u8,
                },
            )
            .ok()
            .map_err(crate::error::Error::io)?;
            GdiFlush().ok().map_err(crate::error::Error::io)
        }
    }
}
impl Drop for Surface {
    fn drop(&mut self) {
        unsafe {
            let _ = GdiFlush();
            SelectObject(self.dc, self.previous);
            let _ = DeleteObject(self.bitmap.into());
            let _ = DeleteDC(self.dc);
        }
    }
}
pub(super) struct Capture {
    surface: Surface,
    layer: Option<(Arc<Raster>, Surface)>,
    screen: Screen,
    region: Region,
}
impl Capture {
    pub fn new(region: Region) -> Result<Self> {
        let screen = Screen(unsafe { GetDC(None) });
        if screen.0.is_invalid() {
            return Err("无法读取桌面".into());
        }
        Ok(Self {
            surface: Surface::new(screen.0, region.width, region.height)?,
            layer: None,
            screen,
            region,
        })
    }
    pub fn frame(&mut self, layer: Option<Arc<Raster>>, encoder: &Encoder) -> Result<&[u8]> {
        // The annotation raster changes only when the drawing changes; convert
        // its alpha once and let native GDI blend it into each captured frame.
        if let Some(layer) = layer {
            if !self
                .layer
                .as_ref()
                .is_some_and(|(old, _)| Arc::ptr_eq(old, &layer))
            {
                let mut surface =
                    Surface::new(self.screen.0, layer.pixels.width(), layer.pixels.height())?;
                encoder.premultiply(&layer.pixels, surface.bytes_mut())?;
                self.layer = Some((layer, surface));
            }
        } else {
            self.layer = None;
        }
        unsafe {
            BitBlt(
                self.surface.dc,
                0,
                0,
                self.region.width as i32,
                self.region.height as i32,
                Some(self.screen.0),
                self.region.x,
                self.region.y,
                SRCCOPY | CAPTUREBLT,
            )
            .map_err(crate::error::Error::io)?;
            GdiFlush().ok().map_err(crate::error::Error::io)?;
        }
        if let Some((layer, surface)) = &self.layer {
            self.surface.blend(surface, layer.x, layer.y)?;
        }
        Ok(self.surface.bytes())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn native_layer_preserves_alpha_color_and_offset() {
        let screen = Screen(unsafe { GetDC(None) });
        let mut base = Surface::new(screen.0, 10, 10).unwrap();
        for pixel in base.bytes_mut().chunks_exact_mut(4) {
            pixel.copy_from_slice(&[40, 30, 20, 255]);
        }
        let mut layer = Surface::new(screen.0, 3, 2).unwrap();
        let rgba = image::RgbaImage::from_pixel(3, 2, image::Rgba([220, 100, 60, 128]));
        Encoder::new()
            .unwrap()
            .premultiply(&rgba, layer.bytes_mut())
            .unwrap();
        base.blend(&layer, 4, 5).unwrap();
        assert_eq!(&base.bytes()[..3], &[40, 30, 20]);
        let pixel = &base.bytes()[(5 * 10 + 4) * 4..][..3];
        for (got, expected) in pixel.iter().zip([50u8, 65, 120]) {
            assert!(got.abs_diff(expected) <= 1, "{pixel:?}");
        }
    }
}
