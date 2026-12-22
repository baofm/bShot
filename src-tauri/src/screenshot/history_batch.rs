use crate::sync_ext::MutexExt;
use super::{editor::ScreenshotState, history};
use crate::{state::AppState, error::Result};
use std::{
    collections::HashSet,
    io::Write,
    path::{Path, PathBuf},
};
use tauri::{AppHandle, Emitter, Manager, Webview};

pub(crate) fn write_unique(directory: &Path, name: &str, bytes: &[u8]) -> Result<PathBuf> {
    let name = Path::new(name);
    if name.components().count() != 1 {
        return Err("导出文件名无效".into());
    }
    let stem = name
        .file_stem()
        .and_then(|s| s.to_str())
        .ok_or("导出文件名无效")?;
    let extension = name.extension().and_then(|s| s.to_str()).unwrap_or("png");
    let mut file = tempfile::NamedTempFile::new_in(directory).map_err(crate::error::Error::io)?;
    file.write_all(bytes).map_err(crate::error::Error::io)?;
    file.as_file().sync_all().map_err(crate::error::Error::io)?;
    for index in 0..10000 {
        let target = directory.join(if index == 0 {
            name.to_string_lossy().into_owned()
        } else {
            format!("{stem} ({index}).{extension}")
        });
        match file.persist_noclobber(&target) {
            Ok(_) => return Ok(target),
            Err(error) if error.error.kind() == std::io::ErrorKind::AlreadyExists => {
                file = error.file
            }
            Err(error) => return Err(crate::error::Error::io(error.error)),
        }
    }
    Err("同名文件过多，请更换导出目录或命名规则".into())
}

#[tauri::command]
pub async fn screenshot_history_batch(
    app: AppHandle,
    webview: Webview,
    action: String,
    ids: Vec<String>,
) -> Result<serde_json::Value> {
    if webview.label() != "screenshot-history" {
        return Err("仅截图历史窗口可批量操作".into());
    }
    if !["export", "delete"].contains(&action.as_str()) || ids.is_empty() || ids.len() > 1000 {
        return Err("批量操作应选择 1–1000 张截图".into());
    }
    let mut seen = HashSet::new();
    let root = app.state::<AppState>().data_dir.join("screenshots");
    for id in &ids {
        history::path(&root, id)?;
        if !seen.insert(id.clone()) {
            return Err("批量选择包含重复记录".into());
        }
    }
    let directory = if action == "export" {
        let settings = app
            .state::<AppState>()
            .settings
            .lock()
            .unwrap()
            .save
            .clone();
        let mut dialog = rfd::AsyncFileDialog::new()
            .set_parent(&webview.window())
            .set_title("选择批量导出目录");
        if let Some(directory) = settings.existing_directory() {
            dialog = dialog.set_directory(directory)
        }
        let Some(folder) = dialog.pick_folder().await else {
            return Ok(serde_json::json!({"cancelled":true}));
        };
        Some(folder.path().to_path_buf())
    } else {
        None
    };
    tauri::async_runtime::spawn_blocking(move||{
        let mut completed=0;let mut errors=Vec::new();let mut files=Vec::new();
        for (index,id) in ids.iter().enumerate(){
            if app.get_webview_window(webview.label()).is_none(){break}
            let result=(||->Result<()> {
                let state=app.state::<ScreenshotState>();let _guard=state.history_mutation.lock_unpoisoned();
                if action=="delete"{return history::remove(&root,id)}
                let (_,bytes)=history::read(&root,id,"rendered")?;
                drop(_guard);
                let (width,height)=image::ImageReader::new(std::io::Cursor::new(&bytes)).with_guessed_format().map_err(crate::error::Error::io)?.into_dimensions().map_err(crate::error::Error::io)?;
                let name=app.state::<AppState>().settings.lock_unpoisoned().save.file_name(width,height,"png")?;
                let target=write_unique(directory.as_ref().unwrap(),&name,&bytes)?;
                files.push(target.to_string_lossy().into_owned());Ok(())
            })();
            match result{Ok(())=>completed+=1,Err(message)=>errors.push(serde_json::json!({"id":id,"message":message}))}
            let _=app.emit_to(webview.label(),"history-batch-progress",serde_json::json!({"done":index+1,"total":ids.len()}));
        }
        Ok(serde_json::json!({"cancelled":false,"completed":completed,"errors":errors,"files":files,"directory":directory.map(|p|p.to_string_lossy().into_owned())}))
    }).await.map_err(crate::error::Error::io)?
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn batch_export_never_overwrites_and_does_not_leave_partial_files() {
        let root = tempfile::tempdir().unwrap();
        let one = write_unique(root.path(), "image.png", b"one").unwrap();
        let two = write_unique(root.path(), "image.png", b"two").unwrap();
        assert_ne!(one, two);
        assert_eq!(std::fs::read(one).unwrap(), b"one");
        assert_eq!(std::fs::read(two).unwrap(), b"two");
        assert!(write_unique(root.path(), "../escape.png", b"x").is_err());
        assert_eq!(std::fs::read_dir(root.path()).unwrap().count(), 2);
    }
}
