use super::*;

pub(super) fn package(root: &Path) -> Manifest {
    fs::create_dir_all(root).unwrap();
    fs::write(root.join("worker"), b"test fixture; never executed").unwrap();
    let manifest = Manifest {
        protocol_version: 1,
        id: "fixture-ocr".into(),
        name: "测试引擎".into(),
        version: "1.0".into(),
        platform: format!("{}-{}", std::env::consts::OS, std::env::consts::ARCH),
        executable: "worker".into(),
        files: vec!["worker".into()],
        capabilities: vec!["text".into()],
        offline: true,
        settings: None,
    };
    write_manifest(root, &manifest);
    manifest
}
pub(super) fn write_manifest(root: &Path, manifest: &Manifest) {
    fs::write(
        root.join("plugin.json"),
        serde_json::to_vec(manifest).unwrap(),
    )
    .unwrap();
}
pub(super) fn test_store(root: &Path) -> Store {
    let store = Store {
        root: root.join("data"),
    };
    fs::create_dir_all(store.root.join("plugins")).unwrap();
    store
}

#[test]
fn install_select_restart_disable_and_uninstall() {
    let root = tempfile::tempdir().unwrap();
    let source = root.path().join("package");
    package(&source);
    let store = test_store(root.path());
    assert!(store.info().unwrap().plugins.is_empty());
    store.install(&source).unwrap();
    assert!(
        store.config().unwrap().active.is_none(),
        "install must not execute or enable a plugin"
    );
    store.select(Some("fixture-ocr".into())).unwrap();
    let reopened = Store {
        root: store.root.clone(),
    };
    assert_eq!(
        reopened.info().unwrap().active.as_deref(),
        Some("fixture-ocr")
    );
    assert!(!reopened.info().unwrap().plugins[0].characters);
    assert!(
        store.install(&source).is_err(),
        "cannot replace an installed executable"
    );
    assert!(store.select(Some("missing".into())).is_err());
    assert_eq!(
        store.config().unwrap().active.as_deref(),
        Some("fixture-ocr")
    );
    store.select(None).unwrap();
    store.select(Some("fixture-ocr".into())).unwrap();
    store.remove("fixture-ocr").unwrap();
    assert!(store.config().unwrap().active.is_none());
    assert!(store.info().unwrap().plugins.is_empty());
    assert!(
        source.join("worker").exists(),
        "uninstall only removes the managed copy"
    );
}

#[test]
fn malformed_packages_do_not_install_or_change_selection() {
    let root = tempfile::tempdir().unwrap();
    let source = root.path().join("package");
    let original = package(&source);
    let store = test_store(root.path());
    for field in [
        "version",
        "platform",
        "path",
        "missing",
        "duplicate",
        "id",
        "settings",
    ] {
        let mut manifest = original.clone();
        match field {
            "version" => manifest.protocol_version = 99,
            "platform" => manifest.platform = "other-architecture".into(),
            "path" => manifest.files.push("../outside".into()),
            "missing" => manifest.files.push("missing-model".into()),
            "duplicate" => manifest.files.push("WORKER".into()),
            "settings" => {
                manifest.settings = Some(bshot_ocr_plugin_api::SettingsPage {
                    page: "../settings.html".into(),
                })
            }
            _ => manifest.id = "../escape".into(),
        }
        write_manifest(&source, &manifest);
        assert!(store.install(&source).is_err(), "{field}");
        assert!(store.info().unwrap().plugins.is_empty());
        assert!(store.config().unwrap().active.is_none());
    }
    for path in [
        "/absolute",
        "C:/absolute",
        "../outside",
        "folder/../../outside",
        "folder\\outside",
        "file:stream",
        "folder./file",
    ] {
        assert!(relative_file(path).is_err(), "{path}");
    }
}

#[test]
fn legacy_plugins_keep_the_original_request_shape() {
    let request = Request {
        protocol_version: 1,
        image: PathBuf::from("image.png"),
        characters: false,
        settings: None,
    };
    let value = serde_json::to_value(&request).unwrap();
    assert_eq!(value.as_object().unwrap().len(), 3);
    assert!(value.get("settings").is_none());
    let decoded: Request = serde_json::from_value(value).unwrap();
    assert!(decoded.settings.is_none());
}

#[test]
fn missing_installed_files_are_reported_without_falling_back() {
    let root = tempfile::tempdir().unwrap();
    let source = root.path().join("package");
    package(&source);
    let store = test_store(root.path());
    store.install(&source).unwrap();
    store.select(Some("fixture-ocr".into())).unwrap();
    fs::remove_file(store.directory("fixture-ocr").unwrap().join("worker")).unwrap();
    let info = store.info().unwrap();
    assert!(info.plugins[0].error.is_some());
    assert_eq!(info.active.as_deref(), Some("fixture-ocr"));
    store.remove("fixture-ocr").unwrap();
}

#[test]
fn validates_unicode_text_protocol_and_character_coordinates() {
    let mut response = Response {
        protocol_version: 1,
        text: "中🙂\nHello".into(),
        lines: vec![vec![bshot_ocr_plugin_api::Glyph {
            text: '中',
            points: [[1., 2.], [9., 2.], [9., 8.], [1., 8.]],
        }]],
        error: None,
    };
    let validate = |r: &Response| validate_response(&serde_json::to_vec(r).unwrap(), 10, 10);
    assert_eq!(validate(&response).unwrap().text, "中🙂\nHello");
    response.lines[0][0].points[0][0] = -1.;
    assert!(validate(&response).is_err());
    response.lines[0][0].points[0][0] = 11.;
    assert!(validate(&response).is_err());
    response.lines.clear();
    response.protocol_version = 2;
    assert!(validate(&response).is_err());
    response.protocol_version = 1;
    response.error = Some("模型损坏".into());
    assert_eq!(validate(&response).unwrap_err().message, "模型损坏");
    assert!(validate_response(b"not JSON", 10, 10).is_err());
}

// Spawn this test executable as a real child so process cleanup and timeouts
// are tested without requiring any OCR library or installed plugin.
#[test]
fn fixture_process() {
    let Some(output) = std::env::var_os("BSHOT_OCR_FIXTURE_OUTPUT") else {
        return;
    };
    match std::env::var("BSHOT_OCR_FIXTURE_MODE").unwrap().as_str() {
        "sleep" => std::thread::sleep(Duration::from_secs(60)),
        "crash" => std::process::exit(9),
        "large" => {
            fs::File::create(output)
                .unwrap()
                .set_len(MAX_RESPONSE + 1)
                .unwrap();
            std::thread::sleep(Duration::from_secs(60));
            return;
        }
        _ => {}
    }
    fs::write(
        output,
        b"{\"protocolVersion\":1,\"text\":\"ok\",\"lines\":[]}",
    )
    .unwrap();
}
fn fixture_command(mode: &str, output: &Path) -> Command {
    let mut command = Command::new(std::env::current_exe().unwrap());
    command
        .args([
            "--exact",
            "ocr_plugins::tests::fixture_process",
            "--nocapture",
        ])
        .env("BSHOT_OCR_FIXTURE_OUTPUT", output)
        .env("BSHOT_OCR_FIXTURE_MODE", mode);
    command
}
#[test]
fn worker_success_crash_timeout_cancellation_and_size_limit() {
    let root = tempfile::tempdir().unwrap();
    let output = root.path().join("response.json");
    run_process(
        &mut fixture_command("ok", &output),
        &output,
        Duration::from_secs(10),
        || false,
    )
    .unwrap();
    assert_eq!(
        validate_response(&read_limited(&output, MAX_RESPONSE).unwrap(), 10, 10)
            .unwrap()
            .text,
        "ok"
    );
    fs::remove_file(&output).unwrap();
    assert!(
        run_process(
            &mut fixture_command("crash", &output),
            &output,
            Duration::from_secs(10),
            || false
        )
        .unwrap_err().message
        .contains("异常退出")
    );
    assert!(
        run_process(
            &mut fixture_command("sleep", &output),
            &output,
            Duration::from_millis(150),
            || false
        )
        .unwrap_err().message
        .contains("超时")
    );
    assert!(
        run_process(
            &mut fixture_command("sleep", &output),
            &output,
            Duration::from_secs(10),
            || true
        )
        .unwrap_err().message
        .contains("停用")
    );
    assert!(
        run_process(
            &mut fixture_command("large", &output),
            &output,
            Duration::from_secs(10),
            || false
        )
        .unwrap_err().message
        .contains("过大")
    );
    assert!(read_limited(&output, MAX_RESPONSE).is_err());
}
