#[cfg(target_os = "macos")]
pub mod macos;
#[cfg(windows)]
pub mod windows;

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Capabilities {
    pub platform: &'static str,
    pub recording: bool,
    pub long_screenshot: bool,
}

pub fn capabilities() -> Capabilities {
    Capabilities { platform: std::env::consts::OS, recording: cfg!(any(windows, target_os = "macos")), long_screenshot: cfg!(any(windows, target_os = "macos")) }
}

pub fn default_shortcut(value: &str) -> String {
    if !cfg!(target_os = "macos") { return value.into(); }
    let parts: Vec<_> = value.split('+').map(|key| if key == "Ctrl" { "Super" } else { key }).collect();
    let modifiers = ["Ctrl", "Alt", "Shift", "Super"];
    modifiers.iter().copied().filter(|key| parts.contains(key))
        .chain(parts.iter().copied().filter(|key| !modifiers.contains(key)))
        .collect::<Vec<_>>().join("+")
}
