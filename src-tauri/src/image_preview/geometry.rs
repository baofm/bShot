use tauri::PhysicalSize;

pub(super) fn zoom_size(original: [u32; 2], ratio: f64) -> PhysicalSize<u32> {
    PhysicalSize::new(
        (f64::from(original[0]) * ratio.clamp(0.1, 5.0))
            .round()
            .max(1.0) as u32,
        (f64::from(original[1]) * ratio.clamp(0.1, 5.0))
            .round()
            .max(1.0) as u32,
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn zoom_uses_original_physical_pixels_and_exact_limits() {
        assert_eq!(zoom_size([800, 500], 0.01), PhysicalSize::new(80, 50));
        assert_eq!(zoom_size([800, 500], 1.0), PhysicalSize::new(800, 500));
        assert_eq!(zoom_size([800, 500], 8.0), PhysicalSize::new(4000, 2500));
        assert_eq!(zoom_size([12, 9], 0.1), PhysicalSize::new(1, 1));
        assert_eq!(
            zoom_size([12, 9], 0.1 * 1.1_f64.powi(10)),
            PhysicalSize::new(3, 2)
        );
    }
}
