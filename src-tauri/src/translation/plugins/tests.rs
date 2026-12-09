use super::*;
use serde_json::json;

fn test_store(root: &Path) -> Store {
    let store = Store {
        root: root.join("translation"),
    };
    fs::create_dir_all(store.root.join("plugins")).unwrap();
    store
}
fn package(directory: &Path) -> Manifest {
    fs::create_dir_all(directory).unwrap();
    fs::write(directory.join("worker"), b"fixture").unwrap();
    fs::write(
        directory.join("settings.html"),
        "<!doctype html><title>Fixture</title>",
    )
    .unwrap();
    let manifest = Manifest {
        protocol_version: PROTOCOL_VERSION,
        kind: "translation".into(),
        id: "fixture-translation".into(),
        name: "测试翻译".into(),
        version: "1.0".into(),
        platform: format!("{}-{}", std::env::consts::OS, std::env::consts::ARCH),
        executable: "worker".into(),
        files: vec!["worker".into(), "settings.html".into()],
        offline: true,
        window: bshot_translation_plugin_api::WindowPage {
            page: "settings.html".into(),
            width: 640,
            height: 560,
            min_width: 420,
            min_height: 420,
        },
        settings: Some(bshot_translation_plugin_api::SettingsPage {
            page: "settings.html".into(),
            secret_fields: vec!["secret".into()],
            required_fields: vec!["appId".into(), "secret".into()],
        }),
    };
    write_manifest(directory, &manifest);
    manifest
}
fn write_manifest(path: &Path, manifest: &Manifest) {
    fs::write(
        path.join("plugin.json"),
        serde_json::to_vec(manifest).unwrap(),
    )
    .unwrap();
}

#[test]
fn packages_validate_type_platform_paths_and_reserved_ids() {
    let root = tempfile::tempdir().unwrap();
    let store = test_store(root.path());
    let source = root.path().join("source");
    let manifest = package(&source);
    for change in 0..8 {
        let mut bad = manifest.clone();
        match change {
            0 => bad.kind = "ocr".into(),
            1 => bad.protocol_version = 99,
            2 => bad.platform = "other-machine".into(),
            3 => bad.files.push("../outside".into()),
            4 => bad
                .settings
                .as_mut()
                .unwrap()
                .secret_fields
                .push("secret".into()),
            5 => bad.files.push("WORKER".into()),
            6 => bad.window.page = "missing.html".into(),
            _ => bad.window.min_width = 3000,
        }
        write_manifest(&source, &bad);
        assert!(store.install(&source).is_err());
        assert!(!store.directory(&manifest.id).unwrap().exists());
    }
    for id in builtin::IDS {
        let mut reserved = manifest.clone();
        reserved.id = (*id).into();
        write_manifest(&source, &reserved);
        assert!(store.install(&source).unwrap_err().message.contains("内置"));
        assert!(store.remove(id).unwrap_err().message.contains("内置"));
    }
    write_manifest(&source, &manifest);
    store.install(&source).unwrap();
    assert!(store.config().unwrap().active.is_none());
    assert!(store.install(&source).is_err());
    assert!(store.select(Some(manifest.id.clone())).is_err());
    assert!(store.directory("../outside").is_err());
    for path in ["/absolute", "a/../b", "a\\b", "a:b", "a//b", "a./b"] {
        assert!(relative_file(path).is_err());
    }
}

#[cfg(windows)]
#[test]
fn secrets_are_encrypted_redacted_retained_and_removed_per_plugin() {
    let root = tempfile::tempdir().unwrap();
    let store = test_store(root.path());
    let source = root.path().join("source");
    let manifest = package(&source);
    store.install(&source).unwrap();
    let id = &manifest.id;
    let values = json!({"appId":"test-id","option":3});
    let changes = [("secret".into(), "fixture-test-secret".into())]
        .into_iter()
        .collect();
    store.save_values(id, &values, &changes).unwrap();
    assert!(store.ready(id, &manifest).unwrap());
    store.select(Some(id.clone())).unwrap();
    let (public, flags) = store.public_settings(id).unwrap();
    assert_eq!(public, values);
    assert_eq!(flags.get("secret"), Some(&true));
    let disk = fs::read_to_string(
        store
            .root
            .join("plugin-settings")
            .join(format!("{id}.json")),
    )
    .unwrap();
    assert!(!disk.contains("fixture-test-secret"));
    assert_eq!(
        store.request_settings(id, &manifest).unwrap()["secret"],
        "fixture-test-secret"
    );
    store
        .save_values(id, &json!({"appId":"new-id"}), &Default::default())
        .unwrap();
    assert_eq!(
        store.request_settings(id, &manifest).unwrap()["secret"],
        "fixture-test-secret"
    );
    assert!(
        store
            .save_values(id, &json!({"secret":"plaintext"}), &Default::default())
            .is_err()
    );
    assert!(
        store
            .save_values(id, &json!([]), &Default::default())
            .is_err()
    );
    assert!(
        store
            .save_values(
                id,
                &values,
                &[("other".into(), "bad".into())].into_iter().collect()
            )
            .is_err()
    );
    store
        .save_values(
            id,
            &values,
            &[("secret".into(), "".into())].into_iter().collect(),
        )
        .unwrap();
    assert!(!store.ready(id, &manifest).unwrap());
    store.remove(id).unwrap();
    assert!(store.config().unwrap().active.is_none());
    assert!(
        !store
            .root
            .join("plugin-settings")
            .join(format!("{id}.json"))
            .exists()
    );
    assert!(source.join("worker").exists());
}

#[cfg(windows)]
#[test]
fn legacy_credentials_migrate_once_and_builtin_repair_preserves_preferences() {
    let root = tempfile::tempdir().unwrap();
    let store = test_store(root.path());
    let encrypted = super::super::secrets::encrypt("legacy-fixture-secret").unwrap();
    let legacy = json!({"defaultEngine":"baidu","baidu":{"appId":"legacy-id","encryptedSecret":encrypted},"youdao":{}});
    fs::write(
        root.path().join("translation.json"),
        serde_json::to_vec(&legacy).unwrap(),
    )
    .unwrap();
    builtin::prepare(&store).unwrap();
    store.migrate(root.path()).unwrap();
    assert_eq!(
        store.config().unwrap().active.as_deref(),
        Some("online-translation")
    );
    let (directory, manifest) = store.load("online-translation").unwrap();
    assert_eq!(
        store
            .request_settings("online-translation", &manifest)
            .unwrap()["baiduSecret"],
        "legacy-fixture-secret"
    );
    let before = store.public_settings("online-translation").unwrap();
    assert_eq!(before.0["defaultEngine"], "baidu");
    fs::write(directory.join(&manifest.executable), "corrupt").unwrap();
    fs::remove_file(directory.join(&manifest.window.page)).unwrap();
    store.select(None).unwrap();
    builtin::prepare(&store).unwrap();
    store.migrate(root.path()).unwrap();
    assert!(store.config().unwrap().active.is_none());
    assert_eq!(store.public_settings("online-translation").unwrap(), before);
    assert!(
        fs::metadata(directory.join(manifest.executable))
            .unwrap()
            .len()
            > 1000
    );
    assert!(directory.join(manifest.window.page).is_file());
    assert_eq!(store.info().unwrap().plugins.len(), 1);
    let fresh = tempfile::tempdir().unwrap();
    let fresh_store = test_store(fresh.path());
    fresh_store.migrate(fresh.path()).unwrap();
    assert_eq!(
        fresh_store.config().unwrap().active.as_deref(),
        Some("online-translation")
    );
}

#[cfg(windows)]
#[test]
fn split_plugins_merge_once_preserving_disabled_and_external_selections() {
    for active in [Some("youdao"), None, Some("external-plugin")] {
        let root = tempfile::tempdir().unwrap();
        let store = test_store(root.path());
        fs::create_dir_all(store.root.join("plugin-settings")).unwrap();
        let encrypted = super::super::secrets::encrypt("split-secret").unwrap();
        fs::write(
            store.root.join("plugin-settings/youdao.json"),
            serde_json::to_vec(
                &json!({"values":{"appId":"split-id"},"encryptedSecrets":{"secret":encrypted}}),
            )
            .unwrap(),
        )
        .unwrap();
        fs::write(
            store.root.join("settings.json"),
            serde_json::to_vec(&json!({"active":active})).unwrap(),
        )
        .unwrap();
        builtin::prepare(&store).unwrap();
        store.migrate(root.path()).unwrap();
        let expected = if active == Some("youdao") {
            Some("online-translation")
        } else {
            active
        };
        assert_eq!(store.config().unwrap().active.as_deref(), expected);
        let (_, manifest) = store.load("online-translation").unwrap();
        assert_eq!(
            store
                .request_settings("online-translation", &manifest)
                .unwrap()["youdaoSecret"],
            "split-secret"
        );
        let (mut values, _) = store.public_settings("online-translation").unwrap();
        values["defaultEngine"] = json!("google");
        store
            .save_values("online-translation", &values, &Default::default())
            .unwrap();
        store.migrate(root.path()).unwrap();
        assert_eq!(
            store.public_settings("online-translation").unwrap().0["defaultEngine"],
            "google"
        );
    }
}

#[test]
fn invalid_worker_responses_are_never_shown_as_success() {
    for response in [
        json!({}),
        json!({"protocolVersion":9,"text":"ok"}),
        json!({"protocolVersion":PROTOCOL_VERSION,"text":" "}),
        json!({"protocolVersion":PROTOCOL_VERSION,"text":"ok","error":"fixture error"}),
    ] {
        assert!(validate_response(&serde_json::to_vec(&response).unwrap()).is_err());
    }
    let valid =
        json!({"protocolVersion":PROTOCOL_VERSION,"text":"多行\n猫🐈","detectedLanguage":"en"});
    assert_eq!(
        validate_response(&serde_json::to_vec(&valid).unwrap())
            .unwrap()
            .text,
        "多行\n猫🐈"
    );
    let request = || {
        tauri::http::Request::builder()
            .uri("http://translate-settings.localhost/other")
            .body(vec![])
            .unwrap()
    };
    assert_eq!(settings::page_response("main", request()).status(), 403);
    assert_eq!(
        settings::page_response("translation-result", request()).status(),
        403
    );
    assert_eq!(
        settings::page_response("translate-plugin-settings-google", request()).status(),
        403
    );
}
