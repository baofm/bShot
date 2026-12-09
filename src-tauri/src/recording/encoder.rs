use crate::sync_ext::MutexExt;
use super::{
    Session,
    model::{Edit, frame_at, output_times},
};
use sha2::{Digest, Sha256};
use std::{
    io::{BufRead, Read, Write},
    path::{Path, PathBuf},
    process::{Command, Stdio},
    sync::{
        Arc, Mutex,
        atomic::{AtomicBool, Ordering},
    },
    time::{Duration, Instant},
};

#[cfg(windows)]
pub fn executable(directory: &Path) -> crate::error::Result<PathBuf> {
    let directory = directory.join("media-tools");
    std::fs::create_dir_all(&directory).map_err(crate::error::Error::io)?;
    let expected = include_str!("../../resources/ffmpeg/sha256.txt").trim();
    // Different builds can coexist without replacing an encoder still in use.
    let target = directory.join(format!("ffmpeg-minimal-{}.exe", &expected[..16]));
    if let Ok(bytes) = std::fs::read(&target)
        && format!("{:x}", Sha256::digest(&bytes)) == expected {
            return Ok(target);
        }
    let mut bytes = Vec::new();
    brotli_decompressor::Decompressor::new(&include_bytes!("../../resources/ffmpeg/ffmpeg.exe.br")[..], 64 * 1024)
        .read_to_end(&mut bytes)
        .map_err(crate::error::Error::io)?;
    if format!("{:x}", Sha256::digest(&bytes)) != expected {
        return Err("录屏编码器校验失败，请重新安装 bShot".into());
    }
    crate::storage::atomic_write(&target, &bytes)?;
    Ok(target)
}
#[cfg(target_os = "macos")]
pub fn executable(directory: &Path) -> crate::error::Result<PathBuf> {
    use std::os::unix::fs::PermissionsExt;
    #[cfg(target_arch = "x86_64")]
    let (archive, expected) = (&include_bytes!("../../resources/ffmpeg/ffmpeg-macos-x64.br")[..], include_str!("../../resources/ffmpeg/macos-x64-sha256.txt").trim());
    #[cfg(target_arch = "aarch64")]
    let (archive, expected) = (&include_bytes!("../../resources/ffmpeg/ffmpeg-macos-arm64.br")[..], include_str!("../../resources/ffmpeg/macos-arm64-sha256.txt").trim());
    let directory = directory.join("media-tools");
    std::fs::create_dir_all(&directory).map_err(crate::error::Error::io)?;
    let target = directory.join(format!("ffmpeg-minimal-{}-{}", std::env::consts::ARCH, &expected[..16]));
    let valid = std::fs::read(&target).is_ok_and(|bytes| format!("{:x}", Sha256::digest(&bytes)) == expected);
    if !valid {
        let mut bytes = Vec::new();
        brotli_decompressor::Decompressor::new(archive, 64 * 1024).read_to_end(&mut bytes).map_err(crate::error::Error::io)?;
        if format!("{:x}", Sha256::digest(&bytes)) != expected { return Err("录屏编码器校验失败，请重新安装 bShot".into()); }
        crate::storage::atomic_write(&target, &bytes)?;
    }
    std::fs::set_permissions(&target, std::fs::Permissions::from_mode(0o700)).map_err(crate::error::Error::io)?;
    Ok(target)
}

pub fn command(path: &Path) -> Command {
    let cmd = Command::new(path);
    #[cfg(windows)]
    let mut cmd = cmd;
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x08000000);
    }
    cmd
}
pub fn export(
    session: &Arc<Session>,
    executable: &Path,
    edit: &Edit,
    format: &str,
    quality: u32,
    target: &Path,
) -> crate::error::Result<()> {
    let (frames, events, duration, fps, audio) = {
        let d = session.data.lock_unpoisoned();
        (
            d.frames.clone(),
            d.events.clone(),
            d.duration,
            d.options.fps,
            d.audio && format == "mp4",
        )
    };
    edit.validate(duration)?;
    if frames.is_empty() {
        return Err("没有可导出的画面".into());
    }
    let temp = tempfile::Builder::new()
        .prefix(".bshot-recording-")
        .suffix(&format!(".{format}"))
        .tempfile_in(target.parent().ok_or("保存目录无效")?)
        .map_err(crate::error::Error::io)?;
    let log = std::fs::File::create(session.directory.path().join("encode.log"))
        .map_err(crate::error::Error::io)?;
    let region = session.region;
    let total = output_times(edit, fps).count();
    let has_effects = (edit.cursor && frames.iter().any(|f| f.cursor.is_some()))
        || (edit.clicks
            && events
                .iter()
                .any(|e| matches!(e, super::model::InputEvent::Click { .. })))
        || (edit.keys
            && events.iter().any(
                |e| matches!(e,super::model::InputEvent::Key{plain,..} if !*plain||edit.letters),
            ));
    let started = Instant::now();
    let mut cmd = command(executable);
    cmd.args([
        "-hide_banner",
        "-loglevel",
        "error",
        "-y",
        "-progress",
        "pipe:1",
        "-stats_period",
        "0.2",
    ]);
    if has_effects {
        cmd.args([
            "-f",
            "rawvideo",
            "-pixel_format",
            "rgba",
            "-video_size",
            &format!("{}x{}", region.width, region.height),
        ]);
    } else {
        // Keep compressed frames compressed until FFmpeg decodes them. Repeating
        // an input JPEG still follows output_times, preserving trim/speed/gaps.
        cmd.args(["-f", "image2pipe", "-c:v", "mjpeg"]);
    }
    cmd.args(["-framerate", &fps.to_string(), "-i", "pipe:0"]);
    if audio {
        cmd.args([
            "-f",
            "f32le",
            "-ar",
            &super::audio::RATE.to_string(),
            "-ac",
            &super::audio::CHANNELS.to_string(),
            "-i",
        ])
        .arg(session.audio_path())
        .args([
            "-map",
            "0:v:0",
            "-map",
            "1:a:0",
            "-af",
            &super::audio::export_filter(
                edit.start,
                edit.end,
                edit.speed,
                total as f64 / f64::from(fps),
            ),
            "-c:a",
            "aac",
            "-b:a",
            "192k",
        ]);
    } else {
        cmd.arg("-an");
    }
    match format {
        "mp4" => {
            cmd.args([
                "-vf",
                "scale=out_range=tv,pad=ceil(iw/2)*2:ceil(ih/2)*2",
                "-c:v",
                "libx264",
                "-preset",
                "veryfast",
                "-crf",
                &((35 - quality * 18 / 100).to_string()),
                "-pix_fmt",
                "yuv420p",
                "-color_range",
                "tv",
                "-movflags",
                "+faststart",
            ]);
        }
        "gif" => {
            cmd.args(["-filter_complex",&format!("split[a][b];[a]palettegen=max_colors={}:stats_mode=single[p];[b][p]paletteuse=new=1:dither=sierra2_4a",32+quality*224/100),"-loop","0"]);
        }
        "webp" => {
            cmd.args([
                "-c:v",
                "libwebp_anim",
                "-quality",
                &quality.to_string(),
                "-loop",
                "0",
            ]);
        }
        _ => return Err("不支持的导出格式".into()),
    }
    let mut child = cmd
        .arg(temp.path())
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(log)
        .spawn()
        .map_err(|e| crate::error::Error::io(format!("无法启动编码器：{e}")))?;
    let mut pipe = child.stdin.take().ok_or("编码器输入不可用")?;
    let progress = child.stdout.take().ok_or("编码进度不可用")?;
    let progress_reader = {
        let session = session.clone();
        std::thread::spawn(move || {
            for line in std::io::BufReader::new(progress)
                .lines()
                .map_while(Result::ok)
            {
                if let Some(frame) = line
                    .strip_prefix("frame=")
                    .and_then(|n| n.trim().parse::<usize>().ok())
                {
                    let mut d = session.data.lock_unpoisoned();
                    d.progress = d.progress.max((frame as f64 / total as f64).min(0.99));
                }
            }
        })
    };
    let child = Arc::new(Mutex::new(child));
    let finished = Arc::new(AtomicBool::new(false));
    let watcher = {
        let child = child.clone();
        let finished = finished.clone();
        let session = session.clone();
        std::thread::spawn(move || {
            while !finished.load(Ordering::Acquire) {
                if session.cancel_export.load(Ordering::Acquire) {
                    let _ = child.lock_unpoisoned().kill();
                    break;
                }
                std::thread::sleep(std::time::Duration::from_millis(40));
            }
        })
    };
    let work = (|| {
        let mut cached = None;
        let mut compressed = Vec::new();
        let mut original = if has_effects {
            image::RgbaImage::new(region.width, region.height)
        } else {
            image::RgbaImage::new(0, 0)
        };
        let mut image = original.clone();
        let mut effects = super::effects::Renderer::new(edit, region.width, region.height);
        #[cfg(windows)]
        let decoder = if has_effects {
            Some(super::jpeg::Encoder::new()?)
        } else {
            None
        };
        let (mut decode_time, mut effect_time, mut write_time) =
            (Duration::ZERO, Duration::ZERO, Duration::ZERO);
        for (index, time) in output_times(edit, fps).enumerate() {
            if session.cancel_export.load(Ordering::Acquire) {
                return Err("已取消导出".into());
            }
            let source = frame_at(&frames, time);
            let began = Instant::now();
            if cached != Some(source) {
                if has_effects {
                    #[cfg(windows)]
                    decoder
                        .as_ref()
                        .unwrap()
                        .decode(&session.frame_path(source), &mut original)?;
                    #[cfg(not(windows))]
                    {
                        original = image::open(session.frame_path(source))
                            .map_err(crate::error::Error::io)?
                            .into_rgba8();
                    }
                } else {
                    compressed.clear();
                    std::fs::File::open(session.frame_path(source))
                        .and_then(|mut f| f.read_to_end(&mut compressed))
                        .map_err(crate::error::Error::io)?;
                }
                cached = Some(source);
            }
            decode_time += began.elapsed();
            let began = Instant::now();
            if has_effects {
                image.as_mut().copy_from_slice(original.as_raw());
                effects.render(&mut image, &frames[source], &events, time)?;
            }
            effect_time += began.elapsed();
            let began = Instant::now();
            pipe.write_all(if has_effects {
                image.as_raw()
            } else {
                &compressed
            })
            .map_err(|e| crate::error::Error::io(format!("编码失败：{e}")))?;
            write_time += began.elapsed();
            if index + 1 == total && std::env::var_os("BSHOT_EXPORT_TIMINGS").is_some() {
                eprintln!(
                    "recording-export frames={total} effects={has_effects} decode_ms={} composite_ms={} pipe_ms={} feed_ms={}",
                    decode_time.as_millis(),
                    effect_time.as_millis(),
                    write_time.as_millis(),
                    started.elapsed().as_millis()
                );
            }
        }
        drop(pipe);
        Ok::<_, crate::error::Error>(())
    })();
    if work.is_err() {
        let _ = child.lock_unpoisoned().kill();
    }
    let result = loop {
        match child.lock_unpoisoned().try_wait() {
            Ok(Some(status)) => break Ok(status),
            Ok(None) => {}
            Err(error) => break Err(crate::error::Error::io(error)),
        }
        std::thread::sleep(std::time::Duration::from_millis(30));
    };
    finished.store(true, Ordering::Release);
    let _ = watcher.join();
    let _ = progress_reader.join();
    if session.cancel_export.load(Ordering::Acquire) {
        return Err("已取消导出".into());
    }
    let status = result?;
    work?;
    if !status.success() {
        return Err(format!(
            "编码器失败：{}",
            std::fs::read_to_string(session.directory.path().join("encode.log"))
                .unwrap_or_default()
                .chars()
                .take(1500)
                .collect::<String>()
        ).into());
    }
    if session.cancel_export.load(Ordering::Acquire) {
        return Err("已取消导出".into());
    }
    temp.persist(target)
        .map_err(|e| crate::error::Error::io(format!("无法保存文件：{}", e.error)))?;
    session.data.lock_unpoisoned().progress = 1.;
    if std::env::var_os("BSHOT_EXPORT_TIMINGS").is_some() {
        eprintln!(
            "recording-export complete_ms={}",
            started.elapsed().as_millis()
        );
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn embedded_encoder_extracts_reuses_and_repairs_cache() {
        let directory = tempfile::tempdir().unwrap();
        let path = executable(directory.path()).unwrap();
        let original = std::fs::read(&path).unwrap();
        let modified = std::fs::metadata(&path).unwrap().modified().unwrap();
        assert_eq!(executable(directory.path()).unwrap(), path);
        assert_eq!(std::fs::metadata(&path).unwrap().modified().unwrap(), modified);
        std::fs::write(&path, b"corrupt encoder").unwrap();
        assert_eq!(executable(directory.path()).unwrap(), path);
        assert_eq!(std::fs::read(&path).unwrap(), original);
        let output = command(&path).arg("-version").output().unwrap();
        assert!(output.status.success());
        assert!(String::from_utf8_lossy(&output.stdout).starts_with("ffmpeg version"));
    }
}
