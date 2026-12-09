//! Shared, pinned PaddleOCR catalog and settings for the host and its worker.
use serde::{Deserialize, Serialize};
use std::sync::OnceLock;

pub const BUILTIN: &str = "builtin";
pub const MODEL_DIRECTORY_ENV: &str = "BSHOT_PADDLE_MODELS_DIR";
pub const ACTIVE_MODELS_ENV: &str = "BSHOT_PADDLE_ACTIVE_MODELS";

#[derive(Deserialize)]
pub struct Catalog {
    pub source: String,
    pub models: Vec<Model>,
}

#[derive(Deserialize, Serialize)]
pub struct Model {
    pub id: String,
    pub name: String,
    pub description: String,
    /// Recognition model first, its matching character dictionary second.
    pub files: [ModelFile; 2],
}

#[derive(Deserialize, Serialize)]
pub struct ModelFile {
    pub name: String,
    pub bytes: u64,
    pub sha256: String,
}

pub fn catalog() -> &'static Catalog {
    static CATALOG: OnceLock<Catalog> = OnceLock::new();
    CATALOG.get_or_init(|| {
        serde_json::from_str(include_str!("paddle-models.json"))
            .expect("valid pinned PaddleOCR catalog")
    })
}

pub fn model(id: &str) -> Result<&'static Model, String> {
    catalog()
        .models
        .iter()
        .find(|model| model.id == id)
        .ok_or_else(|| "未知的 PaddleOCR 语言模型".into())
}

/// PaddleOCR's Arabic decoder reverses character groups while retaining ASCII
/// numbers and Latin runs. Reordering whole glyphs also preserves coordinates.
pub fn arabic_reading_order<T>(items: Vec<T>, character: impl Fn(&T) -> char) -> Vec<T> {
    let mut groups: Vec<Vec<T>> = Vec::new();
    let mut latin = Vec::new();
    for item in items {
        let c = character(&item);
        if c.is_ascii_alphanumeric() || " :*./%+-".contains(c) {
            latin.push(item);
        } else {
            if !latin.is_empty() {
                groups.push(std::mem::take(&mut latin));
            }
            groups.push(vec![item]);
        }
    }
    if !latin.is_empty() {
        groups.push(latin);
    }
    groups.into_iter().rev().flatten().collect()
}

#[derive(Deserialize)]
#[serde(default, rename_all = "camelCase", deny_unknown_fields)]
pub struct Settings {
    pub max_side_len: u32,
    pub threads: i32,
    pub model: String,
    pub disabled_models: Vec<String>,
}

impl Default for Settings {
    fn default() -> Self {
        Self {
            max_side_len: 1600,
            threads: 4,
            model: BUILTIN.into(),
            disabled_models: Vec::new(),
        }
    }
}

impl Settings {
    pub fn parse(values: Option<serde_json::Value>) -> Result<Self, String> {
        let settings: Self =
            serde_json::from_value(values.unwrap_or_else(|| serde_json::json!({})))
                .map_err(|e| format!("OCR 设置无效：{e}"))?;
        if !(640..=4096).contains(&settings.max_side_len) || !(1..=16).contains(&settings.threads) {
            return Err("OCR 设置无效：识别尺寸上限应为 640–4096，线程数应为 1–16".into());
        }
        if settings.model != BUILTIN {
            model(&settings.model)?;
        }
        for id in &settings.disabled_models {
            if id != BUILTIN {
                model(id)?;
            }
        }
        Ok(settings)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn arabic_keeps_numbers_latin_runs_and_glyph_positions() {
        let input = "789 بلطلا مقر".chars().enumerate().collect::<Vec<_>>();
        let result = arabic_reading_order(input.clone(), |(_, c)| *c);
        assert_eq!(
            result.iter().map(|(_, c)| *c).collect::<String>(),
            "رقم الطلب789 "
        );
        assert!(result.iter().all(|(index, c)| input[*index].1 == *c));
        assert_eq!(
            arabic_reading_order("ABC 12.5%".chars().collect(), |c| *c)
                .into_iter()
                .collect::<String>(),
            "ABC 12.5%"
        );
        assert_eq!(
            arabic_reading_order("ةروتاف".chars().collect(), |c| *c)
                .into_iter()
                .collect::<String>(),
            "فاتورة"
        );
    }
    #[test]
    fn old_settings_keep_builtin_and_unknown_models_are_rejected() {
        assert_eq!(Settings::parse(None).unwrap().model, BUILTIN);
        assert_eq!(
            Settings::parse(Some(serde_json::json!({"threads": 2})))
                .unwrap()
                .model,
            BUILTIN
        );
        for id in ["../escape", "https://example.com/model", "", "unknown"] {
            assert!(Settings::parse(Some(serde_json::json!({"model":id}))).is_err());
            assert!(Settings::parse(Some(serde_json::json!({"disabledModels":[id]}))).is_err());
        }
        let old = Settings::parse(Some(serde_json::json!({"model":"korean","threads":2}))).unwrap();
        assert!(old.disabled_models.is_empty());
        let multi = Settings::parse(Some(serde_json::json!({"disabledModels":["korean","builtin"]}))).unwrap();
        assert_eq!(multi.disabled_models, ["korean", "builtin"]);
        for model in &catalog().models {
            assert!(Settings::parse(Some(serde_json::json!({"model":model.id}))).is_ok());
            assert_eq!(
                model.files[0].name,
                format!("{}_PP-OCRv5_mobile_rec_infer.mnn", model.id)
            );
            assert_eq!(model.files[1].name, format!("ppocr_keys_{}.txt", model.id));
            for file in &model.files {
                assert!(file.bytes > 0 && file.bytes < 10 * 1024 * 1024);
                assert_eq!(file.sha256.len(), 64);
            }
        }
    }
}
