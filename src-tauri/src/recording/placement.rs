use super::{Region, Result};
use tauri::WebviewWindow;
#[cfg(not(target_os = "macos"))]
use tauri::{PhysicalPosition, PhysicalSize};

fn overlap(a: Region, b: Region) -> i64 {
    let width = (i64::from(a.x) + i64::from(a.width)).min(i64::from(b.x) + i64::from(b.width))
        - i64::from(a.x.max(b.x));
    let height = (i64::from(a.y) + i64::from(a.height)).min(i64::from(b.y) + i64::from(b.height))
        - i64::from(a.y.max(b.y));
    width.max(0) * height.max(0)
}
fn position(
    region: Region,
    area: Region,
    width: i32,
    height: i32,
    gap: i32,
    playback: bool,
) -> (i32, i32) {
    let right = area.x + area.width as i32;
    let bottom = area.y + area.height as i32;
    let x = if playback {
        area.x + (area.width as i32 - width) / 2
    } else {
        region.x + region.width as i32 - width
    };
    let y = if playback {
        area.y + (area.height as i32 - height) / 2
    } else if region.y + region.height as i32 + gap + height <= bottom {
        region.y + region.height as i32 + gap
    } else {
        region.y - gap - height
    };
    (
        x.clamp(area.x, (right - width).max(area.x)),
        y.clamp(area.y, (bottom - height).max(area.y)),
    )
}

// Select by captured pixels, never by the monitor of the newly created window.
pub(super) fn place(
    window: &WebviewWindow,
    region: Region,
    width: f64,
    height: f64,
    playback: bool,
) -> Result<()> {
    #[cfg(target_os = "macos")]
    let capture_scale = crate::platform::macos::scale();
    let monitors = window.available_monitors().map_err(crate::error::Error::io)?;
    let monitor = monitors
        .iter()
        .max_by_key(|m| {
            let factor = {
                #[cfg(target_os = "macos")] { capture_scale / m.scale_factor() }
                #[cfg(not(target_os = "macos"))] { 1.0 }
            };
            overlap(region, Region {
                x: (m.position().x as f64 * factor).round() as i32,
                y: (m.position().y as f64 * factor).round() as i32,
                width: (m.size().width as f64 * factor).round() as u32,
                height: (m.size().height as f64 * factor).round() as u32,
            })
        })
        .ok_or("没有可用的显示器")?;
    #[cfg(target_os = "macos")]
    let scale = capture_scale;
    #[cfg(not(target_os = "macos"))]
    let scale = monitor.scale_factor();
    let factor = scale / monitor.scale_factor();
    let work = monitor.work_area();
    let area = Region {
        x: (work.position.x as f64 * factor).round() as i32,
        y: (work.position.y as f64 * factor).round() as i32,
        width: (work.size.width as f64 * factor).round() as u32,
        height: (work.size.height as f64 * factor).round() as u32,
    };
    let width = ((width * scale).ceil() as u32).min(area.width);
    let height = ((height * scale).ceil() as u32).min(area.height);
    let (x, y) = position(
        region,
        area,
        width as i32,
        height as i32,
        (8. * scale) as i32,
        playback,
    );
    #[cfg(target_os = "macos")]
    {
        window.set_position(tauri::LogicalPosition::new(x as f64 / scale, y as f64 / scale)).map_err(crate::error::Error::io)?;
        window.set_size(tauri::LogicalSize::new(width as f64 / scale, height as f64 / scale)).map_err(crate::error::Error::io)?;
        crate::platform::macos::configure_window(window)?;
        Ok(())
    }
    #[cfg(not(target_os = "macos"))]
    {
    // Move first so WebView receives the destination DPI before sizing.
    window
        .set_position(PhysicalPosition::new(x, y))
        .map_err(crate::error::Error::io)?;
    window
        .set_size(PhysicalSize::new(width, height))
        .map_err(crate::error::Error::io)?;
    let outer = window.outer_size().map_err(crate::error::Error::io)?;
    let x = x.clamp(
        area.x,
        (area.x + area.width as i32 - outer.width as i32).max(area.x),
    );
    let y = y.clamp(
        area.y,
        (area.y + area.height as i32 - outer.height as i32).max(area.y),
    );
    window
        .set_position(PhysicalPosition::new(x, y))
        .map_err(crate::error::Error::io)?;
    Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    fn r(x: i32, y: i32, width: u32, height: u32) -> Region {
        Region {
            x,
            y,
            width,
            height,
        }
    }
    #[test]
    fn chooses_selection_monitor_with_negative_origin_and_crossing_region() {
        let left = r(-2560, -200, 2560, 1440);
        let main = r(0, 0, 1920, 1080);
        assert!(overlap(r(-1200, 100, 800, 600), left) > overlap(r(-1200, 100, 800, 600), main));
        assert!(overlap(r(-300, 100, 1000, 600), main) > overlap(r(-300, 100, 1000, 600), left));
    }
    #[test]
    fn toolbar_stays_in_selected_work_area_and_flips_above() {
        let area = r(1920, 0, 2560, 1400);
        assert_eq!(
            position(r(2000, 100, 900, 600), area, 950, 60, 10, false),
            (1950, 710)
        );
        assert_eq!(
            position(r(2000, 900, 900, 480), area, 950, 100, 10, false),
            (1950, 790)
        );
        assert_eq!(
            position(r(1920, 0, 2560, 1440), area, 950, 100, 10, false),
            (3530, 0)
        );
    }
    #[test]
    fn playback_center_uses_selected_monitor() {
        assert_eq!(
            position(
                r(-2200, 0, 600, 400),
                r(-2560, -200, 2560, 1400),
                1325,
                950,
                10,
                true
            ),
            (-1943, 25)
        );
    }
}
