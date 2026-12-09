//! Pin editing and toolbar layout/commands.
use super::*;

pub(super) fn toolbar_label(label: &str) -> String {
    format!(
        "pin-toolbar-{}",
        label.strip_prefix("image-preview-").unwrap_or(label)
    )
}

fn toolbar_position(content: [i32; 4], size: [i32; 2], area: [i32; 4], padding: i32) -> [i32; 2] {
    let above = content[1] - size[1];
    let below = content[1] + content[3];
    if below + size[1] > area[1] + area[3] && above < area[1] {
        // Neither side fits: keep the complete toolbar (including open menus)
        // just inside the work area's bottom-right, clear of the taskbar.
        return [
            (area[0] + area[2] - size[0] - padding).max(area[0]),
            (area[1] + area[3] - size[1] - padding).max(area[1]),
        ];
    }
    let x = (content[0] + content[2] + padding - size[0])
        .clamp(area[0], (area[0] + area[2] - size[0]).max(area[0]));
    let y = if below + size[1] <= area[1] + area[3] {
        below
    } else {
        above
    };
    [
        x,
        y.clamp(area[1], (area[1] + area[3] - size[1]).max(area[1])),
    ]
}

pub(super) fn position_toolbar(app: &AppHandle, pin: &str, show: bool) -> Result<()> {
    let (measured, manual, anchor) = {
        let state = app.state::<PreviewState>();
        let previews = state.0.lock_unpoisoned();
        let preview = previews.get(pin).ok_or("贴图已关闭")?;
        if preview.hidden
            || preview.window_state.click_through
            || preview.window_state.collapsed
            || (preview.edit.is_none() && preview.selection_anchor.is_none())
        {
            return Ok(());
        }
        (
            preview.toolbar_size,
            preview.toolbar_manual,
            preview
                .selection_anchor
                .map(|anchor| (anchor, dimensions(&preview.image))),
        )
    };
    let Some(measured) = measured else {
        return Ok(());
    };
    let window = app.get_window(pin).ok_or("贴图已关闭")?;
    let Some(toolbar) = app.get_webview_window(&toolbar_label(pin)) else {
        return Ok(());
    };
    let origin = window.inner_position().map_err(crate::error::Error::io)?;
    let size = window.inner_size().map_err(crate::error::Error::io)?;
    // The image is centered with object-fit: contain in the pin's content area.
    let selection = anchor.map(|([center, top, bottom], image)| {
        let width = f64::from(size.width.saturating_sub(2 * MARGIN));
        let height = f64::from(size.height.saturating_sub(2 * MARGIN));
        let fit = (width / f64::from(image.width)).min(height / f64::from(image.height));
        let displayed_width = fit * f64::from(image.width);
        let displayed_height = fit * f64::from(image.height);
        let left = f64::from(origin.x) + f64::from(MARGIN) + (width - displayed_width) / 2.0;
        let y = f64::from(origin.y) + f64::from(MARGIN) + (height - displayed_height) / 2.0;
        [
            left + center * displayed_width,
            y + top * displayed_height,
            y + bottom * displayed_height,
        ]
    });
    let monitor = if let Some([x, top, bottom]) = selection {
        window.monitor_from_point(x, (top + bottom) / 2.0)
    } else if manual {
        toolbar.current_monitor()
    } else {
        window.current_monitor()
    }
    .map_err(crate::error::Error::io)?
    .ok_or("显示器不存在")?;
    let scale = monitor.scale_factor();
    let area = monitor.work_area();
    let desired = PhysicalSize::new(
        (measured[0] * scale).ceil().min(f64::from(area.size.width)) as u32,
        (measured[1] * scale)
            .ceil()
            .min(f64::from(area.size.height)) as u32,
    );
    let [x, y] = if let Some([center, top, bottom]) = selection {
        let x = center.round() as i32 - desired.width as i32 / 2;
        let above = top.floor() as i32 - desired.height as i32;
        let y = if above >= area.position.y {
            above
        } else {
            bottom.ceil() as i32
        };
        [
            x.clamp(
                area.position.x,
                area.position.x + area.size.width.saturating_sub(desired.width) as i32,
            ),
            y.clamp(
                area.position.y,
                area.position.y + area.size.height.saturating_sub(desired.height) as i32,
            ),
        ]
    } else if manual {
        let position = toolbar.outer_position().map_err(crate::error::Error::io)?;
        [
            position.x.clamp(
                area.position.x,
                area.position.x + area.size.width.saturating_sub(desired.width) as i32,
            ),
            position.y.clamp(
                area.position.y,
                area.position.y + area.size.height.saturating_sub(desired.height) as i32,
            ),
        ]
    } else {
        toolbar_position(
            [
                origin.x + MARGIN as i32,
                origin.y + MARGIN as i32,
                size.width.saturating_sub(2 * MARGIN) as i32,
                size.height.saturating_sub(2 * MARGIN) as i32,
            ],
            [desired.width as i32, desired.height as i32],
            [
                area.position.x,
                area.position.y,
                area.size.width as i32,
                area.size.height as i32,
            ],
            (8.0 * scale).round() as i32,
        )
    };
    // Move to the chosen monitor before sizing: Windows may adjust a
    // reused toolbar's dimensions when crossing monitors with different DPI.
    if toolbar.outer_position().map_err(crate::error::Error::io)? != PhysicalPosition::new(x, y) {
        toolbar
            .set_position(PhysicalPosition::new(x, y))
            .map_err(crate::error::Error::io)?;
    }
    if toolbar.inner_size().map_err(crate::error::Error::io)? != desired {
        toolbar.set_size(desired).map_err(crate::error::Error::io)?;
    }
    if show {
        let handle = app.clone();
        let pin = pin.to_owned();
        app.run_on_main_thread(move || {
            let available = handle
                .state::<PreviewState>()
                .0
                .lock_unpoisoned()
                .get(&pin)
                .is_some_and(|p| {
                    !p.hidden && !p.window_state.click_through && !p.window_state.collapsed
                });
            if available {
                windows::set_webview_active(&toolbar, true);
                let _ = toolbar.show();
            }
        })
        .map_err(crate::error::Error::io)?;
    }
    Ok(())
}

#[tauri::command]
pub async fn set_image_preview_editing(
    app: AppHandle,
    webview: Webview,
    editing: bool,
) -> Result<Option<EditLayout>> {
    current(&webview, &app.state::<PreviewState>())?;
    if editing {
        controls::expand(&app, webview.label().to_owned()).await?;
    }
    let window = webview.window();
    let label = toolbar_label(webview.label());
    if !editing {
        if let Some(toolbar) = app.get_webview_window(&label) {
            toolbar.hide().map_err(crate::error::Error::io)?;
            if let Some(preview) = app
                .state::<PreviewState>()
                .0
                .lock_unpoisoned()
                .get(webview.label())
            {
                preview.toolbar_idle.retire(&toolbar);
            }
        }
        let locked = app
            .state::<PreviewState>()
            .0
            .lock_unpoisoned()
            .get(webview.label())
            .is_some_and(|preview| preview.window_state.locked);
        window
            .set_resizable(!locked)
            .map_err(crate::error::Error::io)?;
        app.state::<PreviewState>()
            .0
            .lock_unpoisoned()
            .get_mut(webview.label())
            .ok_or("贴图已关闭")?
            .edit = None;
        window.set_focus().map_err(crate::error::Error::io)?;
        #[cfg(target_os = "macos")]
        webview.set_focus().map_err(crate::error::Error::io)?;
        return Ok(None);
    }
    let size = window.inner_size().map_err(crate::error::Error::io)?;
    let scale = window.scale_factor().map_err(crate::error::Error::io)?;
    let layout = EditLayout {
        content: [
            MARGIN as i32,
            MARGIN as i32,
            size.width.saturating_sub(MARGIN * 2) as i32,
            size.height.saturating_sub(MARGIN * 2) as i32,
        ],
        toolbar: [0, 0],
        scale,
    };
    window
        .set_resizable(false)
        .map_err(crate::error::Error::io)?;
    {
        let state = app.state::<PreviewState>();
        let mut previews = state.0.lock_unpoisoned();
        let preview = previews.get_mut(webview.label()).ok_or("贴图已关闭")?;
        preview.edit = Some(layout.clone());
        preview.toolbar_manual = false;
        preview.selection_anchor = None;
    }
    ensure_toolbar(&app, &webview)?;
    Ok(Some(layout))
}

fn ensure_toolbar(app: &AppHandle, webview: &Webview) -> Result<()> {
    if let Some(preview) = app
        .state::<PreviewState>()
        .0
        .lock_unpoisoned()
        .get(webview.label())
    {
        preview.toolbar_idle.activate();
    }
    let label = toolbar_label(webview.label());
    if app.get_webview_window(&label).is_some() {
        position_toolbar(app, webview.label(), true)?;
    } else {
        let _owner = app
            .get_webview_window(webview.label())
            .ok_or("贴图已关闭")?;
        let builder = WebviewWindowBuilder::new(
            app,
            &label,
            WebviewUrl::App("index.html?window=pin-toolbar".into()),
        )
        .title("贴图工具栏 · bShot")
        .decorations(false)
        .shadow(false)
        .always_on_top(true)
        .skip_taskbar(true)
        .transparent(true)
        .background_color(tauri::window::Color(0, 0, 0, 0))
        .resizable(false)
        .visible(false)
        .inner_size(600.0, 210.0)
        .disable_drag_drop_handler();
        #[cfg(windows)]
        let builder = builder.owner(&_owner).map_err(crate::error::Error::io)?;
        let _window = builder.build().map_err(crate::error::Error::io)?;
        #[cfg(target_os = "macos")]
        crate::platform::macos::configure_window(&_window)?;
    }
    Ok(())
}

#[tauri::command]
pub async fn pin_selection_menu(
    app: AppHandle,
    webview: Webview,
    anchor: Option<[f64; 3]>,
    state: serde_json::Value,
) -> Result<()> {
    if anchor.is_some_and(|a| a.iter().any(|v| !(0.0..=1.0).contains(v))) {
        return Err("选区坐标无效".into());
    }
    {
        let previews = app.state::<PreviewState>();
        let mut all = previews.0.lock_unpoisoned();
        let preview = all.get_mut(webview.label()).ok_or("贴图已关闭")?;
        if preview.edit.is_some() {
            return Ok(());
        }
        preview.selection_anchor = anchor;
        preview.toolbar_manual = false;
        preview.toolbar_state = if anchor.is_some() {
            serde_json::json!({"selection":state})
        } else {
            serde_json::Value::Null
        };
    }
    let label = toolbar_label(webview.label());
    if anchor.is_some() {
        app.emit_to(
            label.as_str(),
            "pin-toolbar-state",
            serde_json::json!({"selection":state}),
        )
        .map_err(crate::error::Error::io)?;
        ensure_toolbar(&app, &webview)?;
    } else if let Some(toolbar) = app.get_webview_window(&label) {
        let has_focus = toolbar.is_focused().unwrap_or(false);
        toolbar.hide().map_err(crate::error::Error::io)?;
        if let Some(preview) = app
            .state::<PreviewState>()
            .0
            .lock_unpoisoned()
            .get(webview.label())
        {
            preview.toolbar_idle.retire(&toolbar);
        }
        if has_focus {
            webview
                .window()
                .set_focus()
                .map_err(crate::error::Error::io)?;
        }
    }
    Ok(())
}

// The toolbar can only exchange UI state/commands with its own existing pin.
#[tauri::command]
pub async fn image_preview_toolbar(
    app: AppHandle,
    webview: Webview,
    action: String,
    value: Option<serde_json::Value>,
) -> Result<serde_json::Value> {
    let is_toolbar = webview.label().starts_with("pin-toolbar-");
    let pin = if let Some(id) = webview.label().strip_prefix("pin-toolbar-") {
        format!("image-preview-{id}")
    } else {
        webview.label().to_string()
    };
    let state = app.state::<PreviewState>();
    let mut previews = state.0.lock_unpoisoned();
    let preview = previews.get_mut(&pin).ok_or("贴图已关闭")?;
    match (is_toolbar, action.as_str()) {
        (false, "translate-selection") if preview.selection_anchor.is_some() => {
            let text = value
                .as_ref()
                .and_then(|v| v.as_str())
                .ok_or("缺少选中文字")?;
            drop(previews);
            crate::translation::open_text(&app, text.to_owned())?;
        }
        (false, "copy-selection") if preview.selection_anchor.is_some() => {
            let text = value
                .as_ref()
                .and_then(|v| v.as_str())
                .ok_or("缺少选中文字")?;
            drop(previews);
            crate::commands::write_clipboard(text)?;
        }
        (false, "state") => {
            preview.toolbar_state = value.unwrap_or_default();
            let payload = preview.toolbar_state.clone();
            drop(previews);
            app.emit_to(toolbar_label(&pin), "pin-toolbar-state", payload)
                .map_err(crate::error::Error::io)?;
        }
        (true, "ready") => {
            let payload = preview.toolbar_state.clone();
            drop(previews);
            return Ok(payload);
        }
        (true, "drag") if preview.edit.is_some() => {
            preview.toolbar_manual = true;
            drop(previews);
            webview
                .window()
                .start_dragging()
                .map_err(crate::error::Error::io)?;
        }
        (true, "resize") => {
            let size: [f64; 2] = serde_json::from_value(value.ok_or("缺少工具栏尺寸")?)
                .map_err(crate::error::Error::io)?;
            if !size
                .iter()
                .all(|v| v.is_finite() && (24.0..=1200.0).contains(v))
            {
                return Err("工具栏尺寸无效".into());
            }
            preview.toolbar_size = Some(size);
            drop(previews);
            position_toolbar(&app, &pin, true)?;
        }
        (true, "command" | "key")
            if preview.edit.is_some() || preview.selection_anchor.is_some() =>
        {
            drop(previews);
            app.emit_to(
                &pin,
                if action == "key" {
                    "pin-toolbar-key"
                } else {
                    "pin-toolbar-command"
                },
                value.unwrap_or_default(),
            )
            .map_err(crate::error::Error::io)?;
        }
        _ => return Err("无效的贴图工具栏操作".into()),
    }
    Ok(serde_json::Value::Null)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn toolbar_fits_below_above_or_work_area_corner() {
        let area = [-1920, 120, 1920, 1000];
        assert_eq!(
            toolbar_position([-1200, 300, 600, 400], [520, 90], area, 8),
            [-1112, 700]
        );
        assert_eq!(
            toolbar_position([-1200, 900, 600, 200], [520, 90], area, 8),
            [-1112, 810]
        );
        assert_eq!(
            toolbar_position([-1200, 130, 600, 980], [520, 90], area, 8),
            [-528, 1022]
        );
        assert_eq!(
            toolbar_position([-2400, -200, 3000, 2000], [560, 240], area, 8),
            [-568, 872]
        );
    }
}
