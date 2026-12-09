use super::*;
use crate::error::Error;

#[test]
fn rejected_staged_install_leaves_no_package_or_settings_changes() {
    let root = tempfile::tempdir().unwrap();
    fs::create_dir(root.path().join("plugins")).unwrap();
    let source = tempfile::tempdir().unwrap();
    fs::write(source.path().join("worker.exe"), b"fixture").unwrap();
    let host = Host {
        root: root.path(),
        builtin: &["builtin"],
        kind: "测试",
    };
    host.select(Some("previous".into())).unwrap();
    let manifest = serde_json::json!({"id": "fixture"});
    let error = host
        .install(
            source.path(),
            "fixture",
            &["worker.exe".into()],
            &manifest,
            |_| Err(Error::new("INVALID_MANIFEST", "staged validation failed")),
        )
        .unwrap_err();
    assert_eq!(error.code, "INVALID_MANIFEST");
    assert_eq!(
        fs::read_dir(root.path().join("plugins")).unwrap().count(),
        0
    );
    assert_eq!(host.config().unwrap().active.as_deref(), Some("previous"));
}

#[test]
fn uninstall_cleans_domain_secrets_before_deleting_settings() {
    let root = tempfile::tempdir().unwrap();
    let package = root.path().join("plugins/fixture");
    let settings = root.path().join("plugin-settings/fixture.json");
    fs::create_dir_all(&package).unwrap();
    fs::create_dir_all(settings.parent().unwrap()).unwrap();
    fs::write(&settings, b"secret reference").unwrap();
    let host = Host {
        root: root.path(),
        builtin: &["builtin"],
        kind: "测试",
    };
    host.remove_files("fixture", || {
        assert!(!package.exists());
        assert_eq!(fs::read(&settings)?, b"secret reference");
        Ok(())
    })
    .unwrap();
    assert!(!settings.exists());
    assert!(
        host.remove_files("builtin", || panic!("must reject before cleanup"))
            .is_err()
    );
    assert!(host.directory("../outside").is_err());
}

#[test]
fn settings_response_rejects_errors_without_relaxing_security_headers() {
    for result in [
        Ok(b"<html></html>".to_vec()),
        Err(Error::invalid("invalid window")),
    ] {
        let success = result.is_ok();
        let response = html_response(result);
        assert_eq!(response.status().as_u16(), if success { 200 } else { 403 });
        assert_eq!(response.headers()["Cache-Control"], "no-store");
        assert_eq!(response.headers()["X-Content-Type-Options"], "nosniff");
        assert!(
            response.headers()["Content-Security-Policy"]
                .to_str()
                .unwrap()
                .contains("connect-src 'none'")
        );
        if !success {
            assert_eq!(response.body(), b"invalid window");
        }
    }
}

#[test]
fn missing_file_error_keeps_its_code_across_storage_and_ipc_serialization() {
    let root = tempfile::tempdir().unwrap();
    let missing = root.path().join("missing/file");
    for error in [
        read_limited(&missing, 16).unwrap_err(),
        storage::atomic_write(&missing, b"value").unwrap_err(),
    ] {
        let serialized = serde_json::to_value(&error).unwrap();
        assert_eq!(serialized["code"], "NOT_FOUND");
        assert_eq!(serialized["message"], error.to_string());
        let _: &dyn std::error::Error = &error;
    }
}
