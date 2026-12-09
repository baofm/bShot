use crate::sync_ext::MutexExt;
use super::{
    model::{Frame, InputEvent, Region},
    session, Result,
};
use serde::Serialize;
use tauri::{AppHandle, Webview};

#[derive(Serialize)]
pub struct PreviewFrame {
    index: usize,
    #[serde(flatten)]
    frame: Frame,
}
#[derive(Serialize)]
pub struct Chunk {
    id: String,
    epoch: u64,
    region: Region,
    fps: u32,
    duration: f64,
    start: f64,
    end: f64,
    frames: Vec<PreviewFrame>,
    events: Vec<InputEvent>,
}
// Read a bounded time window. Long recordings never send the entire timeline or
// all key events to the renderer; this also keeps seeking independent of length.
#[tauri::command]
pub fn recording_preview_chunk(app: AppHandle, webview: Webview, time: f64) -> Result<Chunk> {
    let s = session(&app, &webview)?;
    let d = s.data.lock_unpoisoned();
    if !matches!(d.phase.as_str(), "playback" | "exporting") || d.frames.is_empty() {
        return Err("回放尚未准备好".into());
    }
    if !time.is_finite() || time < 0. || time > d.duration {
        return Err("播放位置无效".into());
    }
    let first = super::model::frame_at(&d.frames, time);
    let last = d
        .frames
        .partition_point(|f| f.time <= time + 4.)
        .max(first + 1);
    let end = d.frames.get(last).map_or(d.duration, |f| f.time);
    let start = d.frames[first].time.min(time);
    let from = d
        .events
        .partition_point(|e| e.time() < (start - 1.4).max(0.));
    let to = d.events.partition_point(|e| e.time() <= end);
    Ok(Chunk {
        id: s.id.clone(),
        epoch: d.epoch,
        region: s.region,
        fps: d.options.fps,
        duration: d.duration,
        start,
        end,
        frames: d.frames[first..last]
            .iter()
            .enumerate()
            .map(|(offset, f)| PreviewFrame {
                index: first + offset,
                frame: f.clone(),
            })
            .collect(),
        events: d.events[from..to].to_vec(),
    })
}
#[tauri::command]
pub async fn recording_source_frame(
    app: AppHandle,
    webview: Webview,
    id: String,
    epoch: u64,
    index: usize,
) -> Result<tauri::ipc::Response> {
    let s = session(&app, &webview)?;
    {
        let d = s.data.lock_unpoisoned();
        if id != s.id
            || epoch != d.epoch
            || !matches!(d.phase.as_str(), "playback" | "exporting")
            || index >= d.frames.len()
        {
            return Err("回放画面已失效".into());
        }
    }
    tauri::async_runtime::spawn_blocking(move || {
        let bytes = std::fs::read(s.frame_path(index)).map_err(crate::error::Error::io)?;
        if s.cancel.load(std::sync::atomic::Ordering::Acquire)
            || s.data.lock_unpoisoned().epoch != epoch
        {
            return Err("回放画面已失效".into());
        }
        Ok(tauri::ipc::Response::new(bytes))
    })
    .await
    .map_err(crate::error::Error::io)?
}
