use crate::sync_ext::MutexExt;
use crate::error::Result;
use tauri::{AppHandle, Manager};

#[cfg(windows)]
fn location(app: &AppHandle) -> (String, String) {
    // Isolated desktop tests must never register themselves for Windows login.
    let key = if std::env::var_os("BSHOT_DATA_DIR").is_some() {
        use sha2::{Digest, Sha256};
        let path = app.state::<crate::state::AppState>().data_dir.to_string_lossy().into_owned();
        format!("Software\\bShot\\StartupTests\\{:x}",Sha256::digest(path.as_bytes()))
    } else { "Software\\Microsoft\\Windows\\CurrentVersion\\Run".into() };
    (key, app.config().identifier.clone())
}

#[cfg(windows)]
fn wide(value: &str) -> Vec<u16> { value.encode_utf16().chain(Some(0)).collect() }

#[cfg(windows)]
pub fn read(app: &AppHandle) -> Result<Option<String>> {
    use windows::{core::PCWSTR, Win32::{Foundation::{ERROR_FILE_NOT_FOUND, ERROR_PATH_NOT_FOUND}, System::Registry::*}};
    let (key,name)=location(app);let key=wide(&key);let name=wide(&name);
    let mut data=vec![0u16;32768];let mut bytes=(data.len()*2) as u32;
    let status=unsafe{RegGetValueW(HKEY_CURRENT_USER,PCWSTR(key.as_ptr()),PCWSTR(name.as_ptr()),RRF_RT_REG_SZ,None,Some(data.as_mut_ptr().cast()),Some(&mut bytes))};
    if status==ERROR_FILE_NOT_FOUND||status==ERROR_PATH_NOT_FOUND{return Ok(None)}
    status.ok().map_err(|e|crate::error::Error::io(format!("无法读取开机启动项：{e}")))?;
    Ok(Some(String::from_utf16_lossy(&data[..(bytes as usize/2).saturating_sub(1)])))
}

#[cfg(windows)]
pub fn write(app: &AppHandle, value: Option<&str>) -> Result<()> {
    use windows::{core::PCWSTR, Win32::{Foundation::{ERROR_FILE_NOT_FOUND,ERROR_PATH_NOT_FOUND},System::Registry::*}};
    let (key,name)=location(app);let key=wide(&key);let name=wide(&name);
    unsafe{
        if let Some(value)=value{
            let mut handle=HKEY::default();
            RegCreateKeyExW(HKEY_CURRENT_USER,PCWSTR(key.as_ptr()),None,PCWSTR::null(),REG_OPTION_NON_VOLATILE,KEY_SET_VALUE,None,&mut handle,None)
                .ok().map_err(|e|crate::error::Error::io(format!("无法创建开机启动项：{e}")))?;
            let value=wide(value);
            let status=RegSetKeyValueW(handle,PCWSTR::null(),PCWSTR(name.as_ptr()),REG_SZ.0,Some(value.as_ptr().cast()),(value.len()*2) as u32);
            let _=RegCloseKey(handle);
            status.ok().map_err(|e|crate::error::Error::io(format!("无法保存开机启动项：{e}")))
        }else{
            let status=RegDeleteKeyValueW(HKEY_CURRENT_USER,PCWSTR(key.as_ptr()),PCWSTR(name.as_ptr()));
            if status==ERROR_FILE_NOT_FOUND||status==ERROR_PATH_NOT_FOUND{Ok(())}else{status.ok().map_err(|e|crate::error::Error::io(format!("无法移除开机启动项：{e}")))}
        }
    }
}

pub fn command() -> Result<String> {
    let executable=std::env::current_exe().map_err(crate::error::Error::io)?;
    Ok(format!("\"{}\" --background",executable.display()))
}

#[cfg(target_os = "macos")]
pub fn read(app: &AppHandle) -> Result<Option<String>> {
    if std::env::var_os("BSHOT_DATA_DIR").is_some() {
        let path = app.state::<crate::state::AppState>().data_dir.join("login-test.json");
        return match std::fs::read(path) {
            Ok(bytes) => serde_json::from_slice(&bytes).map_err(crate::error::Error::io),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
            Err(e) => Err(crate::error::Error::io(e)),
        };
    }
    if crate::platform::macos::login_enabled() { Ok(Some(command()?)) } else { Ok(None) }
}

#[cfg(target_os = "macos")]
pub fn write(app: &AppHandle, value: Option<&str>) -> Result<()> {
    if std::env::var_os("BSHOT_DATA_DIR").is_some() {
        let path = app.state::<crate::state::AppState>().data_dir.join("login-test.json");
        return crate::storage::atomic_write(&path, &serde_json::to_vec(&value).map_err(crate::error::Error::io)?);
    }
    crate::platform::macos::set_login(value.is_some())
}

pub fn enabled(app:&AppHandle)->Result<bool>{Ok(read(app)?.as_deref()==Some(command()?.as_str()))}

pub fn status(app: &AppHandle) -> Result<&'static str> {
    #[cfg(target_os = "macos")]
    if std::env::var_os("BSHOT_DATA_DIR").is_none() { return Ok(crate::platform::macos::login_status()); }
    Ok(if enabled(app)? { "enabled" } else { "disabled" })
}

pub fn hidden(app:&AppHandle)->bool{
    std::env::args_os().any(|arg|arg=="--background")||app.state::<crate::state::AppState>().settings.lock_unpoisoned().start_hidden
}
