//! Capture and JPEG compression overlap, with one queued frame for backpressure.
//! Joining the writer before opening playback guarantees every advertised frame
//! is on disk. Pausing or rerecording invalidates in-flight work via the epoch.
use crate::sync_ext::MutexExt;
use super::{Result, Session, jpeg::Encoder, model::Frame};
use std::sync::atomic::Ordering;
use std::sync::{
    Arc,
    mpsc::{self, SyncSender},
};

struct Pending {
    pixels: Vec<u8>,
    frame: Frame,
    epoch: u64,
}
pub(super) struct Writer(SyncSender<Pending>);
impl Writer {
    pub fn submit(
        &self,
        pixels: &[u8],
        time: f64,
        cursor: Option<[i32; 2]>,
        epoch: u64,
    ) -> Result<()> {
        self.0
            .send(Pending {
                pixels: pixels.to_vec(),
                frame: Frame { time, cursor },
                epoch,
            })
            .map_err(|_| "录制画面写入已停止".into())
    }
}
pub(super) fn run(s: &Arc<Session>, capture: impl FnOnce(&Writer) -> Result<()>) -> Result<()> {
    let (sender, receiver) = mpsc::sync_channel::<Pending>(1);
    std::thread::scope(|scope| {
        let worker = scope.spawn(|| -> Result<()> {
            let encoder = Encoder::new()?;
            for pending in receiver {
                if s.cancel.load(Ordering::Acquire) {
                    break;
                }
                let index = {
                    let d = s.data.lock_unpoisoned();
                    if d.epoch != pending.epoch {
                        continue;
                    }
                    d.frames.len()
                };
                let path = s.frame_path(index);
                encoder.save_bgrx(&pending.pixels, s.region.width, s.region.height, &path)?;
                let size = std::fs::metadata(&path).map_err(crate::error::Error::io)?.len();
                let mut d = s.data.lock_unpoisoned();
                if s.cancel.load(Ordering::Acquire) || d.epoch != pending.epoch {
                    drop(d);
                    let _ = std::fs::remove_file(path);
                    continue;
                }
                d.duration = pending.frame.time + 1. / d.options.fps as f64;
                d.frames.push(pending.frame);
                d.bytes += size;
                if d.bytes > 4 * 1024 * 1024 * 1024 {
                    return Err("录制缓存已达到 4 GiB，已保留录制内容".into());
                }
            }
            Ok(())
        });
        let writer = Writer(sender);
        let result = capture(&writer);
        drop(writer);
        worker
            .join()
            .map_err(|_| "录制画面写入异常".to_string())??;
        result
    })
}
