use crate::error::Result;
#[cfg(not(target_os = "macos"))]
use base64::Engine;

#[cfg(windows)]
fn protect(bytes: &[u8], encrypt: bool) -> Result<Vec<u8>> {
    use windows::Win32::{
        Foundation::{HLOCAL, LocalFree},
        Security::Cryptography::{
            CRYPT_INTEGER_BLOB, CRYPTPROTECT_UI_FORBIDDEN, CryptProtectData, CryptUnprotectData,
        },
    };
    let input = CRYPT_INTEGER_BLOB {
        cbData: bytes.len().try_into().map_err(|_| "翻译密钥过长")?,
        pbData: bytes.as_ptr() as *mut u8,
    };
    let mut output = CRYPT_INTEGER_BLOB::default();
    unsafe {
        let result = if encrypt {
            CryptProtectData(
                &input,
                windows::core::w!("bShot translation"),
                None,
                None,
                None,
                CRYPTPROTECT_UI_FORBIDDEN,
                &mut output,
            )
        } else {
            CryptUnprotectData(
                &input,
                None,
                None,
                None,
                None,
                CRYPTPROTECT_UI_FORBIDDEN,
                &mut output,
            )
        };
        result.map_err(|_| {
            if encrypt {
                "无法加密翻译密钥"
            } else {
                "无法解密翻译密钥，请在当前 Windows 账户下重新填写并保存"
            }
        })?;
        let data = std::slice::from_raw_parts(output.pbData, output.cbData as usize).to_vec();
        if !output.pbData.is_null() {
            let _ = LocalFree(Some(HLOCAL(output.pbData.cast())));
        }
        Ok(data)
    }
}

#[cfg(not(any(windows, target_os = "macos")))]
fn protect(_: &[u8], _: bool) -> Result<Vec<u8>> {
    Err("翻译密钥加密目前仅支持 Windows 和 macOS".into())
}

#[cfg(not(target_os = "macos"))]
pub fn encrypt(secret: &str) -> Result<String> {
    Ok(base64::engine::general_purpose::STANDARD.encode(protect(secret.as_bytes(), true)?))
}

#[cfg(not(target_os = "macos"))]
pub fn decrypt(secret: &str) -> Result<String> {
    let bytes = base64::engine::general_purpose::STANDARD
        .decode(secret)
        .map_err(|_| "翻译密钥数据无效，请重新配置")?;
    String::from_utf8(protect(&bytes, false)?).map_err(|_| "翻译密钥数据无效，请重新配置".into())
}

#[cfg(target_os = "macos")]
pub fn encrypt(secret: &str) -> Result<String> { crate::platform::macos::store_secret(secret) }

#[cfg(target_os = "macos")]
pub fn decrypt(secret: &str) -> Result<String> { crate::platform::macos::read_secret(secret) }

pub fn discard(secret: &str) {
    #[cfg(target_os = "macos")]
    crate::platform::macos::delete_secret(secret);
    #[cfg(not(target_os = "macos"))]
    let _ = secret;
}

#[cfg(all(test, windows))]
mod tests {
    use super::*;
    #[test]
    fn current_account_roundtrip_and_corruption() {
        let text = "test-secret-中文-123";
        let stored = encrypt(text).unwrap();
        assert!(!stored.contains(text));
        assert_eq!(decrypt(&stored).unwrap(), text);
        assert!(decrypt("not encrypted").is_err());
    }
}
