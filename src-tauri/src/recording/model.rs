use serde::{Deserialize, Serialize};
use std::time::{Duration, Instant};

#[derive(Clone, Copy, Serialize, Deserialize)]
pub struct Region {
    pub x: i32,
    pub y: i32,
    pub width: u32,
    pub height: u32,
}
impl Region {
    pub fn validate(&self) -> crate::error::Result<()> {
        if self.width < 8
            || self.height < 8
            || u64::from(self.width) * u64::from(self.height) > 16_000_000
        {
            return Err("录屏区域至少 8×8，最多 1600 万像素".into());
        }
        Ok(())
    }
}
#[derive(Clone, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase", deny_unknown_fields)]
pub struct Options {
    pub fps: u32,
    pub delay: u32,
    pub record_keys: bool,
    pub system_audio: bool,
    pub microphone: bool,
    pub microphone_device: String,
}
impl Default for Options {
    fn default() -> Self {
        Self {
            fps: 24,
            delay: 0,
            record_keys: false,
            system_audio: false,
            microphone: false,
            microphone_device: String::new(),
        }
    }
}
impl Options {
    pub fn validate(&self) -> crate::error::Result<()> {
        if self.microphone_device.len()>1024||self.microphone_device.contains('\0'){return Err("麦克风设备标识无效".into());}
        if ![5, 16, 24, 30, 60].contains(&self.fps) || ![0, 1, 2, 3, 5, 10].contains(&self.delay) {
            return Err("帧率或延迟无效".into());
        }
        Ok(())
    }
}
#[derive(Clone, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase", deny_unknown_fields)]
pub struct Edit {
    pub start: f64,
    pub end: f64,
    pub speed: f64,
    pub cursor: bool,
    pub clicks: bool,
    pub keys: bool,
    pub letters: bool,
    pub cursor_size: f64,
    pub effect_size: f64,
    pub color: String,
}
impl Default for Edit {
    fn default() -> Self {
        Self {
            start: 0.,
            end: 0.,
            speed: 1.,
            cursor: true,
            clicks: true,
            keys: true,
            letters: false,
            cursor_size: 24.,
            effect_size: 32.,
            color: "#3b9eff".into(),
        }
    }
}
impl Edit {
    pub fn validate(&self, duration: f64) -> crate::error::Result<()> {
        if [
            self.start,
            self.end,
            self.speed,
            self.cursor_size,
            self.effect_size,
        ]
        .iter()
        .any(|v| !v.is_finite())
            || self.start < 0.
            || self.end > duration + 0.001
            || self.end - self.start < 0.001
            || !(0.2..=2.).contains(&self.speed)
            || !(12. ..=80.).contains(&self.cursor_size)
            || !(12. ..=80.).contains(&self.effect_size)
            || self.color.len() != 7
            || !self.color.starts_with('#')
            || !self.color[1..].bytes().all(|b| b.is_ascii_hexdigit())
        {
            return Err("剪辑范围、倍速或效果参数无效".into());
        }
        Ok(())
    }
}
#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Frame {
    pub time: f64,
    pub cursor: Option<[i32; 2]>,
}
#[derive(Clone, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum InputEvent {
    Click {
        time: f64,
        x: i32,
        y: i32,
        button: u32,
    },
    Key {
        time: f64,
        label: String,
        plain: bool,
    },
}
impl InputEvent {
    pub fn time(&self) -> f64 {
        match self {
            Self::Click { time, .. } | Self::Key { time, .. } => *time,
        }
    }
}

pub struct Clock {
    start: Instant,
    paused: Option<Instant>,
    excluded: Duration,
    pauses: Vec<(Instant, Instant)>,
}
impl Clock {
    pub fn new() -> Self {
        Self {
            start: Instant::now(),
            paused: None,
            excluded: Duration::ZERO,
            pauses: vec![],
        }
    }
    pub fn elapsed(&self) -> f64 {
        self.paused
            .unwrap_or_else(Instant::now)
            .duration_since(self.start)
            .saturating_sub(self.excluded)
            .as_secs_f64()
    }
    pub fn pause(&mut self) {
        if self.paused.is_none() {
            self.paused = Some(Instant::now());
        }
    }
    pub fn resume(&mut self) {
        if let Some(time) = self.paused.take() {
            let now = Instant::now();
            self.excluded += now.duration_since(time);
            self.pauses.push((time, now));
        }
    }
    // Clip timestamped audio packets at exact pause/resume boundaries, including
    // packets delivered late or spanning a pause. Return input offset, media
    // position and duration for every retained range, in seconds.
    pub fn active_ranges(&self, from: Instant, to: Instant) -> Vec<(f64, f64, f64)> {
        let mut result = vec![];
        let mut begin = self.start;
        let mut elapsed = Duration::ZERO;
        for (pause, resume) in self
            .pauses
            .iter()
            .copied()
            .chain(self.paused.map(|pause| (pause, to.max(pause))))
            .chain(std::iter::once((to.max(begin), to.max(begin))))
        {
            let left = from.max(begin);
            let right = to.min(pause);
            if right > left {
                result.push((
                    (left - from).as_secs_f64(),
                    (elapsed + left.duration_since(begin)).as_secs_f64(),
                    (right - left).as_secs_f64(),
                ));
            }
            elapsed += pause.saturating_duration_since(begin);
            begin = resume;
            if begin >= to {
                break;
            }
        }
        result
    }
}
pub fn frame_at(frames: &[Frame], time: f64) -> usize {
    frames.partition_point(|f| f.time <= time).saturating_sub(1)
}
pub fn output_times(edit: &Edit, fps: u32) -> impl Iterator<Item = f64> + '_ {
    let count = ((edit.end - edit.start) / edit.speed * f64::from(fps)).ceil() as usize;
    (0..count).map(move |i| edit.start + i as f64 / f64::from(fps) * edit.speed)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn audio_packets_are_clipped_before_start_and_across_pauses() {
        let start = Instant::now();
        let mut clock = Clock::new();
        clock.start = start;
        clock.pauses = vec![
            (
                start + Duration::from_secs(2),
                start + Duration::from_secs(5),
            ),
            (
                start + Duration::from_secs(7),
                start + Duration::from_secs(8),
            ),
        ];
        clock.excluded = Duration::from_secs(4);
        let ranges = clock.active_ranges(
            start - Duration::from_secs(1),
            start + Duration::from_secs(10),
        );
        assert_eq!(ranges, vec![(1., 0., 2.), (6., 2., 2.), (9., 4., 2.)]);
        assert_eq!(
            clock.active_ranges(
                start + Duration::from_secs(3),
                start + Duration::from_secs(4)
            ),
            vec![]
        );
        clock.paused = Some(start + Duration::from_secs(9));
        assert_eq!(
            clock.active_ranges(
                start + Duration::from_secs(8),
                start + Duration::from_secs(11)
            ),
            vec![(0., 4., 1.)]
        );
        assert_eq!(
            clock.active_ranges(
                start + Duration::from_secs(10),
                start + Duration::from_secs(11)
            ),
            vec![]
        );
    }
    #[test]
    fn trim_and_speed_select_source_time() {
        let e = Edit {
            start: 1.,
            end: 3.,
            speed: 2.,
            ..Default::default()
        };
        let times: Vec<_> = output_times(&e, 16).collect();
        assert_eq!(times.len(), 16);
        assert_eq!(times[0], 1.);
        assert_eq!(times[15], 2.875);
        let f = vec![
            Frame {
                time: 0.,
                cursor: None,
            },
            Frame {
                time: 0.1,
                cursor: None,
            },
            Frame {
                time: 0.4,
                cursor: None,
            },
        ];
        assert_eq!(frame_at(&f, 0.3), 1);
        assert_eq!(frame_at(&f, 0.4), 2);
    }
    #[test]
    fn invalid_edits_are_rejected() {
        for e in [
            Edit {
                end: 2.,
                speed: f64::NAN,
                ..Default::default()
            },
            Edit {
                start: 2.,
                end: 1.,
                ..Default::default()
            },
            Edit {
                end: 3.,
                ..Default::default()
            },
            Edit {
                end: 1.,
                color: "<script>".into(),
                ..Default::default()
            },
        ] {
            assert!(e.validate(2.).is_err());
        }
        assert!(
            Edit {
                end: 2.,
                ..Default::default()
            }
            .validate(2.)
            .is_ok()
        );
    }
    #[test]
    fn pause_excludes_wall_time() {
        let mut c = Clock::new();
        c.start -= Duration::from_secs(3);
        c.pause();
        let elapsed = c.elapsed();
        c.paused = Some(c.paused.unwrap() - Duration::from_secs(2));
        c.start -= Duration::from_secs(2);
        c.resume();
        assert!((c.elapsed() - elapsed).abs() < 0.01);
    }
}
