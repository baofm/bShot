use crate::sync_ext::MutexExt;
use crate::{
    capture_image::CapturedImage, screenshot::document::Document, error::Result, windows,
};
use serde::Serialize;
use std::{
    collections::HashMap,
    sync::{Arc, Mutex},
};
use tauri::{
    AppHandle, Emitter, LogicalPosition, LogicalSize, Manager, PhysicalPosition, PhysicalSize,
    State, Webview, WebviewUrl, WebviewWindowBuilder, Window,
};

mod actions;
mod geometry;
mod toolbar;
pub use actions::*;
pub use toolbar::*;
use geometry::zoom_size;
use toolbar::{position_toolbar, toolbar_label};
pub mod menu;
pub mod shadow;
pub mod visibility;
pub mod controls;
pub mod session;
pub mod close_confirmation;

#[derive(Default)]
pub struct PreviewState(Mutex<HashMap<String, Preview>>);

pub(crate) fn has_editing(app: &AppHandle) -> bool {
    app.state::<PreviewState>().0.lock_unpoisoned().values().any(|pin| pin.edit.is_some())
}

pub fn close_all(app: &AppHandle) -> Result<()> {
    // Closing each pin uses the normal Destroyed handler to release its image,
    // editor session and owned toolbar. Never hold PreviewState while closing.
    let mut errors = Vec::new();
    for (label, window) in app.windows() {
        if label.starts_with("image-preview-")
            && let Err(error) = window.close() { errors.push(error.to_string()); }
    }
    if errors.is_empty() { Ok(()) }
    else { Err(format!("部分贴图未能关闭：{}", errors.join("；")).into()) }
}

// Room for a 30px blur (3 sigma) without clipping or changing content bounds
// when adjusting its size. Keep in sync with pin-shadow.ts::pinShadowMargin.
const MARGIN: u32 = 48;

struct Preview {
    close_confirming: bool,
    opacity: f64,
    hidden: bool,
    window_state: controls::WindowState,
    expanded_size: Option<PhysicalSize<u32>>,
    image: Arc<CapturedImage>,
    shadow: shadow::PinShadow,
    menu: menu::State,
    edit: Option<EditLayout>,
    toolbar_state: serde_json::Value,
    toolbar_size: Option<[f64; 2]>,
    toolbar_manual: bool,
    toolbar_idle: windows::IdlePopup,
    selection_anchor: Option<[f64; 3]>,
    zoom: Option<(PhysicalSize<u32>, f64)>,
    ready: tokio::sync::watch::Sender<bool>,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct EditLayout {
    // Physical content bounds in the unchanged pin window. The toolbar has its
    // own owned window and never changes the image's position or size.
    content: [i32; 4],
    toolbar: [i32; 2],
    scale: f64,
}

#[derive(Serialize)]
pub struct ImageSize {
    width: u32,
    height: u32,
    #[serde(skip_serializing_if = "Option::is_none")]
    zoom: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    shadow: Option<shadow::PinShadow>,
    #[serde(skip_serializing_if = "Option::is_none", rename = "windowState")]
    window_state: Option<controls::WindowState>,
    #[serde(skip_serializing_if = "Option::is_none", rename = "pinAutoOcr")]
    pin_auto_ocr: Option<bool>,
}

fn dimensions(image: &CapturedImage) -> ImageSize {
    ImageSize {
        width: image.summary.width,
        height: image.summary.height,
        zoom: None,
        shadow: None,
        window_state: None,
        pin_auto_ocr: None,
    }
}

pub(crate) fn current(webview: &Webview, state: &PreviewState) -> Result<Arc<CapturedImage>> {
    state
        .0
        .lock_unpoisoned()
        .get(webview.label())
        .map(|preview| preview.image.clone())
        .ok_or_else(|| "图片预览已关闭".into())
}

fn fit_size(image: &CapturedImage, available: LogicalSize<f64>) -> LogicalSize<f64> {
    let width = f64::from(image.summary.width);
    let height = f64::from(image.summary.height);
    let scale = (available.width * 0.9 / width)
        .min(available.height * 0.9 / height)
        .min(1.0);
    LogicalSize::new((width * scale).max(32.0), (height * scale).max(32.0))
}

fn max_window_size(image: &CapturedImage) -> PhysicalSize<u32> {
    let maximum = zoom_size([image.summary.width, image.summary.height], 5.0);
    PhysicalSize::new(maximum.width + MARGIN * 2, maximum.height + MARGIN * 2)
}

pub fn open(app: &AppHandle, image: Arc<CapturedImage>) -> Result<()> {
    open_at(app, image.clone(), image, Document::default(), None).map(|_| ())
}

pub fn open_at(
    app: &AppHandle,
    image: Arc<CapturedImage>,
    original: Arc<CapturedImage>,
    document: Document,
    position: Option<PhysicalPosition<i32>>,
) -> Result<String> {
    document.validate(original.summary.width, original.summary.height)?;
    let recent = image.clone();
    let label = format!("image-preview-{}", uuid::Uuid::new_v4().simple());
    let main = app.get_window("main").ok_or("主窗口不存在")?;
    let monitor = main
        .current_monitor()
        .map_err(crate::error::Error::io)?
        .ok_or("显示器不存在")?;
    let area = monitor.work_area();
    let scale = monitor.scale_factor();
    let size = if position.is_some() {
        LogicalSize::new(
            f64::from(image.summary.width) / scale,
            f64::from(image.summary.height) / scale,
        )
    } else {
        fit_size(&image, area.size.to_logical(scale))
    };
    let physical = if position.is_some() {
        PhysicalSize::new(
            image.summary.width + MARGIN * 2,
            image.summary.height + MARGIN * 2,
        )
    } else {
        let content = size.to_physical::<u32>(scale);
        PhysicalSize::new(content.width + MARGIN * 2, content.height + MARGIN * 2)
    };
    app.state::<PreviewState>().0.lock_unpoisoned().insert(
        label.clone(),
        Preview {
            close_confirming: false,
            opacity: 1.0,
            hidden: false,
            window_state: Default::default(),
            expanded_size: None,
            image,
            shadow: app.state::<crate::state::AppState>().settings.lock_unpoisoned().pin_shadow.clone(),
            menu: menu::State::default(),
            edit: None,
            toolbar_state: serde_json::Value::Null,
            toolbar_size: None,
            toolbar_manual: false,
            toolbar_idle: windows::IdlePopup::default(),
            selection_anchor: None,
            zoom: None,
            ready: tokio::sync::watch::channel(false).0,
        },
    );
    crate::screenshot::editor::attach_pin(app, &label, original, document);
    let result = WebviewWindowBuilder::new(
        app,
        &label,
        WebviewUrl::App("index.html?window=image".into()),
    )
    .title("图片悬浮预览 · bShot")
    .decorations(false)
    .shadow(false)
    .always_on_top(true)
    .skip_taskbar(true)
    .resizable(true)
    .transparent(true)
    .background_color(tauri::window::Color(0, 0, 0, 0))
    .inner_size(size.width, size.height)
    .min_inner_size(f64::from(MARGIN * 2 + 1) / scale, f64::from(MARGIN * 2 + 1) / scale)
    .visible(false)
    .disable_drag_drop_handler()
    .build();
    let window = match result {
        Ok(window) => window,
        Err(error) => {
            app.state::<PreviewState>().0.lock_unpoisoned().remove(&label);
            crate::screenshot::editor::detach_pin(app, &label);
            return Err(format!("无法打开图片预览：{error}").into());
        }
    };
    let display = (|| -> Result<()> {
        #[cfg(target_os = "macos")]
        crate::platform::macos::configure_window(&window)?;
        // A selection becomes a pin at the same physical bounds. Disable DWM's
        // show transition before the first show so it cannot zoom into place.
        #[cfg(windows)]
        if position.is_some() {
            use ::windows::Win32::Graphics::Dwm::{
                DWMWA_TRANSITIONS_FORCEDISABLED, DwmSetWindowAttribute,
            };
            let disabled = ::windows::core::BOOL(1);
            unsafe {
                DwmSetWindowAttribute(
                    ::windows::Win32::Foundation::HWND(window.hwnd().map_err(crate::error::Error::io)?.0),
                    DWMWA_TRANSITIONS_FORCEDISABLED,
                    std::ptr::from_ref(&disabled).cast(),
                    std::mem::size_of_val(&disabled) as u32,
                )
            }
            .map_err(crate::error::Error::io)?;
        }
        window
            .set_position(
                position
                    .map(|p| PhysicalPosition::new(p.x - MARGIN as i32, p.y - MARGIN as i32))
                    .unwrap_or_else(|| {
                        PhysicalPosition::new(
                            area.position.x
                                + ((f64::from(area.size.width) - size.width * scale) / 2.0) as i32
                                - MARGIN as i32,
                            area.position.y
                                + ((f64::from(area.size.height) - size.height * scale) / 2.0)
                                    as i32 - MARGIN as i32,
                        )
                    }),
            )
            .map_err(crate::error::Error::io)?;
        window
            .set_max_size(Some(max_window_size(&recent)))
            .map_err(crate::error::Error::io)?;
        window.set_size(physical).map_err(crate::error::Error::io)?;
        #[cfg(target_os = "macos")]
        if let Some(position) = position {
            crate::platform::macos::capture_bounds(&window, [position.x, position.y, recent.summary.width as i32, recent.summary.height as i32], MARGIN as i32)?;
        }
        Ok(())
    })();
    if display.is_err() {
        let _ = window.destroy();
        app.state::<PreviewState>().0.lock_unpoisoned().remove(&label);
        crate::screenshot::editor::detach_pin(app, &label);
    } else {
        *app.state::<crate::screenshot::ScreenshotState>()
            .recent
            .lock_unpoisoned() = Some(recent);
    }
    session::request(app);
    display.map(|_| label)
}

pub fn update(app: &AppHandle, webview: &Webview, image: Arc<CapturedImage>) -> Result<()> {
    let maximum = max_window_size(&image);
    let state = app.state::<PreviewState>();
    let mut previews = state.0.lock_unpoisoned();
    let preview = previews.get_mut(webview.label()).ok_or("贴图已关闭")?;
    preview.image = image;
    drop(previews);
    let _ = webview.window().set_max_size(Some(maximum));
    session::request(app);
    Ok(())
}

pub async fn wait_ready(app: &AppHandle, label: &str) -> Result<()> {
    let mut ready = app
        .state::<PreviewState>()
        .0
        .lock_unpoisoned()
        .get(label)
        .ok_or("贴图已关闭")?
        .ready
        .subscribe();
    match tokio::time::timeout(
        std::time::Duration::from_secs(5),
        ready.wait_for(|shown| *shown),
    )
    .await
    {
        Ok(Ok(_)) => Ok(()),
        Ok(Err(_)) => Err("贴图已关闭".into()),
        Err(_) => {
            if let Some(window) = app.get_webview_window(label) {
                let _ = window.destroy();
            }
            Err("贴图加载超时，请重试".into())
        }
    }
}

fn sync_selection(app: &AppHandle) {
    // WebView focus can temporarily leave the child during native dragging or
    // arrive late after switching pins. Read the active top-level window instead.
    #[cfg(windows)]
    let foreground = unsafe { ::windows::Win32::UI::WindowsAndMessaging::GetForegroundWindow() };
    let active = |window: &Window| {
        #[cfg(windows)]
        {
            window.hwnd().is_ok_and(|hwnd| hwnd.0 == foreground.0)
        }
        #[cfg(not(windows))]
        {
            window.is_focused().unwrap_or(false)
        }
    };
    for (label, pin) in app.windows() {
        if !label.starts_with("image-preview-") {
            continue;
        }
        let selected = active(&pin)
            || app.get_window(&menu::label(&label)).is_some_and(|menu| active(&menu))
            || app
                .get_window(&toolbar_label(&label))
                .is_some_and(|toolbar| active(&toolbar));
        let _ = app.emit_to(label, "image-preview-focus", selected);
    }
}

pub fn on_window_event(window: &Window, event: &tauri::WindowEvent) -> bool {
    #[cfg(target_os = "macos")]
    if matches!(event, tauri::WindowEvent::Focused(true))
        && ["image-preview-", "pin-toolbar-", "pin-menu-", "pin-close-"].iter().any(|prefix| window.label().starts_with(prefix))
        && let Some(view) = window.app_handle().get_webview_window(window.label()) {
            let _ = view.as_ref().set_focus();
    }
    if menu::on_window_event(window, event) { return true; }
    if close_confirmation::on_window_event(window, event) { return true; }
    if let Some(id) = window.label().strip_prefix("pin-toolbar-") {
        if matches!(event, tauri::WindowEvent::Focused(_)) {
            sync_selection(window.app_handle());
        }
        if matches!(event, tauri::WindowEvent::ScaleFactorChanged { .. }) {
            let _ = position_toolbar(window.app_handle(), &format!("image-preview-{id}"), false);
        }
        return true;
    }
    if !window.label().starts_with("image-preview-") {
        return false;
    }
    if matches!(event, tauri::WindowEvent::Destroyed) {
        if let Some(dialog) = window.app_handle().get_webview_window(&close_confirmation::label(window.label())) {
            let _ = dialog.destroy();
        }
        if let Some(menu) = window.app_handle().get_webview_window(&menu::label(window.label())) {
            let _ = menu.destroy();
        }
        if let Some(toolbar) = window
            .app_handle()
            .get_webview_window(&toolbar_label(window.label()))
        {
            let _ = toolbar.destroy();
        }
        crate::screenshot::editor::detach_pin(window.app_handle(), window.label());
        window
            .app_handle()
            .state::<PreviewState>()
            .0
            .lock_unpoisoned()
            .remove(window.label());
        crate::screenshot::ocr::release_if_unused(window.app_handle());
        session::request(window.app_handle());
    }
    if matches!(event, tauri::WindowEvent::Focused(_)) {
        sync_selection(window.app_handle());
    }
    if matches!(
        event,
        tauri::WindowEvent::Moved(_)
            | tauri::WindowEvent::Resized(_)
            | tauri::WindowEvent::ScaleFactorChanged { .. }
    ) {
        let _ = position_toolbar(window.app_handle(), window.label(), false);
        session::request(window.app_handle());
    }
    true
}
