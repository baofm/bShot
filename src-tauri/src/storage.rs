use crate::error::Result;
use std::{io::Write, path::Path};
pub fn atomic_write(path: &Path, bytes: &[u8]) -> Result<()> {
    atomic_write_parts(path, &[bytes])
}

pub fn atomic_write_parts(path: &Path, parts: &[&[u8]]) -> Result<()> {
    atomic_write_with(path, |file| {
        for bytes in parts {
            file.write_all(bytes)?;
        }
        Ok(())
    })
}

pub(crate) fn atomic_write_with(
    path: &Path,
    write: impl FnOnce(&mut std::fs::File) -> std::io::Result<()>,
) -> Result<()> {
    let mut file = tempfile::NamedTempFile::new_in(path.parent().ok_or("目标路径没有父目录")?)?;
    write(file.as_file_mut())?;
    file.as_file().sync_all()?;
    file.persist(path)
        .map_err(|e| crate::error::Error::from(e.error))?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn segmented_write_replaces_atomically_and_failure_preserves_original() {
        let root = tempfile::tempdir().unwrap();
        let path = root.path().join("record");
        atomic_write_parts(&path, &[b"header", b"", b"original", b"rendered"]).unwrap();
        assert_eq!(std::fs::read(&path).unwrap(), b"headeroriginalrendered");
        assert!(
            atomic_write_with(&path, |file| {
                file.write_all(b"partial")?;
                Err(std::io::Error::other("simulated write failure"))
            })
            .is_err()
        );
        assert_eq!(std::fs::read(&path).unwrap(), b"headeroriginalrendered");
        assert_eq!(std::fs::read_dir(root.path()).unwrap().count(), 1);
        atomic_write_parts(&path, &[b"new", b"record"]).unwrap();
        assert_eq!(std::fs::read(&path).unwrap(), b"newrecord");
    }
}
