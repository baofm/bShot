//! Text-only translation protocol. Requests (including credentials) use stdin;
//! the worker writes its response to the path supplied by --response.
use serde::{Deserialize, Serialize};

pub const PROTOCOL_VERSION: u32 = 2;
pub const MAX_REQUEST: u64 = 128 * 1024;
pub const LANGUAGES: &[&str] = &[
    "zh-CN", "zh-TW", "en", "ja", "ko", "fr", "de", "es", "ru", "pt", "it", "ar", "th", "vi",
];

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Manifest {
    pub protocol_version: u32,
    pub kind: String,
    pub id: String,
    pub name: String,
    pub version: String,
    pub platform: String,
    pub executable: String,
    pub files: Vec<String>,
    pub offline: bool,
    /// The plugin supplies the entire translation window, including its controls.
    pub window: WindowPage,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub settings: Option<SettingsPage>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct WindowPage {
    pub page: String,
    pub width: u32,
    pub height: u32,
    pub min_width: u32,
    pub min_height: u32,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SettingsPage {
    pub page: String,
    #[serde(default)]
    pub secret_fields: Vec<String>,
    #[serde(default)]
    pub required_fields: Vec<String>,
}

#[derive(Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Request {
    pub protocol_version: u32,
    pub text: String,
    pub source: String,
    pub target: String,
    /// Opaque plugin-owned service selection. The host never interprets it.
    #[serde(default)]
    pub engine: Option<String>,
    #[serde(default)]
    pub settings: serde_json::Map<String, serde_json::Value>,
}

#[derive(Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Response {
    pub protocol_version: u32,
    #[serde(default)]
    pub text: String,
    #[serde(default)]
    pub detected_language: Option<String>,
    #[serde(default)]
    pub error: Option<String>,
}
