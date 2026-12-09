use crate::error::Result;
use std::{ffi::OsString, fs, path::PathBuf};

const REVIEW_IDENTIFIER: &str = "dev.baofm.bshot.review";

pub fn resolve(
    default: PathBuf,
    identifier: &str,
    override_path: Option<OsString>,
) -> Result<PathBuf> {
    if let Some(path) = override_path {
        return Ok(path.into());
    }
    if identifier != REVIEW_IDENTIFIER {
        return Ok(default);
    }
    let directory = default
        .parent()
        .ok_or("无法确定测试程序数据目录")?
        .join("bshot-review");
    // Rename within the same application-data directory. If a new directory
    // already exists, use it without merging or replacing either set of data.
    if !directory.try_exists().map_err(crate::error::Error::io)?
        && default.try_exists().map_err(crate::error::Error::io)?
    {
        fs::rename(&default, &directory)
            .map_err(|e| crate::error::Error::io(format!("无法迁移测试程序数据到 {}：{e}", directory.display())))?;
    }
    Ok(directory)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn review_directory_migrates_settings_plugins_and_history_once() {
        let root = tempfile::tempdir().unwrap();
        let old = root.path().join(REVIEW_IDENTIFIER);
        fs::create_dir_all(old.join("ocr/plugins/paddle-ocr")).unwrap();
        fs::create_dir_all(old.join("screenshots")).unwrap();
        fs::write(old.join("settings.json"), b"existing settings").unwrap();
        fs::write(old.join("ocr/plugins/paddle-ocr/model"), b"model").unwrap();
        fs::write(old.join("screenshots/history"), b"history").unwrap();
        let new = resolve(old.clone(), REVIEW_IDENTIFIER, None).unwrap();
        assert_eq!(new, root.path().join("bshot-review"));
        assert!(!old.exists());
        assert_eq!(
            fs::read(new.join("settings.json")).unwrap(),
            b"existing settings"
        );
        assert_eq!(
            fs::read(new.join("ocr/plugins/paddle-ocr/model")).unwrap(),
            b"model"
        );
        assert_eq!(
            fs::read(new.join("screenshots/history")).unwrap(),
            b"history"
        );
        assert_eq!(resolve(old, REVIEW_IDENTIFIER, None).unwrap(), new);
    }

    #[test]
    fn existing_destination_is_never_overwritten_or_merged() {
        let root = tempfile::tempdir().unwrap();
        let old = root.path().join(REVIEW_IDENTIFIER);
        let new = root.path().join("bshot-review");
        fs::create_dir(&old).unwrap();
        fs::create_dir(&new).unwrap();
        fs::write(old.join("settings.json"), b"old").unwrap();
        fs::write(new.join("settings.json"), b"new").unwrap();
        assert_eq!(resolve(old.clone(), REVIEW_IDENTIFIER, None).unwrap(), new);
        assert_eq!(fs::read(old.join("settings.json")).unwrap(), b"old");
        assert_eq!(fs::read(new.join("settings.json")).unwrap(), b"new");
    }

    #[test]
    fn explicit_test_directory_and_production_paths_do_not_migrate() {
        let root = tempfile::tempdir().unwrap();
        let old = root.path().join(REVIEW_IDENTIFIER);
        fs::create_dir(&old).unwrap();
        let isolated = root.path().join("isolated");
        assert_eq!(
            resolve(
                old.clone(),
                REVIEW_IDENTIFIER,
                Some(isolated.clone().into_os_string())
            )
            .unwrap(),
            isolated
        );
        assert!(old.exists());
        assert!(!root.path().join("bshot-review").exists());
        let production = root.path().join("dev.baofm.bshot");
        assert_eq!(
            resolve(production.clone(), "dev.baofm.bshot", None).unwrap(),
            production
        );
        let fresh = root.path().join("fresh").join(REVIEW_IDENTIFIER);
        assert_eq!(
            resolve(fresh, REVIEW_IDENTIFIER, None).unwrap(),
            root.path().join("fresh/bshot-review")
        );
    }
}
