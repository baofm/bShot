#[derive(Clone, serde::Deserialize)]
pub struct Target {
    pub handle: usize,
    pub rectangle: [i32; 4],
}

/// Snapshot top-level window bounds before the selection overlays cover them.
#[cfg(windows)]
pub fn targets() -> Vec<Target> {
    use windows::Win32::{
        Foundation::{HWND, LPARAM, RECT},
        Graphics::Dwm::{DWMWA_CLOAKED, DWMWA_EXTENDED_FRAME_BOUNDS, DwmGetWindowAttribute},
        UI::WindowsAndMessaging::{
            EnumWindows, GWL_EXSTYLE, GetClassNameW, GetDesktopWindow, GetShellWindow,
            GetWindowLongPtrW, GetWindowRect, GetWindowThreadProcessId, IsIconic, IsWindowVisible,
            WS_EX_LAYERED, WS_EX_TRANSPARENT,
        },
    };
    use windows::core::BOOL;
    unsafe extern "system" fn collect(hwnd: HWND, data: LPARAM) -> BOOL {
        unsafe {
            let mut process = 0;
            GetWindowThreadProcessId(hwnd, Some(&mut process));
            if process == std::process::id()
                || !IsWindowVisible(hwnd).as_bool()
                || IsIconic(hwnd).as_bool()
            {
                return BOOL(1);
            }
            // Layered windows with WS_EX_TRANSPARENT pass mouse input through.
            // Windows' full-screen handwriting canvas is one such invisible
            // overlay; treating it as a target masks every window underneath.
            // Keep ordinary layered/tool/topmost windows eligible for snapping.
            let style = GetWindowLongPtrW(hwnd, GWL_EXSTYLE) as u32;
            let pass_through = (WS_EX_LAYERED | WS_EX_TRANSPARENT).0;
            if style & pass_through == pass_through {
                return BOOL(1);
            }
            // Explorer's desktop hosts can span the virtual desktop. They are
            // a monitor fallback, not a window/control candidate across screens.
            let mut class = [0u16; 256];
            let length = GetClassNameW(hwnd, &mut class) as usize;
            if hwnd == GetDesktopWindow() || hwnd == GetShellWindow()
                || matches!(String::from_utf16_lossy(&class[..length]).as_str(), "Progman" | "WorkerW")
            {
                return BOOL(1);
            }
            let mut cloaked: u32 = 0;
            let _ = DwmGetWindowAttribute(
                hwnd,
                DWMWA_CLOAKED,
                std::ptr::from_mut(&mut cloaked).cast(),
                4,
            );
            if cloaked != 0 {
                return BOOL(1);
            }
            let mut rect = RECT::default();
            if DwmGetWindowAttribute(
                hwnd,
                DWMWA_EXTENDED_FRAME_BOUNDS,
                std::ptr::from_mut(&mut rect).cast(),
                std::mem::size_of::<RECT>() as u32,
            )
            .is_err()
                && GetWindowRect(hwnd, &mut rect).is_err()
            {
                return BOOL(1);
            }
            if rect.right > rect.left && rect.bottom > rect.top {
                let targets = &mut *(data.0 as *mut Vec<Target>);
                targets.push(Target {
                    handle: hwnd.0 as usize,
                    rectangle: [
                        rect.left,
                        rect.top,
                        rect.right - rect.left,
                        rect.bottom - rect.top,
                    ],
                });
            }
            BOOL(1)
        }
    }
    let mut result = vec![];
    unsafe {
        let _ = EnumWindows(
            Some(collect),
            LPARAM(std::ptr::from_mut(&mut result) as isize),
        );
    }
    result
}

#[cfg(target_os = "macos")]
pub fn targets() -> Vec<Target> { crate::platform::macos::targets() }

#[cfg(not(any(windows, target_os = "macos")))]
pub fn targets() -> Vec<Target> {
    vec![]
}

pub fn contains(r: [i32; 4], x: i32, y: i32) -> bool {
    x >= r[0]
        && y >= r[1]
        && i64::from(x) < i64::from(r[0]) + i64::from(r[2])
        && i64::from(y) < i64::from(r[1]) + i64::from(r[3])
}

#[cfg(windows)]
pub fn controls(target: &Target, x: i32, y: i32) -> Vec<[i32; 4]> {
    use windows::Win32::{
        Foundation::HWND,
        System::Com::{
            CLSCTX_INPROC_SERVER, COINIT_MULTITHREADED, CoCreateInstance, CoInitializeEx,
            CoUninitialize,
        },
        UI::Accessibility::{CUIAutomation8, IUIAutomation2},
    };
    // UIA stays off the window thread. Bound both provider timeouts and traversal.
    struct Apartment;
    impl Drop for Apartment {
        fn drop(&mut self) {
            unsafe { CoUninitialize() }
        }
    }
    let mut result = vec![target.rectangle];
    unsafe {
        if CoInitializeEx(None, COINIT_MULTITHREADED).is_err() {
            return result;
        }
        let _apartment = Apartment;
        let Ok(automation) =
            CoCreateInstance::<_, IUIAutomation2>(&CUIAutomation8, None, CLSCTX_INPROC_SERVER)
        else {
            return result;
        };
        let _ = automation.SetConnectionTimeout(150);
        let _ = automation.SetTransactionTimeout(150);
        let Ok(mut parent) = automation.ElementFromHandle(HWND(target.handle as *mut _)) else {
            return result;
        };
        let Ok(walker) = automation.ControlViewWalker() else {
            return result;
        };
        let started = std::time::Instant::now();
        let mut visited = 0;
        for _ in 0..24 {
            let Ok(mut child) = walker.GetFirstChildElement(&parent) else {
                break;
            };
            let mut found = None;
            loop {
                visited += 1;
                if visited > 256 || started.elapsed().as_millis() > 350 {
                    break;
                }
                if let Ok(r) = child.CurrentBoundingRectangle() {
                    let rect = [r.left, r.top, r.right - r.left, r.bottom - r.top];
                    if rect[2] > 2
                        && rect[3] > 2
                        && contains(rect, x, y)
                        && !child.CurrentIsOffscreen().unwrap_or_default().as_bool()
                    {
                        // Ignore provider bounds outside the snapshotted top-level window.
                        let t = target.rectangle;
                        let left = rect[0].max(t[0]);
                        let top = rect[1].max(t[1]);
                        let clipped = [
                            left,
                            top,
                            (r.right.min(t[0] + t[2]) - left).max(0),
                            (r.bottom.min(t[1] + t[3]) - top).max(0),
                        ];
                        if result.last() != Some(&clipped) {
                            result.push(clipped);
                        }
                        found = Some(child);
                        break;
                    }
                }
                let Ok(next) = walker.GetNextSiblingElement(&child) else {
                    break;
                };
                child = next;
            }
            let Some(next) = found else { break };
            parent = next;
        }
    }
    result.reverse();
    result
}

#[cfg(target_os = "macos")]
pub fn controls(target: &Target, x: i32, y: i32) -> Vec<[i32; 4]> {
    let mut controls = crate::platform::macos::controls(target.handle, x, y);
    controls.push(target.rectangle);
    controls.dedup();
    controls
}
#[cfg(not(any(windows, target_os = "macos")))]
pub fn controls(target: &Target, _x: i32, _y: i32) -> Vec<[i32; 4]> {
    vec![target.rectangle]
}

#[cfg(windows)]
pub fn scroll(
    target: &Target,
    rect: [i32; 4],
    delta: i32,
    horizontal: bool,
) -> crate::error::Result<bool> {
    use windows::Win32::{
        Foundation::POINT,
        UI::{
            Input::KeyboardAndMouse::{
                INPUT, INPUT_0, INPUT_MOUSE, MOUSEEVENTF_HWHEEL, MOUSEEVENTF_WHEEL, MOUSEINPUT,
                SendInput,
            },
            WindowsAndMessaging::{GA_ROOT, GetAncestor, GetCursorPos, WindowFromPoint},
        },
    };
    unsafe {
        let mut point = POINT::default();
        GetCursorPos(&mut point).map_err(crate::error::Error::io)?;
        if !contains(rect, point.x, point.y)
            || GetAncestor(WindowFromPoint(point), GA_ROOT).0 as usize != target.handle
        {
            return Ok(false);
        }
        let input = INPUT {
            r#type: INPUT_MOUSE,
            Anonymous: INPUT_0 {
                mi: MOUSEINPUT {
                    mouseData: (delta * if horizontal { 120 } else { -120 }) as u32,
                    dwFlags: if horizontal {
                        MOUSEEVENTF_HWHEEL
                    } else {
                        MOUSEEVENTF_WHEEL
                    },
                    ..Default::default()
                },
            },
        };
        if SendInput(&[input], std::mem::size_of::<INPUT>() as i32) != 1 {
            return Err("目标窗口未接受滚动输入".into());
        }
    }
    Ok(true)
}
#[cfg(target_os = "macos")]
pub fn scroll(target: &Target, rect: [i32; 4], delta: i32, horizontal: bool) -> crate::error::Result<bool> {
    crate::platform::macos::scroll(target.handle, rect, delta, horizontal)
}
#[cfg(not(any(windows, target_os = "macos")))]
pub fn scroll(_: &Target, _: [i32; 4], _: i32, _: bool) -> crate::error::Result<bool> {
    Err("当前系统不支持自动滚动".into())
}

/// Punch a native hole so wheel/drag input reaches the actual application;
/// retain the floating controller even when it overlaps the selected content.
#[cfg(windows)]
pub fn scroll_region(
    window: &tauri::Window,
    size: [i32; 2],
    rect: [i32; 4],
    panels: &[[i32; 4]],
    enabled: bool,
) -> crate::error::Result<()> {
    use windows::Win32::{
        Foundation::HWND,
        Graphics::Gdi::{CombineRgn, CreateRectRgn, DeleteObject, RGN_DIFF, RGN_OR, SetWindowRgn},
    };
    unsafe {
        let hwnd = HWND(window.hwnd().map_err(crate::error::Error::io)?.0 as *mut _);
        if !enabled {
            SetWindowRgn(hwnd, None, true);
            return Ok(());
        }
        let region = CreateRectRgn(0, 0, size[0], size[1]);
        let hole = CreateRectRgn(rect[0], rect[1], rect[0] + rect[2], rect[1] + rect[3]);
        CombineRgn(Some(region), Some(region), Some(hole), RGN_DIFF);
        for panel in panels {
            let controls =
                CreateRectRgn(panel[0], panel[1], panel[0] + panel[2], panel[1] + panel[3]);
            CombineRgn(Some(region), Some(region), Some(controls), RGN_OR);
            let _ = DeleteObject(controls.into());
        }
        let _ = DeleteObject(hole.into());
        if SetWindowRgn(hwnd, Some(region), true) == 0 {
            let _ = DeleteObject(region.into());
            return Err("无法启用滚动区域".into());
        }
    }
    Ok(())
}
#[cfg(target_os = "macos")]
pub fn scroll_region(window: &tauri::Window, _: [i32; 2], rect: [i32; 4], panels: &[[i32; 4]], enabled: bool) -> crate::error::Result<()> {
    crate::platform::macos::scroll_region(window, rect, panels, enabled)
}
#[cfg(not(any(windows, target_os = "macos")))]
pub fn scroll_region(
    _: &tauri::Window,
    _: [i32; 2],
    _: [i32; 4],
    _: &[[i32; 4]],
    _: bool,
) -> crate::error::Result<()> {
    Err("当前系统不支持长截图".into())
}
