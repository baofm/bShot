use crate::sync_ext::MutexExt;
use super::{audio, model::Region, Result, Session};
use std::{ffi::{CStr, CString, c_char, c_void}, fs::{File, OpenOptions}, time::{Duration, Instant}};
unsafe extern "C" {
    fn bshot_free(pointer: *mut c_void);
    fn bshot_audio_devices() -> *mut c_char;
    fn bshot_stream_start(x: i32, y: i32, width: u32, height: u32, fps: u32, system_audio: bool, microphone: bool, record_keys: bool, device: *const c_char, output: *mut *mut c_void, capture_scale: *mut f64) -> *mut c_char;
    fn bshot_stream_frame(stream: *mut c_void, pixels: *mut u8, ready: *mut bool) -> *mut c_char;
    fn bshot_stream_audio(stream: *mut c_void, bytes: *mut *mut u8, length: *mut usize, time: *mut f64, source: *mut i32) -> bool;
    fn bshot_stream_events(stream: *mut c_void) -> *mut c_char;
    fn bshot_stream_error(stream: *mut c_void) -> *mut c_char;
    fn bshot_stream_stop(stream: *mut c_void);
    fn bshot_host_time() -> f64;
}
unsafe fn string(pointer: *mut c_char) -> String {
    if pointer.is_null() {
        return String::new();
    }
    let text = unsafe { CStr::from_ptr(pointer) }.to_string_lossy().into_owned();
    unsafe { bshot_free(pointer.cast()) };
    text
}
pub fn devices() -> Result<Vec<audio::InputDevice>> {
    serde_json::from_str(&unsafe { string(bshot_audio_devices()) }).map_err(crate::error::Error::io)
}
pub struct Capture {
    stream: *mut c_void,
    region: Region,
    scale: f64,
    reference: Instant,
    host_time: f64,
    audio: Option<File>,
    gain: f32,
    next_sample: [u64; 2],
    first_frame: bool,
    accounted_audio: u64,
}
impl Capture {
    pub fn new(session: &Session) -> Result<Self> {
        let options = session.data.lock_unpoisoned().options.clone();
        let device = CString::new(options.microphone_device).map_err(|_| "麦克风标识无效")?;
        let region = session.region;
        let audio = if options.system_audio || options.microphone {
            Some(OpenOptions::new().create(true).truncate(true).read(true).write(true).open(session.audio_path()).map_err(crate::error::Error::io)?)
        } else { None };
        let mut stream = std::ptr::null_mut();
        let mut scale = 1.;
        let error = unsafe { bshot_stream_start(region.x, region.y, region.width, region.height, options.fps, options.system_audio, options.microphone, options.record_keys, device.as_ptr(), &mut stream, &mut scale) };
        if !error.is_null() { return Err(unsafe { string(error) }.into()); }
        if stream.is_null() { return Err("未创建录屏会话".into()); }
        let reference = Instant::now();
        let host_time = unsafe { bshot_host_time() };
        session.data.lock_unpoisoned().audio = audio.is_some();
        Ok(Self { stream, region, scale, reference, host_time, audio, gain: if options.system_audio && options.microphone { 0.5 } else { 1. }, next_sample: [0, 0], first_frame: false, accounted_audio: 0 })
    }
    pub fn cursor(&self) -> Option<[i32; 2]> {
        let [x, y] = crate::platform::macos::cursor(self.scale)?;
        let (x, y) = (x - self.region.x, y - self.region.y);
        (x >= 0 && y >= 0 && x < self.region.width as i32 && y < self.region.height as i32).then_some([x, y])
    }
    pub fn frame(&mut self) -> Result<Option<image::RgbaImage>> {
        let mut image = image::RgbaImage::new(self.region.width, self.region.height);
        let mut ready = false;
        let error = unsafe { bshot_stream_frame(self.stream, image.as_mut_ptr(), &mut ready) };
        if !error.is_null() { return Err(unsafe { string(error) }.into()); }
        if !ready && self.reference.elapsed() > Duration::from_secs(10) && !self.first_frame { return Err("录屏没有收到画面，请检查屏幕录制权限".into()); }
        if ready { self.first_frame = true; }
        Ok(ready.then_some(image))
    }
    pub fn drain_audio(&mut self, session: &Session) -> Result<()> {
        let error = unsafe { bshot_stream_error(self.stream) };
        if !error.is_null() { return Err(unsafe { string(error) }.into()); }
        let events: Vec<super::model::InputEvent> = serde_json::from_str(&unsafe { string(bshot_stream_events(self.stream)) }).map_err(crate::error::Error::io)?;
        {
            let mut data = session.data.lock_unpoisoned();
            for mut event in events {
                let delta = event.time() - self.host_time;
                if !delta.is_finite() || delta.abs()>7200. { continue; }
                let instant = if delta>=0. { self.reference.checked_add(Duration::from_secs_f64(delta)) } else { self.reference.checked_sub(Duration::from_secs_f64(-delta)) };
                let Some(instant)=instant else {continue;};
                let time=data.clock.as_ref().and_then(|clock|clock.active_ranges(instant,instant+Duration::from_nanos(1)).first().map(|range|range.1));
                let Some(time)=time else {continue;};
                match &mut event {super::model::InputEvent::Click{time:t,..}|super::model::InputEvent::Key{time:t,..}=>*t=time};
                if data.events.len()<500_000 { data.events.push(event); }
            }
        }
        loop {
            let (mut pointer, mut length, mut time, mut source) = (std::ptr::null_mut(), 0, 0., 0);
            if !unsafe { bshot_stream_audio(self.stream, &mut pointer, &mut length, &mut time, &mut source) } { break; }
            if pointer.is_null() { continue; }
            let bytes = unsafe { std::slice::from_raw_parts(pointer, length) }.to_vec();
            unsafe { bshot_free(pointer.cast()) };
            let Some(file) = self.audio.as_mut() else { continue; };
            if !time.is_finite() || !matches!(source, 0 | 1) || length % 8 != 0 { return Err("录屏音频数据无效".into()); }
            let offset = time - self.host_time;
            if offset.abs() > 7200. { return Err("音频时间戳偏移超出范围".into()); }
            let from = if offset >= 0. { self.reference.checked_add(Duration::from_secs_f64(offset)) } else { self.reference.checked_sub(Duration::from_secs_f64(-offset)) }.ok_or("音频时间戳无效")?;
            let duration = Duration::from_secs_f64(length as f64 / 8. / 48000.);
            let ranges = session.data.lock_unpoisoned().clock.as_ref().map(|clock| clock.active_ranges(from, from + duration)).unwrap_or_default();
            for (offset, time, duration) in ranges {
                let mut begin = (offset * 48000.).round() as usize;
                let mut target = (time * 48000.).round() as u64;
                let mut count = ((duration * 48000.).round() as usize).min(length / 8 - begin.min(length / 8));
                let previous = self.next_sample[source as usize];
                if target < previous {
                    let skip = ((previous - target) as usize).min(count);
                    begin += skip; count -= skip; target += skip as u64;
                }
                if count == 0 { continue; }
                if target + count as u64 > 3601 * 48000 { return Err("录屏音频超过时长限制".into()); }
                audio::mix_at(file, target, &bytes[begin * 8..(begin + count) * 8], self.gain)?;
                self.next_sample[source as usize] = target + count as u64;
            }
        }
        if let Some(file) = &self.audio {
            let extent = file.metadata().map_err(crate::error::Error::io)?.len();
            let mut data = session.data.lock_unpoisoned();
            data.bytes += extent.saturating_sub(self.accounted_audio);
            self.accounted_audio = extent;
            if data.bytes > 4 * 1024 * 1024 * 1024 { return Err("录制缓存已达到 4 GiB，已保留录制内容".into()); }
        }
        Ok(())
    }
}
impl Drop for Capture { fn drop(&mut self) { unsafe { bshot_stream_stop(self.stream) }; } }
