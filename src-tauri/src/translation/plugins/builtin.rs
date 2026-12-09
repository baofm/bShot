//! Bundled workers use exactly the same protocol as installed translation plugins.
use super::*;
use crate::plugin_host::{ensure_builtin_dir, extract_bundled_file, set_executable_permissions};

pub(super) const IDS: &[&str] = &["online-translation"];
const KIND: &str = "翻译";

struct BundledFile {
    plugin: &'static str,
    path: &'static str,
    size: u64,
    sha256: &'static str,
    compressed: &'static [u8],
}
include!(env!("BSHOT_BUILTIN_TRANSLATION_TABLE"));

pub(super) fn directory(path: &Path) -> Result<()> {
    ensure_builtin_dir(path, KIND)
}

pub(super) fn prepare(store: &Store) -> Result<()> {
    let parent = store.root.join("builtin");
    directory(&parent)?;
    for id in IDS {
        prepare_plugin(store, &parent, id)?;
    }
    Ok(())
}

fn prepare_plugin(store: &Store, parent: &Path, id: &str) -> Result<()> {
    let target = parent.join(id);
    directory(&target)?;
    for file in FILES.iter().filter(|file| file.plugin == id) {
        extract_bundled_file(&target, file.path, file.size, file.sha256, file.compressed, KIND)?;
    }
    let (_, manifest) = store.load(id)?;
    set_executable_permissions(&target.join(&manifest.executable))
}
