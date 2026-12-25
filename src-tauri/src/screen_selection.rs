use crate::sync_ext::MutexExt;
use crate::error::{Error, Result};
use serde_json::{Value, json};
use std::{
    collections::HashMap,
    sync::{Arc, Mutex},
    time::Duration,
};
use tauri::{AppHandle, Manager, State, Webview, WebviewUrl, WebviewWindowBuilder};
use tokio::sync::oneshot;

mod frozen;
#[cfg(windows)]
mod layout;
mod scroll;
pub use frozen::*;
pub use scroll::*;
pub(crate) mod standby;
pub use standby::prepare_frozen_window;

#[derive(Clone)]
struct Screen {
    label: String,
    position: tauri::PhysicalPosition<i32>,
    size: tauri::PhysicalSize<u32>,
    scale: f64,
    // Keep exact desktop pixels until output; encoding a full desktop and its
    // unused thumbnail here blocks opening the selection, especially in Debug.
    frozen: Option<Arc<image::RgbaImage>>,
}

struct Pending {
    sender: oneshot::Sender<Value>,
    first_frame: Option<oneshot::Sender<()>>,
    windows: Vec<Screen>,
    mode: String,
    output_done: bool,
    refreshing: bool,
    targets: Vec<crate::screenshot::windows::Target>,
    displays: Vec<[i32; 4]>,
    scroll: Option<Arc<Mutex<crate::screenshot::scroll::Capture>>>,
    scroll_starting: bool,
    scroll_cancel: tokio_util::sync::CancellationToken,
}

#[derive(Default)]
pub struct Selection {
    pending: Mutex<HashMap<String, Pending>>,
    standby: standby::Standby,
    host_cancellation: Mutex<Option<tokio_util::sync::CancellationToken>>,
    crop: Mutex<Option<(Arc<image::RgbaImage>, [u32; 4])>>,
}

fn build_window(app: &AppHandle, label: &str, url: String) -> Result<tauri::WebviewWindow> {
    let window = WebviewWindowBuilder::new(app, label, WebviewUrl::App(url.into()))
        .title("bShot 屏幕选择")
        .transparent(true)
        .background_color(tauri::window::Color(0, 0, 0, 0))
        .decorations(false)
        .shadow(false)
        .always_on_top(true)
        .skip_taskbar(true)
        .resizable(false)
        .accept_first_mouse(true)
        .focused(false)
        .visible(false)
        .build()
        .map_err(|e| Error::new("IO_ERROR", e.to_string()))?;
    crate::windows::set_webview_active(&window, false);
    #[cfg(target_os = "macos")]
    crate::platform::macos::configure_window(&window)?;
    Ok(window)
}

pub async fn select_host(app: &AppHandle, mode: &str) -> Result<Value> {
    let window = app.get_window("main").ok_or_else(Error::closed)?;
    let cancellation = tokio_util::sync::CancellationToken::new();
    let state = app.state::<Selection>();
    state.crop.lock_unpoisoned().take();
    {
        let mut current = state.host_cancellation.lock_unpoisoned();
        if !crate::screenshot::enabled(app) {
            return Ok(Value::Null);
        }
        *current = Some(cancellation.clone());
    }
    let result = select_window(app, window, mode, &cancellation).await;
    state.host_cancellation.lock_unpoisoned().take();
    if cancellation.is_cancelled() {
        state.crop.lock_unpoisoned().take();
        Ok(Value::Null)
    } else {
        result
    }
}

pub fn cancel_host(app: &AppHandle) {
    app.state::<Selection>().crop.lock_unpoisoned().take();
    if let Some(token) = app
        .state::<Selection>()
        .host_cancellation
        .lock_unpoisoned()
        .as_ref()
    {
        token.cancel();
    }
}

async fn select_window(
    app: &AppHandle,
    _window: tauri::Window,
    mode: &str,
    cancellation: &tokio_util::sync::CancellationToken,
) -> Result<Value> {
    let started = std::time::Instant::now();
    let timing = |stage: &str| {
        if std::env::var_os("BSHOT_SCREENSHOT_TIMINGS").is_some() {
            eprintln!(
                "screenshot-start {stage}: {} ms",
                started.elapsed().as_millis()
            );
        }
    };
    let state = app.state::<Selection>();
    #[cfg(not(target_os = "macos"))]
    let monitors = _window
        .available_monitors()
        .map_err(|e| Error::new("IO_ERROR", e.to_string()))?;
    let id = uuid::Uuid::new_v4().simple().to_string();
    #[cfg(target_os = "macos")]
    let (displays, capture_scale) = (crate::platform::macos::displays()?, crate::platform::macos::scale());
    #[cfg(not(target_os = "macos"))]
    let displays: Vec<_> = monitors
        .iter()
        .map(|m| {
            [
                m.position().x,
                m.position().y,
                m.size().width as i32,
                m.size().height as i32,
            ]
        })
        .collect();
    let surfaces = if mode.starts_with("frozen") {
        vec![
            crate::screenshot::desktop::union(&displays)
                .map_err(|e| Error::new("LIMIT_EXCEEDED", e.to_string()))?,
        ]
    } else {
        displays.clone()
    };
    let (frozen, targets) = if mode.starts_with("frozen") {
        timing("before-capture");
        // Host capture already waits for DWM after hiding launcher windows.
        // No additional fixed delay is needed before sampling the desktop.
        let screens = surfaces.clone();
        let capture_task = tauri::async_runtime::spawn_blocking(move || {
            screens
                .iter()
                .map(|r| {
                    let rgba = crate::desktop::capture_rgba(
                        &json!({"x":r[0],"y":r[1],"width":r[2],"height":r[3]}),
                    )?;
                    Ok(Arc::new(rgba))
                })
                .collect::<Result<Vec<_>>>()
        });
        let targets_task = tauri::async_runtime::spawn_blocking(crate::screenshot::windows::targets);
        let (captured, targets) = tokio::join!(capture_task, targets_task);
        let frozen = captured
            .map_err(|e| Error::new("IO_ERROR", e.to_string()))??;
        let targets = targets.unwrap_or_default();
        (frozen, targets)
    } else {
        (vec![], vec![])
    };
    if cancellation.is_cancelled() {
        return Ok(Value::Null);
    }
    timing("captured");
    let (sender, receiver) = oneshot::channel();
    let (first_frame, first_frame_ready) = oneshot::channel();
    {
        let mut pending = state.pending.lock_unpoisoned();
        if !pending.is_empty() {
            return Err(Error::new("BUSY", "已有屏幕选择正在进行"));
        }
        pending.insert(
            id.clone(),
            Pending {
                sender,
                first_frame: Some(first_frame),
                windows: vec![],
                mode: mode.into(),
                output_done: false,
                refreshing: false,
                targets,
                displays,
                scroll: None,
                scroll_cancel: tokio_util::sync::CancellationToken::new(),
                scroll_starting: false,
            },
        );
    }
    let build = async {
        timing("before-window");
        for (index, surface) in surfaces.iter().enumerate() {
            let position = tauri::PhysicalPosition::new(surface[0], surface[1]);
            let size = tauri::PhysicalSize::new(surface[2] as u32, surface[3] as u32);
            let is_frozen = mode.starts_with("frozen");
            let kind = if is_frozen { "frozen-screen" } else { "screen" };
            let action = if mode == "frozen-pin" { "pin" } else { "copy" };
            let query = format!("?window={kind}&request={id}&mode={mode}&action={action}");
            let (window, activate) = match is_frozen.then(|| state.standby.take(app)).flatten() {
                Some((window, sender)) => (window, Some(sender)),
                None => (
                    build_window(
                        app,
                        &format!("screen-{id}-{index}"),
                        format!("index.html{query}"),
                    )?,
                    None,
                ),
            };
            timing("window-created");
            state
                .pending
                .lock_unpoisoned()
                .get_mut(&id)
                .ok_or_else(Error::closed)?
                .windows
                .push(Screen {
                    label: window.label().to_owned(),
                    position,
                    size,
                    scale: {
                        #[cfg(target_os = "macos")] { capture_scale }
                        #[cfg(not(target_os = "macos"))] { monitors.get(index).map_or(1.0, |m| m.scale_factor()) }
                    },
                    frozen: frozen.get(index).cloned(),
                });
            #[cfg(windows)]
            {
                use windows::Win32::{
                    Foundation::HWND,
                    Graphics::Dwm::{DWMWA_TRANSITIONS_FORCEDISABLED, DwmSetWindowAttribute},
                    UI::WindowsAndMessaging::{SetWindowDisplayAffinity, WDA_EXCLUDEFROMCAPTURE},
                };
                if mode == "color" || mode.starts_with("frozen") {
                    // Keep the magnifier out of live desktop reads, including rapid movement
                    // over its previous position. Hiding it between samples would flicker.
                    unsafe {
                        SetWindowDisplayAffinity(
                            HWND(
                                window
                                    .hwnd()
                                    .map_err(|e| Error::new("IO_ERROR", e.to_string()))?
                                    .0 as *mut _,
                            ),
                            WDA_EXCLUDEFROMCAPTURE,
                        )
                    }
                    .map_err(|e| Error::new("IO_ERROR", e.to_string()))?;
                }
                let disabled: i32 = 1;
                // A closing overlay must not fade into the pixels captured immediately after it.
                unsafe {
                    DwmSetWindowAttribute(
                        HWND(
                            window
                                .hwnd()
                                .map_err(|e| Error::new("IO_ERROR", e.to_string()))?
                                .0 as *mut _,
                        ),
                        DWMWA_TRANSITIONS_FORCEDISABLED,
                        std::ptr::from_ref(&disabled).cast(),
                        std::mem::size_of_val(&disabled) as u32,
                    )
                }
                .map_err(|e| Error::new("IO_ERROR", e.to_string()))?;
            }
            #[cfg(target_os = "macos")]
            {
                // Apply the full desktop frame together on AppKit's main thread.
                // Separate asynchronous position/size updates can leave the
                // overlay below the menu bar while its pixels still start at y=0.
                crate::platform::macos::capture_bounds(&window, *surface, 0)?;
                crate::platform::macos::capture_background(&window, is_frozen)?;
            }
            #[cfg(windows)]
            layout::place(&window.as_ref().window(), position, size).await?;
            #[cfg(not(any(windows, target_os = "macos")))]
            {
                window.set_position(position).map_err(|e| Error::new("IO_ERROR", e.to_string()))?;
                window.set_size(size).map_err(|e| Error::new("IO_ERROR", e.to_string()))?;
            }
            crate::windows::set_webview_active(&window, true);
            if let Some(sender) = activate {
                sender.send(query).map_err(|_| Error::closed())?;
            }
            // Frozen captures are revealed by show_frozen_screen after the
            // renderer has copied the pixels and committed the canvas to DOM.
            if !is_frozen {
                window.show().map_err(|e| Error::new("IO_ERROR", e.to_string()))?;
                if index == 0 {
                    let _ = window.set_focus();
                    if let Some(view) = app.get_webview(window.label()) {
                        let _ = view.set_focus();
                    }
                }
            }
        }
        Ok::<_, Error>(())
    }.await;
    timing("window-prepared");
    if let Err(error) = build {
        cleanup(app, &id);
        if mode.starts_with("frozen") {
            prepare_frozen_window(app);
        }
        return Err(error);
    }
    let result = if mode.starts_with("frozen") {
        let selection = async {
            // A page that fails to initialize must not leave an invisible
            // capture holding the shortcut busy indefinitely.
            tokio::time::timeout(Duration::from_secs(15), first_frame_ready)
                .await.map_err(|_| Error::new("TIMEOUT", "截图画面加载超时，请重试"))?
                .map_err(|_| Error::cancelled())?;
            timing("window-shown");
            receiver.await.map_err(|_| Error::cancelled())
        };
        tokio::select! { _ = cancellation.cancelled() => Err(Error::closed()), result = selection => result }
    } else {
        tokio::select! {_=cancellation.cancelled()=>Err(Error::closed()),result=tokio::time::timeout(Duration::from_secs(60),receiver)=>match result{Ok(Ok(value))=>Ok(value),Ok(Err(_))=>Err(Error::cancelled()),Err(_)=>Err(Error::new("TIMEOUT","屏幕选择超时"))}}
    };
    cleanup(app, &id);
    if mode.starts_with("frozen") {
        prepare_frozen_window(app);
    }
    result
}
fn cleanup(app: &AppHandle, id: &str) {
    let pending = app.state::<Selection>().pending.lock_unpoisoned().remove(id);
    if let Some(pending) = pending {
        pending.scroll_cancel.cancel();
        for screen in pending.windows {
            if let Some(window) = app.get_webview_window(&screen.label) {
                let _ = window.hide();
                let _ = window.destroy();
            }
        }
    }
}

pub fn on_window_event(window: &tauri::Window, event: &tauri::WindowEvent) -> bool {
    if !window.label().starts_with("screen-") {
        return false;
    }
    if matches!(event, tauri::WindowEvent::Destroyed) {
        let app = window.app_handle();
        app.state::<Selection>().standby.forget(window.label());
        let id = app
            .state::<Selection>()
            .pending
            .lock_unpoisoned()
            .iter()
            .find(|(_, item)| {
                item.windows
                    .iter()
                    .any(|screen| screen.label == window.label())
            })
            .map(|(id, _)| id.clone());
        if let Some(id) = id {
            cleanup(app, &id);
        }
    }
    true
}

pub fn mark_output_complete(
    app: &AppHandle,
    webview: &Webview,
    id: &str,
) -> crate::error::Result<()> {
    let state = app.state::<Selection>();
    let mut pending = state.pending.lock_unpoisoned();
    let item = pending
        .get_mut(id)
        .filter(|item| {
            item.windows
                .iter()
                .any(|screen| screen.label == webview.label() && screen.frozen.is_some())
        })
        .ok_or("截图已结束".to_string())?;
    item.output_done = true;
    Ok(())
}

#[tauri::command]
pub fn prepare_screen_recording(
    app: AppHandle,
    webview: Webview,
    id: String,
) -> crate::error::Result<()> {
    let state = app.state::<Selection>();
    let pending = state.pending.lock_unpoisoned();
    let item = pending.get(&id).filter(|item| {
        !item.output_done && item.windows.iter().any(|screen| screen.label == webview.label())
    }).ok_or("截图已结束或来源无效")?;
    if crate::platform::capabilities().recording && item.mode == "frozen-record" {
        // Warm recorder views only for dedicated screen-recording selection so
        // ordinary screenshots never stall the UI thread creating unused WebViews.
        crate::recording::prepare(&app);
    }
    Ok(())
}

#[tauri::command]
pub async fn finish_screen_selection(
    app: AppHandle,
    webview: Webview,
    id: String,
    rectangle: Option<[f64; 4]>,
    completed: Option<bool>,
    recording: Option<bool>,
) -> crate::error::Result<()> {
    tauri::async_runtime::spawn_blocking(move || {
    let state = app.state::<Selection>();
    let mut pending = state.pending.lock_unpoisoned();
    let item = pending
        .get(&id)
        .filter(|item| {
            item.windows
                .iter()
                .any(|screen| screen.label == webview.label())
        })
        .ok_or("屏幕选择已失效或来源无效")?;
    let mode = item.mode.clone();
    let value = if completed.unwrap_or(false) {
        if !item.output_done {
            return Err("截图尚未输出".into());
        }
        json!({"mode":"completed"})
    } else if let Some(rect) = rectangle {
        let _window = app.get_window(webview.label()).ok_or("选择窗口已关闭")?;
        let _screen = item.windows.iter().find(|s| s.label == webview.label()).ok_or("截图窗口已失效")?;
        #[cfg(target_os = "macos")]
        let (scale, position) = (_screen.scale, _screen.position);
        #[cfg(not(target_os = "macos"))]
        let (scale, position) = (_window.scale_factor().map_err(crate::error::Error::io)?, _window.outer_position().map_err(crate::error::Error::io)?);
        if rect.iter().any(|v| !v.is_finite() || *v < 0.0) {
            return Err("选择区域无效".into());
        }
        #[cfg(target_os = "macos")]
        let bounds = _screen.size;
        #[cfg(not(target_os = "macos"))]
        let bounds = _window.inner_size().map_err(crate::error::Error::io)?;
        if (rect[0] + rect[2]) * scale > bounds.width as f64 + 1.0
            || (rect[1] + rect[3]) * scale > bounds.height as f64 + 1.0
        {
            return Err("选择区域超出屏幕".into());
        }
        let mut value = json!({"mode":mode,"x":position.x+(rect[0]*scale).round() as i32,"y":position.y+(rect[1]*scale).round() as i32,"width":(rect[2]*scale).round() as u32,"height":(rect[3]*scale).round() as u32});
        if recording.unwrap_or(false) {
            value["mode"] = json!("record");
        } else if mode.starts_with("frozen") {
            let screen = item
                .windows
                .iter()
                .find(|screen| screen.label == webview.label())
                .ok_or("截图窗口已失效")?;
            let image = screen.frozen.as_ref().ok_or("冻结截图已失效")?;
            let x = ((rect[0] * scale).round() as u32).min(image.width());
            let y = ((rect[1] * scale).round() as u32).min(image.height());
            let width = ((rect[2] * scale).round() as u32).min(image.width() - x);
            let height = ((rect[3] * scale).round() as u32).min(image.height() - y);
            if width == 0 || height == 0 {
                return Err("截图区域不能为空".into());
            }
            *state.crop.lock_unpoisoned() = Some((image.clone(), [x, y, width, height]));
        }
        if mode == "color" {
            // Clamp rounding at the final physical pixel, especially at fractional DPI.
            value["x"] =
                json!(position.x + ((rect[0] * scale).round() as i32).min(bounds.width as i32 - 1));
            value["y"] = json!(
                position.y + ((rect[1] * scale).round() as i32).min(bounds.height as i32 - 1)
            );
            value["color"] = crate::desktop::color(&value)?;
        }
        value
    } else {
        Value::Null
    };
    let item = pending.remove(&id).ok_or("选择已失效")?;
    drop(pending);
    item.scroll_cancel.cancel();
    for screen in item.windows {
        if let Some(window) = app.get_webview_window(&screen.label) {
            let _ = window.hide();
            let _ = window.destroy();
        }
    }
    let _ = item.sender.send(value);
    Ok(())
    }).await.map_err(crate::error::Error::io)?
}
