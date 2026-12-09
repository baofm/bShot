#[macro_export]
macro_rules! host_error { ($($arg:tt)*) => { eprintln!($($arg)*) }; }
mod capture_image;
mod builtin_shortcuts;
mod clipboard_image;
mod commands;
mod data_dir;
mod desktop;
mod platform;
#[cfg(all(target_os = "macos", feature = "desktop-review"))]
mod macos_review;
mod error;
mod image_file;
mod image_preview;
mod screen_selection;
mod screenshot;
mod state;
mod startup;
mod updater;
mod saving;
mod storage;
mod sync_ext;
mod settings_backup;
mod translation;
mod ocr_plugins;
mod plugin_host;
mod windows;
mod recording;

use tauri::{
    Manager,
    menu::{Menu, MenuItem, PredefinedMenuItem},
    tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent},
};

pub fn run() {
    let app = tauri::Builder::default()
        .register_uri_scheme_protocol("ocr-settings", |context, request| {
            ocr_plugins::settings::page_response(context.webview_label(), request)
        })
        .register_uri_scheme_protocol("translate-settings", |context, request| {
            translation::plugins::settings::page_response(context.webview_label(), request)
        })
        .register_uri_scheme_protocol("translate-window", |context, request| {
            translation::plugins::page_response(context.app_handle(), context.webview_label(), request)
        })
        .plugin(tauri_plugin_single_instance::init(|app, args, _| {
            if !args.iter().any(|arg|arg=="--background"){let _ = windows::show(app);}
        }))
        .plugin(tauri_plugin_updater::Builder::new().build())
        .manage(updater::Updates::default())
        .plugin(tauri_plugin_global_shortcut::Builder::new().build())
        .manage(image_preview::PreviewState::default())
        .manage(screen_selection::Selection::default())
        .manage(screenshot::ScreenshotState::default())
        .manage(screenshot::ocr::OcrImages::default())
        .manage(translation::Sessions::default())
        .manage(recording::Recording::default())
        .invoke_handler(tauri::generate_handler![
            plugin_host::settings_window::plugin_settings_ready,
            updater::app_update_status,
            updater::check_app_update,
            updater::download_app_update,
            updater::cancel_app_update,
            updater::install_app_update,
            capture_image::encode_canvas_png,
            commands::get_app_info,
            recording::recording_status,
            recording::recording_action,
            recording::recording_frame,
            recording::playback::recording_preview_chunk,
            recording::playback::recording_source_frame,
            recording::audio::recording_audio_chunk,
            recording::audio::recording_audio_devices,
            recording::recording_export,
            recording::recording_wait,
            recording::recording_layout,
            recording::annotation::recording_annotation,
            recording::annotation::recording_annotation_state,
            recording::annotation::recording_overlay,
            commands::get_theme,
            commands::get_builtin_shortcuts,
            commands::save_settings,
            settings_backup::settings_backup,
            commands::set_shortcut_recording,
            commands::app_action,
            image_file::screenshot_fonts,
            image_preview::set_image_preview_editing,
            image_preview::pin_selection_menu,
            image_preview::image_preview_toolbar,
            image_preview::get_image_preview,
            image_preview::session::pin_opacity,
            image_preview::read_image_preview,
            image_preview::show_image_preview_menu,
            image_preview::menu::image_preview_menu,
            image_preview::preview_image_action,
            image_preview::close_confirmation::pin_close_confirmation,
            screen_selection::read_frozen_screen,
            screen_selection::show_frozen_screen,
            screen_selection::refresh_frozen_screen,
            screen_selection::detect_screenshot_control,
            screen_selection::screenshot_scroll,
            screen_selection::read_scroll_preview,
            screen_selection::get_frozen_screen_info,
            screen_selection::prepare_screen_recording,
            screen_selection::finish_screen_selection,
            screen_selection::preview_screen_color,
            screenshot::editor::get_screenshot_editor,
            screenshot::editor::read_screenshot_image,
            screenshot::editor::output_screenshot,
            screenshot::editor::screenshot_history,
            screenshot::editor::read_screenshot_thumbnail,
            screenshot::editor::screenshot_history_action,
            screenshot::history_batch::screenshot_history_batch,
            screenshot::collage::screenshot_collage,
            screenshot::ocr::recognize_pin_text,
            screenshot::ocr::recognize_screenshot,
            ocr_plugins::get_ocr_plugins,
            ocr_plugins::install_ocr_plugin,
            ocr_plugins::select_ocr_plugin,
            ocr_plugins::remove_ocr_plugin,
            ocr_plugins::open_ocr_settings,
            ocr_plugins::settings::open_ocr_plugin_settings,
            ocr_plugins::settings::get_ocr_plugin_settings,
            ocr_plugins::settings::save_ocr_plugin_settings,
            ocr_plugins::models::paddle_model_action,
            translation::plugins::install_translation_plugin,
            translation::plugins::remove_translation_plugin,
            translation::plugins::settings::open_translation_plugin_settings,
            translation::plugins::settings::get_translation_plugin_settings,
            translation::plugins::settings::save_translation_plugin_settings,
            translation::get_translation_page,
            translation::copy_translation,
            translation::translation_source,
            translation::translate_text,
            translation::cancel_translation,
            translation::settings::get_translation_settings,
            translation::settings::save_translation_settings,
            translation::settings::open_translation_settings,
            screen_selection::standby::wait_for_frozen_capture,
        ])
        .setup(|app| {
            let data_dir = data_dir::resolve(
                app.path().app_data_dir()?,
                &app.config().identifier,
                std::env::var_os("BSHOT_DATA_DIR"),
            ).map_err(std::io::Error::other)?;
            let state = state::AppState::load(data_dir).map_err(std::io::Error::other)?;
            let cleanup_dir = state.data_dir.clone();
            tauri::async_runtime::spawn_blocking(move || {
                recording::cleanup_stale_temp_dirs(&cleanup_dir);
            });
            ocr_plugins::init(&state.data_dir).map_err(std::io::Error::other)?;
            translation::plugins::init(&state.data_dir).map_err(std::io::Error::other)?;
            app.set_theme(crate::sync_ext::MutexExt::lock_unpoisoned(&state.settings).theme.native());
            app.manage(state);
            app.manage(image_preview::session::SessionState::default());
            #[cfg(windows)]
            {
                app.manage(windows::main_memory::MainMemory::default());
                windows::main_memory::refresh(app.handle());
            }
            if startup::hidden(app.handle()){windows::hide(app.handle())?;}
            let menu = Menu::new(app)?;
            for (id, title) in [
                ("screenshot", "开始截图"),
                ("record-screen", "录制屏幕"),
                ("screenshot-pin", "截图并贴图"),
                ("pin-clipboard", "剪贴板贴图"),
                ("close-all-pins", "关闭全部贴图"),
                ("toggle-pins", "隐藏／恢复全部贴图"),
                ("restore-pin-input", "恢复贴图鼠标操作"),
                ("history", "截图历史"),
                ("show-main", "打开 bShot"),
            ] {
                menu.append(&MenuItem::with_id(app, id, title, id != "record-screen" || crate::platform::capabilities().recording, None::<&str>)?)?;
            }
            menu.append(&PredefinedMenuItem::separator(app)?)?;
            menu.append(&MenuItem::with_id(app, "exit", "退出", true, None::<&str>)?)?;
            TrayIconBuilder::with_id("bshot")
                .icon(
                    app.default_window_icon()
                        .ok_or("missing application icon")?
                        .clone(),
                )
                .tooltip("bShot · 截图与贴图")
                .menu(&menu)
                .show_menu_on_left_click(false)
                .on_menu_event(|app, event| {
                    // Tauri broadcasts menu events, including pin context menus.
                    // Dispatch only tray items here; pins handle their own IDs.
                    let action = event.id().as_ref();
                    if matches!(action, "screenshot" | "record-screen" | "screenshot-pin" | "pin-clipboard" | "close-all-pins" | "toggle-pins" | "restore-pin-input" | "history" | "show-main" | "exit") {
                        commands::dispatch(app, action);
                    }
                })
                .on_tray_icon_event(|tray, event| {
                    if matches!(
                        event,
                        TrayIconEvent::Click {
                            button: MouseButton::Left,
                            button_state: MouseButtonState::Up,
                            ..
                        }
                    ) {
                        let _ = windows::show(tray.app_handle());
                    }
                })
                .build(app)?;
            commands::install_shortcuts(app.handle());
            screenshot::settings_changed(app.handle());
            #[cfg(all(target_os = "macos", feature = "desktop-review"))]
            macos_review::start(app.handle());
            Ok(())
        })
        .on_window_event(|window, event| {
            if screen_selection::on_window_event(window, event)
                || recording::on_window_event(window, event)
                || image_preview::on_window_event(window, event)
                || screenshot::editor::on_window_event(window, event)
                || screenshot::ocr::on_window_event(window, event)
                || translation::on_window_event(window, event)
            {
                return;
            }
            if window.label() == "main" {
                #[cfg(windows)]
                if matches!(event, tauri::WindowEvent::Resized(_) | tauri::WindowEvent::Focused(_)) {
                    windows::main_memory::refresh(window.app_handle());
                }
                if matches!(
                    event,
                    tauri::WindowEvent::Focused(false) | tauri::WindowEvent::CloseRequested { .. }
                ) {
                    window
                        .state::<state::AppState>()
                        .recording_shortcut
                        .store(false, std::sync::atomic::Ordering::Release);
                }
                if let tauri::WindowEvent::CloseRequested { api, .. } = event {
                    api.prevent_close();
                    let _ = windows::hide(window.app_handle());
                }
            }
        })
        .build(tauri::generate_context!())
        .expect("failed to start bShot");
    app.run(|app, event| {
        match event {
            tauri::RunEvent::Exit => recording::close(app),
            #[cfg(target_os = "macos")]
            tauri::RunEvent::Reopen { has_visible_windows: false, .. } => { let _ = windows::show(app); }
            _ => {}
        }
    });
}
