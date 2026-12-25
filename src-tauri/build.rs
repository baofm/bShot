fn main() {
    let target_os = std::env::var("CARGO_CFG_TARGET_OS").unwrap();
    let target_arch = std::env::var("CARGO_CFG_TARGET_ARCH").unwrap();
    let builtin = std::path::PathBuf::from(std::env::var("CARGO_MANIFEST_DIR").unwrap())
        .join("resources/ocr").join(format!("{target_os}-{target_arch}"));
    let table = builtin.join("bundle.rs");
    assert!(table.is_file(), "缺少内置 PaddleOCR 资源，请先运行 pnpm ocr:build --target {}", std::env::var("TARGET").unwrap());
    println!("cargo:rerun-if-changed={}", builtin.display());
    println!("cargo:rustc-env=BSHOT_BUILTIN_OCR_TABLE={}", table.display());
    let translation = std::path::PathBuf::from(std::env::var("CARGO_MANIFEST_DIR").unwrap())
        .join("resources/translation").join(format!("{target_os}-{target_arch}"));
    let table = translation.join("bundle.rs");
    assert!(table.is_file(), "缺少内置翻译插件，请先运行 pnpm translation:build --target {}", std::env::var("TARGET").unwrap());
    println!("cargo:rerun-if-changed={}", translation.display());
    println!("cargo:rustc-env=BSHOT_BUILTIN_TRANSLATION_TABLE={}", table.display());
    if std::env::var("CARGO_CFG_TARGET_OS").as_deref() == Ok("macos") {
        println!("cargo:rerun-if-changed=native/macos.m");
        println!("cargo:rerun-if-changed=native/capture_geometry.h");
        println!("cargo:rerun-if-changed=native/recording.m");
        let mut native = cc::Build::new();
        if std::env::var_os("CARGO_FEATURE_DESKTOP_REVIEW").is_some() {
            native.define("BSHOT_DESKTOP_REVIEW", None);
        }
        native.file("native/macos.m").file("native/recording.m")
            .flag("-fobjc-arc")
            .flag("-fblocks")
            .flag("-mmacosx-version-min=14.0")
            .compile("bshot_macos");
        for framework in ["AppKit", "ScreenCaptureKit", "CoreGraphics", "CoreMedia", "CoreVideo", "ServiceManagement", "Security", "AVFoundation", "ApplicationServices", "Metal", "MetalPerformanceShaders", "AudioToolbox", "CoreAudio"] {
            println!("cargo:rustc-link-lib=framework={framework}");
        }
    }
    tauri_build::try_build(tauri_build::Attributes::new().app_manifest(
        tauri_build::AppManifest::new().commands(&[
            "plugin_settings_ready",
            "app_update_status",
            "check_app_update",
            "download_app_update",
            "cancel_app_update",
            "install_app_update",
            "get_app_info",
            "encode_canvas_png",
            "recording_status",
            "recording_action",
            "recording_frame",
            "recording_preview_chunk",
            "recording_source_frame",
            "recording_audio_chunk",
            "recording_audio_devices",
            "recording_export",
            "recording_wait",
            "recording_layout",
            "recording_annotation",
            "recording_annotation_state",
            "recording_overlay",
            "get_theme",
            "get_builtin_shortcuts",
            "save_settings",
            "settings_backup",
            "set_shortcut_recording",
            "app_action",
            "screenshot_fonts",
            "set_image_preview_editing",
            "pin_selection_menu",
            "image_preview_toolbar",
            "get_image_preview",
            "pin_opacity",
            "read_image_preview",
            "show_image_preview_menu",
            "image_preview_menu",
            "preview_image_action",
            "pin_close_confirmation",
            "read_frozen_screen",
            "show_frozen_screen",
            "refresh_frozen_screen",
            "detect_screenshot_control",
            "screenshot_scroll",
            "read_scroll_preview",
            "get_frozen_screen_info",
            "prepare_screen_recording",
            "finish_screen_selection",
            "preview_screen_color",
            "get_screenshot_editor",
            "read_screenshot_image",
            "output_screenshot",
            "screenshot_history",
            "read_screenshot_thumbnail",
            "screenshot_history_action",
            "screenshot_history_batch",
            "screenshot_collage",
            "recognize_pin_text",
            "recognize_screenshot",
            "get_ocr_plugins",
            "install_ocr_plugin",
            "select_ocr_plugin",
            "remove_ocr_plugin",
            "open_ocr_settings",
            "open_ocr_plugin_settings",
            "get_ocr_plugin_settings",
            "save_ocr_plugin_settings",
            "paddle_model_action",
            "install_translation_plugin",
            "remove_translation_plugin",
            "open_translation_plugin_settings",
            "get_translation_plugin_settings",
            "save_translation_plugin_settings",
            "get_translation_page",
            "copy_translation",
            "translation_source",
            "translate_text",
            "cancel_translation",
            "get_translation_settings",
            "save_translation_settings",
            "open_translation_settings",
            "wait_for_frozen_capture",
        ]),
    ))
    .expect("failed to build Tauri metadata");
}
