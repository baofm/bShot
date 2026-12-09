//! WIC performs JPEG compression in the native codec, including debug builds.
//! A single factory is reused on the capture thread; frames remain ordinary JPEGs.
use std::path::Path;
use windows::{
    Win32::{
        Foundation::{GENERIC_READ, GENERIC_WRITE},
        Graphics::Imaging::*,
        System::{
            Com::{
                CLSCTX_INPROC_SERVER, COINIT_MULTITHREADED, CoCreateInstance, CoInitializeEx,
                CoUninitialize, StructuredStorage::PROPBAG2,
            },
            Variant::VARIANT,
        },
    },
    core::{HSTRING, PWSTR},
};
struct Apartment;
impl Drop for Apartment {
    fn drop(&mut self) {
        unsafe { CoUninitialize() }
    }
}
pub(super) struct Encoder {
    factory: IWICImagingFactory,
    _apartment: Apartment,
}
impl Encoder {
    pub fn new() -> crate::error::Result<Self> {
        unsafe {
            CoInitializeEx(None, COINIT_MULTITHREADED)
                .ok()
                .map_err(crate::error::Error::io)?;
            let apartment = Apartment;
            let factory = CoCreateInstance(&CLSID_WICImagingFactory, None, CLSCTX_INPROC_SERVER)
                .map_err(crate::error::Error::io)?;
            Ok(Self {
                factory,
                _apartment: apartment,
            })
        }
    }
    #[cfg(test)]
    fn save(&self, pixels: &image::RgbaImage, path: &Path) -> crate::error::Result<()> {
        unsafe {
            self.encode(
                pixels.as_raw(),
                pixels.width(),
                pixels.height(),
                &GUID_WICPixelFormat32bppRGBA,
                path,
            )
        }
        .map_err(|e| crate::error::Error::io(format!("录制画面压缩失败：{e}")))
    }
    pub fn save_bgrx(
        &self,
        pixels: &[u8],
        width: u32,
        height: u32,
        path: &Path,
    ) -> crate::error::Result<()> {
        unsafe { self.encode(pixels, width, height, &GUID_WICPixelFormat32bppBGR, path) }
            .map_err(|e| crate::error::Error::io(format!("录制画面压缩失败：{e}")))
    }
    pub fn decode(&self, path: &Path, pixels: &mut image::RgbaImage) -> crate::error::Result<()> {
        unsafe {
            let mut decode = || -> windows::core::Result<()> {
                let decoder = self.factory.CreateDecoderFromFilename(
                    &HSTRING::from(path.as_os_str()),
                    None,
                    GENERIC_READ,
                    WICDecodeMetadataCacheOnDemand,
                )?;
                let frame = decoder.GetFrame(0)?;
                let (mut width, mut height) = (0, 0);
                frame.GetSize(&mut width, &mut height)?;
                if (width, height) != pixels.dimensions() {
                    return Err(windows::core::Error::from_hresult(
                        windows::Win32::Foundation::E_INVALIDARG,
                    ));
                }
                let converter = self.factory.CreateFormatConverter()?;
                converter.Initialize(
                    &frame,
                    &GUID_WICPixelFormat32bppRGBA,
                    WICBitmapDitherTypeNone,
                    None,
                    0.,
                    WICBitmapPaletteTypeCustom,
                )?;
                converter.CopyPixels(std::ptr::null(), width * 4, pixels.as_mut())
            };
            decode().map_err(|e| crate::error::Error::io(format!("录制画面解码失败：{e}")))
        }
    }
    pub fn premultiply(&self, pixels: &image::RgbaImage, output: &mut [u8]) -> crate::error::Result<()> {
        unsafe {
            let mut convert = || -> windows::core::Result<()> {
                let bitmap = self.factory.CreateBitmapFromMemory(
                    pixels.width(),
                    pixels.height(),
                    &GUID_WICPixelFormat32bppRGBA,
                    pixels.width() * 4,
                    pixels.as_raw(),
                )?;
                let converter = self.factory.CreateFormatConverter()?;
                converter.Initialize(
                    &bitmap,
                    &GUID_WICPixelFormat32bppPBGRA,
                    WICBitmapDitherTypeNone,
                    None,
                    0.,
                    WICBitmapPaletteTypeCustom,
                )?;
                converter.CopyPixels(std::ptr::null(), pixels.width() * 4, output)
            };
            convert().map_err(|e| crate::error::Error::io(format!("录制标注合成失败：{e}")))
        }
    }
    unsafe fn encode(
        &self,
        pixels: &[u8],
        width: u32,
        height: u32,
        source: &windows::core::GUID,
        path: &Path,
    ) -> windows::core::Result<()> {
        unsafe {
            let stream = self.factory.CreateStream()?;
            stream.InitializeFromFilename(&HSTRING::from(path.as_os_str()), GENERIC_WRITE.0)?;
            let encoder = self
                .factory
                .CreateEncoder(&GUID_ContainerFormatJpeg, std::ptr::null())?;
            encoder.Initialize(&stream, WICBitmapEncoderNoCache)?;
            let (mut frame, mut options) = (None, None);
            encoder.CreateNewFrame(&mut frame, &mut options)?;
            let frame = frame.unwrap();
            if let Some(options) = &options {
                let mut quality: Vec<u16> = "ImageQuality\0".encode_utf16().collect();
                let mut sampling: Vec<u16> = "JpegYCrCbSubsampling\0".encode_utf16().collect();
                let properties = [
                    PROPBAG2 {
                        pstrName: PWSTR(quality.as_mut_ptr()),
                        ..Default::default()
                    },
                    PROPBAG2 {
                        pstrName: PWSTR(sampling.as_mut_ptr()),
                        ..Default::default()
                    },
                ];
                let values = [
                    VARIANT::from(0.92f32),
                    VARIANT::from(WICJpegYCrCbSubsampling444.0 as u8),
                ];
                options.Write(2, properties.as_ptr(), values.as_ptr())?;
            }
            frame.Initialize(options.as_ref())?;
            frame.SetSize(width, height)?;
            let mut format = GUID_WICPixelFormat24bppBGR;
            frame.SetPixelFormat(&mut format)?;
            let bitmap =
                self.factory
                    .CreateBitmapFromMemory(width, height, source, width * 4, pixels)?;
            let converter = self.factory.CreateFormatConverter()?;
            converter.Initialize(
                &bitmap,
                &format,
                WICBitmapDitherTypeNone,
                None,
                0.,
                WICBitmapPaletteTypeCustom,
            )?;
            frame.WriteSource(&converter, std::ptr::null())?;
            frame.Commit()?;
            encoder.Commit()
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn native_jpeg_keeps_odd_dimensions_and_rgb_channels() {
        let encoder = Encoder::new().unwrap();
        let directory = tempfile::tempdir().unwrap();
        let pixels = image::RgbaImage::from_fn(73, 51, |x, _| {
            if x < 35 {
                image::Rgba([230, 20, 40, 255])
            } else {
                image::Rgba([10, 80, 240, 255])
            }
        });
        let path = directory.path().join("frame.jpg");
        encoder.save(&pixels, &path).unwrap();
        let decoded = image::open(&path).unwrap().into_rgba8();
        assert_eq!(decoded.dimensions(), (73, 51));
        assert!(decoded.get_pixel(10, 10)[0] > 210 && decoded.get_pixel(10, 10)[2] < 60);
        assert!(decoded.get_pixel(60, 10)[2] > 220 && decoded.get_pixel(60, 10)[0] < 30);
        let mut native = image::RgbaImage::new(73, 51);
        encoder.decode(&path, &mut native).unwrap();
        let error: u64 = native
            .as_raw()
            .iter()
            .zip(decoded.as_raw())
            .map(|(a, b)| u64::from(a.abs_diff(*b)))
            .sum();
        assert!((error as f64 / native.as_raw().len() as f64) < 1.);
        assert!(native.pixels().all(|p| p[3] == 255));
        assert!(
            encoder
                .decode(&path, &mut image::RgbaImage::new(72, 51))
                .is_err()
        );
        assert!(
            encoder
                .decode(&directory.path().join("missing.jpg"), &mut native)
                .is_err()
        );
    }
}
