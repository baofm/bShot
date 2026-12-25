use crate::sync_ext::MutexExt;
use crate::{
    screenshot,
    state::{AppState, Settings, Theme},
    error::Result,
};
use serde::Serialize;
use std::sync::{
    Arc,
    atomic::{AtomicBool, Ordering},
};
use tauri::{AppHandle, Emitter, Manager, Webview};
use tauri_plugin_global_shortcut::{GlobalShortcutExt, Shortcut, ShortcutState};

static CAPTURING: AtomicBool = AtomicBool::new(false);
pub(crate) fn capture_active() -> bool { CAPTURING.load(Ordering::Acquire) }
struct CaptureGuard;
impl Drop for CaptureGuard {
    fn drop(&mut self) {
        CAPTURING.store(false, Ordering::Release);
    }
}

pub fn main_only(webview: &Webview) -> Result<()> {
    if webview.label() == "main" {
        Ok(())
    } else {
        Err("仅主窗口可以执行此操作".into())
    }
}

pub(crate) fn write_clipboard(text: &str) -> Result<()> {
    arboard::Clipboard::new()
        .map_err(crate::error::Error::io)?
        .set_text(text)
        .map_err(crate::error::Error::io)
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AppInfo {
    capabilities: crate::platform::Capabilities,
    login_status: &'static str,
    permissions: serde_json::Value,
    settings: Settings,
    shortcut_errors: Vec<String>,
    data_dir: String,
    version: &'static str,
}

#[tauri::command]
pub fn get_theme(app: AppHandle) -> Theme {
    app.state::<AppState>().settings.lock_unpoisoned().theme
}

#[tauri::command]
pub fn get_builtin_shortcuts(app: AppHandle) -> serde_json::Value {
    let state = app.state::<AppState>();
    let settings = state.settings.lock_unpoisoned();
    serde_json::json!({"bindings":settings.builtin_shortcuts,"numpadMixed":settings.builtin_numpad_mixed})
}

#[tauri::command]
pub fn get_app_info(app: AppHandle, webview: Webview) -> Result<AppInfo> {
    main_only(&webview)?;
    let state = app.state::<AppState>();
    let mut settings=state.settings.lock_unpoisoned().clone();
    settings.start_at_login=crate::startup::enabled(&app)?;
    Ok(AppInfo {
        capabilities: crate::platform::capabilities(),
        login_status: crate::startup::status(&app)?,
        permissions: {
            #[cfg(target_os = "macos")] { crate::platform::macos::permissions() }
            #[cfg(not(target_os = "macos"))] { serde_json::Value::Null }
        },
        settings,
        shortcut_errors: state.shortcut_errors.lock_unpoisoned().clone(),
        data_dir: state.data_dir.to_string_lossy().into_owned(),
        version: env!("CARGO_PKG_VERSION"),
    })
}

fn shortcuts(settings: &Settings) -> Result<Vec<(Shortcut, &'static str, String)>> {
    let mut parsed = Vec::new();
    for (value, action) in [
        (&settings.capture_shortcut, "screenshot"),
        (&settings.screen_record_shortcut, "record-screen"),
        (&settings.pin_shortcut, "screenshot-pin"),
        (&settings.clipboard_shortcut, "pin-clipboard"),
        (&settings.restore_pin_shortcut, "restore-pin"),
        (&settings.close_all_pins_shortcut, "close-all-pins"),
        (&settings.toggle_pins_shortcut, "toggle-pins"),
        (&settings.restore_pin_input_shortcut, "restore-pin-input"),
        (&settings.color_shortcut, "color"),
        (&settings.history_shortcut, "history"),
        (&settings.open_file_shortcut, "open-file"),
        (&settings.edit_clipboard_shortcut, "edit-clipboard"),
        (&settings.show_main_shortcut, "show-main"),
    ] {
        if value.trim().is_empty() {
            continue;
        }
        let shortcut: Shortcut = value
            .parse()
            .map_err(|e| crate::error::Error::io(format!("快捷键 {value} 无效：{e}")))?;
        if parsed
            .iter()
            .any(|(item, _, _): &(Shortcut, _, _)| item.id() == shortcut.id())
        {
            return Err(format!("快捷键 {value} 已用于其他动作，请使用不同的组合键").into());
        }
        parsed.push((shortcut, action, value.clone()));
    }
    Ok(parsed)
}

#[tauri::command]
pub fn set_shortcut_recording(app: AppHandle, webview: Webview, active: bool) -> Result<()> {
    main_only(&webview)?;
    app.state::<AppState>()
        .recording_shortcut
        .store(active, Ordering::Release);
    Ok(())
}

fn register(
    app: &AppHandle,
    shortcut: Shortcut,
    action: &'static str,
    value: String,
) -> Result<()> {
    app.global_shortcut()
        .on_shortcut(shortcut, move |app, _, event| {
            if event.state == ShortcutState::Pressed {
                // Windows consumes registered chords before the WebView receives keydown.
                // Forward them to the focused recorder instead of running a capture.
                if app
                    .state::<AppState>()
                    .recording_shortcut
                    .load(Ordering::Acquire)
                    && app
                        .get_window("main")
                        .is_some_and(|window| window.is_focused().unwrap_or(false))
                {
                    let _ = app.emit_to("main", "shortcut-recorded", &value);
                    return;
                }
                dispatch(app, action);
            }
        })
        .map_err(crate::error::Error::io)
}

pub fn install_shortcuts(app: &AppHandle) {
    let settings = app.state::<AppState>().settings.lock_unpoisoned().clone();
    let mut errors = Vec::new();
    match shortcuts(&settings) {
        Ok(items) => {
            for (shortcut, action, name) in items {
                if let Err(error) = register(app, shortcut, action, name.clone()) {
                    errors.push(format!("{name} 注册失败：{error}"));
                }
            }
        }
        Err(error) => errors.push(error.to_string()),
    }
    *app.state::<AppState>().shortcut_errors.lock_unpoisoned() = errors;
}

#[tauri::command]
pub async fn save_settings(app: AppHandle, webview: Webview, settings: Settings) -> Result<()> {
    main_only(&webview)?;
    tauri::async_runtime::spawn_blocking(move || apply_settings(&app, settings, None))
        .await
        .map_err(crate::error::Error::io)?
}

pub(crate) fn validate_settings(settings:&Settings,previous:Option<&Settings>)->Result<()> {
    settings.screenshot.validate()?;
    settings.pin_shadow.validate()?;
    settings.save.validate_update(previous.map(|prev|&prev.save))?;
    shortcuts(settings)?;
    crate::builtin_shortcuts::validate(settings,previous)
}

pub(crate) fn apply_settings(app:&AppHandle,settings:Settings,engine:Option<Option<String>>)->Result<()> {
    let next = shortcuts(&settings)?;
    let state = app.state::<AppState>();
    let _guard = state.settings_mutation.lock_unpoisoned();
    let previous = state.settings.lock_unpoisoned().clone();
    validate_settings(&settings,Some(&previous))?;
    let translation_path=state.data_dir.join("translation/settings.json");
    let translation=if let Some(engine)=engine {
        let previous=match std::fs::read(&translation_path){Ok(bytes)=>Some(bytes),Err(e) if e.kind()==std::io::ErrorKind::NotFound=>None,Err(e)=>return Err(crate::error::Error::io(e))};
        let (bytes, info)=crate::translation::plugins::backup_config(&state.data_dir, engine)?;
        Some((previous,bytes,info))
    }else{None};
    let mut translation_written=false;
    let startup_previous=crate::startup::read(app)?;
    let startup_next=if settings.start_at_login{Some(crate::startup::command()?)}else{None};
    let installed = shortcuts(&previous).unwrap_or_default();
    let mut shortcut_errors = Vec::new();
    let result = (|| {
        let manager = app.global_shortcut();
        for item in &installed {
            if !next.contains(item) && manager.is_registered(item.0) {
                manager.unregister(item.0).map_err(crate::error::Error::io)?;
            }
        }
        for item in next {
            let unchanged = installed.contains(&item);
            let (shortcut, action, name) = item;
            if unchanged && manager.is_registered(shortcut) {
                continue;
            }
            if let Err(error) = register(app, shortcut, action, name.clone()) {
                let message = format!("{name} 注册失败：{error}");
                if !unchanged {
                    return Err(crate::error::Error::io(message));
                }
                // A conflict at startup must not block unrelated settings.
                // Retry it on save and keep showing the warning until resolved.
                shortcut_errors.push(message);
            }
        }
        let bytes = serde_json::to_vec_pretty(&settings).map_err(crate::error::Error::io)?;
        if startup_previous!=startup_next{crate::startup::write(app,startup_next.as_deref())?;}
        if let Some((_,bytes,_))=&translation{crate::storage::atomic_write(&translation_path,bytes)?;translation_written=true;}
        crate::storage::atomic_write(&state.data_dir.join("settings.json"), &bytes)
    })();
    if let Err(error) = result {
        let startup_rollback=if startup_previous!=startup_next{crate::startup::write(app,startup_previous.as_deref())}else{Ok(())};
        let translation_rollback=if translation_written {
            match &translation.as_ref().unwrap().0{Some(bytes)=>crate::storage::atomic_write(&translation_path,bytes),None=>std::fs::remove_file(&translation_path).map_err(crate::error::Error::io)}
        }else{Ok(())};
        let _ = app.global_shortcut().unregister_all();
        *state.settings.lock_unpoisoned() = previous;
        install_shortcuts(app);
        let mut errors=vec![error.to_string()];
        if let Err(error)=startup_rollback{errors.push(format!("启动项回滚失败：{error}"))}
        if let Err(error)=translation_rollback{errors.push(format!("翻译设置回滚失败：{error}"))}
        return Err(crate::error::Error::new(error.code, errors.join("；")));
    }
    let theme = settings.theme;
    let shadow_changed=settings.pin_shadow != previous.pin_shadow;
    let pin_auto_ocr = settings.pin_auto_ocr;
    let pin_auto_ocr_changed = pin_auto_ocr != previous.pin_auto_ocr;
    let builtin_shortcuts = serde_json::json!({"bindings":settings.builtin_shortcuts,"numpadMixed":settings.builtin_numpad_mixed});
    *state.settings.lock_unpoisoned() = settings;
    if pin_auto_ocr_changed { state.pin_ocr_generation.fetch_add(1, std::sync::atomic::Ordering::SeqCst); }
    *state.shortcut_errors.lock_unpoisoned() = shortcut_errors;
    screenshot::settings_changed(app);
    crate::image_preview::session::request(app);
    if shadow_changed { crate::image_preview::shadow::settings_changed(app); }
    app.set_theme(theme.native());
    let _ = app.emit("theme-changed", theme);
    let _ = app.emit("builtin-shortcuts-changed", builtin_shortcuts);
    if pin_auto_ocr_changed { let _ = app.emit("pin-auto-ocr-changed", pin_auto_ocr); }
    if let Some((_,_,info))=translation{let _=app.emit("translation-settings-changed",&info);}
    #[cfg(windows)]
    crate::screenshot::scroll_keys::settings_changed(app);
    Ok(())
}

#[tauri::command]
pub async fn app_action(
    app: AppHandle,
    webview: Webview,
    action: String,
) -> Result<serde_json::Value> {
    main_only(&webview)?;
    run_action(&app, &action).await
}

pub fn dispatch(app: &AppHandle, action: &str) {
    let app = app.clone();
    let action = action.to_owned();
    tauri::async_runtime::spawn(async move {
        if let Err(error) = run_action(&app, &action).await {
            let _ = crate::windows::show(&app);
            let _ = app.emit_to("main", "input-error", error);
        }
    });
}

pub async fn run_action(app: &AppHandle, action: &str) -> Result<serde_json::Value> {
    if crate::updater::installing(app) && action != "show-main" {
        return Err("正在安装更新，请稍候。".into());
    }
    if action == "record-screen" && !crate::platform::capabilities().recording {
        return Err("macOS 录屏将在后续适配阶段开放，当前可使用截图、标注和贴图".into());
    }
    match action {
        #[cfg(target_os = "macos")]
        "login-settings" => crate::platform::macos::open_login_settings(),
        #[cfg(target_os = "macos")]
        "screen-permission" => crate::platform::macos::permission_settings(0),
        #[cfg(target_os = "macos")]
        "accessibility-permission" => crate::platform::macos::permission_settings(1),
        #[cfg(target_os = "macos")]
        "microphone-permission" => crate::platform::macos::permission_settings(2),
        #[cfg(target_os = "macos")]
        "input-permission" => crate::platform::macos::permission_settings(3),
        "screenshot" | "screenshot-pin" | "color" | "record-screen" => return capture(app, action).await,
        "history" => screenshot::editor::open_history(app)?,
        "choose-save-directory" => {
            let window=app.get_webview_window("main").ok_or("主窗口不存在")?;
            let directory=rfd::AsyncFileDialog::new().set_parent(&window).set_title("选择默认保存目录").pick_folder().await;
            return Ok(serde_json::json!({"directory":directory.map(|file|file.path().to_string_lossy().into_owned())}));
        }
        "open-file" => screenshot::editor::import(app, "file").await?,
        "edit-clipboard" => screenshot::editor::import(app, "clipboard").await?,
        "pin-clipboard" => {
            let image = tauri::async_runtime::spawn_blocking(|| {
                let pixels = crate::clipboard_image::read()?
                    .ok_or("剪贴板中没有图片")?;
                crate::capture_image::CapturedImage::from_rgba(pixels)
                    .map(Arc::new)
            })
            .await
            .map_err(crate::error::Error::io)??;
            crate::image_preview::open(app, image.clone())?;
            *app.state::<screenshot::ScreenshotState>()
                .recent
                .lock_unpoisoned() = Some(image);
        }
        "restore-pin" => screenshot::editor::restore_pin(app)?,
        "close-all-pins" => crate::image_preview::close_all(app)?,
        "toggle-pins" => return crate::image_preview::visibility::toggle_all(app).await,
        "restore-pin-input" => return crate::image_preview::controls::restore_input(app).await,
        "show-main" => crate::windows::show(app)?,
        "startup-ready" => { if !crate::startup::hidden(app){crate::windows::show(app)?;} crate::image_preview::session::start(app); },
        "hide-main" => crate::windows::hide(app)?,
        "exit" => { crate::image_preview::session::shutdown(app).await?;app.exit(0); },
        _ => return Err("未知操作".into()),
    }
    Ok(serde_json::json!({"kind":"completed"}))
}

async fn capture(app: &AppHandle, mode: &str) -> Result<serde_json::Value> {
    if crate::recording::active(app) { return Err("请先完成当前录屏会话".into()); }
    screenshot::require_enabled(app)?;
    if CAPTURING.swap(true, Ordering::AcqRel) {
        return Err("已有屏幕选择正在进行".into());
    }
    let _guard = CaptureGuard;
    // Keep the launcher visible during the macOS prompt. Only this explicit
    // action may ask for access, never a repeated color preview or refresh.
    #[cfg(target_os = "macos")]
    tauri::async_runtime::spawn_blocking(|| crate::platform::macos::ensure_screen_permission(true))
        .await.map_err(crate::error::Error::io)??;
    let visible = app
        .get_window("main")
        .is_some_and(|w| w.is_visible().unwrap_or(false));
    let floating_visible = app
        .get_window("floating-ball")
        .is_some_and(|w| w.is_visible().unwrap_or(false));
    let transitions = if visible || floating_visible {
        Some(screenshot::capture_visibility::Transitions::new(app)?)
    } else {
        None
    };
    if visible {
        crate::windows::hide(app)?;
    }
    let result = async {
        if visible || floating_visible {
            screenshot::capture_visibility::flush(app).await?;
        }
        capture_inner(app, mode).await
    }
    .await;
    crate::recording::release_prepared(app).await;
    drop(transitions);
    if visible && (result.is_err() || result.as_ref().is_ok_and(|r| r["kind"] == "cancelled")) {
        crate::windows::show(app)?;
    }
    result
}

async fn capture_inner(app: &AppHandle, mode: &str) -> Result<serde_json::Value> {
    let generation = screenshot::capture_generation();
    let selection = crate::screen_selection::select_host(
        app,
        match mode {
            "color" => "color",
            "screenshot-pin" => "frozen-pin",
            "record-screen" => "frozen-record",
            _ => "frozen",
        },
    )
    .await?;
    if selection.is_null() {
        return Ok(serde_json::json!({"kind":"cancelled"}));
    }
    if selection["mode"] == "completed" {
        return Ok(serde_json::json!({"kind":"completed"}));
    }
    screenshot::require_generation(app, generation)?;
    if mode == "record-screen" || selection["mode"] == "record" {
        crate::recording::open(app, &selection).await?;
        return Ok(serde_json::json!({"kind":"opened"}));
    }
    if mode == "color" {
        let color = &selection["color"];
        let value = format!(
            "#{:02X}{:02X}{:02X}",
            color["r"].as_u64().ok_or("颜色无效")?,
            color["g"].as_u64().ok_or("颜色无效")?,
            color["b"].as_u64().ok_or("颜色无效")?
        );
        write_clipboard(&value)?;
        return Ok(serde_json::json!({"kind":"copied","color":value}));
    }
    let (frozen, [x, y, width, height]) = crate::screen_selection::take_frozen(app)?;
    let image = tauri::async_runtime::spawn_blocking(move || {
        crate::capture_image::CapturedImage::from_capture(
            image::imageops::crop_imm(frozen.as_ref(), x, y, width, height).to_image(),
        )
        .map(Arc::new)
    })
    .await
    .map_err(crate::error::Error::io)??;
    screenshot::require_generation(app, generation)?;
    if mode == "screenshot-pin" {
        crate::image_preview::open_at(
            app,
            image.clone(),
            image.clone(),
            Default::default(),
            Some(tauri::PhysicalPosition::new(
                selection["x"].as_i64().ok_or("截图位置无效")? as i32,
                selection["y"].as_i64().ok_or("截图位置无效")? as i32,
            )),
        )?;
        *app.state::<screenshot::ScreenshotState>()
            .recent
            .lock_unpoisoned() = Some(image.clone());
        if let Err(error) = screenshot::editor::save_history(
            app,
            uuid::Uuid::new_v4().simple().to_string(),
            image.clone(),
            image,
            Default::default(),
        )
        .await
        {
            let _ = app.emit_to("main", "input-error", error);
        }
    } else {
        screenshot::editor::open(app, image, Default::default())?;
    }
    Ok(serde_json::json!({"kind":"opened"}))
}
