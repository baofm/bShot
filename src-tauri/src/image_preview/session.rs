//! Persist committed pin images and native window state independently of history cleanup.
use crate::sync_ext::MutexExt;
use super::{controls::WindowState, shadow::PinShadow, PreviewState, MARGIN};
use crate::{
    capture_image::CapturedImage,
    screenshot::{document::Document, editor},
    state::AppState,
    storage, error::Result,
};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{
    collections::{HashMap, HashSet},
    path::Path,
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc, Weak,
    },
};
use tauri::{AppHandle, Emitter, Manager, PhysicalPosition, PhysicalSize, Webview};

type ImageWriteCache = HashMap<usize, (Weak<Vec<u8>>, String)>;

#[derive(Default)]
pub struct SessionState {
    started: AtomicBool,
    dirty: AtomicBool,
    stopping: AtomicBool,
    write: tokio::sync::Mutex<ImageWriteCache>,
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Entry {
    image: String,
    original: String,
    document: Document,
    position: [i32; 2],
    size: [u32; 2],
    expanded_size: Option<[u32; 2]>,
    hidden: bool,
    state: WindowState,
    shadow: PinShadow,
    opacity: f64,
}
#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Manifest {
    version: u32,
    entries: Vec<Entry>,
}
struct Snapshot {
    entry: Entry,
    image: Arc<Vec<u8>>,
    original: Arc<Vec<u8>>,
}

pub fn request(app: &AppHandle) {
    app.state::<SessionState>()
        .dirty
        .store(true, Ordering::Release);
}

fn snapshot(app: &AppHandle) -> Result<Vec<Snapshot>> {
    let state = app.state::<PreviewState>();
    let pins = state.0.lock_unpoisoned();
    if pins.len() > 100 {
        return Err("贴图恢复最多保存 100 张，请关闭部分贴图后重试".into());
    }
    let mut snapshots = Vec::new();
    for (label, pin) in pins.iter() {
        let Some(window) = app.get_window(label) else {
            continue;
        };
        let position = window.outer_position().map_err(crate::error::Error::io)?;
        let size = window.inner_size().map_err(crate::error::Error::io)?;
        let (original, document) = editor::pin_snapshot(app, label)?;
        snapshots.push(Snapshot {
            entry: Entry {
                image: String::new(),
                original: String::new(),
                document,
                position: [position.x, position.y],
                size: [size.width, size.height],
                expanded_size: pin.expanded_size.map(|s| [s.width, s.height]),
                hidden: pin.hidden,
                state: pin.window_state.clone(),
                shadow: pin.shadow.clone(),
                opacity: pin.opacity,
            },
            image: pin.image.png.clone(),
            original: original.png.clone(),
        });
    }
    Ok(snapshots)
}

fn image_name(bytes: &Arc<Vec<u8>>, cache: &mut HashMap<usize, (Weak<Vec<u8>>, String)>) -> String {
    let key = Arc::as_ptr(bytes) as usize;
    if let Some((weak, name)) = cache.get(&key)
        && weak.upgrade().is_some_and(|old| Arc::ptr_eq(&old, bytes)) {
            return name.clone();
        }
    let name = format!("{:x}.png", Sha256::digest(bytes.as_slice()));
    cache.insert(key, (Arc::downgrade(bytes), name.clone()));
    name
}
fn valid_name(name: &str) -> bool {
    name.strip_suffix(".png")
        .is_some_and(|stem| stem.len() == 64 && stem.bytes().all(|b| b.is_ascii_hexdigit()))
}
fn cleanup(root: &Path, keep: &HashSet<String>) -> Result<()> {
    if !root.exists() {
        return Ok(());
    }
    for item in std::fs::read_dir(root).map_err(crate::error::Error::io)? {
        let item = item.map_err(crate::error::Error::io)?;
        let name = item.file_name().to_string_lossy().into_owned();
        if valid_name(&name) && !keep.contains(&name) {
            std::fs::remove_file(item.path()).map_err(crate::error::Error::io)?;
        }
    }
    Ok(())
}

pub async fn flush(app: &AppHandle) -> Result<()> {
    let state = app.state::<SessionState>();
    let mut cache = state.write.lock().await;
    let root = app.state::<AppState>().data_dir.join("pin-session");
    if !app
        .state::<AppState>()
        .settings
        .lock_unpoisoned()
        .restore_pins
    {
        match std::fs::remove_file(root.join("session.json")) {
            Ok(()) => {}
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
            Err(e) => return Err(crate::error::Error::io(e)),
        }
        cleanup(&root, &HashSet::new())?;
        cache.clear();
        return Ok(());
    }
    let snapshots = super::visibility::on_main(app, snapshot).await?;
    // Hashing and file I/O run on the async worker, never the window thread.
    std::fs::create_dir_all(&root).map_err(crate::error::Error::io)?;
    let mut images = HashMap::new();
    let mut entries = Vec::new();
    for mut snapshot in snapshots {
        snapshot.entry.image = image_name(&snapshot.image, &mut cache);
        snapshot.entry.original = image_name(&snapshot.original, &mut cache);
        images.insert(snapshot.entry.image.clone(), snapshot.image);
        images.insert(snapshot.entry.original.clone(), snapshot.original);
        entries.push(snapshot.entry);
    }
    if images.values().map(|bytes| bytes.len()).sum::<usize>() > 256 * 1024 * 1024 {
        return Err("贴图恢复数据超过 256 MiB，请关闭部分贴图后重试".into());
    }
    for (name, bytes) in &images {
        if !root.join(name).exists() {
            storage::atomic_write(&root.join(name), bytes)?;
        }
    }
    storage::atomic_write(
        &root.join("session.json"),
        &serde_json::to_vec(&Manifest {
            version: 1,
            entries,
        })
        .map_err(crate::error::Error::io)?,
    )?;
    cleanup(&root, &images.into_keys().collect())?;
    cache.retain(|_, (weak, _)| weak.strong_count() > 0);
    Ok(())
}

fn read_image(root: &Path, name: &str) -> Result<Arc<CapturedImage>> {
    if !valid_name(name) {
        return Err("贴图恢复图片路径无效".into());
    }
    let path = root.join(name);
    if std::fs::metadata(&path).map_err(crate::error::Error::io)?.len() > 32 * 1024 * 1024 {
        return Err("贴图恢复图片过大".into());
    }
    let bytes = std::fs::read(path).map_err(crate::error::Error::io)?;
    if format!("{:x}.png", Sha256::digest(&bytes)) != name {
        return Err("贴图恢复图片校验失败".into());
    }
    CapturedImage::from_png(bytes)
        .map(Arc::new)

}

async fn restore(app: &AppHandle) -> Result<()> {
    if !app
        .state::<AppState>()
        .settings
        .lock_unpoisoned()
        .restore_pins
    {
        return Ok(());
    }
    let root = app.state::<AppState>().data_dir.join("pin-session");
    let path = root.join("session.json");
    if !path.exists() {
        return Ok(());
    }
    if std::fs::metadata(&path).map_err(crate::error::Error::io)?.len() > 16 * 1024 * 1024 {
        return Err("贴图恢复清单过大".into());
    }
    let manifest: Manifest =
        serde_json::from_slice(&std::fs::read(path).map_err(crate::error::Error::io)?)
            .map_err(crate::error::Error::io)?;
    if manifest.version != 1 || manifest.entries.len() > 100 {
        return Err("贴图恢复清单格式不支持".into());
    }
    let mut errors = Vec::new();
    for entry in manifest.entries {
        let prepared = (|| -> Result<_> {
            entry.shadow.validate()?;
            for size in std::iter::once(entry.size).chain(entry.expanded_size) {
                if size.iter().any(|n| *n <= 2 * MARGIN || *n > 80000) {
                    return Err("贴图恢复窗口尺寸无效".into());
                }
            }
            if !entry.opacity.is_finite()
                || !(0.2..=1.0).contains(&entry.opacity)
                || entry.state.collapsed != entry.expanded_size.is_some()
            {
                return Err("贴图恢复窗口状态无效".into());
            }
            let image = read_image(&root, &entry.image)?;
            let original = if entry.image == entry.original {
                image.clone()
            } else {
                read_image(&root, &entry.original)?
            };
            entry
                .document
                .validate(original.summary.width, original.summary.height)?;
            Ok((image, original))
        })();
        let result = match prepared {
            Err(error) => Err(error),
            Ok((image, original)) => {
                super::visibility::on_main(app, move |app| {
                    let label = super::open_at(app, image, original, entry.document, None)?;
                    let window = app.get_window(&label).ok_or("贴图恢复窗口已关闭")?;
                    let result = (|| -> Result<()> {
                        let mut position = entry.position;
                        let monitors = window.available_monitors().map_err(crate::error::Error::io)?;
                        let visible = monitors.iter().any(|m| {
                            let a = m.work_area();
                            position[0] as i64 + entry.size[0] as i64 - MARGIN as i64
                                > a.position.x as i64
                                && position[1] as i64 + entry.size[1] as i64 - MARGIN as i64
                                    > a.position.y as i64
                                && (position[0] as i64 + MARGIN as i64)
                                    < a.position.x as i64 + a.size.width as i64
                                && (position[1] as i64 + MARGIN as i64)
                                    < a.position.y as i64 + a.size.height as i64
                        });
                        if !visible
                            && let Some(m) = monitors.first() {
                                position = [m.work_area().position.x, m.work_area().position.y]
                            }
                        {
                            let state = app.state::<PreviewState>();
                            let mut pins = state.0.lock_unpoisoned();
                            let pin = pins.get_mut(&label).ok_or("贴图已关闭")?;
                            pin.hidden = entry.hidden;
                            pin.window_state = entry.state.clone();
                            pin.opacity = entry.opacity;
                            pin.shadow = entry.shadow;
                            pin.expanded_size =
                                entry.expanded_size.map(|s| PhysicalSize::new(s[0], s[1]));
                        }
                        window
                            .set_size(PhysicalSize::new(entry.size[0], entry.size[1]))
                            .map_err(crate::error::Error::io)?;
                        window
                            .set_position(PhysicalPosition::new(position[0], position[1]))
                            .map_err(crate::error::Error::io)?;
                        window
                            .set_resizable(!entry.state.locked && !entry.state.collapsed)
                            .map_err(crate::error::Error::io)?;
                        window
                            .set_ignore_cursor_events(entry.state.click_through)
                            .map_err(crate::error::Error::io)?;
                        Ok(())
                    })();
                    if result.is_err() {
                        let _ = window.destroy();
                    }
                    result
                })
                .await
            }
        };
        if let Err(error) = result {
            errors.push(error.to_string())
        }
    }
    if errors.is_empty() {
        Ok(())
    } else {
        Err(format!(
            "{} 张贴图未能恢复：{}",
            errors.len(),
            errors.join("；")
        ).into())
    }
}

pub fn start(app: &AppHandle) {
    if app
        .state::<SessionState>()
        .started
        .swap(true, Ordering::AcqRel)
    {
        return;
    }
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        {
            let state = app.state::<SessionState>();
            let _guard = state.write.lock().await;
            if let Err(error) = restore(&app).await {
                let _ = app.emit_to("main", "input-error", error);
            }
        }
        request(&app);
        loop {
            tokio::time::sleep(std::time::Duration::from_secs(1)).await;
            let state = app.state::<SessionState>();
            if state.stopping.load(Ordering::Acquire) {
                continue;
            }
            if state.dirty.swap(false, Ordering::AcqRel)
                && let Err(error) = flush(&app).await {
                    let _ = app.emit_to(
                        "main",
                        "input-error",
                        format!("贴图恢复数据保存失败：{error}"),
                    );
                }
        }
    });
}
pub async fn shutdown(app: &AppHandle) -> Result<()> {
    app.state::<SessionState>()
        .stopping
        .store(true, Ordering::Release);
    let result = flush(app).await;
    if result.is_err() {
        app.state::<SessionState>()
            .stopping
            .store(false, Ordering::Release);
    }
    result
}

#[tauri::command]
pub fn pin_opacity(app: AppHandle, webview: Webview, value: Option<f64>) -> Result<f64> {
    let state = app.state::<PreviewState>();
    let mut pins = state.0.lock_unpoisoned();
    let pin = pins.get_mut(webview.label()).ok_or("贴图已关闭")?;
    if let Some(value) = value {
        if !value.is_finite() || !(0.2..=1.0).contains(&value) {
            return Err("透明度无效".into());
        }
        pin.opacity = value;
        request(&app)
    }
    Ok(pin.opacity)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn rejects_paths_and_damaged_images() {
        assert!(!valid_name("../outside.png"));
        assert!(!valid_name(&format!("{}.png", "g".repeat(64))));
        let root = tempfile::tempdir().unwrap();
        let name = format!("{}.png", "a".repeat(64));
        std::fs::write(root.path().join(&name), b"damaged").unwrap();
        assert!(read_image(root.path(), &name).is_err());
    }
}
