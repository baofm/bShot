use crate::error::Result;
use serde::{Deserialize, Serialize};

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Document {
    pub version: u32,
    pub revision: u32,
    pub objects: Vec<Annotation>,
    #[serde(default)]
    pub appearance: super::appearance::Appearance,
}

impl Default for Document {
    fn default() -> Self {
        Self {
            version: 1,
            revision: 0,
            objects: vec![],
            appearance: Default::default(),
        }
    }
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Annotation {
    pub id: String,
    pub kind: String,
    pub x: f64,
    pub y: f64,
    pub w: f64,
    pub h: f64,
    pub color: String,
    pub width: f64,
    pub text: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub text_style: Option<TextStyle>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub watermark: Option<WatermarkStyle>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub text_pointer: Option<[f64; 2]>,
    pub points: Vec<[f64; 2]>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub number: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub filled: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub line_style: Option<LineStyle>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub corner_radius: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub rotation: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub arrow_style: Option<ArrowStyle>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub arrow_bend: Option<[f64; 2]>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub mosaic_effect: Option<MosaicEffect>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub mosaic_strength: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub mosaic_grid: Option<MosaicGrid>,
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum MosaicGrid {
    Image,
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct TextStyle {
    family: String,
    size: f64,
    bold: bool,
    italic: bool,
    outline: bool,
    outline_color: String,
    outline_width: f64,
    background: bool,
    background_color: String,
    opacity: f64,
    radius: f64,
    padding: f64,
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct WatermarkStyle {
    content: String,
    position: String,
    opacity: f64,
    size: f64,
    spacing: f64,
    color: String,
    outline: bool,
    family: String,
}

impl WatermarkStyle {
    pub(crate) fn valid(&self) -> bool {
        self.content.chars().count() <= 1024
            && [
                "tile",
                "bottomRight",
                "bottomLeft",
                "topRight",
                "topLeft",
                "topCenter",
                "bottomCenter",
                "center",
            ]
            .contains(&self.position.as_str())
            && (10.0..=100.0).contains(&self.opacity)
            && (8.0..=80.0).contains(&self.size)
            && (0.0..=100.0).contains(&self.spacing)
            && valid_color(&self.color)
            && !self.family.trim().is_empty()
            && self.family.len() <= 256
            && !self.family.chars().any(char::is_control)
    }
}

fn valid_color(color: &str) -> bool {
    color.len() == 7 && color.starts_with('#') && color[1..].bytes().all(|b| b.is_ascii_hexdigit())
}

impl TextStyle {
    fn valid(&self) -> bool {
        !self.family.trim().is_empty()
            && self.family.len() <= 256
            && !self.family.chars().any(char::is_control)
            && (4.0..=384.0).contains(&self.size)
            && (0.5..=32.0).contains(&self.outline_width)
            && (0.0..=100.0).contains(&self.opacity)
            && (0.0..=128.0).contains(&self.radius)
            && (0.0..=128.0).contains(&self.padding)
            && valid_color(&self.outline_color)
            && valid_color(&self.background_color)
    }
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum MosaicEffect {
    Pixelate,
    Blur,
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum LineStyle {
    Solid,
    Dashed,
    Dotted,
    DashDot,
    DashDotDot,
    Wave,
    Fill,
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum ArrowStyle {
    Straight,
    DoubleStraight,
    Outline,
    Tapered,
    Dimension,
    DimensionArrow,
    Filled,
    DoubleFilled,
    Open,
    DoubleOpen,
}

impl Document {
    pub fn validate(&self, width: u32, height: u32) -> Result<()> {
        self.appearance.validate(width, height)?;
        if self.version != 1
            || self.objects.len() > 1000
            || self
                .objects
                .iter()
                .filter(|item| item.kind == "watermark")
                .count()
                > 1
        {
            return Err("图片标注版本不支持或数量超限".into());
        }
        // Cropping can leave a partially visible annotation extending beyond the image.
        let limit = f64::from(width.max(height).max(32768)) * 2.0;
        let mut ids = std::collections::HashSet::new();
        let mut points = 0;
        for item in &self.objects {
            points += item.points.len();
            let mosaic = matches!(item.kind.as_str(), "mosaic" | "mosaicBrush");
            // Wrapped text can extend below the image by up to one line per character.
            let height_limit = item.text_style.as_ref().map_or(limit, |style| {
                limit.max(
                    (item.text.chars().count() + 1) as f64 * style.size * 1.3
                        + 2.0 * (style.padding + style.outline_width),
                )
            });
            let max_width = if item.kind == "mosaicBrush" && item.mosaic_strength.is_some() {
                128.0
            } else {
                64.0
            };
            if ![
                "rect",
                "ellipse",
                "spotlight",
                "arrow",
                "polyline",
                "pen",
                "highlighter",
                "text",
                "watermark",
                "serial",
                "mosaic",
                "mosaicBrush",
                "eraser",
                "eraserRect",
            ]
            .contains(&item.kind.as_str())
                || (item.kind == "serial" && !item.number.is_some_and(|n| (1..=99999).contains(&n)))
                || (item.kind != "serial" && item.number.is_some())
                || (item.kind == "watermark") != item.watermark.is_some()
                || item
                    .watermark
                    .as_ref()
                    .is_some_and(|style| !style.valid() || !item.points.is_empty())
                || (item.filled.is_some() && !matches!(item.kind.as_str(), "rect" | "ellipse"))
                || (item.line_style.is_some()
                    && !matches!(
                        item.kind.as_str(),
                        "rect" | "ellipse" | "pen" | "arrow" | "polyline"
                    ))
                || (item.arrow_style.is_some() && item.kind != "arrow")
                || item
                    .text_style
                    .as_ref()
                    .is_some_and(|style| item.kind != "text" || !style.valid())
                || item.text_pointer.is_some_and(|p| {
                    item.kind != "text" || p.iter().any(|n| !n.is_finite() || n.abs() > limit)
                })
                || item.arrow_bend.is_some_and(|p| {
                    item.kind != "arrow" || p.iter().any(|n| !n.is_finite() || n.abs() > limit)
                })
                || (item.mosaic_effect.is_some() && item.mosaic_strength.is_none())
                || (item.mosaic_grid.is_some()
                    && (item.kind != "mosaicBrush" || item.mosaic_strength.is_none()))
                || item
                    .mosaic_strength
                    .is_some_and(|s| !mosaic || !(1.0..=64.0).contains(&s))
                || (matches!(item.line_style, Some(LineStyle::Wave | LineStyle::Fill))
                    && item.kind != "polyline")
                || (matches!(item.line_style, Some(LineStyle::Fill)) && item.points.len() < 3)
                || item.rotation.is_some_and(|angle| {
                    !matches!(item.kind.as_str(), "rect" | "ellipse" | "mosaic" | "text")
                        || !(-180.0..=180.0).contains(&angle)
                })
                || item.corner_radius.is_some_and(|r| {
                    !matches!(item.kind.as_str(), "rect" | "mosaic") || !(0.0..=limit).contains(&r)
                })
                || (item.kind == "polyline" && item.points.len() < 2)
                || item.id.len() > 64
                || !ids.insert(&item.id)
                || !item.h.is_finite()
                || item.h.abs() > height_limit
                || [item.x, item.y, item.w]
                    .iter()
                    .any(|n| !n.is_finite() || n.abs() > limit)
                || !item.width.is_finite()
                || !(1.0..=max_width).contains(&item.width)
                || !valid_color(&item.color)
                || item.text.len() > 4096
                || points > 100_000
                || item
                    .points
                    .iter()
                    .flatten()
                    .any(|n| !n.is_finite() || n.abs() > limit)
            {
                return Err("图片标注内容无效或超出限制".into());
            }
        }
        Ok(())
    }
}

#[cfg(test)]
mod watermark_tests {
    use super::Document;
    use serde_json::{json, Value};

    fn document() -> Value {
        json!({"version":1,"revision":2,"objects":[{"id":"watermark","kind":"watermark","x":0,"y":0,"w":0,"h":0,"width":1,"color":"#ffffff","points":[],"text":"2026-12-04",
            "watermark":{"content":"$yyyy-MM-dd$","position":"tile","opacity":30,"size":18,"spacing":20,"color":"#ffffff","outline":true,"family":"Microsoft YaHei"}}]})
    }

    #[test]
    fn watermark_roundtrip_and_legacy_document() {
        let doc: Document = serde_json::from_value(document()).unwrap();
        assert!(doc.validate(800, 600).is_ok());
        let serialized = serde_json::to_value(&doc).unwrap();
        let reopened: Document = serde_json::from_value(serialized.clone()).unwrap();
        assert!(reopened.validate(800, 600).is_ok());
        assert_eq!(serde_json::to_value(&reopened).unwrap(), serialized);
        assert_eq!(reopened.objects[0].text, "2026-12-04");
        assert_eq!(
            reopened.objects[0].watermark.as_ref().unwrap().content,
            "$yyyy-MM-dd$"
        );
        let old: Document =
            serde_json::from_value(json!({"version":1,"revision":0,"objects":[]})).unwrap();
        assert!(old.validate(800, 600).is_ok());
    }

    #[test]
    fn watermark_rejects_invalid_style_and_duplicates() {
        for (field, value) in [
            ("position", json!("unknown")),
            ("opacity", json!(0)),
            ("size", json!(81)),
            ("spacing", json!(-1)),
            ("color", json!("red")),
            ("family", json!("bad\nfont")),
            ("content", json!("字".repeat(1025))),
        ] {
            let mut value_doc = document();
            value_doc["objects"][0]["watermark"][field] = value;
            let doc: Document = serde_json::from_value(value_doc).unwrap();
            assert!(doc.validate(800, 600).is_err(), "{field}");
        }
        let mut duplicate = document();
        let mut second = duplicate["objects"][0].clone();
        second["id"] = json!("other");
        duplicate["objects"].as_array_mut().unwrap().push(second);
        assert!(serde_json::from_value::<Document>(duplicate)
            .unwrap()
            .validate(800, 600)
            .is_err());
        let mut missing = document();
        missing["objects"][0]
            .as_object_mut()
            .unwrap()
            .remove("watermark");
        assert!(serde_json::from_value::<Document>(missing)
            .unwrap()
            .validate(800, 600)
            .is_err());
        let mut wrong_kind = document();
        wrong_kind["objects"][0]["kind"] = json!("text");
        assert!(serde_json::from_value::<Document>(wrong_kind)
            .unwrap()
            .validate(800, 600)
            .is_err());
    }
}
