/// GDI returns opaque BGRX pixels. Convert eight at a time when AVX2 is
/// available; older CPUs retain the portable path and identical pixel values.
pub fn opaque_rgba(pixels: &mut [u8]) {
    assert_eq!(pixels.len() % 4, 0);
    // Align worker boundaries to SIMD blocks. Small samples stay on one thread.
    const MIN_CHUNK: usize = 4 * 1024 * 1024;
    let threads = if pixels.len() >= 2 * MIN_CHUNK {
        std::thread::available_parallelism().map_or(1, |count| count.get().min(4))
    } else {
        1
    };
    if threads == 1 {
        return convert_chunk(pixels);
    }
    let chunk_size = pixels
        .len()
        .div_ceil(threads)
        .next_multiple_of(32)
        .max(MIN_CHUNK);
    std::thread::scope(|scope| {
        let mut chunks = pixels.chunks_mut(chunk_size);
        let first = chunks.next().unwrap();
        for chunk in chunks {
            scope.spawn(|| convert_chunk(chunk));
        }
        convert_chunk(first);
    });
}

fn convert_chunk(pixels: &mut [u8]) {
    #[cfg(target_arch = "x86_64")]
    let pixels = if std::is_x86_feature_detected!("avx2") {
        // Runtime detection includes OS support for the AVX register state.
        unsafe { rgba_avx2(pixels) }
    } else {
        pixels
    };
    for pixel in pixels.as_chunks_mut::<4>().0 {
        pixel.swap(0, 2);
        pixel[3] = 255;
    }
}

#[cfg(target_arch = "x86_64")]
#[target_feature(enable = "avx2")]
unsafe fn rgba_avx2(pixels: &mut [u8]) -> &mut [u8] {
    use std::arch::x86_64::*;
    let (chunks, remainder) = pixels.as_chunks_mut::<32>();
    let order = _mm256_setr_epi8(
        2, 1, 0, 3, 6, 5, 4, 7, 10, 9, 8, 11, 14, 13, 12, 15, 2, 1, 0, 3, 6, 5, 4, 7, 10, 9, 8, 11,
        14, 13, 12, 15,
    );
    let alpha = _mm256_set1_epi32(0xff00_0000u32 as i32);
    // Each unaligned load/store covers one complete chunk, never the tail.
    for chunk in chunks {
        unsafe {
            let input = _mm256_loadu_si256(chunk.as_ptr().cast());
            let output = _mm256_or_si256(_mm256_shuffle_epi8(input, order), alpha);
            _mm256_storeu_si256(chunk.as_mut_ptr().cast(), output);
        }
    }
    remainder
}

/// Transfer only to the WebView that passed the active capture checks. The
/// renderer receives a read-only mapping; older runtimes use normal binary IPC.
#[cfg(windows)]
pub async fn share(
    webview: &tauri::Webview,
    id: String,
    image: std::sync::Arc<image::RgbaImage>,
) -> bool {
    use webview2_com::Microsoft::Web::WebView2::Win32::{
        COREWEBVIEW2_SHARED_BUFFER_ACCESS_READ_ONLY, ICoreWebView2_17, ICoreWebView2Environment12,
    };
    use windows_core::{HSTRING, Interface};
    let (sender, receiver) = tokio::sync::oneshot::channel();
    if webview
        .with_webview(move |platform| {
            let result = (|| -> windows_core::Result<()> {
                unsafe {
                    let environment = platform
                        .environment()
                        .cast::<ICoreWebView2Environment12>()?;
                    let core = platform
                        .controller()
                        .CoreWebView2()?
                        .cast::<ICoreWebView2_17>()?;
                    let shared = environment.CreateSharedBuffer(image.as_raw().len() as u64)?;
                    let mut destination = std::ptr::null_mut();
                    shared.Buffer(&mut destination)?;
                    // The mapping is exactly the validated image's byte length and
                    // remains writable here until posted to the renderer read-only.
                    std::ptr::copy_nonoverlapping(
                        image.as_raw().as_ptr(),
                        destination,
                        image.as_raw().len(),
                    );
                    let metadata =
                        HSTRING::from(serde_json::json!({"kind":"screenshot","id":id}).to_string());
                    core.PostSharedBufferToScript(
                        &shared,
                        COREWEBVIEW2_SHARED_BUFFER_ACCESS_READ_ONLY,
                        &metadata,
                    )?;
                }
                Ok(())
            })();
            let _ = sender.send(result.is_ok());
        })
        .is_err()
    {
        return false;
    }
    receiver.await.unwrap_or(false)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn conversion_preserves_colors_and_handles_unaligned_tails() {
        for offset in 0..16 {
            for count in 0..65 {
                let mut bytes: Vec<_> = (0..offset + count * 4 + 16)
                    .map(|i| (i * 71 + 19) as u8)
                    .collect();
                let original = bytes.clone();
                opaque_rgba(&mut bytes[offset..offset + count * 4]);
                assert_eq!(&bytes[..offset], &original[..offset]);
                assert_eq!(
                    &bytes[offset + count * 4..],
                    &original[offset + count * 4..]
                );
                for i in (offset..offset + count * 4).step_by(4) {
                    assert_eq!(
                        &bytes[i..i + 4],
                        &[original[i + 2], original[i + 1], original[i], 255]
                    );
                }
            }
        }
    }
}
