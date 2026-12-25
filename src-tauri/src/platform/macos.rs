use crate::error::{Error, Result};
use std::ffi::{CStr, c_char, c_void};

unsafe extern "C" {
    fn bshot_free(pointer: *mut c_void);
    fn bshot_desktop_scale() -> f64;
    fn bshot_displays() -> *mut c_char;
    fn bshot_screen_permission(request: bool) -> bool;
    fn bshot_capture(x: i32, y: i32, width: u32, height: u32, pixels: *mut u8) -> *mut c_char;
    fn bshot_primary_mouse_down() -> bool;
    fn bshot_cursor(scale: f64, x: *mut i32, y: *mut i32) -> bool;
    fn bshot_login_status() -> i32;
    fn bshot_login_settings();
    fn bshot_login_set(enabled: bool) -> *mut c_char;
    fn bshot_window_targets() -> *mut c_char;
    fn bshot_window_configure(window: *mut c_void);
    fn bshot_secret_write(key: *const c_char, secret: *const c_char) -> *mut c_char;
    fn bshot_secret_read(key: *const c_char, secret: *mut *mut c_char) -> *mut c_char;
    fn bshot_secret_delete(key: *const c_char);
    fn bshot_scroll_region(window: *mut c_void, rect: *const i32, panels: *const i32, count: usize, enabled: bool);
    fn bshot_scroll(target: u32, region: *const i32, delta: i32, horizontal: bool, sent: *mut bool) -> *mut c_char;
    fn bshot_controls(target: u32, x: i32, y: i32) -> *mut c_char;
    fn bshot_key_held(vk: u32, modifiers: u8) -> bool;
    fn bshot_permissions() -> *mut c_char;
    fn bshot_permission_settings(kind: i32);
    fn bshot_capture_bounds(window: *mut c_void, x: i32, y: i32, width: u32, height: u32, margin: i32);
    fn bshot_capture_background(window: *mut c_void, opaque: bool);
}

unsafe fn owned_string(value: *mut c_char) -> String {
    if value.is_null() {
        return String::new();
    }
    let result = unsafe { CStr::from_ptr(value) }.to_string_lossy().into_owned();
    unsafe { bshot_free(value.cast()) };
    result
}

pub fn scale() -> f64 { unsafe { bshot_desktop_scale() } }

// WKWebView can move to a display whose backing scale differs from the
// desktop capture scale. Validate the CSS size against the captured points.
pub fn viewport_matches(viewport: Option<[f64; 3]>, size: tauri::PhysicalSize<u32>, scale: f64) -> bool {
    let Some([width, height, ratio]) = viewport else { return false };
    [width, height, ratio, scale].iter().all(|v| v.is_finite() && *v > 0.0)
        && (width * scale - f64::from(size.width)).abs() <= scale
        && (height * scale - f64::from(size.height)).abs() <= scale
}

pub fn ensure_screen_permission(request: bool) -> Result<()> {
    if unsafe { bshot_screen_permission(request) } { return Ok(()); }
    Err(Error::new("SCREEN_PERMISSION_DENIED", "请在系统设置的“隐私与安全性”中允许 bShot 录制屏幕，然后重试。如系统提示，请重新启动应用。"))
}

pub fn displays() -> Result<Vec<[i32; 4]>> {
    let json = unsafe { owned_string(bshot_displays()) };
    serde_json::from_str(&json).map_err(|e| Error::invalid(e.to_string()))
}

pub fn capture(x: i32, y: i32, width: u32, height: u32) -> Result<image::RgbaImage> {
    if width == 0 || height == 0 || u64::from(width) * u64::from(height) > crate::clipboard_image::MAX_PIXELS as u64 {
        return Err(Error::limit("截图区域最多 1600 万像素"));
    }
    // Permission can be revoked while the color picker or a long capture is open.
    ensure_screen_permission(false)?;
    // CoreGraphics draws directly into this tightly packed RGBA buffer. The
    // synchronous call releases its bitmap context before returning, including
    // on timeout. No ScreenCaptureKit completion receives this pointer.
    let mut image = image::RgbaImage::new(width, height);
    let error = unsafe { bshot_capture(x, y, width, height, image.as_mut_ptr()) };
    if !error.is_null() { return Err(Error::new("CAPTURE_FAILED", unsafe { owned_string(error) })); }
    Ok(image)
}

pub fn primary_mouse_down() -> bool { unsafe { bshot_primary_mouse_down() } }

pub fn cursor(scale: f64) -> Option<[i32; 2]> {
    let (mut x, mut y) = (0, 0);
    unsafe { bshot_cursor(scale, &mut x, &mut y) }.then_some([x, y])
}

pub fn targets() -> Vec<crate::screenshot::windows::Target> {
    let json = unsafe { owned_string(bshot_window_targets()) };
    serde_json::from_str(&json).unwrap_or_default()
}

pub fn configure_window(window: &tauri::WebviewWindow) -> crate::error::Result<()> {
    let pointer = window.ns_window().map_err(crate::error::Error::io)?;
    unsafe { bshot_window_configure(pointer) };
    Ok(())
}

pub fn store_secret(secret: &str) -> crate::error::Result<String> {
    use std::ffi::CString;
    let key = uuid::Uuid::new_v4().to_string();
    let name = CString::new(key.clone()).unwrap();
    let value = CString::new(secret).map_err(|_| "密钥不能含空字符")?;
    let error = unsafe { bshot_secret_write(name.as_ptr(), value.as_ptr()) };
    if !error.is_null() { return Err(unsafe { owned_string(error) }.into()); }
    Ok(format!("keychain:{key}"))
}

pub fn read_secret(reference: &str) -> crate::error::Result<String> {
    let key = reference.strip_prefix("keychain:").ok_or("此密钥来自其他平台，请在当前 Mac 上重新填写并保存")?;
    let key = std::ffi::CString::new(key).map_err(|_| "密钥引用无效")?;
    let mut value = std::ptr::null_mut();
    let error = unsafe { bshot_secret_read(key.as_ptr(), &mut value) };
    if !error.is_null() { return Err(unsafe { owned_string(error) }.into()); }
    if value.is_null() { return Err("钥匙串未返回密钥".into()); }
    Ok(unsafe { owned_string(value) })
}

pub fn delete_secret(reference: &str) {
    if let Some(key) = reference.strip_prefix("keychain:")
        && let Ok(key) = std::ffi::CString::new(key) { unsafe { bshot_secret_delete(key.as_ptr()) }; }
}

pub fn login_enabled() -> bool { matches!(unsafe { bshot_login_status() }, 1 | 2) }

pub fn login_status() -> &'static str {
    match unsafe { bshot_login_status() } {
        1 => "enabled", 2 => "requiresApproval", 3 => "notFound", _ => "disabled",
    }
}

pub fn open_login_settings() { unsafe { bshot_login_settings() }; }

pub fn set_login(enabled: bool) -> crate::error::Result<()> {
    let error = unsafe { bshot_login_set(enabled) };
    if error.is_null() { Ok(()) } else { Err(unsafe { owned_string(error) }.into()) }
}

pub fn scroll_region(window: &tauri::Window, rect: [i32; 4], panels: &[[i32; 4]], enabled: bool) -> crate::error::Result<()> {
    let pointer = window.ns_window().map_err(crate::error::Error::io)?;
    unsafe { bshot_scroll_region(pointer, rect.as_ptr(), panels.as_ptr().cast(), panels.len(), enabled) };
    Ok(())
}
pub fn scroll(target: usize, region: [i32; 4], delta: i32, horizontal: bool) -> crate::error::Result<bool> {
    let mut sent = false;
    let error = unsafe { bshot_scroll(target as u32, region.as_ptr(), delta, horizontal, &mut sent) };
    if !error.is_null() { return Err(unsafe { owned_string(error) }.into()); }
    Ok(sent)
}
pub fn controls(target: usize, x: i32, y: i32) -> Vec<[i32; 4]> {
    let text = unsafe { owned_string(bshot_controls(target as u32, x, y)) };
    serde_json::from_str(&text).unwrap_or_default()
}

pub fn permissions() -> serde_json::Value {
    serde_json::from_str(&unsafe { owned_string(bshot_permissions()) }).unwrap_or_default()
}
pub fn permission_settings(kind: i32) { unsafe { bshot_permission_settings(kind) }; }
pub fn capture_bounds(window: &tauri::WebviewWindow, bounds: [i32; 4], margin: i32) -> crate::error::Result<()> {
    let pointer = window.ns_window().map_err(crate::error::Error::io)?;
    unsafe { bshot_capture_bounds(pointer,bounds[0],bounds[1],bounds[2] as u32,bounds[3] as u32,margin) };
    Ok(())
}
pub fn capture_background(window: &tauri::WebviewWindow, opaque: bool) -> crate::error::Result<()> {
    let pointer = window.ns_window().map_err(crate::error::Error::io)?;
    unsafe { bshot_capture_background(pointer, opaque) };
    Ok(())
}

pub fn key_held(vk: u32, modifiers: u8) -> bool { unsafe { bshot_key_held(vk, modifiers) } }

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn overlay_uses_capture_scale_even_when_webview_is_on_another_monitor() {
        let size = tauri::PhysicalSize::new(5760, 2160);
        assert!(viewport_matches(Some([2880., 1080., 1.]), size, 2.));
        assert!(viewport_matches(Some([5760., 2160., 2.]), size, 1.));
        assert!(!viewport_matches(Some([1440., 1080., 2.]), size, 2.));
        assert!(!viewport_matches(Some([2880., 1056., 2.]), size, 2.));
        assert!(!viewport_matches(Some([2880., 1080., f64::NAN]), size, 2.));
        assert!(!viewport_matches(None, size, 2.));
    }
}
