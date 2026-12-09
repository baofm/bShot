use crate::error::Result;
use image::RgbaImage;

/// A bounded, translation-only stitcher. Accepted frames must have a distinctive
/// overlapping region; ambiguous/animated frames never replace the last good one.
pub struct Stitcher {
    image: RgbaImage,
    last: RgbaImage,
    offset: u32,
    pub frames: u32,
    pub direction: i32,
}
impl Stitcher {
    pub fn new(frame: RgbaImage) -> Self {
        Self {
            image: frame.clone(),
            last: frame,
            offset: 0,
            frames: 1,
            direction: 1,
        }
    }
    pub fn image(&self) -> &RgbaImage {
        &self.image
    }
    pub fn viewport(&self) -> (u32, u32) {
        (self.offset, self.last.height())
    }
    pub fn trim(&mut self, leading: bool) {
        let top = if leading { self.offset } else { 0 };
        let height = if leading {
            self.image.height() - top
        } else {
            self.offset + self.last.height()
        };
        self.image =
            image::imageops::crop_imm(&self.image, 0, top, self.image.width(), height).to_image();
        self.offset -= top;
    }
    pub fn append(&mut self, frame: RgbaImage) -> Result<bool> {
        if frame.dimensions() != self.last.dimensions() {
            return Err("滚动区域尺寸已改变".into());
        }
        let (w, h) = frame.dimensions();
        if w < 32 || h < 48 {
            return Err("长截图区域至少需要 32×48 像素".into());
        }
        let score = |shift: i32, dense: bool| -> f64 {
            let overlap = h - shift.unsigned_abs();
            let top = if shift < 0 { shift.unsigned_abs() } else { 0 };
            let rows = if dense { overlap } else { 40.min(overlap) };
            let cols = 32.min(w.saturating_sub(8));
            let mut total = 0u64;
            let samples = u64::from(rows * cols * 3);
            let previous = self.last.as_raw();
            let current = frame.as_raw();
            for iy in 0..rows {
                let y = top + (iy * overlap / rows).min(overlap - 1);
                for ix in 0..cols {
                    let x = 4 + ix * (w - 8) / cols;
                    let a = (((y as i32 + shift) as u32 * w + x) * 4) as usize;
                    let b = ((y * w + x) * 4) as usize;
                    for channel in 0..3 {
                        total += u64::from(previous[a + channel].abs_diff(current[b + channel]));
                    }
                }
                // A score above 11.2 can neither be accepted (<=10) nor make an
                // accepted candidate ambiguous (within 1.2). Stop only when
                // the full-sample lower bound proves this, preserving confidence.
                if total * 10 > samples * 112 {
                    return 255.0;
                }
            }
            total as f64 / samples as f64
        };
        if score(0, false) < 0.6 && score(0, true) < 0.6 {
            return Ok(false);
        }
        // Search exact physical-pixel offsets, requiring at least 25% overlap.
        let limit = (h * 3 / 4) as i32;
        let mut fine: Vec<_> = (-limit..=limit)
            .filter(|s| *s != 0)
            .map(|s| (score(s, false), s))
            .collect();
        fine.sort_by(|a, b| a.0.total_cmp(&b.0));
        let Some(&(coarse_best, coarse_shift)) = fine.first() else {
            return Err("未找到重叠内容，请缓慢滚动".into());
        };
        // Sparse documents can give adjacent offsets the same sampled score
        // when the sampled rows miss glyph edges. Resolve those ties using
        // every overlapping row before choosing the exact pixel displacement.
        let (best, shift) = fine
            .iter()
            .filter(|(value, shift)| {
                *value <= coarse_best + 1.2 && (shift - coarse_shift).abs() <= 4
            })
            .map(|(_, shift)| (score(*shift, true), *shift))
            .min_by(|a, b| a.0.total_cmp(&b.0))
            .unwrap();
        let second = fine
            .iter()
            .find(|(_, other)| (other - shift).abs() > 4)
            .map_or(255.0, |v| v.0);
        if best > 10.0 || second < coarse_best + 1.2 {
            return Err("画面重叠不足或内容重复，请回滚一些后缓慢滚动；避免固定标题栏".into());
        }
        let offset = i64::from(self.offset) + i64::from(shift);
        let prepend = (-offset).max(0) as u32;
        let offset = offset.max(0) as u32;
        let height = (self.image.height() + prepend).max(offset + h);
        if height > 32767
            || u64::from(w) * u64::from(height) > crate::clipboard_image::MAX_PIXELS as u64
        {
            return Err("已达到长截图上限，请完成并保存当前图片".into());
        }
        if height > self.image.height() {
            // Append only new rows; keep previously verified pixels unchanged.
            let first = self.image.height().saturating_sub(offset);
            let mut pixels = std::mem::take(&mut self.image).into_raw();
            if prepend > 0 {
                let head = (prepend * w * 4) as usize;
                let previous = pixels.len();
                pixels.resize(previous + head, 0);
                pixels.copy_within(..previous, head);
                pixels[..head].copy_from_slice(&frame.as_raw()[..head]);
            } else {
                pixels.extend_from_slice(&frame.as_raw()[(first * w * 4) as usize..]);
            }
            self.image = RgbaImage::from_raw(w, height, pixels).expect("complete RGBA rows");
            self.frames += 1;
        }
        self.last = frame;
        self.offset = offset;
        self.direction = shift.signum();
        Ok(true)
    }
}

pub struct Capture {
    pub rectangle: [i32; 4],
    pub target: super::windows::Target,
    pub horizontal: bool,
    pub stitcher: Stitcher,
    pub message: String,
    pub cancellation: tokio_util::sync::CancellationToken,
    pub stop_auto: bool,
    unchanged: u8,
    pub matched: bool,
    pub waiting: bool,
}
impl Capture {
    pub fn new(
        rectangle: [i32; 4],
        target: super::windows::Target,
        horizontal: bool,
        cancellation: tokio_util::sync::CancellationToken,
    ) -> Result<Self> {
        let frame = capture(rectangle)?;
        let frame = if horizontal {
            image::imageops::rotate90(&frame)
        } else {
            frame
        };
        Ok(Self {
            rectangle,
            target,
            horizontal,
            stitcher: Stitcher::new(frame),
            message: "在选区内缓慢滚动，保留至少四分之一重叠内容".into(),
            cancellation,
            stop_auto: false,
            unchanged: 0,
            matched: true,
            waiting: false,
        })
    }
    pub fn image(&self) -> RgbaImage {
        if self.horizontal {
            image::imageops::rotate270(self.stitcher.image())
        } else {
            self.stitcher.image().clone()
        }
    }
    pub fn dimensions(&self) -> (u32, u32) {
        let (w, h) = self.stitcher.image().dimensions();
        if self.horizontal { (h, w) } else { (w, h) }
    }
    pub fn preview(&self) -> RgbaImage {
        preview(self.stitcher.image(), self.horizontal)
    }
    pub fn step(&mut self, delta: i32) -> Result<()> {
        if self.cancellation.is_cancelled() {
            return Err("长截图已结束".into());
        }
        self.stop_auto = false;
        self.waiting = false;
        if delta != 0 {
            if !super::windows::scroll(
                &self.target,
                self.rectangle,
                delta.clamp(-3, 3),
                self.horizontal,
            )? {
                self.waiting = true;
                self.message = "自动滚动已就绪，移入选区开始；移出选区暂歇".into();
                return Ok(());
            }
            std::thread::sleep(std::time::Duration::from_millis(140));
        }
        let rectangle = self.rectangle;
        let horizontal = self.horizontal;
        let result = sample_and_append(
            &mut self.stitcher,
            &self.cancellation,
            if delta == 0 { 1 } else { 3 },
            || {
                let frame = capture(rectangle)?;
                Ok(if horizontal {
                    image::imageops::rotate90(&frame)
                } else {
                    frame
                })
            },
            || std::thread::sleep(std::time::Duration::from_millis(80)),
        );
        self.message = match result {
            Ok(true) => {
                self.matched = true;
                self.unchanged = 0;
                "已拼接，可继续滚动或完成编辑".into()
            }
            Ok(false) => {
                self.matched = true;
                self.unchanged = if delta == 0 {
                    0
                } else {
                    self.unchanged.saturating_add(1)
                };
                self.stop_auto = delta != 0 && self.unchanged >= 3;
                "画面未变化；如已到底，可完成编辑".into()
            }
            Err(e) => {
                self.matched = false;
                self.stop_auto = true;
                e.to_string()
            }
        };
        Ok(())
    }
}

fn preview(source: &RgbaImage, horizontal: bool) -> RgbaImage {
    // imageops::thumbnail stretches to the exact size. Compute a bounded
    // aspect-preserving size first, and never enlarge small selections.
    let scale = (280.0 / source.width() as f64)
        .min(8192.0 / source.height() as f64)
        .min(1.0);
    let w = (source.width() as f64 * scale).round().max(1.0) as u32;
    let h = (source.height() as f64 * scale).round().max(1.0) as u32;
    let thumbnail = image::imageops::thumbnail(source, w, h);
    if horizontal {
        image::imageops::rotate270(&thumbnail)
    } else {
        thumbnail
    }
}

// Re-sample a delayed/animated wheel response before issuing another wheel.
// Unmatched frames never replace the last accepted viewport. Cancellation is
// checked between attempts so a closed capture cannot continue sampling.
fn sample_and_append(
    stitcher: &mut Stitcher,
    cancellation: &tokio_util::sync::CancellationToken,
    attempts: usize,
    mut sample: impl FnMut() -> Result<RgbaImage>,
    mut wait: impl FnMut(),
) -> Result<bool> {
    for attempt in 0..attempts {
        if attempt != 0 {
            wait();
        }
        if cancellation.is_cancelled() {
            return Err("长截图已结束".into());
        }
        let result = sample().and_then(|frame| stitcher.append(frame));
        if matches!(result, Ok(true)) || attempt + 1 == attempts {
            return result;
        }
    }
    unreachable!("at least one sampling attempt")
}
fn capture(r: [i32; 4]) -> Result<RgbaImage> {
    crate::desktop::capture_rgba(&serde_json::json!({"x":r[0],"y":r[1],"width":r[2],"height":r[3]}))

}

#[cfg(test)]
mod tests {
    use super::*;
    fn fixture() -> RgbaImage {
        RgbaImage::from_fn(100, 1200, |x, y| {
            let n = (x * 7243 + y * 1987) ^ ((x + y * 13) * 97);
            image::Rgba([
                (n % 251) as u8,
                ((n / 7) % 253) as u8,
                ((n / 13) % 249) as u8,
                255,
            ])
        })
    }
    fn frame(image: &RgbaImage, y: u32) -> RgbaImage {
        image::imageops::crop_imm(image, 0, y, 100, 300).to_image()
    }
    #[test]
    fn stitch_forward_reverse_and_duplicate_preserves_exact_pixels() {
        let original = fixture();
        let mut stitch = Stitcher::new(frame(&original, 0));
        assert!(!stitch.append(frame(&original, 0)).unwrap());
        for y in [87, 200, 113, 200, 371] {
            assert!(stitch.append(frame(&original, y)).unwrap());
        }
        assert_eq!(
            stitch.image(),
            &image::imageops::crop_imm(&original, 0, 0, 100, 671).to_image()
        );
    }
    #[test]
    fn rejects_missing_overlap_without_destroying_result() {
        let original = fixture();
        let mut stitch = Stitcher::new(frame(&original, 0));
        assert!(stitch.append(frame(&original, 600)).is_err());
        assert_eq!(stitch.image(), &frame(&original, 0));
        assert!(stitch.append(frame(&original, 100)).is_ok());
    }
    #[test]
    fn extends_before_start_then_both_ends_and_after_trimming() {
        let source = fixture();
        for horizontal in [false, true] {
            // Horizontal capture uses the same rotated row coordinates.
            let mut stitch = Stitcher::new(frame(&source, 400));
            for y in [300, 180, 80, 200, 400, 550, 400, 200, 80, 0] {
                assert!(stitch.append(frame(&source, y)).unwrap());
            }
            assert_eq!(stitch.viewport(), (0, 300));
            assert_eq!(stitch.direction, -1);
            let expected = image::imageops::crop_imm(&source, 0, 0, 100, 850).to_image();
            assert!(stitch.image() == &expected);
            if horizontal {
                assert!(
                    image::imageops::rotate270(stitch.image())
                        == image::imageops::rotate270(&expected)
                );
            }
            stitch.append(frame(&source, 180)).unwrap();
            stitch.trim(true);
            stitch.trim(false);
            assert_eq!(stitch.image().dimensions(), (100, 300));
            stitch.append(frame(&source, 80)).unwrap();
            stitch.append(frame(&source, 0)).unwrap();
            assert!(
                stitch.image() == &image::imageops::crop_imm(&source, 0, 0, 100, 480).to_image()
            );
            let accepted = stitch.image().clone();
            assert!(stitch.append(frame(&source, 700)).is_err());
            assert!(stitch.image() == &accepted);
        }
    }
    #[test]
    fn trimming_preserves_coordinates_and_allows_more_scrolling() {
        let source = fixture();
        let mut stitch = Stitcher::new(frame(&source, 0));
        for y in [100, 200, 350, 200] {
            stitch.append(frame(&source, y)).unwrap();
        }
        assert_eq!(stitch.viewport(), (200, 300));
        stitch.trim(false);
        assert_eq!(stitch.image().height(), 500);
        stitch.trim(true);
        assert_eq!(stitch.viewport(), (0, 300));
        assert_eq!(stitch.image(), &frame(&source, 200));
        stitch.append(frame(&source, 300)).unwrap();
        assert_eq!(
            stitch.image(),
            &image::imageops::crop_imm(&source, 0, 200, 100, 400).to_image()
        );
    }
    #[test]
    fn horizontal_stitch_preserves_exact_pixels() {
        let source = fixture();
        let original = image::imageops::rotate270(&source);
        let mut stitch = Stitcher::new(image::imageops::rotate90(
            &image::imageops::crop_imm(&original, 0, 0, 300, 100).to_image(),
        ));
        for x in [97, 204, 360] {
            stitch
                .append(image::imageops::rotate90(
                    &image::imageops::crop_imm(&original, x, 0, 300, 100).to_image(),
                ))
                .unwrap();
        }
        assert_eq!(
            image::imageops::rotate270(stitch.image()),
            image::imageops::crop_imm(&original, 0, 0, 660, 100).to_image()
        );
    }
    #[test]
    fn preview_preserves_aspect_direction_and_bounds() {
        for (w, h) in [
            (600, 400),
            (600, 1520),
            (1200, 900),
            (48, 32767),
            (100, 300),
        ] {
            let source = RgbaImage::from_pixel(w, h, image::Rgba([50, 100, 150, 255]));
            let vertical = preview(&source, false);
            assert!(vertical.width() <= w.min(280));
            assert!(vertical.height() <= h.min(8192));
            // At most half a physical pixel of rounding on each axis.
            let error = (f64::from(vertical.width()) * f64::from(h)
                - f64::from(vertical.height()) * f64::from(w))
            .abs();
            assert!(error <= f64::from(w + h) / 2.0);
            assert_eq!(*vertical.get_pixel(0, 0), *source.get_pixel(0, 0));
            let horizontal = preview(&source, true);
            assert_eq!(
                horizontal.dimensions(),
                (vertical.height(), vertical.width())
            );
        }
    }
    #[test]
    fn delayed_and_transient_frames_retry_without_losing_overlap() {
        let source = fixture();
        let mut stitch = Stitcher::new(frame(&source, 0));
        let token = tokio_util::sync::CancellationToken::new();
        let mut samples = [0, 700, 120].into_iter();
        let mut waits = 0;
        assert!(
            sample_and_append(
                &mut stitch,
                &token,
                3,
                || Ok(frame(&source, samples.next().unwrap())),
                || waits += 1
            )
            .unwrap()
        );
        assert_eq!(waits, 2);
        assert_eq!(
            stitch.image(),
            &image::imageops::crop_imm(&source, 0, 0, 100, 420).to_image()
        );
        // Persistent failures must remain bounded and keep every accepted pixel.
        let accepted = stitch.image().clone();
        assert!(
            sample_and_append(&mut stitch, &token, 3, || Ok(frame(&source, 800)), || {}).is_err()
        );
        assert_eq!(stitch.image(), &accepted);
        assert!(
            !sample_and_append(&mut stitch, &token, 3, || Ok(frame(&source, 120)), || {}).unwrap()
        );
        assert!(
            sample_and_append(
                &mut stitch,
                &token,
                3,
                || Ok(frame(&source, 120)),
                || token.cancel()
            )
            .is_err()
        );
        assert_eq!(stitch.image(), &accepted);
    }
    #[test]
    fn sparse_document_and_repeated_content_keep_confidence_checks() {
        // Whitespace plus irregular short glyph-like marks, without random
        // full-frame texture. Text documents must still match exact offsets.
        let document = RgbaImage::from_fn(600, 1800, |x, y| {
            let line = y / 29;
            let ink = (20..(160 + (line * 37) % 400)).contains(&x)
                && (8..20).contains(&(y % 29))
                && (x / 6 + line * 11) % 7 > 1
                && x % 6 < 4;
            image::Rgba(if ink { [25, 25, 25, 255] } else { [255; 4] })
        });
        let frame = |y| image::imageops::crop_imm(&document, 0, y, 600, 400).to_image();
        let mut stitch = Stitcher::new(frame(0));
        for y in [90, 180, 270, 180, 400, 600] {
            stitch.append(frame(y)).unwrap();
        }
        assert_eq!(stitch.image().dimensions(), (600, 1000));
        assert!(
            stitch.image() == &image::imageops::crop_imm(&document, 0, 0, 600, 1000).to_image(),
            "document pixels differ"
        );
        let stripes = RgbaImage::from_fn(100, 600, |_, y| {
            image::Rgba([if y % 24 < 12 { 0 } else { 255 }; 4])
        });
        let mut stitch =
            Stitcher::new(image::imageops::crop_imm(&stripes, 0, 0, 100, 300).to_image());
        assert!(
            stitch
                .append(image::imageops::crop_imm(&stripes, 0, 7, 100, 300).to_image())
                .is_err()
        );
        assert_eq!(stitch.frames, 1);
    }
}
