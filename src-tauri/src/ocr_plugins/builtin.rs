//! PaddleOCR is shipped as a compressed executable plugin, with the same
//! protocol and settings page as external engines. No OCR library is linked.
use super::*;
use crate::plugin_host::{ensure_builtin_dir, extract_bundled_file, set_executable_permissions};
#[cfg(test)]
use sha2::{Digest, Sha256};

pub(super) const ID: &str = "paddle-ocr";
const KIND: &str = "OCR";

struct BundledFile {
    path: &'static str,
    size: u64,
    sha256: &'static str,
    compressed: &'static [u8],
}
include!(env!("BSHOT_BUILTIN_OCR_TABLE"));

pub(super) fn directory(path: &Path) -> Result<()> {
    ensure_builtin_dir(path, KIND)
}

pub(super) fn prepare(store: &Store) -> Result<()> {
    let parent = store.root.join("builtin");
    directory(&parent)?;
    let target = parent.join(ID);
    directory(&target)?;
    for file in FILES {
        extract_bundled_file(&target, file.path, file.size, file.sha256, file.compressed, KIND)?;
    }
    let (_, manifest) = store.load(ID)?;
    set_executable_permissions(&target.join(&manifest.executable))?;
    // Only an absent preference gets the built-in default. Explicit disablement
    // and the selection of another engine survive application upgrades/restarts.
    if !store
        .root
        .join("settings.json")
        .try_exists()
        .map_err(crate::error::Error::io)?
    {
        store.select(Some(ID.into()))?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn builtin_is_ready_by_default_repairs_files_and_keeps_settings() {
        let root = tempfile::tempdir().unwrap();
        let store = super::super::tests::test_store(root.path());
        prepare(&store).unwrap();
        let info = store.info().unwrap();
        assert_eq!(info.active.as_deref(), Some(ID));
        assert_eq!(info.plugins.len(), 1);
        assert!(info.plugins[0].builtin && info.plugins[0].has_settings);
        let (path, manifest) = store.load(ID).unwrap();
        let settings = store.root.join("plugin-settings");
        fs::create_dir_all(&settings).unwrap();
        fs::write(settings.join(format!("{ID}.json")), br#"{"threads":2}"#).unwrap();
        let values = store.plugin_settings(ID).unwrap();
        fs::write(path.join(&manifest.executable), b"corrupt").unwrap();
        fs::remove_file(path.join("settings.html")).unwrap();
        store.select(None).unwrap();
        prepare(&store).unwrap();
        assert!(store.config().unwrap().active.is_none());
        assert_eq!(store.plugin_settings(ID).unwrap(), values);
        for file in FILES {
            assert_eq!(
                format!(
                    "{:x}",
                    Sha256::digest(fs::read(path.join(file.path)).unwrap())
                ),
                file.sha256
            );
        }
        assert!(store.remove(ID).unwrap_err().message.contains("内置"));
        assert!(store.install(&path).unwrap_err().message.contains("内置"));
        assert_eq!(store.plugin_settings(ID).unwrap(), values);
    }

    #[test]
    fn old_paddle_selection_and_other_engine_selection_are_preserved() {
        let root = tempfile::tempdir().unwrap();
        let store = super::super::tests::test_store(root.path());
        // Preserve the user's old external copy, but load the shipped package
        // and show a single PaddleOCR entry with the newer settings page.
        let old = store.root.join("plugins").join(ID);
        let mut manifest = super::super::tests::package(&old);
        manifest.id = ID.into();
        manifest.version = "0.1.0".into();
        super::super::tests::write_manifest(&old, &manifest);
        fs::write(
            store.root.join("settings.json"),
            br#"{"active":"paddle-ocr"}"#,
        )
        .unwrap();
        prepare(&store).unwrap();
        assert_eq!(store.config().unwrap().active.as_deref(), Some(ID));
        assert_eq!(store.info().unwrap().plugins.len(), 1);
        assert!(store.load(ID).unwrap().1.settings.is_some());
        assert!(old.join("worker").exists());
        let source = root.path().join("other");
        super::super::tests::package(&source);
        store.install(&source).unwrap();
        store.select(Some("fixture-ocr".into())).unwrap();
        prepare(&store).unwrap();
        assert_eq!(
            store.config().unwrap().active.as_deref(),
            Some("fixture-ocr")
        );
    }
}
