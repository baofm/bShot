use crate::error::Result;

/// Physical desktop coordinates, including negative origins and monitor gaps.
pub fn union(displays: &[[i32; 4]]) -> Result<[i32; 4]> {
    if displays.is_empty() || displays.iter().any(|r| r[2] <= 0 || r[3] <= 0) {
        return Err("没有可用显示器".into());
    }
    let x = displays.iter().map(|r| i64::from(r[0])).min().unwrap();
    let y = displays.iter().map(|r| i64::from(r[1])).min().unwrap();
    let right = displays
        .iter()
        .map(|r| i64::from(r[0]) + i64::from(r[2]))
        .max()
        .unwrap();
    let bottom = displays
        .iter()
        .map(|r| i64::from(r[1]) + i64::from(r[3]))
        .max()
        .unwrap();
    let (w, h) = (right - x, bottom - y);
    if w * h > crate::clipboard_image::MAX_PIXELS as i64 || w > 32767 || h > 32767 {
        return Err("多屏桌面超过截图上限（1600 万像素或单边 32767 像素）".into());
    }
    Ok([x as i32, y as i32, w as i32, h as i32])
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn physical_union_preserves_negative_origins_and_monitor_gaps() {
        assert_eq!(
            union(&[[-1920, -240, 1920, 1080], [0, 0, 2560, 1440]]).unwrap(),
            [-1920, -240, 4480, 1680]
        );
        assert_eq!(
            union(&[[0, 0, 2560, 1440], [2560, 156, 1920, 1080]]).unwrap(),
            [0, 0, 4480, 1440]
        );
        assert!(union(&[]).is_err());
        assert!(union(&[[0, 0, 20000, 20000]]).is_err());
    }
}
