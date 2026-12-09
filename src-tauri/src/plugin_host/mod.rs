//! Shared filesystem host for executable plugins. Domain modules retain their
//! protocol validation, execution/cancellation and settings policy.
mod package;
pub(crate) mod settings_window;
pub(crate) use package::*;

use crate::{error::Result, storage};
use serde::{Deserialize, Serialize};
use std::{
    collections::HashSet,
    fs,
    path::{Path, PathBuf},
};

#[derive(Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct Config {
    pub active: Option<String>,
}

pub(crate) struct Host<'a> {
    pub root: &'a Path,
    pub builtin: &'a [&'a str],
    pub kind: &'a str,
}

impl Host<'_> {
    pub fn config(&self) -> Result<Config> {
        let path = self.root.join("settings.json");
        match fs::read(&path) {
            Ok(bytes) => serde_json::from_slice(&bytes).map_err(|_| {
                crate::error::Error::io(format!("{}配置无效，请检查 {}", self.kind, path.display()))
            }),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(Config::default()),
            Err(e) => Err(crate::error::Error::io(e)),
        }
    }

    pub fn select(&self, active: Option<String>) -> Result<()> {
        storage::atomic_write(
            &self.root.join("settings.json"),
            &serde_json::to_vec(&Config { active }).map_err(crate::error::Error::io)?,
        )
    }

    pub fn directory(&self, id: &str) -> Result<PathBuf> {
        if !valid_id(id) {
            return Err(format!("{}插件标识无效", self.kind).into());
        }
        let parent_path = self.root.join(if self.builtin.contains(&id) {
            "builtin"
        } else {
            "plugins"
        });
        let path = parent_path.join(id);
        // Reject links (including dangling links) before canonicalizing.
        match fs::symlink_metadata(&path) {
            Ok(metadata) => {
                if metadata.file_type().is_symlink() || !metadata.is_dir() {
                    return Err(format!("{}插件目录不合法", self.kind).into());
                }
                #[cfg(windows)]
                {
                    use std::os::windows::fs::MetadataExt;
                    if metadata.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT != 0 {
                        return Err(format!("{}插件目录不能是链接或联接目录", self.kind).into());
                    }
                }
                let parent = fs::canonicalize(&parent_path).map_err(crate::error::Error::io)?;
                let canonical = fs::canonicalize(&path).map_err(crate::error::Error::io)?;
                if canonical.parent() != Some(parent.as_path())
                    || canonical.file_name() != path.file_name()
                {
                    return Err(format!("{}插件目录不合法", self.kind).into());
                }
            }
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => (),
            Err(e) => return Err(crate::error::Error::io(e)),
        }
        Ok(path)
    }

    pub fn ids(&self) -> Result<Vec<String>> {
        let mut ids = Vec::new();
        for id in self.builtin {
            if self
                .directory(id)?
                .try_exists()
                .map_err(crate::error::Error::io)?
            {
                ids.push((*id).to_owned());
            }
        }
        for entry in fs::read_dir(self.root.join("plugins")).map_err(crate::error::Error::io)? {
            let id = entry
                .map_err(crate::error::Error::io)?
                .file_name()
                .to_string_lossy()
                .into_owned();
            if valid_id(&id) && !self.builtin.contains(&id.as_str()) {
                ids.push(id);
            }
        }
        Ok(ids)
    }

    pub fn install<M: Serialize>(
        &self,
        source: &Path,
        id: &str,
        files: &[String],
        manifest: &M,
        validate: impl FnOnce(&Path) -> Result<M>,
    ) -> Result<()> {
        if self.builtin.contains(&id) {
            return Err(format!("内置{}插件随 bShot 更新，无需单独安装", self.kind).into());
        }
        let destination = self.directory(id)?;
        if destination.exists() {
            return Err("该插件已安装；更新前请先卸载旧版本".into());
        }
        let stage =
            tempfile::tempdir_in(self.root.join("plugins")).map_err(crate::error::Error::io)?;
        for file in files {
            let from = checked_file(source, file)?;
            let to = stage.path().join(file);
            fs::create_dir_all(to.parent().ok_or("插件文件路径无效")?)
                .map_err(crate::error::Error::io)?;
            fs::copy(from, to).map_err(crate::error::Error::io)?;
        }
        fs::write(
            stage.path().join("plugin.json"),
            serde_json::to_vec_pretty(manifest).map_err(crate::error::Error::io)?,
        )
        .map_err(crate::error::Error::io)?;
        validate(stage.path())?;
        fs::rename(stage.path(), &destination).map_err(crate::error::Error::io)?;
        let _ = stage.keep();
        Ok(())
    }

    // Domain code clears the selected engine before removing its files.
    pub fn remove_files(
        &self,
        id: &str,
        discard_settings: impl FnOnce() -> Result<()>,
    ) -> Result<()> {
        if self.builtin.contains(&id) {
            return Err(format!("内置{}插件不能卸载", self.kind).into());
        }
        fs::remove_dir_all(self.directory(id)?).map_err(crate::error::Error::io)?;
        discard_settings()?;
        match fs::remove_file(self.root.join("plugin-settings").join(format!("{id}.json"))) {
            Ok(()) => Ok(()),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(()),
            Err(e) => Err(crate::error::Error::io(e)),
        }
    }
}

pub(crate) fn validate_identity(id: &str, name: &str, version: &str, platform: &str) -> Result<()> {
    if !valid_id(id)
        || name.trim().is_empty()
        || name.len() > 200
        || version.is_empty()
        || version.len() > 80
    {
        return Err("插件标识、名称或版本无效".into());
    }
    let local = format!("{}-{}", std::env::consts::OS, std::env::consts::ARCH);
    if platform != local {
        return Err(format!("插件适用于 {platform}，本机需要 {local}").into());
    }
    Ok(())
}

pub(crate) fn validate_files(
    directory: &Path,
    files: &[String],
    executable: &str,
    kind: &str,
) -> Result<()> {
    if files.is_empty() || files.len() > 128 || !files.iter().any(|file| file == executable) {
        return Err("插件文件清单无效或缺少可执行程序".into());
    }
    let mut names = HashSet::new();
    let mut total = 0u64;
    for file in files {
        if file.eq_ignore_ascii_case("plugin.json") || !names.insert(file.to_lowercase()) {
            return Err("插件文件清单包含重复或保留名称".into());
        }
        total = total.saturating_add(
            fs::metadata(checked_file(directory, file)?)
                .map_err(crate::error::Error::io)?
                .len(),
        );
        if total > 1024 * 1024 * 1024 {
            return Err(format!("{kind}插件最多 1 GiB").into());
        }
    }
    Ok(())
}

pub(crate) fn validate_settings_page(directory: &Path, files: &[String], page: &str) -> Result<()> {
    if !files.iter().any(|file| file == page) || !page.ends_with(".html") {
        return Err("插件设置页必须是文件清单中的 HTML 文件".into());
    }
    String::from_utf8(read_limited(&checked_file(directory, page)?, 512 * 1024)?)
        .map_err(|_| "插件设置页必须使用 UTF-8 编码")?;
    Ok(())
}

#[cfg(test)]
mod tests;
