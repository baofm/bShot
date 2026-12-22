use crate::sync_ext::MutexExt;
pub mod annotation;
mod effects;
mod encoder;
#[cfg(windows)]
mod input;
mod model;
mod placement;
pub mod playback;
pub mod audio;
#[cfg(windows)]
mod jpeg;
#[cfg(windows)]
mod capture;
#[cfg(windows)]
mod writer;
#[cfg(target_os = "macos")]
mod macos;
#[cfg(all(target_os = "macos", feature = "desktop-review"))]
mod review;
#[cfg(all(target_os = "macos", feature = "desktop-review"))]
pub(crate) use review::{review, review_startup_stop};
use model::{Clock, Edit, Frame, InputEvent, Options, Region};
use serde::Serialize;
use std::{
    path::PathBuf,
    sync::{
        Arc, Mutex,
        atomic::{AtomicBool, Ordering},
    },
    time::{Duration, Instant},
};
use tauri::{AppHandle, Manager, Webview, WebviewUrl, WebviewWindowBuilder};
use crate::error::Result;

fn recording_temp_root(data_dir: &std::path::Path) -> PathBuf {
    data_dir.join("recording-tmp")
}

pub fn cleanup_stale_temp_dirs(data_dir: &std::path::Path) {
    let root = recording_temp_root(data_dir);
    let Ok(entries) = std::fs::read_dir(&root) else {
        return;
    };
    for entry in entries.flatten() {
        let path = entry.path();
        let Some(name) = path.file_name().and_then(|value| value.to_str()) else {
            continue;
        };
        if name.starts_with("bshot-recording-") && path.is_dir() {
            let _ = std::fs::remove_dir_all(&path);
        }
    }
}

#[derive(Default)]
pub struct Recording {
    session: Mutex<Option<Arc<Session>>>,
    windows: Mutex<()>,
    preparing: AtomicBool,
    activated: tokio::sync::Notify,
}
pub(crate) fn has_session(app: &AppHandle) -> bool {
    let state = app.state::<Recording>();
    state.preparing.load(Ordering::Acquire) || state.session.lock_unpoisoned().is_some()
}
struct Session {
    id: String,
    region: Region,
    directory: tempfile::TempDir,
    layer: Mutex<annotation::Layer>,
    ready: AtomicBool,
    data: Mutex<Data>,
    cancel: AtomicBool,
    cancel_export: AtomicBool,
    record_keys: AtomicBool,
}
struct Data {
    phase: String,
    options: Options,
    clock: Option<Clock>,
    frames: Vec<Frame>,
    events: Vec<InputEvent>,
    duration: f64,
    countdown: u32,
    progress: f64,
    error: Option<String>,
    saved: Option<String>,
    bytes: u64,
    epoch: u64,
    audio: bool,
}
impl Session {
    fn frame_path(&self, index: usize) -> PathBuf {
        self.directory.path().join(format!("{index:08}.jpg"))
    }
    fn audio_path(&self) -> PathBuf { self.directory.path().join("audio.f32") }
}
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Status {
    id: String,
    phase: String,
    region: Region,
    options: Options,
    duration: f64,
    frames: usize,
    countdown: u32,
    progress: f64,
    error: Option<String>,
    saved: Option<String>,
    audio: bool,
}
fn status(s: &Session) -> Status {
    let d = s.data.lock_unpoisoned();
    Status {
        id: s.id.clone(),
        phase: d.phase.clone(),
        region: s.region,
        options: d.options.clone(),
        duration: if matches!(d.phase.as_str(), "recording" | "paused") {
            d.clock.as_ref().map_or(d.duration, |c| c.elapsed())
        } else {
            d.duration
        },
        frames: d.frames.len(),
        countdown: d.countdown,
        progress: d.progress,
        error: d.error.clone(),
        saved: d.saved.clone(),
        audio: d.audio,
    }
}
fn session(app: &AppHandle, webview: &Webview) -> Result<Arc<Session>> {
    if webview.label() != "recording" {
        return Err("录屏操作来源无效".into());
    }
    app.state::<Recording>()
        .session
        .lock()
        .unwrap()
        .clone()
        .ok_or("录屏会话已结束".into())
}
pub fn active(app: &AppHandle) -> bool {
    app.state::<Recording>().session.lock_unpoisoned().is_some()
}
fn exclude(window: &tauri::WebviewWindow) -> Result<()> {
    #[cfg(not(windows))]
    let _ = window;
    #[cfg(windows)]
    unsafe {
        use windows::Win32::{
            Foundation::HWND,
            UI::WindowsAndMessaging::{SetWindowDisplayAffinity, WDA_EXCLUDEFROMCAPTURE},
        };
        SetWindowDisplayAffinity(
            HWND(window.hwnd().map_err(crate::error::Error::io)?.0),
            WDA_EXCLUDEFROMCAPTURE,
        )
        .map_err(|e| crate::error::Error::io(format!("无法隐藏录屏控件：{e}")))?;
    }
    Ok(())
}
pub async fn open(app: &AppHandle, value: &serde_json::Value) -> Result<()> {
    if !crate::platform::capabilities().recording { return Err("macOS 录屏尚未开放".into()); }
    if active(app) {
        return Err("已有录屏会话，请先关闭或导出当前录制".into());
    }
    let region: Region = serde_json::from_value(value.clone()).map_err(crate::error::Error::io)?;
    region.validate()?;
    let handle = app.clone();
    tauri::async_runtime::spawn_blocking(move || prepare_windows(&handle, false))
        .await
        .map_err(crate::error::Error::io)??;
    let temp_root = recording_temp_root(&app.state::<crate::state::AppState>().data_dir);
    std::fs::create_dir_all(&temp_root).map_err(crate::error::Error::io)?;
    let directory = tempfile::Builder::new()
        .prefix("bshot-recording-")
        .tempdir_in(&temp_root)
        .map_err(crate::error::Error::io)?;
    let s = Arc::new(Session {
        id: uuid::Uuid::new_v4().to_string(),
        region,
        directory,
        layer: Mutex::new(annotation::Layer::default()),
        ready: AtomicBool::new(false),
        data: Mutex::new(Data {
            phase: "ready".into(),
            options: Options::default(),
            clock: None,
            frames: vec![],
            events: vec![],
            duration: 0.,
            countdown: 0,
            progress: 0.,
            error: None,
            saved: None,
            bytes: 0,
            epoch: 0,
            audio: false,
        }),
        cancel: AtomicBool::new(false),
        cancel_export: AtomicBool::new(false),
        record_keys: AtomicBool::new(false),
    });
    *app.state::<Recording>().session.lock_unpoisoned() = Some(s.clone());
    let result = (|| {
        let border = app
            .get_webview_window("recording-border")
            .ok_or("绘制窗口尚未准备好")?;
        border
            .set_position(tauri::PhysicalPosition::new(region.x - 2, region.y - 2))
            .map_err(crate::error::Error::io)?;
        border
            .set_size(tauri::PhysicalSize::new(
                region.width + 4,
                region.height + 4,
            ))
            .map_err(crate::error::Error::io)?;
        border
            .set_ignore_cursor_events(true)
            .map_err(crate::error::Error::io)?;
        exclude(&border)?;
        #[cfg(target_os = "macos")]
        crate::platform::macos::capture_bounds(&border, [region.x,region.y,region.width as i32,region.height as i32],2)?;
        let window = app
            .get_webview_window("recording")
            .ok_or("录屏窗口尚未准备好")?;
        exclude(&window)?;
        placement::place(&window, region, 890., 61., false)?;
        crate::windows::set_webview_active(&border, true);
        crate::windows::set_webview_active(&window, true);
        s.ready.store(true, Ordering::Release);
        app.state::<Recording>().activated.notify_waiters();
        Ok(())
    })();
    if result.is_err() {
        close(app);
    }
    result
}
fn prepare_windows(app: &AppHandle, preloading: bool) -> Result<()> {
    let state = app.state::<Recording>();
    let _guard = state.windows.lock_unpoisoned();
    if preloading && !state.preparing.load(Ordering::Acquire) {
        return Ok(());
    }
    for label in ["recording-border", "recording"] {
        if app.get_webview_window(label).is_some() {
            continue;
        }
        let overlay = label == "recording-border";
        let builder = WebviewWindowBuilder::new(
            app,
            label,
            WebviewUrl::App(format!("index.html?window={label}").into()),
        )
        .title(if overlay {
            "录屏区域 · bShot"
        } else {
            "录屏 · bShot"
        })
        .inner_size(890., 61.)
        .decorations(false)
        .transparent(true)
        .shadow(false)
        .resizable(false)
        .always_on_top(true)
        .skip_taskbar(true)
        .focused(false)
        .visible(false);
        // Keep controls accessible even when a full-screen drawing layer takes focus.
        #[cfg(windows)]
        let builder = if !overlay {
            builder
                .owner(
                    &app.get_webview_window("recording-border")
                        .ok_or("绘制窗口尚未准备好")?,
                )
                .map_err(crate::error::Error::io)?
        } else {
            builder
        };
        let window = builder.build().map_err(crate::error::Error::io)?;
        #[cfg(target_os = "macos")]
        crate::platform::macos::configure_window(&window)?;
        crate::windows::set_webview_active(&window, false);
        exclude(&window)?;
        if overlay {
            window
                .set_ignore_cursor_events(true)
                .map_err(crate::error::Error::io)?;
        }
    }
    Ok(())
}
pub fn prepare(app: &AppHandle) {
    // Warm the controls while the user selects a region, not throughout idle.
    app.state::<Recording>().preparing.store(true, Ordering::Release);
    let app = app.clone();
    tauri::async_runtime::spawn_blocking(move || {
        if let Err(error) = prepare_windows(&app, true) {
            crate::host_error!("录屏预加载失败：{error}");
        }
    });
}

pub async fn release_prepared(app: &AppHandle) {
    app.state::<Recording>().preparing.store(false, Ordering::Release);
    let app = app.clone();
    let _ = tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<Recording>();
        // Wait for an in-flight warmup; a cancelled selection must not leave
        // windows behind, including when creation has not started yet.
        let _guard = state.windows.lock_unpoisoned();
        if state.session.lock_unpoisoned().is_none() {
            for label in ["recording", "recording-border"] {
                if let Some(window) = app.get_webview_window(label) {
                    let _ = window.destroy();
                }
            }
            state.activated.notify_waiters();
        }
    }).await;
}
#[tauri::command]
pub async fn recording_wait(app: AppHandle, webview: Webview) -> Result<Region> {
    if !["recording", "recording-border"].contains(&webview.label()) {
        return Err("录屏操作来源无效".into());
    }
    loop {
        let state = app.state::<Recording>();
        let activated = state.activated.notified();
        if let Some(s) = state.session.lock_unpoisoned().as_ref()
            && s.ready.load(Ordering::Acquire) {
                return Ok(s.region);
            }
        if app.get_webview_window(webview.label()).is_none() {
            return Err("录屏窗口已关闭".into());
        }
        activated.await;
    }
}
#[tauri::command]
pub fn recording_layout(app: AppHandle, webview: Webview, height: f64) -> Result<()> {
    let s = session(&app, &webview)?;
    if !height.is_finite() || !(48. ..=500.).contains(&height) {
        return Err("操作栏高度无效".into());
    }
    if matches!(
        s.data.lock_unpoisoned().phase.as_str(),
        "playback" | "exporting"
    ) {
        return Ok(());
    }
    let w = app
        .get_webview_window("recording")
        .ok_or("录屏窗口已关闭")?;
    placement::place(&w, s.region, 890., height, false)
}
pub fn close(app: &AppHandle) {
    if let Some(s) = app.state::<Recording>().session.lock_unpoisoned().take() {
        s.cancel.store(true, Ordering::Release);
        s.cancel_export.store(true, Ordering::Release);
    }
    for label in ["recording", "recording-border"] {
        if let Some(w) = app.get_webview_window(label) {
            let _ = w.destroy();
        }
    }
    app.state::<Recording>().activated.notify_waiters();
}
pub fn on_window_event(window: &tauri::Window, event: &tauri::WindowEvent) -> bool {
    if window.label() != "recording" && window.label() != "recording-border" {
        return false;
    }
    if let tauri::WindowEvent::CloseRequested { api, .. } = event {
        api.prevent_close();
        use tauri::Emitter;
        let _ = window.emit_to("recording", "recording-close-requested", ());
    }
    true
}
#[tauri::command]
pub fn recording_status(app: AppHandle, webview: Webview) -> Result<Status> {
    let session = session(&app, &webview)?;
    Ok(status(&session))
}
#[tauri::command]
pub async fn recording_action(
    app: AppHandle,
    webview: Webview,
    action: String,
    options: Option<Options>,
) -> Result<Status> {
    let s = session(&app, &webview)?;
    match action.as_str() {
        "show" => {
            let w = app
                .get_webview_window("recording")
                .ok_or("录屏窗口已关闭")?;
            w.show().map_err(crate::error::Error::io)?;
            crate::windows::focus(&w)?;
        }
        "start" => {
            let options = options.ok_or("缺少录制设置")?;
            options.validate()?;
            {
                let mut d = s.data.lock_unpoisoned();
                if d.phase != "ready" {
                    return Err("当前不能开始录制".into());
                }
                d.options = options.clone();
                d.phase = "countdown".into();
                d.countdown = options.delay;
                d.error = None;
            }
            s.record_keys.store(options.record_keys, Ordering::Release);
            let capture = s.clone();
            let app = app.clone();
            std::thread::spawn(move || {
                let result = capture_loop(&capture);
                if !capture.cancel.load(Ordering::Acquire) {
                    let mut d = capture.data.lock_unpoisoned();
                    if let Err(error) = result {
                        d.error = Some(error.to_string());
                    }
                    d.phase = if d.frames.is_empty() {
                        "ready"
                    } else {
                        "playback"
                    }
                    .into();
                    d.duration = d
                        .clock
                        .as_ref()
                        .map_or(d.duration, |clock| clock.elapsed())
                        .max(
                            d.frames
                                .last()
                                .map_or(0., |f| f.time + 1. / d.options.fps as f64),
                        );
                    d.clock = None;
                    drop(d);
                    let _ = show_playback(&app, &capture);
                }
            });
        }
        "pause" => {
            let mut d = s.data.lock_unpoisoned();
            if d.phase != "recording" {
                return Err("尚未开始录制".into());
            }
            d.clock.as_mut().ok_or("录制时钟未初始化")?.pause();
            d.epoch += 1;
            d.phase = "paused".into();
        }
        "resume" => {
            let mut d = s.data.lock_unpoisoned();
            if d.phase != "paused" {
                return Err("当前没有暂停".into());
            }
            d.clock.as_mut().ok_or("录制时钟未初始化")?.resume();
            d.epoch += 1;
            d.phase = "recording".into();
        }
        "stop" => {
            let mut d = s.data.lock_unpoisoned();
            if !matches!(d.phase.as_str(), "recording" | "paused" | "countdown") {
                return Err("当前没有正在进行的录制".into());
            }
            d.phase = "stopping".into();
            if let Some(clock) = &mut d.clock {
                clock.pause();
            }
        }
        "cancel-export" => {
            s.cancel_export.store(true, Ordering::Release);
        }
        "restart" => {
            {
                let mut d = s.data.lock_unpoisoned();
                if d.phase != "playback" {
                    return Err("当前不能重新录制".into());
                }
                for index in 0..d.frames.len() {
                    std::fs::remove_file(s.frame_path(index)).map_err(crate::error::Error::io)?;
                }
                d.frames.clear();
                d.epoch += 1;
                d.audio = false;
                if s.audio_path().exists() { std::fs::remove_file(s.audio_path()).map_err(crate::error::Error::io)?; }
                d.events.clear();
                d.duration = 0.;
                d.bytes = 0;
                d.error = None;
                d.saved = None;
                d.phase = "ready".into();
            }
            if let Some(w) = app.get_webview_window("recording-border") {
                crate::windows::set_webview_active(&w, true);
                let mut layer = s.layer.lock_unpoisoned();
                layer.generation += 1;
                layer.pixels = None;
                use tauri::Emitter;
                let _ = w.emit("recording-annotation-reset", layer.generation);
                let _ = w.set_ignore_cursor_events(true);
                let _ = w.show();
            }
            if let Some(w) = app.get_webview_window("recording") {
                let _ = w.set_decorations(false);
                let _ = w.set_resizable(false);
                let _ = w.set_skip_taskbar(true);
                placement::place(&w, s.region, 890., 61., false)?;
                let _ = w.set_always_on_top(true);
            }
        }
        "close" => {
            let result = status(&s);
            close(&app);
            return Ok(result);
        }
        _ => return Err("未知录屏操作".into()),
    }
    Ok(status(&s))
}
fn show_playback(app: &AppHandle, s: &Session) -> Result<()> {
    if app
        .state::<Recording>()
        .session
        .lock()
        .unwrap()
        .as_ref()
        .is_none_or(|current| current.id != s.id)
    {
        return Ok(());
    }
    if let Some(w) = app.get_webview_window("recording-border")
        && !s.data.lock_unpoisoned().frames.is_empty() {
            let _ = w.hide();
            crate::windows::set_webview_active(&w, false);
        }
    if let Some(w) = app.get_webview_window("recording") {
        if !s.data.lock_unpoisoned().frames.is_empty() {
            let _ = w.set_decorations(true);
            let _ = w.set_resizable(true);
            let _ = w.set_skip_taskbar(false);
            placement::place(&w, s.region, 1060., 760., true)?;
            w.set_always_on_top(false).map_err(crate::error::Error::io)?;
        }
        let _ = crate::windows::focus(&w);
    }
    Ok(())
}
fn capture_loop(s: &Arc<Session>) -> Result<()> {
    #[cfg(windows)]
    {
        audio::capture(s, || writer::run(s, |writer| capture_frames(s, writer)))
    }
    #[cfg(not(windows))]
    {
        capture_frames(s)
    }
}
fn capture_frames(s: &Arc<Session>, #[cfg(windows)] writer: &writer::Writer) -> Result<()> {
    #[cfg(windows)]
    let jpeg = jpeg::Encoder::new()?;
    #[cfg(windows)]
    let mut capture = capture::Capture::new(s.region)?;
    let (delay, fps) = {
        let d = s.data.lock_unpoisoned();
        (d.options.delay, d.options.fps)
    };
    let deadline = Instant::now() + Duration::from_secs(delay as u64);
    while Instant::now() < deadline {
        if s.cancel.load(Ordering::Acquire) || s.data.lock_unpoisoned().phase != "countdown" {
            return Ok(());
        }
        s.data.lock_unpoisoned().countdown = deadline
            .saturating_duration_since(Instant::now())
            .as_secs_f64()
            .ceil() as u32;
        std::thread::sleep(Duration::from_millis(25));
    }
    if s.cancel.load(Ordering::Acquire) || s.data.lock_unpoisoned().phase != "countdown" {
        return Ok(());
    }
    #[cfg(target_os = "macos")]
    let mut capture = macos::Capture::new(s)?;
    #[cfg(windows)]
    let _hooks = input::Hooks::start(s)?;
    {
        let mut d = s.data.lock_unpoisoned();
        // Native capture/permission setup can outlive a stop or close request.
        // Commit the transition under the same lock used by recording_action.
        // Returning here drops the initialized capture and releases its streams.
        if s.cancel.load(Ordering::Acquire) || d.phase != "countdown" {
            return Ok(());
        }
        d.clock = Some(Clock::new());
        d.phase = "recording".into();
        d.countdown = 0;
    }
    let period = Duration::from_secs_f64(1. / fps as f64);
    let mut next = Instant::now();
    loop {
        #[cfg(target_os = "macos")]
        capture.drain_audio(s)?;
        if s.cancel.load(Ordering::Acquire) {
            break;
        }
        let (phase, time, epoch) = {
            let d = s.data.lock_unpoisoned();
            (
                d.phase.clone(),
                d.clock.as_ref().unwrap().elapsed(),
                d.epoch,
            )
        };
        if !matches!(phase.as_str(), "recording" | "paused") {
            break;
        }
        if phase == "paused" {
            std::thread::sleep(Duration::from_millis(10));
            next = Instant::now();
            continue;
        }
        if time >= 3600. {
            return Err("已达到单次录制 60 分钟上限，已保留录制内容".into());
        }
        let region = s.region;
        // The visible annotation window is excluded from capture, so controls and
        // selection handles never leak into video; composite the clean raster once.
        let layer = s.layer.lock_unpoisoned().pixels.clone();
        #[cfg(windows)]
        let pixels = capture.frame(layer, &jpeg)?;
        #[cfg(windows)]
        let cursor = input::cursor(region);
        #[cfg(target_os = "macos")]
        let cursor = macos::cursor(region);
        #[cfg(windows)]
        writer.submit(pixels, time, cursor, epoch)?;
        #[cfg(not(windows))]
        {
            let index = s.data.lock_unpoisoned().frames.len();
            let Some(mut pixels) = capture.frame()? else {
                std::thread::sleep(Duration::from_millis(10));
                continue;
            };
            if let Some(layer) = layer {
                image::imageops::overlay(&mut pixels, &layer.pixels, layer.x.into(), layer.y.into());
            }
            let file = std::fs::File::create(s.frame_path(index)).map_err(crate::error::Error::io)?;
            let mut writer = std::io::BufWriter::new(file);
            image::codecs::jpeg::JpegEncoder::new_with_quality(&mut writer, 92)
                .encode_image(&image::DynamicImage::ImageRgba8(pixels))
                .map_err(crate::error::Error::io)?;
            use std::io::Write;
            writer.flush().map_err(crate::error::Error::io)?;
            drop(writer);
            let size = std::fs::metadata(s.frame_path(index))
                .map_err(crate::error::Error::io)?
                .len();
            {
                let mut d = s.data.lock_unpoisoned();
                if d.epoch != epoch {
                    drop(d);
                    let _ = std::fs::remove_file(s.frame_path(index));
                    continue;
                }
                d.frames.push(Frame { time, cursor });
                d.duration = time + 1. / fps as f64;
                d.bytes += size;
                if d.bytes > 4 * 1024 * 1024 * 1024 {
                    return Err("录制缓存已达到 4 GiB，已保留录制内容".into());
                }
            }
        }
        next += period;
        let now = Instant::now();
        if next > now {
            std::thread::sleep(next - now);
        } else {
            next = now;
        }
    }
    Ok(())
}
#[tauri::command]
pub async fn recording_frame(
    app: AppHandle,
    webview: Webview,
    time: f64,
    edit: Edit,
) -> Result<tauri::ipc::Response> {
    let s = session(&app, &webview)?;
    tauri::async_runtime::spawn_blocking(move || {
        let (frame, index, events) = {
            let d = s.data.lock_unpoisoned();
            if !matches!(d.phase.as_str(), "playback" | "exporting") || d.frames.is_empty() {
                return Err("回放尚未准备好".into());
            }
            edit.validate(d.duration)?;
            if !time.is_finite() || time < 0. || time > d.duration {
                return Err("播放位置无效".into());
            }
            let index = model::frame_at(&d.frames, time);
            let from = d
                .events
                .partition_point(|e| e.time() < (time - 1.4).max(edit.start));
            let to = d.events.partition_point(|e| e.time() <= time);
            (
                d.frames[index].clone(),
                index,
                d.events[from.min(to)..to].to_vec(),
            )
        };
        let mut pixels = image::open(s.frame_path(index))
            .map_err(crate::error::Error::io)?
            .into_rgba8();
        effects::render(&mut pixels, &frame, &events, time, &edit)?;
        let pixels = if pixels.width() > 1280 {
            image::imageops::resize(
                &pixels,
                1280,
                (pixels.height() as f64 * 1280. / pixels.width() as f64).round() as u32,
                image::imageops::FilterType::Triangle,
            )
        } else {
            pixels
        };
        crate::capture_image::encode_png_mode(&pixels, true)
            .map(tauri::ipc::Response::new)
            .map_err(crate::error::Error::io)
    })
    .await
    .map_err(crate::error::Error::io)?
}
#[tauri::command]
pub async fn recording_export(
    app: AppHandle,
    webview: Webview,
    edit: Edit,
    format: String,
    quality: u32,
) -> Result<Option<String>> {
    let s = session(&app, &webview)?;
    if !["gif", "webp", "mp4"].contains(&format.as_str()) || !(10..=100).contains(&quality) {
        return Err("导出格式或质量无效".into());
    }
    {
        let mut d = s.data.lock_unpoisoned();
        if d.phase != "playback" {
            return Err("当前不能导出".into());
        }
        edit.validate(d.duration)?;
        d.phase = "exporting".into();
        d.progress = 0.;
        d.error = None;
    }
    s.cancel_export.store(false, Ordering::Release);
    let window = app
        .get_webview_window("recording")
        .ok_or("录屏窗口已关闭")?;
    let save = app
        .state::<crate::state::AppState>()
        .settings
        .lock_unpoisoned()
        .save
        .clone();
    let mut dialog = rfd::AsyncFileDialog::new()
        .set_parent(&window)
        .add_filter(format.to_uppercase(), &[&format])
        .set_file_name(format!(
            "bShot_{}.{}",
            chrono::Local::now().format("%Y-%m-%d_%H-%M-%S"),
            format
        ));
    if let Some(directory) = save.existing_directory() {
        dialog = dialog.set_directory(directory);
    }
    let path = dialog.save_file().await;
    let Some(path) = path else {
        s.data.lock_unpoisoned().phase = "playback".into();
        return Ok(None);
    };
    let mut target = path.path().to_path_buf();
    if target.extension().is_none() {
        target.set_extension(&format);
    }
    let saved = target.to_string_lossy().to_string();
    let task = s.clone();
    let app_dir = app.state::<crate::state::AppState>().data_dir.clone();
    let result = tauri::async_runtime::spawn_blocking(move || {
        let started=Instant::now();
        let executable = encoder::executable(&app_dir)?;
        if std::env::var_os("BSHOT_EXPORT_TIMINGS").is_some() {
            eprintln!("recording-export prepare_ms={}",started.elapsed().as_millis());
        }
        if task.cancel_export.load(Ordering::Acquire) {
            return Err("已取消导出".into());
        }
        encoder::export(&task, &executable, &edit, &format, quality, &target)
    })
    .await
    .map_err(crate::error::Error::io)
    .and_then(|r| r);
    {
        let mut d = s.data.lock_unpoisoned();
        d.phase = "playback".into();
        if result.is_ok() {
            d.saved = Some(saved.clone());
        } else {
            d.error = result.as_ref().err().map(ToString::to_string);
        }
    }
    result.map(|_| Some(saved))
}
