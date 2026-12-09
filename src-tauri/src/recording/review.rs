use super::*;

pub(crate) async fn review(
    app: &AppHandle,
    region: serde_json::Value,
    directory: &std::path::Path,
) -> Result<serde_json::Value> {
    open(app, &region).await?;
    let webview = app.get_webview("recording").ok_or("录屏界面未创建")?;
    let options = Options {
        fps: 16,
        system_audio: true,
        ..Default::default()
    };
    recording_action(app.clone(), webview.clone(), "start".into(), Some(options)).await?;
    let s = session(app, &webview)?;
    for _ in 0..150 {
        let (phase, error) = {
            let d = s.data.lock_unpoisoned();
            (d.phase.clone(), d.error.clone())
        };
        if let Some(error) = error {
            return Err(error.into());
        }
        if phase == "recording" {
            break;
        }
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
    if s.data.lock_unpoisoned().phase != "recording" {
        return Err("录屏启动超时".into());
    }
    tokio::time::sleep(Duration::from_millis(1200)).await;
    recording_action(app.clone(), webview.clone(), "pause".into(), None).await?;
    let paused = status(&s).duration;
    tokio::time::sleep(Duration::from_millis(350)).await;
    if (status(&s).duration - paused).abs() > 0.03 {
        return Err("录屏暂停时钟仍在推进".into());
    }
    recording_action(app.clone(), webview.clone(), "resume".into(), None).await?;
    tokio::time::sleep(Duration::from_millis(900)).await;
    recording_action(app.clone(), webview.clone(), "stop".into(), None).await?;
    for _ in 0..150 {
        if s.data.lock_unpoisoned().phase == "playback" {
            break;
        }
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
    let status = status(&s);
    if let Some(error) = status.error {
        return Err(error.into());
    }
    if status.phase != "playback" || status.frames < 10 {
        return Err(format!("录屏帧不足：{}", status.frames).into());
    }
    let data = app.state::<crate::state::AppState>().data_dir.clone();
    let directory = directory.to_owned();
    let summary = tauri::async_runtime::spawn_blocking(move || {
        let executable = encoder::executable(&data)?;
        let edit = Edit {
            start: 0.,
            end: status.duration,
            speed: 1.,
            cursor: false,
            clicks: false,
            keys: false,
            ..Default::default()
        };
        for format in ["mp4", "gif", "webp"] {
            encoder::export(
                &s,
                &executable,
                &edit,
                format,
                75,
                &directory.join(format!("recording.{format}")),
            )?;
        }
        let reference = std::env::var_os("BSHOT_REVIEW_REFERENCE_FFMPEG")
            .map(std::path::PathBuf::from).ok_or("缺少独立参考解码器")?;
        let decoded = directory.join("recording-first-frame.png");
        let output = encoder::command(&reference)
            .args(["-v", "error", "-y", "-i"])
            .arg(directory.join("recording.mp4"))
            .args(["-frames:v", "1"])
            .arg(&decoded)
            .output()
            .map_err(crate::error::Error::io)?;
        if !output.status.success() {
            return Err(String::from_utf8_lossy(&output.stderr).into_owned().into());
        }
        let image = image::open(&decoded)
            .map_err(crate::error::Error::io)?
            .into_rgba8();
        let top = image.get_pixel(10, 10).0;
        let bottom = image.get_pixel(10, image.height() - 10).0;
        if top[0] < 160 || bottom[2] < 160 {
            return Err(format!("录屏画面颜色或方向异常：{top:?} {bottom:?}").into());
        }
        let audio = std::fs::read(s.audio_path()).map_err(crate::error::Error::io)?;
        let peak = audio
            .as_chunks::<4>().0.iter()
            .map(|bytes| f32::from_le_bytes(*bytes).abs())
            .fold(0f32, f32::max);
        let output = encoder::command(&reference)
            .args(["-v", "error", "-i"])
            .arg(directory.join("recording.mp4"))
            .args(["-map", "0:a:0", "-f", "null", "-"])
            .output()
            .map_err(crate::error::Error::io)?;
        if !output.status.success() {
            return Err("MP4 音轨缺失或无法解码".into());
        }
        if peak < 0.001 {
            return Err("系统声音未采集到测试音".into());
        }
        Ok(serde_json::json!({
            "frames": status.frames,
            "duration": status.duration,
            "audioPeak": peak,
            "formats": ["mp4", "gif", "webp"]
        }))
    })
    .await
    .map_err(crate::error::Error::io)?;
    close(app);
    summary
}

pub(crate) async fn review_startup_stop(
    app: &AppHandle,
    region: serde_json::Value,
) -> Result<serde_json::Value> {
    let mut checks = Vec::new();
    for delay in [30u64, 80, 150] {
        for _ in 0..100 {
            if app.get_webview_window("recording").is_none()
                && app.get_webview_window("recording-border").is_none()
            {
                break;
            }
            tokio::time::sleep(Duration::from_millis(50)).await;
        }
        open(app, &region).await?;
        let view = app.get_webview("recording").ok_or("录屏窗口未创建")?;
        let s = session(app, &view)?;
        let options = Options {
            fps: 16,
            system_audio: false,
            ..Default::default()
        };
        recording_action(
            app.clone(),
            view.clone(),
            "start".into(),
            Some(options.clone()),
        )
        .await?;
        tokio::time::sleep(Duration::from_millis(delay)).await;
        let before = status(&s);
        let stopped = recording_action(app.clone(), view.clone(), "stop".into(), None).await?;
        // Status.duration omits the live clock while stopping. Inspect the
        // clock itself: initialization may finish between `before` and stop.
        let initializing = {
            let data = s.data.lock_unpoisoned();
            data.clock.is_none() && data.duration == 0. && data.frames.is_empty()
        };
        for _ in 0..200 {
            if matches!(status(&s).phase.as_str(), "ready" | "playback") {
                break;
            }
            tokio::time::sleep(Duration::from_millis(50)).await;
        }
        let after = status(&s);
        if !matches!(after.phase.as_str(), "ready" | "playback") || after.error.is_some() {
            close(app);
            return Err(format!(
                "启动后 {delay}ms 停止未完成：{} {:?}",
                after.phase, after.error
            )
            .into());
        }
        if initializing && (after.frames != 0 || after.duration != 0.) {
            close(app);
            return Err(format!("初始化期间停止后仍产生画面：{} 帧", after.frames).into());
        }
        tokio::time::sleep(Duration::from_millis(250)).await;
        if status(&s).frames != after.frames {
            close(app);
            return Err("停止后仍新增录屏帧".into());
        }
        // Reuse the same session to prove the cancelled native stream was released.
        if after.phase == "playback" {
            recording_action(app.clone(), view.clone(), "restart".into(), None).await?;
        }
        recording_action(app.clone(), view.clone(), "start".into(), Some(options)).await?;
        for _ in 0..200 {
            if status(&s).frames >= 3 || status(&s).error.is_some() {
                break;
            }
            tokio::time::sleep(Duration::from_millis(50)).await;
        }
        let restarted = status(&s);
        if restarted.frames < 3 || restarted.error.is_some() {
            close(app);
            return Err(format!("停止后再次录制失败：{:?}", restarted.error).into());
        }
        recording_action(app.clone(), view.clone(), "stop".into(), None).await?;
        for _ in 0..200 {
            if status(&s).phase == "playback" {
                break;
            }
            tokio::time::sleep(Duration::from_millis(50)).await;
        }
        if status(&s).phase != "playback" {
            close(app);
            return Err("再次录制未正常结束".into());
        }
        checks.push(serde_json::json!({
            "delayMs": delay,
            "before": before,
            "stopResponse": stopped,
            "initializingAtStop": initializing,
            "after": after,
            "restartFrames": restarted.frames
        }));
        close(app);
    }
    Ok(serde_json::json!(checks))
}
