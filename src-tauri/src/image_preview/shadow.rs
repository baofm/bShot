use crate::sync_ext::MutexExt;
use crate::{state::AppState, error::Result};
use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter, Manager};

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase", deny_unknown_fields)]
pub struct PinShadow {
    pub enabled: bool,
    pub size: u32,
    pub strength: u32,
    pub color: String,
}

impl Default for PinShadow {
    fn default() -> Self {
        Self { enabled: true, size: 12, strength: 30, color: "#3388ff".into() }
    }
}

impl PinShadow {
    pub fn validate(&self) -> Result<()> {
        if !(1..=30).contains(&self.size) || !(1..=50).contains(&self.strength)
            || self.color.len()!=7 || !self.color.starts_with('#')
            || !self.color[1..].bytes().all(|b| b.is_ascii_hexdigit()) {
            return Err("贴图阴影大小应为 1–30 px，强度应为 1–50，颜色应为有效的十六进制颜色".into());
        }
        Ok(())
    }
}

pub(super) fn update(app: &AppHandle, pin: &str, value: PinShadow) -> Result<()> {
    value.validate()?;
    let state=app.state::<super::PreviewState>();
    {
        let mut previews=state.0.lock_unpoisoned();
        let preview=previews.get_mut(pin).ok_or("贴图已关闭")?;
        preview.shadow=value.clone();
    }
    super::session::request(app);
    app.emit_to(pin,"pin-shadow-changed",value).map_err(crate::error::Error::io)
}

pub fn settings_changed(app: &AppHandle) {
    let value=app.state::<AppState>().settings.lock_unpoisoned().pin_shadow.clone();
    let pins: Vec<String>=app.state::<super::PreviewState>().0.lock_unpoisoned().keys().cloned().collect();
    for pin in pins { let _=update(app,&pin,value.clone()); }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn shadow_defaults_ranges_and_colors() {
        let defaults: PinShadow=serde_json::from_str("{}").unwrap();
        assert!(defaults.enabled);assert_eq!(defaults.size,12);assert_eq!(defaults.strength,30);assert!(defaults.validate().is_ok());
        let legacy: PinShadow=serde_json::from_str(r##"{"enabled":false,"strength":42,"color":"#abcdef"}"##).unwrap();
        assert_eq!(legacy.size,12);assert_eq!(legacy.strength,42);assert!(!legacy.enabled);
        for size in [0,31,u32::MAX] { assert!(PinShadow {size,..defaults.clone()}.validate().is_err()); }
        for strength in [0,51,u32::MAX] { assert!(PinShadow {strength,..defaults.clone()}.validate().is_err()); }
        for color in ["red","#12345","#gggggg","#12345678"] { assert!(PinShadow {color:color.into(),..defaults.clone()}.validate().is_err()); }
        assert!(PinShadow {size:30,strength:50,color:"#aBcD09".into(),enabled:false}.validate().is_ok());
    }
}
