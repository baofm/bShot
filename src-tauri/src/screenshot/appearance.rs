use crate::error::Result;
use image::{Rgba, RgbaImage};
use serde::{Deserialize, Serialize};

#[derive(Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Appearance {
    pub radius: u32,
    // Older histories store a shadow strength. Re-edit them with a border.
    #[serde(default, alias = "shadow")]
    pub border: u32,
}

impl Appearance {
    pub fn padding(&self) -> u32 {
        self.border
    }

    pub fn validate(&self, width: u32, height: u32) -> Result<()> {
        if self.radius > 4096 || self.border > 8 {
            return Err("截图圆角或边框参数超出范围".into());
        }
        let padding = u64::from(self.padding()) * 2;
        if (u64::from(width) + padding).checked_mul(u64::from(height) + padding)
            .is_none_or(|pixels| pixels > crate::clipboard_image::MAX_PIXELS as u64)
        {
            return Err("添加边框后图片超过 1600 万像素，请缩小选区或减小边框宽度".into());
        }
        Ok(())
    }

    pub fn apply(&self, mut source: RgbaImage) -> Result<RgbaImage> {
        let (width, height) = source.dimensions();
        self.validate(width, height)?;
        let radius = (self.radius as f64).min(width as f64 / 2.0).min(height as f64 / 2.0);
        // Transparent inputs retain the exact legacy alpha-compositing behavior.
        if source.pixels().any(|pixel| pixel[3] != 255) {
            return self.apply_alpha(source);
        }
        let corner = radius.ceil() as u32;
        for y in 0..corner {
            for x in 0..corner {
                let dx = (radius - (x as f64 + 0.5)).max(0.0);
                let dy = (radius - (y as f64 + 0.5)).max(0.0);
                let alpha = (255.0 * (radius + 0.5 - dx.hypot(dy)).clamp(0.0, 1.0)).round() as u8;
                for (x, y) in [(x,y), (width-1-x,y), (x,height-1-y), (width-1-x,height-1-y)] {
                    let pixel = source.get_pixel_mut(x,y);
                    pixel[3] = alpha;
                    if alpha == 0 { *pixel = Rgba([0;4]); }
                }
            }
        }
        let p = self.padding();
        if p == 0 { return Ok(source); }
        let (ow, oh) = (width + 2*p, height + 2*p);
        let mut output = RgbaImage::from_pixel(ow, oh, Rgba([119,153,191,255]));
        for y in 0..height {
            let start = ((y+p)*ow+p) as usize * 4;
            let row = (y*width) as usize * 4;
            output.as_mut()[start..start+width as usize*4].copy_from_slice(&source.as_raw()[row..row+width as usize*4]);
        }
        if radius > 0.0 {
            use image::Pixel;
            let outer_radius = radius + f64::from(p);
            let corner = outer_radius.ceil() as u32;
            let coverage = |x:f64, y:f64, w:f64, h:f64, r:f64| {
                if x < 0.0 || y < 0.0 || x >= w || y >= h { return 0.0; }
                let dx = (r-x.min(w-x)).max(0.0);
                let dy = (r-y.min(h-y)).max(0.0);
                (r+0.5-dx.hypot(dy)).clamp(0.0,1.0)
            };
            for y in 0..corner {
                for x in 0..corner {
                    for (x,y) in [(x,y),(ow-1-x,y),(x,oh-1-y),(ow-1-x,oh-1-y)] {
                        let (fx,fy) = (x as f64+0.5,y as f64+0.5);
                        let alpha = ((coverage(fx,fy,ow.into(),oh.into(),outer_radius)
                            - coverage(fx-p as f64,fy-p as f64,width.into(),height.into(),radius)).max(0.0)*255.0).round() as u8;
                        let mut pixel = if alpha == 0 { Rgba([0;4]) } else { Rgba([119,153,191,alpha]) };
                        if x >= p && y >= p && x < p+width && y < p+height { pixel.blend(source.get_pixel(x-p,y-p)); }
                        output.put_pixel(x,y,pixel);
                    }
                }
            }
        }
        Ok(output)
    }

    fn apply_alpha(&self, mut source: RgbaImage) -> Result<RgbaImage> {
        let (width, height) = source.dimensions();
        self.validate(width, height)?;
        let radius = (self.radius as f64).min(width as f64 / 2.0).min(height as f64 / 2.0);
        // Antialias only the curved edge; interior pixels remain byte-for-byte intact.
        if radius > 0.0 {
            for (x, y, pixel) in source.enumerate_pixels_mut() {
                let dx = (radius - (x as f64 + 0.5).min(width as f64 - x as f64 - 0.5)).max(0.0);
                let dy = (radius - (y as f64 + 0.5).min(height as f64 - y as f64 - 0.5)).max(0.0);
                let coverage = (radius + 0.5 - dx.hypot(dy)).clamp(0.0, 1.0);
                pixel[3] = (f64::from(pixel[3]) * coverage).round() as u8;
                if pixel[3] == 0 { *pixel = Rgba([0; 4]); }
            }
        }
        if self.border == 0 { return Ok(source); }
        let padding = self.padding();
        let outer_width = width + 2 * padding;
        let outer_height = height + 2 * padding;
        let outer_radius = if radius > 0.0 { radius + f64::from(padding) } else { 0.0 };
        let coverage = |x: f64, y: f64, w: f64, h: f64, r: f64| {
            if x < 0.0 || y < 0.0 || x >= w || y >= h { return 0.0; }
            if r == 0.0 { return 1.0; }
            let dx = (r - x.min(w - x)).max(0.0);
            let dy = (r - y.min(h - y)).max(0.0);
            (r + 0.5 - dx.hypot(dy)).clamp(0.0, 1.0)
        };
        // Draw only the ring, so transparent pixels inside imported images stay transparent.
        let mut output = RgbaImage::from_fn(outer_width, outer_height, |x, y| {
            let (x, y) = (f64::from(x) + 0.5, f64::from(y) + 0.5);
            let outer = coverage(x, y, outer_width.into(), outer_height.into(), outer_radius);
            let inner = coverage(x - f64::from(padding), y - f64::from(padding), width.into(), height.into(), radius);
            let alpha = ((outer - inner).max(0.0) * 255.0).round() as u8;
            if alpha == 0 { Rgba([0; 4]) } else { Rgba([119, 153, 191, alpha]) }
        });
        image::imageops::overlay(&mut output, &source, padding.into(), padding.into());
        Ok(output)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn optimized_appearance_matches_alpha_compositor() {
        for (w,h) in [(1,1),(2,3),(9,7),(80,60),(141,98)] {
            for radius in [0,1,2,8,24,4096] {
                for border in [0,2,4,8] {
                    for transparent in [false,true] {
                        let source = RgbaImage::from_fn(w,h,|x,y| Rgba([(x*17) as u8,(y*31) as u8,(x+y) as u8,if transparent {(x*13+y*19) as u8} else {255}]));
                        let style = Appearance {radius,border};
                        assert_eq!(style.apply(source.clone()).unwrap(),style.apply_alpha(source).unwrap(),"{w}x{h} radius={radius} border={border} transparent={transparent}");
                    }
                }
            }
        }
    }

    #[test]
    #[ignore = "manual release performance comparison"]
    fn benchmark_appearance() {
        let source = RgbaImage::from_pixel(3840,2160,Rgba([57,133,219,255]));
        for radius in [0,24] {
            let style = Appearance {radius,border:4};
            for optimized in [false,true] {
                let mut timings = Vec::new();
                for _ in 0..9 {
                    let image = source.clone();
                    let start = std::time::Instant::now();
                    std::hint::black_box(if optimized {style.apply(image)} else {style.apply_alpha(image)}.unwrap());
                    timings.push(start.elapsed().as_secs_f64()*1000.0);
                }
                timings.sort_by(f64::total_cmp);
                eprintln!("appearance 4K radius={radius} optimized={optimized} median_ms={:.3}",timings[4]);
            }
        }
    }

    #[test]
    fn rounded_corners_preserve_interior_and_alpha() {
        let input = RgbaImage::from_pixel(80, 60, Rgba([12, 150, 220, 255]));
        let output = Appearance { radius: 16, border: 0 }.apply(input.clone()).unwrap();
        assert_eq!(output.dimensions(), input.dimensions());
        assert_eq!(output.get_pixel(0, 0)[3], 0);
        assert_eq!(output.get_pixel(40, 30), input.get_pixel(40, 30));
        assert!(output.pixels().any(|p| p[3] > 0 && p[3] < 255));
        let tiny = Appearance { radius: 4096, border: 0 }.apply(RgbaImage::from_pixel(1, 1, Rgba([1, 2, 3, 255]))).unwrap();
        assert_eq!(tiny.get_pixel(0, 0)[3], 255);
    }
    #[test]
    fn border_frames_content_without_covering_pixels_or_adding_blur() {
        let style = Appearance { radius: 12, border: 3 };
        let input = RgbaImage::from_pixel(80, 60, Rgba([12, 150, 220, 255]));
        let output = style.apply(input.clone()).unwrap();
        let p = style.padding();
        assert_eq!(output.dimensions(), (80 + 2 * p, 60 + 2 * p));
        assert_eq!(output.get_pixel(0, 0)[3], 0);
        assert_eq!(output.get_pixel(p + 40, p + 30), input.get_pixel(40, 30));
        assert_eq!(output.get_pixel(p + 40, p + 60), &Rgba([119, 153, 191, 255]));
        assert_eq!(output.get_pixel(p + 40, 0), &Rgba([119, 153, 191, 255]));
        assert_eq!(output.get_pixel(p + 40, 2 * p + 59), &Rgba([119, 153, 191, 255]));
        assert!(Appearance { radius: 0, border: 8 }.validate(1, 1).is_ok());
        assert!(Appearance { radius: 0, border: 9 }.validate(1, 1).is_err());
        assert!(style.validate(4096, 4096).is_err());
        assert!(Appearance::default().validate(4096, 4096).is_ok());
        assert!(style.validate(u32::MAX, u32::MAX).is_err());
    }

    #[test]
    fn old_documents_keep_square_corners_and_no_border() {
        let document: super::super::document::Document = serde_json::from_str(r#"{"version":1,"revision":2,"objects":[]}"#).unwrap();
        assert_eq!(document.appearance.radius, 0);
        assert_eq!(document.appearance.padding(), 0);
        assert!(document.validate(640, 480).is_ok());
        for appearance in [r#"{"radius":-1,"border":0}"#, r#"{"radius":1,"border":1.5}"#] {
            assert!(serde_json::from_str::<Appearance>(appearance).is_err());
        }
    }

    #[test]
    fn legacy_shadow_migrates_to_border_and_serializes_only_border() {
        let style: Appearance = serde_json::from_str(r#"{"radius":24,"shadow":3}"#).unwrap();
        assert_eq!(style.border, 3);
        assert_eq!(style.padding(), 3);
        assert_eq!(serde_json::to_value(style).unwrap(), serde_json::json!({"radius":24,"border":3}));
    }

    #[test]
    fn border_preserves_transparent_interior_and_square_edges() {
        let output = Appearance { radius: 0, border: 2 }
            .apply(RgbaImage::from_pixel(8, 6, Rgba([0; 4]))).unwrap();
        assert_eq!(output.dimensions(), (12, 10));
        for (x, y, pixel) in output.enumerate_pixels() {
            let inside = (2..10).contains(&x) && (2..8).contains(&y);
            assert_eq!(*pixel, if inside { Rgba([0; 4]) } else { Rgba([119, 153, 191, 255]) });
        }
    }
}
