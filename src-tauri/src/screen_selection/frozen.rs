//! Frozen screen pixels, control detection and color preview.
use super::*;

#[tauri::command]
pub async fn show_frozen_screen(
    app: AppHandle,
    webview: Webview,
    id: String,
    viewport: Option<[f64; 3]>,
) -> crate::error::Result<bool> {
    #[cfg(not(any(windows, target_os = "macos")))]
    let _ = viewport;
    let (sender, receiver) = oneshot::channel();
    let handle = app.clone();
    let label = webview.label().to_owned();
    // Validate and show on the window thread while holding the session lock;
    // cancellation must not resurrect a window after its pixels arrive late.
    app.run_on_main_thread(move || {
        let state = handle.state::<Selection>();
        let mut pending = state.pending.lock_unpoisoned();
        let result = (|| {
            let item = pending
                .get_mut(&id)
                .filter(|item| !item.output_done && !item.refreshing)
                .ok_or("截图已结束".to_string())?;
            let screen = item
                .windows
                .iter()
                .find(|screen| screen.label == label && screen.frozen.is_some())
                .ok_or("截图来源无效")?;
            if item.first_frame.is_none() {
                return Ok(true);
            }
            let window = handle
                .get_webview_window(&label)
                .ok_or("截图窗口已关闭".to_string())?;
            #[cfg(target_os = "macos")]
            if !crate::platform::macos::viewport_matches(viewport, screen.size, screen.scale) {
                // A hidden WKWebView can still have its standby window dimensions.
                crate::platform::macos::capture_bounds(&window, [
                    screen.position.x, screen.position.y, screen.size.width as i32, screen.size.height as i32,
                ], 0)?;
                return Ok(false);
            }
            #[cfg(any(windows, target_os = "macos"))]
            let button_down = primary_mouse_button_down();
            #[cfg(windows)]
            {
                // A late DPI/layout message may have replaced the union frame
                // since metadata was read. Keep it hidden until both the native
                // client and the renderer agree with the captured pixel surface.
                let changed = layout::ensure(&webview.window(), screen.position, screen.size)?;
                if changed || !layout::viewport_matches(viewport, screen.size, window.scale_factor().map_err(Error::io)?) {
                    return Ok(false);
                }
                show_and_focus_windows(&window, button_down)?;
                // Re-verify bounds immediately after reveal in case ShowWindow
                // or activation triggered a late Windows DPI/placement adjustment.
                let _ = layout::ensure(&webview.window(), screen.position, screen.size);
                let _ = webview.set_focus();
            }
            #[cfg(not(windows))]
            {
                let _ = screen;
                window.show().map_err(crate::error::Error::io)?;
                let _ = window.set_focus();
                let _ = webview.set_focus();
            }
            #[cfg(any(windows, target_os = "macos"))]
            if button_down {
                spawn_entry_drag_bridge(handle.clone(), id.clone(), label.clone(), screen.scale);
            }
            if let Some(ready) = item.first_frame.take() {
                let _ = ready.send(());
            }
            Ok(true)
        })();
        let _ = sender.send(result);
    })
    .map_err(crate::error::Error::io)?;
    receiver.await.map_err(crate::error::Error::io)?
}

#[tauri::command]
pub async fn read_frozen_screen(
    webview: Webview,
    state: State<'_, Selection>,
    id: String,
    shared: Option<bool>,
) -> crate::error::Result<tauri::ipc::Response> {
    #[cfg(not(windows))]
    let _ = shared;
    let image = {
        let pending = state.pending.lock_unpoisoned();
        pending
            .get(&id)
            .filter(|item| !item.output_done)
            .and_then(|item| {
                item.windows
                    .iter()
                    .find(|screen| screen.label == webview.label())
            })
            .and_then(|screen| screen.frozen.clone())
            .ok_or("冻结截图已失效")?
    };
    #[cfg(windows)]
    if shared == Some(true) && crate::screenshot::pixels::share(&webview, id, image.clone()).await {
        return Ok(tauri::ipc::Response::new("true".to_string()));
    }
    // Binary RGBA fallback, bounded by capture_rgba's pixel limit. Avoid PNG encode/decode
    // and release the session lock before copying a potentially large frame.
    Ok(tauri::ipc::Response::new(image.as_raw().clone()))
}

#[tauri::command]
pub async fn refresh_frozen_screen(
    app: AppHandle,
    webview: Webview,
    id: String,
    held: Option<String>,
) -> crate::error::Result<()> {
    let chord = held
        .as_deref()
        .map(|value| crate::builtin_shortcuts::parse(value, "hold"))
        .transpose()?;
    let state = app.state::<Selection>();
    let screen = {
        let mut pending = state.pending.lock_unpoisoned();
        let item = pending
            .get_mut(&id)
            .filter(|item| !item.output_done)
            .ok_or("截图已结束")?;
        let screen = item
            .windows
            .iter()
            .find(|screen| screen.label == webview.label() && screen.frozen.is_some())
            .ok_or("截图来源无效")?
            .clone();
        if item.refreshing
            || item.scroll_starting
            || item.scroll.is_some()
            || *app
                .state::<crate::screenshot::ScreenshotState>()
                .inline_output
                .lock_unpoisoned()
        {
            return Err("正在处理截图，请稍候".into());
        }
        item.refreshing = true;
        screen
    };
    // Hide and flush DWM before sampling: even platforms/drivers that cannot
    // exclude capture windows must never include our selection UI in the image.
    let result = async {
        webview.window().hide().map_err(crate::error::Error::io)?;
        crate::screenshot::capture_visibility::flush(&app).await?;
        #[cfg(any(windows, target_os = "macos"))]
        if let Some(chord) = chord {
            let cancel_keys = {
                let settings = app
                    .state::<crate::state::AppState>()
                    .settings
                    .lock_unpoisoned()
                    .clone();
                let action = crate::builtin_shortcuts::actions()
                    .iter()
                    .find(|action| action.id == "capture.cancel")
                    .unwrap();
                crate::builtin_shortcuts::keys(action, &settings.builtin_shortcuts)
                    .iter()
                    .filter_map(|key| crate::builtin_shortcuts::parse(key, "").ok())
                    .collect::<Vec<_>>()
            };
            while chord.is_held() {
                if cancel_keys.iter().any(|key| key.is_held()) {
                    cancel_host(&app);
                    return Err(crate::error::Error::from("截图已取消"));
                }
                if !state.pending.lock_unpoisoned().contains_key(&id) {
                    return Err(crate::error::Error::from("截图已结束"));
                }
                tokio::time::sleep(std::time::Duration::from_millis(16)).await;
            }
        }
        let position = screen.position;
        let size = screen.size;
        tauri::async_runtime::spawn_blocking(move || {
            crate::desktop::capture_rgba(
                &json!({"x":position.x,"y":position.y,"width":size.width,"height":size.height}),
            )
            .map(Arc::new)
        })
        .await
        .map_err(crate::error::Error::io)?
    }
    .await;
    let (sender, receiver) = oneshot::channel();
    let handle = app.clone();
    // Validation and restoration run together on the window thread. Cancellation
    // can remove a session while capture is in flight; never resurrect its window.
    app.run_on_main_thread(move || {
        let state = handle.state::<Selection>();
        let mut pending = state.pending.lock_unpoisoned();
        let status = (|| {
            let item = pending
                .get_mut(&id)
                .filter(|item| !item.output_done)
                .ok_or("截图已结束".to_string())?;
            item.refreshing = false;
            let current = item
                .windows
                .iter_mut()
                .find(|value| value.label == screen.label)
                .ok_or("截图来源无效".to_string())?;
            if let Ok(pixels) = &result {
                current.frozen = Some(pixels.clone());
            }
            if let Some(window) = handle.get_window(&screen.label) {
                window.show().map_err(crate::error::Error::io)?;
                window.set_focus().map_err(crate::error::Error::io)?;
            }
            result.map(|_| ())
        })();
        let _ = sender.send(status);
    })
    .map_err(crate::error::Error::io)?;
    receiver.await.map_err(crate::error::Error::io)?
}

pub fn frozen_source(
    app: &AppHandle,
    webview: &Webview,
    id: &str,
) -> crate::error::Result<Arc<image::RgbaImage>> {
    app.state::<Selection>()
        .pending
        .lock_unpoisoned()
        .get(id)
        .filter(|item| !item.output_done && !item.refreshing)
        .and_then(|item| {
            item.windows
                .iter()
                .find(|screen| screen.label == webview.label())
        })
        .and_then(|screen| screen.frozen.clone())
        .ok_or("截图已结束或来源无效".into())
}

pub fn frozen_origin(
    app: &AppHandle,
    webview: &Webview,
    id: &str,
) -> crate::error::Result<tauri::PhysicalPosition<i32>> {
    let state = app.state::<Selection>();
    let pending = state.pending.lock_unpoisoned();
    pending
        .get(id)
        .filter(|item| !item.output_done)
        .and_then(|item| {
            item.windows
                .iter()
                .find(|screen| screen.label == webview.label())
        })
        .map(|screen| screen.position)
        .ok_or("截图已结束或来源无效".into())
}

#[tauri::command]
pub async fn detect_screenshot_control(
    app: AppHandle,
    webview: Webview,
    id: String,
    point: [i32; 2],
) -> crate::error::Result<Vec<[i32; 4]>> {
    frozen_source(&app, &webview, &id)?;
    let target = app
        .state::<Selection>()
        .pending
        .lock_unpoisoned()
        .get(&id)
        .and_then(|item| {
            item.targets
                .iter()
                .find(|t| crate::screenshot::windows::contains(t.rectangle, point[0], point[1]))
                .cloned()
        });
    let Some(target) = target else {
        return Ok(vec![]);
    };
    static RUNNING: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);
    if RUNNING.swap(true, std::sync::atomic::Ordering::AcqRel) {
        return Ok(vec![]);
    }
    let job = tauri::async_runtime::spawn_blocking(move || {
        struct Guard;
        impl Drop for Guard {
            fn drop(&mut self) {
                RUNNING.store(false, std::sync::atomic::Ordering::Release);
            }
        }
        let _guard = Guard;
        crate::screenshot::windows::controls(&target, point[0], point[1])
    });
    let result = tokio::time::timeout(Duration::from_millis(700), job)
        .await
        .ok()
        .and_then(|r| r.ok())
        .unwrap_or_default();
    frozen_source(&app, &webview, &id)?;
    Ok(result)
}

#[tauri::command]
pub async fn get_frozen_screen_info(
    app: AppHandle,
    webview: Webview,
    id: String,
) -> crate::error::Result<Value> {
    let state = app.state::<Selection>();
    #[cfg(windows)]
    {
        let screen = state.pending.lock_unpoisoned().get(&id)
            .and_then(|item| item.windows.iter().find(|screen| screen.label == webview.label() && screen.frozen.is_some()))
            .cloned().ok_or("截图来源无效")?;
        layout::place(&webview.window(), screen.position, screen.size).await?;
    }
    let pending = state.pending.lock_unpoisoned();
    let item = pending.get(&id).ok_or("截图已结束")?;
    let screen = item
        .windows
        .iter()
        .find(|screen| screen.label == webview.label() && screen.frozen.is_some())
        .ok_or("截图来源无效")?;
    let settings = app
        .state::<crate::state::AppState>()
        .settings
        .lock_unpoisoned()
        .screenshot
        .clone();
    #[cfg(target_os = "macos")]
    let scale = screen.scale;
    #[cfg(not(target_os = "macos"))]
    let scale = webview
        .window()
        .scale_factor()
        .map_err(crate::error::Error::io)?;
    #[cfg(target_os = "macos")]
    let cursor = crate::platform::macos::cursor(scale).ok_or("无法读取鼠标位置")?;
    #[cfg(not(target_os = "macos"))]
    let cursor = {
        let position = webview
            .window()
            .cursor_position()
            .map_err(crate::error::Error::io)?;
        [position.x.round() as i32, position.y.round() as i32]
    };
    let pointer_down = primary_mouse_button_down();
    Ok(
        json!({"capabilities":crate::platform::capabilities(),"origin":[screen.position.x,screen.position.y],"cursor":cursor,"pointerDown":pointer_down,"scale":scale,"width":screen.size.width,"height":screen.size.height,"targets":item.targets.iter().map(|t| t.rectangle).collect::<Vec<_>>(),"displays":item.displays,"windowSnapping":settings.window_snapping,"borderWidth":settings.border_width}),
    )
}

fn primary_mouse_button_down() -> bool {
    #[cfg(windows)]
    unsafe {
        use windows::Win32::UI::{
            Input::KeyboardAndMouse::{GetAsyncKeyState, VK_LBUTTON, VK_RBUTTON},
            WindowsAndMessaging::{GetSystemMetrics, SM_SWAPBUTTON},
        };
        let button = if GetSystemMetrics(SM_SWAPBUTTON) != 0 {
            VK_RBUTTON
        } else {
            VK_LBUTTON
        };
        (GetAsyncKeyState(i32::from(button.0)) as u16 & 0x8000) != 0
    }
    #[cfg(target_os = "macos")]
    {
        crate::platform::macos::primary_mouse_down()
    }
    #[cfg(not(any(windows, target_os = "macos")))]
    {
        false
    }
}

/// When the user presses the global shortcut and the primary mouse button at
/// the same time, the underlying window may already hold Win32 mouse capture
/// (`SetCapture`), intercepting all `WM_MOUSEMOVE` events until release.
/// Cancel and detach any foreign capture before showing and focusing the overlay.
#[cfg(windows)]
fn show_and_focus_windows(
    window: &tauri::WebviewWindow,
    button_down: bool,
) -> crate::error::Result<()> {
    use windows::Win32::{
        Foundation::{HWND, LPARAM, POINT, WPARAM},
        System::Threading::{AttachThreadInput, GetCurrentThreadId},
        UI::{
            Input::KeyboardAndMouse::{ReleaseCapture, SetCapture},
            WindowsAndMessaging::{
                GUITHREADINFO, GetCursorPos, GetForegroundWindow, GetGUIThreadInfo,
                GetWindowThreadProcessId, PostMessageW, SetForegroundWindow, WM_CANCELMODE,
                WindowFromPoint,
            },
        },
    };
    let my_hwnd = HWND(window.hwnd().map_err(crate::error::Error::io)?.0 as *mut _);
    let my_pid = std::process::id();
    let my_tid = unsafe { GetCurrentThreadId() };
    let mut capture_hwnds = Vec::with_capacity(2);
    let mut target_tids = Vec::with_capacity(2);
    unsafe {
        let mut inspect_thread = |tid: u32| {
            let mut info = GUITHREADINFO {
                cbSize: std::mem::size_of::<GUITHREADINFO>() as u32,
                ..Default::default()
            };
            if GetGUIThreadInfo(tid, &mut info).is_ok() && !info.hwndCapture.0.is_null() {
                let mut pid = 0u32;
                let cap_tid = GetWindowThreadProcessId(info.hwndCapture, Some(&mut pid));
                if pid != my_pid {
                    if !capture_hwnds.contains(&info.hwndCapture) {
                        capture_hwnds.push(info.hwndCapture);
                    }
                    if cap_tid != 0 && cap_tid != my_tid && !target_tids.contains(&cap_tid) {
                        target_tids.push(cap_tid);
                    }
                }
            }
        };
        inspect_thread(0);
        let mut cursor = POINT::default();
        if GetCursorPos(&mut cursor).is_ok() {
            let under = WindowFromPoint(cursor);
            if !under.0.is_null() {
                let mut pid = 0u32;
                let tid = GetWindowThreadProcessId(under, Some(&mut pid));
                if pid != my_pid && tid != 0 {
                    inspect_thread(tid);
                }
            }
        }
        if button_down || !capture_hwnds.is_empty() {
            let fg = GetForegroundWindow();
            if !fg.0.is_null() {
                let mut fg_pid = 0u32;
                let fg_tid = GetWindowThreadProcessId(fg, Some(&mut fg_pid));
                if fg_pid != my_pid
                    && fg_tid != 0
                    && fg_tid != my_tid
                    && !target_tids.contains(&fg_tid)
                {
                    target_tids.push(fg_tid);
                }
            }
        }
        for hwnd in &capture_hwnds {
            let _ = PostMessageW(Some(*hwnd), WM_CANCELMODE, WPARAM(0), LPARAM(0));
        }
        let mut attached = Vec::with_capacity(target_tids.len());
        if button_down || !capture_hwnds.is_empty() {
            for tid in target_tids {
                if AttachThreadInput(my_tid, tid, true).as_bool() {
                    attached.push(tid);
                }
            }
        }
        let show_result = window.show().map_err(crate::error::Error::io);
        if show_result.is_ok() {
            if !attached.is_empty() {
                let _ = SetForegroundWindow(my_hwnd);
            }
            if !capture_hwnds.is_empty() {
                let _ = SetCapture(my_hwnd);
                let _ = ReleaseCapture();
            }
            let _ = window.set_focus();
        }
        for tid in attached {
            let _ = AttachThreadInput(my_tid, tid, false);
        }
        show_result
    }
}

/// Fallback cursor/button bridge while the primary mouse button remains held
/// from before overlay reveal (e.g. if an elevated window retained capture).
/// Exits as soon as the button is released or the capture session ends.
#[cfg(any(windows, target_os = "macos"))]
fn spawn_entry_drag_bridge(app: AppHandle, id: String, label: String, _scale: f64) {
    use tauri::Emitter;
    tauri::async_runtime::spawn(async move {
        let mut last: Option<[i32; 2]> = None;
        let deadline = std::time::Instant::now() + Duration::from_secs(30);
        loop {
            if std::time::Instant::now() >= deadline {
                break;
            }
            let active = app
                .state::<Selection>()
                .pending
                .lock_unpoisoned()
                .get(&id)
                .is_some_and(|item| !item.output_done && !item.refreshing);
            if !active {
                break;
            }
            #[cfg(windows)]
            let position = {
                use windows::Win32::{Foundation::POINT, UI::WindowsAndMessaging::GetCursorPos};
                let mut pt = POINT::default();
                unsafe { GetCursorPos(&mut pt) }.ok().map(|_| [pt.x, pt.y])
            };
            #[cfg(target_os = "macos")]
            let position = crate::platform::macos::cursor(_scale);
            let down = primary_mouse_button_down();
            if let Some(pos) = position {
                if !down {
                    let _ = app.emit_to(
                        &label,
                        "frozen-entry-drag",
                        json!({"id": id, "x": pos[0], "y": pos[1], "down": false}),
                    );
                    break;
                }
                if last != Some(pos) {
                    last = Some(pos);
                    let _ = app.emit_to(
                        &label,
                        "frozen-entry-drag",
                        json!({"id": id, "x": pos[0], "y": pos[1], "down": true}),
                    );
                }
            } else if !down {
                break;
            }
            tokio::time::sleep(Duration::from_millis(8)).await;
        }
    });
}

pub fn take_frozen(app: &AppHandle) -> crate::error::Result<(Arc<image::RgbaImage>, [u32; 4])> {
    app.state::<Selection>()
        .crop
        .lock_unpoisoned()
        .take()
        .ok_or("截图已取消或失效".into())
}
#[tauri::command]
/// Read only the caller's active monitor; return the preview position in DIP.
pub async fn preview_screen_color(
    app: AppHandle,
    webview: Webview,
    id: String,
) -> crate::error::Result<Value> {
    let screen = {
        let state = app.state::<Selection>();
        let pending = state.pending.lock_unpoisoned();
        pending
            .get(&id)
            .filter(|item| item.mode == "color")
            .and_then(|item| {
                item.windows
                    .iter()
                    .find(|screen| screen.label == webview.label())
            })
            .cloned()
            .ok_or("取色已结束或来源无效")?
    };
    // GDI capture must not block WebView pointer events. Monitor geometry is
    // fixed when the overlay opens, so sampling needs no UI-thread round trips.
    tauri::async_runtime::spawn_blocking(move || preview_color(&screen))
        .await
        .map_err(crate::error::Error::io)?
}

fn preview_color(screen: &Screen) -> crate::error::Result<Value> {
    #[cfg(any(windows, target_os = "macos"))]
    {
        #[cfg(windows)]
        use windows::Win32::{Foundation::POINT, UI::WindowsAndMessaging::GetCursorPos};
        let origin = screen.position;
        let bounds = screen.size;
        let scale = screen.scale;
        #[cfg(windows)]
        let [cursor_x, cursor_y] = {
            let mut cursor = POINT::default();
            unsafe { GetCursorPos(&mut cursor) }.map_err(crate::error::Error::io)?;
            [cursor.x, cursor.y]
        };
        #[cfg(target_os = "macos")]
        let [cursor_x, cursor_y] = crate::platform::macos::cursor(scale).ok_or("无法读取鼠标位置")?;
        let x = cursor_x - origin.x;
        let y = cursor_y - origin.y;
        if x < 0 || y < 0 || x >= bounds.width as i32 || y >= bounds.height as i32 {
            return Ok(Value::Null);
        }
        let left = (x - 4).max(0);
        let top = (y - 4).max(0);
        let right = (x + 5).min(bounds.width as i32);
        let bottom = (y + 5).min(bounds.height as i32);
        let image = crate::desktop::capture_rgba(&json!({
            "x": origin.x + left, "y": origin.y + top,
            "width": right - left, "height": bottom - top,
        }))?;
        let mut pixels = Vec::with_capacity(81);
        // Repeat the edge pixel outside the monitor, rather than sampling a
        // neighbouring display or the black gaps of an irregular desktop.
        for row in -4..=4 {
            for col in -4..=4 {
                let pixel = image.get_pixel(
                    ((x + col).clamp(left, right - 1) - left) as u32,
                    ((y + row).clamp(top, bottom - 1) - top) as u32,
                );
                pixels.push([pixel[0], pixel[1], pixel[2]]);
            }
        }
        Ok(json!({"x": x as f64 / scale, "y": y as f64 / scale, "pixels": pixels}))
    }
    #[cfg(not(any(windows, target_os = "macos")))]
    {
        let _ = screen;
        Err("当前平台不支持实时取色".into())
    }
}
