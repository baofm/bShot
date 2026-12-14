//! Physical capture bounds must survive monitor/DPI changes before reveal.
use super::*;
use windows::Win32::{
    Foundation::{HWND, POINT, RECT},
    Graphics::Gdi::ClientToScreen,
    UI::WindowsAndMessaging::{
        GetClientRect, SWP_NOACTIVATE, SWP_NOSENDCHANGING, SWP_NOZORDER, SetWindowPos,
    },
};

// Call only on the window thread. Separate asynchronous move/resize messages
// can interleave with WM_DPICHANGED and leave a desktop overlay monitor-sized.
// Return whether the renderer needs another turn to observe a corrected frame.
pub(super) fn ensure(
    window: &tauri::Window,
    position: tauri::PhysicalPosition<i32>,
    size: tauri::PhysicalSize<u32>,
) -> Result<bool> {
    let hwnd = HWND(window.hwnd().map_err(Error::io)?.0 as *mut _);
    let mut rect = RECT::default();
    let mut origin = POINT::default();
    unsafe {
        GetClientRect(hwnd, &mut rect).map_err(Error::io)?;
        ClientToScreen(hwnd, &mut origin).ok().map_err(Error::io)?;
        if origin.x == position.x
            && origin.y == position.y
            && rect.right - rect.left == size.width as i32
            && rect.bottom - rect.top == size.height as i32
        {
            return Ok(false);
        }
        // These capture windows have no decorations. Their client and outer
        // bounds coincide. WM_SIZE also updates the WebView2 controller bounds.
        SetWindowPos(
            hwnd,
            None,
            position.x,
            position.y,
            size.width as i32,
            size.height as i32,
            SWP_NOACTIVATE | SWP_NOZORDER | SWP_NOSENDCHANGING,
        )
        .map_err(Error::io)?;
    }
    Ok(true)
}

pub(super) async fn place(
    window: &tauri::Window,
    position: tauri::PhysicalPosition<i32>,
    size: tauri::PhysicalSize<u32>,
) -> Result<()> {
    let (sender, receiver) = oneshot::channel();
    let handle = window.clone();
    window
        .run_on_main_thread(move || {
            let _ = sender.send(ensure(&handle, position, size).map(|_| ()));
        })
        .map_err(Error::io)?;
    receiver.await.map_err(Error::io)?
}

pub(super) fn viewport_matches(
    viewport: Option<[f64; 3]>,
    size: tauri::PhysicalSize<u32>,
    scale: f64,
) -> bool {
    let Some([width, height, ratio]) = viewport else {
        return false;
    };
    // CSS viewport dimensions are integral; allow at most one DIP of rounding.
    [width, height, ratio]
        .iter()
        .all(|v| v.is_finite() && *v > 0.0)
        && (ratio - scale).abs() < 0.0001
        && (width * ratio - size.width as f64).abs() <= ratio
        && (height * ratio - size.height as f64).abs() <= ratio
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn accepts_full_desktop_with_fractional_dpi_rounding() {
        let size = tauri::PhysicalSize::new(4480, 1440);
        assert!(viewport_matches(Some([3584.0, 1152.0, 1.25]), size, 1.25));
        assert!(viewport_matches(Some([2987.0, 960.0, 1.5]), size, 1.5));
        assert!(!viewport_matches(Some([2048.0, 1152.0, 1.25]), size, 1.25));
        assert!(!viewport_matches(Some([4480.0, 1440.0, 1.0]), size, 1.25));
        assert!(!viewport_matches(Some([f64::NAN, 1440.0, 1.0]), size, 1.0));
        assert!(!viewport_matches(None, size, 1.0));
    }
}
