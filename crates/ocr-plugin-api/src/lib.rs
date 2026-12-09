//! File-based OCR protocol. No inference library is linked into the host.
use serde::{Deserialize, Serialize};
use std::path::PathBuf;

pub mod paddle_models;

pub const PROTOCOL_VERSION: u32 = 1;

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Manifest {
    pub protocol_version: u32,
    pub id: String,
    pub name: String,
    pub version: String,
    pub platform: String,
    pub executable: String,
    pub files: Vec<String>,
    pub capabilities: Vec<String>,
    pub offline: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub settings: Option<SettingsPage>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SettingsPage {
    /// Self-contained HTML file included in the plugin file list.
    pub page: String,
}

#[derive(Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Request {
    pub protocol_version: u32,
    pub image: PathBuf,
    pub characters: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub settings: Option<serde_json::Value>,
}

#[derive(Debug, Serialize, Deserialize)]
pub struct Glyph {
    pub text: char,
    pub points: [[f32; 2]; 4],
}

#[derive(Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Response {
    pub protocol_version: u32,
    pub text: String,
    #[serde(default)]
    pub lines: Vec<Vec<Glyph>>,
    #[serde(default)]
    pub error: Option<String>,
}
