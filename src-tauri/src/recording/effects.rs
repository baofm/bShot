use super::model::{Edit, Frame, InputEvent};
fn escape(text: &str) -> String {
    text.replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
        .replace('"', "&quot;")
}
pub fn render(
    image: &mut image::RgbaImage,
    frame: &Frame,
    events: &[InputEvent],
    time: f64,
    edit: &Edit,
) -> crate::error::Result<()> {
    Renderer::new(edit, image.width(), image.height()).render(image, frame, events, time)
}

// Render only occupied rectangles. A cursor is a few hundred pixels, not a
// full-screen RGBA overlay; unchanged cursor and key sprites are reused.
pub struct Renderer<'a> {
    edit: &'a Edit,
    width: u32,
    height: u32,
    cursor: Option<image::RgbaImage>,
    keys: Option<(String, image::RgbaImage)>,
}
fn raster(width: u32, height: u32, content: &str) -> crate::error::Result<image::RgbaImage> {
    let svg = format!(
        r##"<svg xmlns="http://www.w3.org/2000/svg" width="{width}" height="{height}">{content}</svg>"##
    );
    crate::image_file::decode(svg.as_bytes(), "image/svg+xml").map_err(crate::error::Error::io)
}
impl<'a> Renderer<'a> {
    pub fn new(edit: &'a Edit, width: u32, height: u32) -> Self {
        Self {
            edit,
            width,
            height,
            cursor: None,
            keys: None,
        }
    }
    pub fn render(
        &mut self,
        image: &mut image::RgbaImage,
        frame: &Frame,
        events: &[InputEvent],
        time: f64,
    ) -> crate::error::Result<()> {
        let edit = self.edit;
        let from = events.partition_point(|e| e.time() < (time - 1.4).max(edit.start));
        let to = events.partition_point(|e| e.time() <= time);
        let recent = &events[from.min(to)..to];
        if edit.clicks {
            for event in recent {
                if let InputEvent::Click {
                    time: at,
                    x,
                    y,
                    button,
                } = event
                {
                    let age = (time - at) / 0.65;
                    if age > 1. {
                        continue;
                    }
                    let r = edit.effect_size * (0.4 + age);
                    let margin = (r + 2.).ceil() as u32;
                    let color = if *button == 2 { "#f59e0b" } else { &edit.color };
                    let tile = raster(
                        margin * 2 + 1,
                        margin * 2 + 1,
                        &format!(
                            r##"<circle cx="{margin}" cy="{margin}" r="{r}" fill="{color}" fill-opacity="{}" stroke="{color}" stroke-width="3" stroke-opacity="{}"/>"##,
                            (1. - age) * 0.18,
                            1. - age
                        ),
                    )?;
                    image::imageops::overlay(
                        image,
                        &tile,
                        i64::from(*x) - i64::from(margin),
                        i64::from(*y) - i64::from(margin),
                    );
                }
            }
        }
        if edit.cursor
            && let Some([x, y]) = frame.cursor {
                let scale = edit.cursor_size / 24.;
                let margin = (2. * scale).ceil() as i64;
                if self.cursor.is_none() {
                    self.cursor = Some(raster(
                        (19. * scale).ceil() as u32 + margin as u32 * 2 + 1,
                        (26. * scale).ceil() as u32 + margin as u32 * 2 + 1,
                        &format!(
                            r##"<path d="M0 0L0 22L6 16L11 26L15 24L10 14L19 14Z" transform="translate({margin} {margin}) scale({scale})" fill="white" stroke="#17202d" stroke-width="1.5" stroke-linejoin="round"/>"##
                        ),
                    )?);
                }
                image::imageops::overlay(
                    image,
                    self.cursor.as_ref().unwrap(),
                    i64::from(x) - margin,
                    i64::from(y) - margin,
                );
            }
        if edit.keys {
            let keys: Vec<_> = recent
                .iter()
                .filter_map(|e| {
                    if let InputEvent::Key { label, plain, .. } = e {
                        (!*plain || edit.letters).then_some(label.as_str())
                    } else {
                        None
                    }
                })
                .rev()
                .take(3)
                .collect();
            if !keys.is_empty() {
                let label = keys.into_iter().rev().collect::<Vec<_>>().join("   ");
                let font = (edit.effect_size * 0.65).clamp(12., 40.);
                let width =
                    (label.chars().count() as f64 * font * 0.7 + 32.).min(self.width as f64 - 8.);
                let x = (self.width as f64 - width) / 2.;
                let y = (self.height as f64 - font - 36.).max(0.);
                let top = y.floor();
                if self.keys.as_ref().is_none_or(|(old, _)| old != &label) {
                    // Keep the full width of this short strip so wide glyphs and
                    // long combinations clip exactly as in the preview.
                    let content = format!(
                        r##"<rect x="{x}" y="{}" width="{width}" height="{}" rx="8" fill="#111827" fill-opacity=".88"/><text x="{}" y="{}" font-family="Segoe UI, Arial" font-size="{font}" text-anchor="middle" fill="white">{}</text>"##,
                        y - top,
                        font + 20.,
                        self.width as f64 / 2.,
                        y - top + font + 6.,
                        escape(&label)
                    );
                    self.keys = Some((
                        label,
                        raster(self.width, (font + 22.).ceil() as u32, &content)?,
                    ));
                }
                image::imageops::overlay(image, &self.keys.as_ref().unwrap().1, 0, top as i64);
            }
        }
        Ok(())
    }
}

#[cfg(test)]
fn reference_render(
    image: &mut image::RgbaImage,
    frame: &Frame,
    events: &[InputEvent],
    time: f64,
    edit: &Edit,
) -> crate::error::Result<()> {
    let (w, h) = image.dimensions();
    let mut content = String::new();
    let from = events.partition_point(|e| e.time() < (time - 1.4).max(edit.start));
    let to = events.partition_point(|e| e.time() <= time);
    let recent = &events[from.min(to)..to];
    if edit.clicks {
        for event in recent {
            if let InputEvent::Click {
                time: at,
                x,
                y,
                button,
            } = event
            {
                let age = time - at;
                if age > 0.65 {
                    continue;
                }
                let color = if *button == 2 { "#f59e0b" } else { &edit.color };
                let r = edit.effect_size * (0.4 + age / 0.65);
                content += &format!(
                    r##"<circle cx="{x}" cy="{y}" r="{r}" fill="{color}" fill-opacity="{}" stroke="{color}" stroke-width="3" stroke-opacity="{}"/>"##,
                    (1. - age / 0.65) * 0.18,
                    1. - age / 0.65
                );
            }
        }
    }
    if edit.cursor
        && let Some([x, y]) = frame.cursor {
            let scale = edit.cursor_size / 24.;
            content += &format!(
                r##"<path d="M0 0L0 22L6 16L11 26L15 24L10 14L19 14Z" transform="translate({x} {y}) scale({scale})" fill="white" stroke="#17202d" stroke-width="1.5" stroke-linejoin="round"/>"##
            );
        }
    if edit.keys {
        let keys: Vec<_> = recent
            .iter()
            .filter_map(|e| {
                if let InputEvent::Key { label, plain, .. } = e {
                    (!*plain || edit.letters).then_some(label.as_str())
                } else {
                    None
                }
            })
            .rev()
            .take(3)
            .collect();
        if !keys.is_empty() {
            let label = keys.into_iter().rev().collect::<Vec<_>>().join("   ");
            let font = (edit.effect_size * 0.65).clamp(12., 40.);
            let width = (label.chars().count() as f64 * font * 0.7 + 32.).min(w as f64 - 8.);
            let x = (w as f64 - width) / 2.;
            let y = (h as f64 - font - 36.).max(0.);
            content += &format!(
                r##"<rect x="{x}" y="{y}" width="{width}" height="{}" rx="8" fill="#111827" fill-opacity=".88"/><text x="{}" y="{}" font-family="Segoe UI, Arial" font-size="{font}" text-anchor="middle" fill="white">{}</text>"##,
                font + 20.,
                w as f64 / 2.,
                y + font + 6.,
                escape(&label)
            );
        }
    }
    if content.is_empty() {
        return Ok(());
    }
    let svg = format!(
        r##"<svg xmlns="http://www.w3.org/2000/svg" width="{w}" height="{h}">{content}</svg>"##
    );
    let overlay =
        crate::image_file::decode(svg.as_bytes(), "image/svg+xml").map_err(crate::error::Error::io)?;
    image::imageops::overlay(image, &overlay, 0, 0);
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    fn blank() -> image::RgbaImage {
        image::RgbaImage::from_pixel(300, 180, image::Rgba([25, 30, 44, 255]))
    }
    #[test]
    fn cached_tiles_match_full_frame_effects_at_edges_and_across_expiry() {
        let events = vec![
            InputEvent::Key {
                time: 0.5,
                label: "discarded".into(),
                plain: false,
            },
            InputEvent::Click {
                time: 1.,
                x: 2,
                y: 1,
                button: 1,
            },
            InputEvent::Click {
                time: 1.1,
                x: 298,
                y: 178,
                button: 2,
            },
            InputEvent::Key {
                time: 1.2,
                label: "Ctrl+A".into(),
                plain: false,
            },
            InputEvent::Key {
                time: 1.3,
                label: "中文".into(),
                plain: false,
            },
            InputEvent::Key {
                time: 1.4,
                label: "W".repeat(25),
                plain: true,
            },
        ];
        for size in [12., 24., 37., 80.] {
            for letters in [false, true] {
                let edit = Edit {
                    start: 0.8,
                    end: 5.,
                    cursor_size: size,
                    effect_size: size,
                    letters,
                    ..Default::default()
                };
                let mut renderer = Renderer::new(&edit, 300, 180);
                for time in [1., 1.1, 1.3, 1.6, 1.65, 2.5, 3.5] {
                    for cursor in [[0, 0], [299, 179], [130, 100]] {
                        let frame = Frame {
                            time,
                            cursor: Some(cursor),
                        };
                        let mut expected = blank();
                        let mut actual = blank();
                        reference_render(&mut expected, &frame, &events, time, &edit).unwrap();
                        renderer.render(&mut actual, &frame, &events, time).unwrap();
                        let differences: Vec<_> = expected
                            .as_raw()
                            .iter()
                            .zip(actual.as_raw())
                            .map(|(a, b)| a.abs_diff(*b) as u64)
                            .collect();
                        let mean =
                            differences.iter().sum::<u64>() as f64 / differences.len() as f64;
                        assert!(
                            mean < 0.4,
                            "size={size} letters={letters} time={time} cursor={cursor:?} mean={mean}"
                        );
                    }
                }
            }
        }
    }
    #[test]
    fn effects_obey_switches_and_trim_boundaries() {
        let frame = Frame {
            time: 1.,
            cursor: Some([100, 70]),
        };
        let events = vec![InputEvent::Click {
            time: 1.,
            x: 100,
            y: 70,
            button: 1,
        }];
        let mut image = blank();
        let base = image.clone();
        let mut edit = Edit {
            end: 3.,
            cursor: false,
            clicks: false,
            keys: false,
            ..Default::default()
        };
        render(&mut image, &frame, &events, 1.2, &edit).unwrap();
        assert_eq!(image, base);
        edit.clicks = true;
        render(&mut image, &frame, &events, 1.2, &edit).unwrap();
        assert_ne!(image, base);
        edit.start = 1.1;
        image = blank();
        render(&mut image, &frame, &events, 1.2, &edit).unwrap();
        assert_eq!(image, base);
        edit.cursor = true;
        render(&mut image, &frame, &events, 1.2, &edit).unwrap();
        assert_ne!(image, base);
    }
    #[test]
    fn plain_keys_are_opt_in_and_expire() {
        let frame = Frame {
            time: 1.,
            cursor: None,
        };
        let events = vec![InputEvent::Key {
            time: 1.,
            label: "A".into(),
            plain: true,
        }];
        let mut edit = Edit {
            end: 4.,
            cursor: false,
            clicks: false,
            ..Default::default()
        };
        let mut image = blank();
        let base = image.clone();
        render(&mut image, &frame, &events, 1.1, &edit).unwrap();
        assert_eq!(image, base);
        edit.letters = true;
        render(&mut image, &frame, &events, 1.1, &edit).unwrap();
        assert_ne!(image, base);
        image = blank();
        render(&mut image, &frame, &events, 2.5, &edit).unwrap();
        assert_eq!(image, base);
    }
}
