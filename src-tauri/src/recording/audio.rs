//! WASAPI output and microphone streams, timestamped against the video clock.
//! Raw stereo float PCM stays on disk; preview reads bounded overlapping chunks.
use crate::sync_ext::MutexExt;
use super::{session, Result};
use std::io::{Read, Seek, SeekFrom};
use tauri::{AppHandle, Webview};

pub const RATE: u32 = 48_000;
pub const CHANNELS: u32 = 2;
pub const BLOCK: u64 = 8;
pub const CHUNK_SECONDS: u32 = 16;

#[derive(serde::Serialize, serde::Deserialize)]
pub struct InputDevice {
    id: String,
    name: String,
}

#[tauri::command]
pub async fn recording_audio_devices(app: AppHandle, webview: Webview) -> Result<Vec<InputDevice>> {
    session(&app, &webview)?;
    #[cfg(target_os = "macos")]
    return tauri::async_runtime::spawn_blocking(super::macos::devices).await.map_err(crate::error::Error::io)?;
    #[cfg(windows)]
    tauri::async_runtime::spawn_blocking(|| {
        native::devices().map_err(|e| crate::error::Error::io(format!("无法读取麦克风设备：{e}")))
    })
    .await
    .map_err(crate::error::Error::io)?
}

pub(super) fn mix_at(file: &mut std::fs::File, target: u64, bytes: &[u8], gain: f32) -> Result<()> {
    use std::io::Write;
    let offset = target * BLOCK;
    let mut mixed = vec![0u8; bytes.len()];
    file.seek(SeekFrom::Start(offset))
        .map_err(crate::error::Error::io)?;
    let mut read = 0;
    while read < mixed.len() {
        let n = file.read(&mut mixed[read..]).map_err(crate::error::Error::io)?;
        if n == 0 {
            break;
        }
        read += n;
    }
    for (output, input) in mixed.as_chunks_mut::<4>().0.iter_mut().zip(bytes.as_chunks::<4>().0) {
        let old = f32::from_le_bytes(*output);
        let sample = f32::from_le_bytes(*input);
        let value = (if old.is_finite() { old } else { 0.0 })
            + (if sample.is_finite() { sample } else { 0.0 }) * gain;
        output.copy_from_slice(&value.clamp(-1.0, 1.0).to_le_bytes());
    }
    file.seek(SeekFrom::Start(offset))
        .and_then(|_| file.write_all(&mixed))
        .map_err(crate::error::Error::io)
}

#[tauri::command]
pub async fn recording_audio_chunk(
    app: AppHandle,
    webview: Webview,
    id: String,
    epoch: u64,
    index: u32,
) -> Result<tauri::ipc::Response> {
    let s = session(&app, &webview)?;
    let start = u64::from(index) * u64::from(CHUNK_SECONDS) * u64::from(RATE);
    let count = {
        let d = s.data.lock_unpoisoned();
        if id != s.id
            || epoch != d.epoch
            || !d.audio
            || !matches!(d.phase.as_str(), "playback" | "exporting")
            || start as f64 >= d.duration * f64::from(RATE)
        {
            return Err("回放声音已失效".into());
        }
        (d.duration * f64::from(RATE)).ceil() as u64 - start
    }
    .min(u64::from(CHUNK_SECONDS + 1) * u64::from(RATE));
    tauri::async_runtime::spawn_blocking(move || {
        let mut bytes = vec![0; (count * BLOCK) as usize];
        let mut file = std::fs::File::open(s.audio_path()).map_err(crate::error::Error::io)?;
        file.seek(SeekFrom::Start(start * BLOCK))
            .map_err(crate::error::Error::io)?;
        // The final video frame may extend a fraction beyond the stopped clock.
        let mut offset = 0;
        while offset < bytes.len() {
            let read = file.read(&mut bytes[offset..]).map_err(crate::error::Error::io)?;
            if read == 0 {
                break;
            }
            offset += read;
        }
        if s.cancel.load(std::sync::atomic::Ordering::Acquire)
            || s.data.lock_unpoisoned().epoch != epoch
        {
            return Err("回放声音已失效".into());
        }
        Ok(tauri::ipc::Response::new(bytes))
    })
    .await
    .map_err(crate::error::Error::io)?
}

// atempo preserves pitch; factors below 0.5 are split into supported stages.
pub fn export_filter(start: f64, end: f64, speed: f64, duration: f64) -> String {
    let mut factors = vec![];
    let mut speed = speed;
    while speed < 0.5 {
        factors.push("atempo=0.5".to_string());
        speed /= 0.5;
    }
    factors.push(format!("atempo={speed}"));
    format!(
        "atrim=start={start}:end={end},asetpts=PTS-STARTPTS,{},apad,atrim=duration={duration}",
        factors.join(",")
    )
}

#[cfg(windows)]
pub(super) use native::capture;
#[cfg(windows)]
mod native {
    use super::*;
    use crate::recording::Session;
    use std::{
        fs::{File, OpenOptions},
        sync::{
            atomic::{AtomicBool, Ordering},
            mpsc, Arc,
        },
        time::{Duration, Instant},
    };
    use windows::core::Interface;
    use windows::Win32::{
        Media::Audio::*,
        System::{
            Com::{
                CoCreateInstance, CoInitializeEx, CoTaskMemFree, CoUninitialize, CLSCTX_ALL,
                COINIT_MULTITHREADED, STGM_READ,
            },
            Performance::{QueryPerformanceCounter, QueryPerformanceFrequency},
        },
    };

    pub(super) fn devices() -> windows::core::Result<Vec<InputDevice>> {
        unsafe {
            CoInitializeEx(None, COINIT_MULTITHREADED).ok()?;
            let _apartment = Apartment;
            let enumerator: IMMDeviceEnumerator =
                CoCreateInstance(&MMDeviceEnumerator, None, CLSCTX_ALL)?;
            let collection = enumerator.EnumAudioEndpoints(eCapture, DEVICE_STATE_ACTIVE)?;
            let mut devices = Vec::new();
            for index in 0..collection.GetCount()? {
                let endpoint = collection.Item(index)?;
                let raw = endpoint.GetId()?;
                let id = raw.to_string();
                CoTaskMemFree(Some(raw.0.cast()));
                let id = id?;
                let store = endpoint.OpenPropertyStore(STGM_READ)?;
                let key = windows::Win32::Foundation::PROPERTYKEY {
                    fmtid: windows::core::GUID::from_u128(0xa45c254e_df1c_4efd_8020_67d146a850e0),
                    pid: 14,
                };
                let mut value = store.GetValue(&key)?;
                use windows::Win32::System::Com::StructuredStorage::{
                    PropVariantClear, PropVariantToStringAlloc,
                };
                let name = (|| -> windows::core::Result<String> {
                    let raw = PropVariantToStringAlloc(&value)?;
                    let text = raw.to_string();
                    CoTaskMemFree(Some(raw.0.cast()));
                    Ok(text?)
                })();
                let _ = PropVariantClear(&mut value);
                devices.push(InputDevice {
                    id,
                    name: name.unwrap_or_else(|_| format!("麦克风 {}", index + 1)),
                });
            }
            Ok(devices)
        }
    }

    struct Apartment;
    impl Drop for Apartment {
        fn drop(&mut self) {
            unsafe {
                CoUninitialize();
            }
        }
    }
    struct Loopback {
        capture: IAudioCaptureClient,
        client: IAudioClient,
        _apartment: Apartment,
        reference: Instant,
        qpc: u64,
    }
    impl Drop for Loopback {
        fn drop(&mut self) {
            let _ = unsafe { self.client.Stop() };
        }
    }
    impl Loopback {
        fn new(microphone: Option<&str>) -> windows::core::Result<Self> {
            unsafe {
                CoInitializeEx(None, COINIT_MULTITHREADED).ok()?;
                let apartment = Apartment;
                let enumerator: IMMDeviceEnumerator =
                    CoCreateInstance(&MMDeviceEnumerator, None, CLSCTX_ALL)?;
                let endpoint = match microphone {
                    Some("") => enumerator.GetDefaultAudioEndpoint(eCapture, eConsole)?,
                    Some(id) => enumerator.GetDevice(&windows::core::HSTRING::from(id))?,
                    None => enumerator.GetDefaultAudioEndpoint(eRender, eConsole)?,
                };
                if microphone.is_some()
                    && endpoint.cast::<IMMEndpoint>()?.GetDataFlow()? != eCapture
                {
                    return Err(windows::core::Error::from_hresult(
                        windows::Win32::Foundation::E_INVALIDARG,
                    ));
                }
                let client: IAudioClient = endpoint.Activate(CLSCTX_ALL, None)?;
                let format = WAVEFORMATEX {
                    wFormatTag: 3,
                    nChannels: CHANNELS as u16,
                    nSamplesPerSec: RATE,
                    nAvgBytesPerSec: RATE * BLOCK as u32,
                    nBlockAlign: BLOCK as u16,
                    wBitsPerSample: 32,
                    cbSize: 0,
                };
                client.Initialize(
                    AUDCLNT_SHAREMODE_SHARED,
                    (if microphone.is_none() {
                        AUDCLNT_STREAMFLAGS_LOOPBACK
                    } else {
                        0
                    }) | AUDCLNT_STREAMFLAGS_AUTOCONVERTPCM
                        | AUDCLNT_STREAMFLAGS_SRC_DEFAULT_QUALITY,
                    1_000_000,
                    0,
                    &format,
                    None,
                )?;
                let capture = client.GetService()?;
                let (mut ticks, mut frequency) = (0, 0);
                QueryPerformanceFrequency(&mut frequency)?;
                QueryPerformanceCounter(&mut ticks)?;
                let reference = Instant::now();
                let qpc = (ticks as u128 * 10_000_000 / frequency as u128) as u64;
                client.Start()?;
                Ok(Self {
                    capture,
                    client,
                    _apartment: apartment,
                    reference,
                    qpc,
                })
            }
        }
        fn drain(&self, s: &Session, file: &mut File, written: &mut u64, gain: f32) -> Result<()> {
            unsafe {
                while self
                    .capture
                    .GetNextPacketSize()
                    .map_err(crate::error::Error::io)?
                    > 0
                {
                    let (mut pointer, mut frames, mut flags, mut timestamp) =
                        (std::ptr::null_mut(), 0, 0, 0);
                    self.capture
                        .GetBuffer(
                            &mut pointer,
                            &mut frames,
                            &mut flags,
                            None,
                            Some(&mut timestamp),
                        )
                        .map_err(crate::error::Error::io)?;
                    if frames == 0 {
                        break;
                    }
                    let result: Result<()> = (|| {
                        let length = Duration::from_secs_f64(f64::from(frames) / f64::from(RATE));
                        let from = if flags & AUDCLNT_BUFFERFLAGS_TIMESTAMP_ERROR.0 as u32 != 0 {
                            Instant::now() - length
                        } else if timestamp >= self.qpc {
                            self.reference
                                + Duration::from_nanos(
                                    timestamp.saturating_sub(self.qpc).saturating_mul(100),
                                )
                        } else {
                            self.reference
                                .checked_sub(Duration::from_nanos(
                                    (self.qpc - timestamp).saturating_mul(100),
                                ))
                                .unwrap_or(self.reference)
                        };
                        let ranges = s
                            .data
                            .lock()
                            .unwrap()
                            .clock
                            .as_ref()
                            .map(|c| c.active_ranges(from, from + length))
                            .unwrap_or_default();
                        let silent =
                            flags & AUDCLNT_BUFFERFLAGS_SILENT.0 as u32 != 0 || pointer.is_null();
                        for (offset, time, duration) in ranges {
                            let mut source = (offset * f64::from(RATE)).round() as u64;
                            let mut target = (time * f64::from(RATE)).round() as u64;
                            let mut count = ((duration * f64::from(RATE)).round() as u64)
                                .min(u64::from(frames).saturating_sub(source));
                            let overlap = written.saturating_sub(target).min(count);
                            source += overlap;
                            target += overlap;
                            count -= overlap;
                            if count == 0 {
                                continue;
                            }
                            if silent {
                                file.set_len(
                                    ((target + count) * BLOCK)
                                        .max(file.metadata().map_err(crate::error::Error::io)?.len()),
                                )
                                .map_err(crate::error::Error::io)?;
                            } else {
                                let data = std::slice::from_raw_parts(
                                    pointer.add((source * BLOCK) as usize),
                                    (count * BLOCK) as usize,
                                );
                                mix_at(file, target, data, gain)?;
                            }
                            *written = target + count;
                        }
                        Ok(())
                    })();
                    let released = self
                        .capture
                        .ReleaseBuffer(frames)
                        .map_err(crate::error::Error::io);
                    result?;
                    released?;
                }
            }
            Ok(())
        }
    }
    pub fn capture(s: &Arc<Session>, video: impl FnOnce() -> Result<()>) -> Result<()> {
        let options = s.data.lock_unpoisoned().options.clone();
        if !options.system_audio && !options.microphone {
            return video();
        }
        let finished = AtomicBool::new(false);
        let (ready, initialized) = mpsc::sync_channel(1);
        std::thread::scope(|scope| {
            let worker = scope.spawn(|| -> Result<()> {
                let setup = (|| {
                    let mut streams=Vec::new();
                    if options.system_audio {streams.push((Loopback::new(None).map_err(|e|crate::error::Error::io(format!("无法录制电脑声音，请检查默认输出设备，或关闭“电脑声音”后重试：{e}")))?,0u64,"电脑声音"));}
                    if options.microphone {streams.push((Loopback::new(Some(&options.microphone_device)).map_err(|e|crate::error::Error::io(format!("无法录制麦克风，请检查设备连接及 Windows 设置中的麦克风权限（允许桌面应用访问），或关闭麦克风后重试：{e}")))?,0u64,"麦克风"));}
                    let file = OpenOptions::new().read(true).write(true).create(true).truncate(true).open(s.audio_path()).map_err(crate::error::Error::io)?;
                    Ok::<_, crate::error::Error>((streams, file))
                })();
                let (mut streams, mut file) = match setup {
                    Ok(value) => {
                        let _ = ready.send(Ok(()));
                        value
                    }
                    Err(error) => {
                        let _ = ready.send(Err(error.clone()));
                        return Err(error);
                    }
                };
                let mut written = 0;
                let gain=if streams.len()>1{0.5}else{1.0};
                let mut accounted = 0;
                let result: Result<()> = (|| {
                    loop {
                        if s.cancel.load(Ordering::Acquire) {
                            return Ok(());
                        }
                        for (stream,extent,name) in &mut streams {stream.drain(s,&mut file,extent,gain).map_err(|e|crate::error::Error::io(format!("{name}：{e}")))?;written=written.max(*extent);}
                        // Include silent intervals even when WASAPI emits no
                        // packets; audio shares the recording's cache limit.
                        {
                            let mut d = s.data.lock_unpoisoned();
                            let extent = written.max(
                                d.clock
                                    .as_ref()
                                    .map_or(0, |c| (c.elapsed() * f64::from(RATE)).ceil() as u64),
                            ) * BLOCK;
                            d.bytes += extent.saturating_sub(accounted);
                            accounted = extent;
                            if d.bytes > 4 * 1024 * 1024 * 1024 {
                                return Err("录制缓存已达到 4 GiB，已保留录制内容".into());
                            }
                        }
                        if finished.load(Ordering::Acquire) {
                            break;
                        }
                        std::thread::sleep(Duration::from_millis(5));
                    }
                    let mut d = s.data.lock_unpoisoned();
                    let duration = d
                        .clock
                        .as_ref()
                        .map_or(d.duration, |c| c.elapsed())
                        .max(d.duration);
                    file.set_len((duration * f64::from(RATE)).ceil() as u64 * BLOCK)
                        .map_err(crate::error::Error::io)?;
                    d.audio = !d.frames.is_empty();
                    Ok(())
                })();
                if let Err(error) = &result {
                    let mut d = s.data.lock_unpoisoned();
                    if let Some(clock) = &mut d.clock {
                        clock.pause();
                    }
                    d.phase = "stopping".into();
                    d.error = Some(format!("声音录制中断，已保留录制内容：{error}"));
                    d.audio = written > 0;
                }
                result.map_err(|error| crate::error::Error::io(format!("声音录制中断，已保留录制内容：{error}")))
            });
            let initialized = initialized.recv().map_err(crate::error::Error::io)?;
            let result = if initialized.is_ok() {
                video()
            } else {
                initialized
            };
            if let Some(clock) = &mut s.data.lock_unpoisoned().clock {
                clock.pause();
            }
            // Allow the final engine period to arrive; clip it at the stopped clock.
            if !s.cancel.load(Ordering::Acquire) {
                std::thread::sleep(Duration::from_millis(25));
            }
            finished.store(true, Ordering::Release);
            let audio = worker.join().map_err(|_| "声音录制异常".to_string())?;
            result.and(audio)
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn timestamped_mix_keeps_offsets_and_both_sources_without_clipping() {
        let mut file = tempfile::tempfile().unwrap();
        let bytes = |values: &[f32]| {
            values
                .iter()
                .flat_map(|v| v.to_le_bytes())
                .collect::<Vec<_>>()
        };
        mix_at(&mut file, 1, &bytes(&[0.8, -0.8, 1.0, 1.0]), 0.5).unwrap();
        mix_at(&mut file, 2, &bytes(&[0.6, -0.6]), 0.5).unwrap();
        file.rewind().unwrap();
        let mut data = Vec::new();
        file.read_to_end(&mut data).unwrap();
        let values = data
            .as_chunks::<4>().0.iter()
            .map(|v| f32::from_le_bytes(*v))
            .collect::<Vec<_>>();
        for (value, expected) in values.iter().zip([0.0, 0.0, 0.4, -0.4, 0.8, 0.2]) {
            assert!((value - expected).abs() < 0.00001);
        }
        assert_eq!(values.len(), 6);
    }
    #[test]
    fn slow_audio_preserves_pitch_and_matches_video_duration() {
        assert_eq!(
            export_filter(1., 3., 0.2, 10.),
            "atrim=start=1:end=3,asetpts=PTS-STARTPTS,atempo=0.5,atempo=0.5,atempo=0.8,apad,atrim=duration=10"
        );
        assert!(export_filter(0., 2., 2., 1.).contains("atempo=2,apad,atrim=duration=1"));
    }
}
