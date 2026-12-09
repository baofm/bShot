//! Shared package path, bounded-file checks, and bundled resource extraction for executable plugins.
use crate::{error::Result, storage};
use sha2::{Digest, Sha256};
use std::{
    fs,
    io::Read,
    path::{Path, PathBuf},
};

#[cfg(windows)]
pub(super) const FILE_ATTRIBUTE_REPARSE_POINT: u32 = 0x400;

pub(crate) fn valid_id(id: &str) -> bool {
    !id.is_empty()
        && id.len() <= 80
        && id.as_bytes()[0].is_ascii_lowercase()
        && id
            .bytes()
            .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-')
}

pub(crate) fn relative_file(path: &str) -> Result<()> {
    if path.is_empty()
        || path.contains(['\\', ':'])
        || path.chars().any(char::is_control)
        || path.split('/').any(|part| {
            part.is_empty() || part == "." || part == ".." || part.ends_with(['.', ' '])
        })
    {
        return Err("插件文件路径必须位于插件目录内".into());
    }
    Ok(())
}

pub(crate) fn read_limited(path: &Path, limit: u64) -> Result<Vec<u8>> {
    let file = fs::File::open(path)?;
    let mut bytes = Vec::new();
    file.take(limit + 1).read_to_end(&mut bytes)?;
    if bytes.len() as u64 > limit {
        return Err("插件文件超过大小限制".into());
    }
    Ok(bytes)
}

// Reject links at every component, including Windows junctions. Only declared
// regular files are copied; a package cannot overwrite files outside its folder.
pub(crate) fn checked_file(root: &Path, relative: &str) -> Result<PathBuf> {
    relative_file(relative)?;
    let mut path = root.to_path_buf();
    for part in relative.split('/') {
        path.push(part);
        let metadata = fs::symlink_metadata(&path)
            .map_err(|_| crate::error::Error::io(format!("插件缺少文件：{relative}")))?;
        #[cfg(windows)]
        {
            use std::os::windows::fs::MetadataExt;
            if metadata.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT != 0 {
                return Err("插件文件不能使用链接或联接目录".into());
            }
        }
        if metadata.file_type().is_symlink() {
            return Err("插件文件不能使用符号链接".into());
        }
    }
    if !path.is_file() {
        return Err(format!("插件文件不是普通文件：{relative}").into());
    }
    Ok(path)
}

fn check_builtin_path(path: &Path, directory: bool, kind: &str) -> Result<()> {
    let metadata = fs::symlink_metadata(path).map_err(crate::error::Error::io)?;
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        if metadata.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT != 0 {
            return Err(format!("内置 {kind} 缓存不能使用链接或联接目录").into());
        }
    }
    if metadata.file_type().is_symlink() || metadata.is_dir() != directory {
        return Err(format!("内置 {kind} 缓存路径无效").into());
    }
    Ok(())
}

pub(crate) fn ensure_builtin_dir(path: &Path, kind: &str) -> Result<()> {
    match fs::create_dir(path) {
        Ok(()) => Ok(()),
        Err(error) if error.kind() == std::io::ErrorKind::AlreadyExists => {
            check_builtin_path(path, true, kind)
        }
        Err(error) => Err(crate::error::Error::io(error)),
    }
}

pub(crate) fn extract_bundled_file(
    target: &Path,
    relative: &str,
    size: u64,
    sha256: &str,
    compressed: &[u8],
    kind: &str,
) -> Result<()> {
    relative_file(relative)?;
    let mut path = target.to_path_buf();
    let parts = relative.split('/').collect::<Vec<_>>();
    for part in &parts[..parts.len() - 1] {
        path.push(part);
        ensure_builtin_dir(&path, kind)?;
    }
    path.push(
        parts
            .last()
            .ok_or_else(|| format!("内置 {kind} 文件路径无效"))?,
    );
    match fs::symlink_metadata(&path) {
        Ok(_) => check_builtin_path(&path, false, kind)?,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => (),
        Err(error) => return Err(crate::error::Error::io(error)),
    }
    let valid = read_limited(&path, size).is_ok_and(|bytes| {
        bytes.len() as u64 == size && format!("{:x}", Sha256::digest(&bytes)) == sha256
    });
    if !valid {
        let mut bytes = Vec::new();
        brotli_decompressor::Decompressor::new(compressed, 64 * 1024)
            .take(size + 1)
            .read_to_end(&mut bytes)
            .map_err(crate::error::Error::io)?;
        if bytes.len() as u64 != size || format!("{:x}", Sha256::digest(&bytes)) != sha256 {
            return Err(format!("内置 {kind} 文件校验失败，请重新安装 bShot").into());
        }
        storage::atomic_write(&path, &bytes)?;
    }
    Ok(())
}

pub(crate) fn set_executable_permissions(path: &Path) -> Result<()> {
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        fs::set_permissions(path, fs::Permissions::from_mode(0o700))
            .map_err(crate::error::Error::io)?;
    }
    #[cfg(not(unix))]
    let _ = path;
    Ok(())
}

pub(crate) fn html_response(result: Result<Vec<u8>>) -> tauri::http::Response<Vec<u8>> {
    let (status, body) = match result {
        Ok(body) => (200, body),
        Err(error) => (403, error.to_string().into_bytes()),
    };
    tauri::http::Response::builder()
        .status(status)
        .header(
            "Content-Type",
            if status == 200 {
                "text/html; charset=utf-8"
            } else {
                "text/plain; charset=utf-8"
            },
        )
        .header("Cache-Control", "no-store")
        .header("X-Content-Type-Options", "nosniff")
        .header(
            "Content-Security-Policy",
            "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data:; connect-src 'none'; base-uri 'none'; form-action 'none'; frame-src 'none'; object-src 'none'",
        )
        .body(body)
        .expect("valid plugin settings response")
}
