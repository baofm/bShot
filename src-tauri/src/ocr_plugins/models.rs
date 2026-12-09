//! Only the built-in PaddleOCR settings window can manage this pinned catalog.
use super::*;
use bshot_ocr_plugin_api::paddle_models::{self, Model, ModelFile};
use serde_json::Value;
use sha2::{Digest, Sha256};
use tokio_util::sync::CancellationToken;

static DOWNLOAD: Mutex<Option<Job>> = Mutex::new(None);

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Progress {
    model_id: String,
    downloaded: u64,
    total: u64,
    state: String,
    error: Option<String>,
}
struct Job {
    progress: Progress,
    cancel: CancellationToken,
}
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ModelInfo {
    id: String,
    name: String,
    description: String,
    bytes: u64,
    installed: bool,
    builtin: bool,
    enabled: bool,
    cached: bool,
}
#[derive(Serialize)]
pub struct Status {
    models: Vec<ModelInfo>,
    download: Option<Progress>,
}

fn authorize(label: &str) -> Result<()> {
    if label != settings::window_label(builtin::ID) {
        return Err("仅内置 PaddleOCR 设置窗口可以管理语言模型".into());
    }
    Ok(())
}

fn cache_root(store: &Store) -> Result<PathBuf> {
    // Separate from bundled resources, so repair/upgrades preserve downloads.
    let mut root = store.root.clone();
    for component in ["model-cache", "paddle-v5-f838a085c39b"] {
        root.push(component);
        builtin::directory(&root)?;
    }
    Ok(root)
}

#[cfg(test)]
fn verify(bytes: &[u8], file: &ModelFile) -> Result<()> {
    if bytes.len() as u64 != file.bytes || format!("{:x}", Sha256::digest(bytes)) != file.sha256 {
        return Err(format!("语言模型文件校验失败：{}，请重新下载", file.name).into());
    }
    Ok(())
}

fn installed(root: &Path, model: &Model) -> bool {
    model.files.iter().all(|file| {
        let relative = format!("{}/{}", model.id, file.name);
        checked_file(root, &relative)
            .and_then(|path| verify_file(&path, file))
            .is_ok()
    })
}

pub(super) fn validate_settings(store: &Store, values: &Value) -> Result<(PathBuf, Vec<String>)> {
    paddle_models::Settings::parse(Some(values.clone()))?;
    let root = cache_root(store)?;
    let active = active_models(&root, values)?;
    if active.is_empty() {
        return Err("请至少勾选一个可用的语言模型".into());
    }
    Ok((root, active))
}

pub(super) fn active_models(root: &Path, values: &Value) -> Result<Vec<String>> {
    let settings = paddle_models::Settings::parse(Some(values.clone()))?;
    let mut active = Vec::new();
    if !settings
        .disabled_models
        .iter()
        .any(|id| id == paddle_models::BUILTIN)
    {
        active.push(paddle_models::BUILTIN.into());
    }
    active.extend(
        paddle_models::catalog()
            .models
            .iter()
            .filter(|model| !settings.disabled_models.contains(&model.id) && installed(root, model))
            .map(|model| model.id.clone()),
    );
    Ok(active)
}

fn status(store: &Store) -> Result<Status> {
    let root = cache_root(store)?;
    let settings = paddle_models::Settings::parse(Some(store.plugin_settings(builtin::ID)?))?;
    let mut models = vec![ModelInfo {
        id: paddle_models::BUILTIN.into(),
        name: "简体中文 / 繁体中文 / 英文 / 日文".into(),
        description: "同时支持汉语拼音，无需下载。此组语言共用一个模型，文件始终保留。".into(),
        bytes: 0,
        installed: true,
        builtin: true,
        enabled: !settings
            .disabled_models
            .iter()
            .any(|id| id == paddle_models::BUILTIN),
        cached: true,
    }];
    models.extend(
        paddle_models::catalog()
            .models
            .iter()
            .map(|model| {
                let is_installed = installed(&root, model);
                ModelInfo {
                    id: model.id.clone(),
                    name: model.name.clone(),
                    description: model.description.clone(),
                    bytes: model.files.iter().map(|file| file.bytes).sum(),
                    installed: is_installed,
                    builtin: false,
                    enabled: is_installed && !settings.disabled_models.contains(&model.id),
                    cached: root.join(&model.id).exists(),
                }
            }),
    );
    let download = DOWNLOAD
        .lock()
        .map_err(|_| "模型下载状态不可用")?
        .as_ref()
        .map(|job| job.progress.clone());
    Ok(Status { models, download })
}

async fn download_files(
    client: &reqwest::Client,
    source: &str,
    model: &Model,
    cancel: &CancellationToken,
    mut progress: impl FnMut(u64),
) -> Result<Vec<tempfile::NamedTempFile>> {
    use std::io::Write;
    let work = async {
        let mut files = Vec::new();
        let mut total = 0;
        for file in &model.files {
            let mut response = client
                .get(format!("{source}/models/{}", file.name))
                .send()
                .await
                .map_err(|e| crate::error::Error::io(format!("下载失败，请检查网络后重试：{e}")))?
                .error_for_status()
                .map_err(|e| crate::error::Error::io(format!("模型服务器返回错误：{e}")))?;
            if response
                .content_length()
                .is_some_and(|size| size != file.bytes)
            {
                return Err("模型下载大小不匹配，请重试".into());
            }
            let mut temp = tempfile::NamedTempFile::new().map_err(crate::error::Error::io)?;
            let mut hasher = Sha256::new();
            let mut written = 0u64;
            while let Some(chunk) = response
                .chunk()
                .await
                .map_err(|e| crate::error::Error::io(format!("模型下载中断：{e}")))?
            {
                if written + chunk.len() as u64 > file.bytes {
                    return Err("模型下载超过预期大小".into());
                }
                temp.write_all(&chunk).map_err(crate::error::Error::io)?;
                hasher.update(&chunk);
                written += chunk.len() as u64;
                total += chunk.len() as u64;
                progress(total);
            }
            temp.flush().map_err(crate::error::Error::io)?;
            if written != file.bytes || format!("{:x}", hasher.finalize()) != file.sha256 {
                return Err(format!("语言模型文件校验失败：{}，请重新下载", file.name).into());
            }
            files.push(temp);
        }
        Ok(files)
    };
    tokio::select! {
        biased;
        _ = cancel.cancelled() => Err("下载已取消".into()),
        result = work => result,
    }
}

fn verify_file(path: &Path, file: &ModelFile) -> Result<()> {
    use std::io::Read;
    let mut reader = fs::File::open(path).map_err(crate::error::Error::io)?;
    let mut hasher = Sha256::new();
    let mut buffer = [0u8; 64 * 1024];
    let mut total = 0u64;
    loop {
        let count = reader.read(&mut buffer).map_err(crate::error::Error::io)?;
        if count == 0 {
            break;
        }
        total += count as u64;
        if total > file.bytes {
            return Err(format!("语言模型文件校验失败：{}，请重新下载", file.name).into());
        }
        hasher.update(&buffer[..count]);
    }
    if total != file.bytes || format!("{:x}", hasher.finalize()) != file.sha256 {
        return Err(format!("语言模型文件校验失败：{}，请重新下载", file.name).into());
    }
    Ok(())
}

fn install_temp_files(store: &Store, model: &Model, files: &[tempfile::NamedTempFile]) -> Result<()> {
    if files.len() != model.files.len() {
        return Err("语言模型文件不完整".into());
    }
    for (file, temp) in model.files.iter().zip(files) {
        verify_file(temp.path(), file)?;
    }
    let root = cache_root(store)?;
    let directory = root.join(&model.id);
    builtin::directory(&directory)?;
    for (file, temp) in model.files.iter().zip(files) {
        let path = directory.join(&file.name);
        if fs::symlink_metadata(&path).is_ok() {
            checked_file(&root, &format!("{}/{}", model.id, file.name))?;
        }
        if verify_file(&path, file).is_err() {
            let bytes = fs::read(temp.path()).map_err(crate::error::Error::io)?;
            storage::atomic_write(&path, &bytes)?;
        }
    }
    Ok(())
}

#[cfg(test)]
fn install_files(store: &Store, model: &Model, files: &[Vec<u8>]) -> Result<()> {
    // Validate the whole pair before publishing either file. Each replacement
    // is atomic and has fixed contents; a partially published pair is unusable
    // until both hashes pass. Valid existing models are never overwritten.
    if files.len() != model.files.len() {
        return Err("语言模型文件不完整".into());
    }
    for (file, bytes) in model.files.iter().zip(files) {
        verify(bytes, file)?;
    }
    let root = cache_root(store)?;
    let directory = root.join(&model.id);
    builtin::directory(&directory)?;
    for (file, bytes) in model.files.iter().zip(files) {
        let path = directory.join(&file.name);
        if fs::symlink_metadata(&path).is_ok() {
            checked_file(&root, &format!("{}/{}", model.id, file.name))?;
        }
        if !read_limited(&path, file.bytes).is_ok_and(|bytes| verify(&bytes, file).is_ok()) {
            storage::atomic_write(&path, bytes)?;
        }
    }
    Ok(())
}

async fn download(model_id: String) -> Result<()> {
    let model = paddle_models::model(&model_id)?;
    let cancel = CancellationToken::new();
    {
        let mut state = DOWNLOAD.lock().map_err(|_| "模型下载状态不可用")?;
        if state
            .as_ref()
            .is_some_and(|job| job.progress.state == "downloading")
        {
            return Err("已有语言模型正在下载，请等待完成或取消".into());
        }
        *state = Some(Job {
            progress: Progress {
                model_id,
                downloaded: 0,
                total: model.files.iter().map(|file| file.bytes).sum(),
                state: "downloading".into(),
                error: None,
            },
            cancel: cancel.clone(),
        });
    }
    let result: Result<()> = async {
        let client = reqwest::Client::builder()
            .connect_timeout(Duration::from_secs(15))
            .timeout(Duration::from_secs(300))
            .https_only(true)
            .redirect(reqwest::redirect::Policy::none())
            .user_agent(concat!("bShot/", env!("CARGO_PKG_VERSION")))
            .build()
            .map_err(crate::error::Error::io)?;
        let files = download_files(
            &client,
            &paddle_models::catalog().source,
            model,
            &cancel,
            |downloaded| {
                if let Ok(mut state) = DOWNLOAD.lock()
                    && let Some(job) = state.as_mut()
                {
                    job.progress.downloaded = downloaded;
                }
            },
        )
        .await?;
        let commit_cancel = cancel.clone();
        tauri::async_runtime::spawn_blocking(move || {
            let _mutation = MUTATION.lock().map_err(|_| "OCR 插件管理器不可用")?;
            if commit_cancel.is_cancelled() {
                return Err("下载已取消".into());
            }
            install_temp_files(&store()?, model, &files)
        })
        .await
        .map_err(crate::error::Error::io)?
    }
    .await;
    if let Ok(mut state) = DOWNLOAD.lock()
        && let Some(job) = state.as_mut()
    {
        job.progress.state = if result.is_ok() {
            "completed"
        } else if cancel.is_cancelled() {
            "cancelled"
        } else {
            "failed"
        }
        .into();
        job.progress.error = result.as_ref().err().map(ToString::to_string);
    }
    result
}

fn remove_files(store: &Store, model: &Model) -> Result<()> {
    let root = cache_root(store)?;
    let directory = root.join(&model.id);
    if !directory.try_exists().map_err(crate::error::Error::io)? {
        return Ok(());
    }
    builtin::directory(&directory)?;
    // Delete only pinned model files, after checking every path. Never follow
    // links or recursively remove a path supplied by a settings page.
    let mut paths = Vec::new();
    for file in &model.files {
        let path = directory.join(&file.name);
        match fs::symlink_metadata(&path) {
            Ok(_) => paths.push(checked_file(&root, &format!("{}/{}", model.id, file.name))?),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => (),
            Err(e) => return Err(crate::error::Error::io(e)),
        }
    }
    for path in paths {
        fs::remove_file(path).map_err(crate::error::Error::io)?;
    }
    // Leave unrecognized files alone, if another tool put any in this folder.
    if fs::read_dir(&directory)
        .map_err(crate::error::Error::io)?
        .next()
        .is_none()
    {
        fs::remove_dir(directory).map_err(crate::error::Error::io)?;
    }
    Ok(())
}

fn enable_download(store: &Store, id: &str) -> Result<()> {
    let mut values = store.plugin_settings(builtin::ID)?;
    if let Some(disabled) = values
        .get_mut("disabledModels")
        .and_then(Value::as_array_mut)
    {
        disabled.retain(|value| value.as_str() != Some(id));
        store.save_plugin_settings(builtin::ID, &values)?;
    }
    Ok(())
}

fn remove_model(store: &Store, id: &str) -> Result<()> {
    let model = paddle_models::model(id)?; // Excludes the built-in model.
    {
        let state = DOWNLOAD.lock().map_err(|_| "模型下载状态不可用")?;
        if state
            .as_ref()
            .is_some_and(|job| job.progress.state == "downloading" && job.progress.model_id == id)
        {
            return Err("此语言模型正在下载，请先取消下载".into());
        }
    }
    remove_files(store, model)?;
    let root = cache_root(store)?;
    let mut values = store.plugin_settings(builtin::ID)?;
    // Removing the last enabled optional model restores the built-in choice.
    if active_models(&root, &values)?.is_empty() {
        if let Some(disabled) = values
            .get_mut("disabledModels")
            .and_then(Value::as_array_mut)
        {
            disabled.retain(|value| value.as_str() != Some(paddle_models::BUILTIN));
        }
        store.save_plugin_settings(builtin::ID, &values)?;
    }
    Ok(())
}

#[tauri::command]
pub async fn paddle_model_action(
    app: AppHandle,
    webview: Webview,
    action: String,
    model_id: Option<String>,
) -> Result<Status> {
    authorize(webview.label())?;
    match action.as_str() {
        "list" => (),
        "download" => {
            let id = model_id.ok_or("缺少语言模型标识")?;
            download(id.clone()).await?;
            // Newly downloaded languages participate immediately, including in
            // existing pins. Do not rewrite the user's other settings.
            change(app, move |store| enable_download(store, &id)).await?;
        }
        "remove" => {
            let id = model_id.ok_or("缺少语言模型标识")?;
            change(app, move |store| remove_model(store, &id)).await?;
        }
        "cancel" => {
            let state = DOWNLOAD.lock().map_err(|_| "模型下载状态不可用")?;
            if let Some(job) = state.as_ref() {
                job.cancel.cancel();
            }
        }
        _ => return Err("未知的语言模型操作".into()),
    }
    tauri::async_runtime::spawn_blocking(|| status(&store()?))
        .await
        .map_err(crate::error::Error::io)?
}

#[cfg(test)]
mod tests {
    use std::io::Read;
    use super::*;
    use std::io::Write;

    fn fixture() -> (Model, Vec<Vec<u8>>) {
        let bytes = vec![
            b"recognition model".to_vec(),
            "a\nb\n韩\n".as_bytes().to_vec(),
        ];
        let files = ["rec.mnn", "dict.txt"]
            .into_iter()
            .zip(&bytes)
            .map(|(name, bytes)| ModelFile {
                name: name.into(),
                bytes: bytes.len() as u64,
                sha256: format!("{:x}", Sha256::digest(bytes)),
            })
            .collect::<Vec<_>>()
            .try_into()
            .ok()
            .unwrap();
        (
            Model {
                id: "fixture".into(),
                name: "fixture".into(),
                description: String::new(),
                files,
            },
            bytes,
        )
    }

    #[test]
    fn only_builtin_settings_can_manage_models() {
        assert!(authorize("ocr-plugin-settings-paddle-ocr").is_ok());
        for label in [
            "main",
            "screenshot-ocr-1",
            "ocr-plugin-settings-other",
            "ocr-plugin-settings-paddle-ocr-extra",
        ] {
            assert!(authorize(label).is_err());
        }
    }

    #[test]
    fn incomplete_or_corrupt_downloads_never_replace_valid_files() {
        let temp = tempfile::tempdir().unwrap();
        let store = super::super::tests::test_store(temp.path());
        let (model, bytes) = fixture();
        let root = cache_root(&store).unwrap();
        assert!(!installed(&root, &model));
        assert!(install_files(&store, &model, &bytes[..1]).is_err());
        assert!(!root.join(&model.id).exists());
        install_files(&store, &model, &bytes).unwrap();
        assert!(installed(&root, &model));
        let mut corrupt = bytes.clone();
        corrupt[1][0] ^= 1;
        assert!(install_files(&store, &model, &corrupt).is_err());
        assert!(installed(&root, &model));
        fs::write(root.join("fixture/dict.txt"), b"bad").unwrap();
        assert!(!installed(&root, &model));
        install_files(&store, &model, &bytes).unwrap();
        assert!(installed(&root, &model));
        assert!(validate_settings(&store, &serde_json::json!({})).is_ok());
        assert_eq!(
            active_models(&root, &serde_json::json!({"model":"korean"})).unwrap(),
            [paddle_models::BUILTIN]
        );
        assert!(
            validate_settings(&store, &serde_json::json!({"disabledModels":["builtin"]})).is_err()
        );
        assert!(validate_settings(&store, &serde_json::json!({"model":"../escape"})).is_err());
        fs::write(root.join("fixture/keep.txt"), b"unrelated").unwrap();
        remove_files(&store, &model).unwrap();
        assert!(!installed(&root, &model));
        assert_eq!(
            fs::read(root.join("fixture/keep.txt")).unwrap(),
            b"unrelated"
        );
        assert!(remove_model(&store, paddle_models::BUILTIN).is_err());
    }

    #[tokio::test(flavor = "current_thread")]
    async fn download_checks_both_files_and_reports_progress() {
        let (model, bytes) = fixture();
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let source = format!("http://{}", listener.local_addr().unwrap());
        let serving = bytes.clone();
        let server = std::thread::spawn(move || {
            for bytes in serving {
                let (mut stream, _) = listener.accept().unwrap();
                let mut request = [0; 4096];
                let _ = stream.read(&mut request).unwrap();
                write!(
                    stream,
                    "HTTP/1.1 200 OK\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
                    bytes.len()
                )
                .unwrap();
                stream.write_all(&bytes).unwrap();
            }
        });
        let client = reqwest::Client::builder()
            .no_proxy()
            .timeout(Duration::from_secs(3))
            .build()
            .unwrap();
        let mut progress = 0;
        let result = download_files(
            &client,
            &source,
            &model,
            &CancellationToken::new(),
            |value| progress = value,
        )
        .await
        .unwrap();
        server.join().unwrap();
        let actual: Vec<Vec<u8>> = result
            .iter()
            .map(|file| fs::read(file.path()).unwrap())
            .collect();
        assert_eq!(actual, bytes);
        assert_eq!(
            progress,
            model.files.iter().map(|file| file.bytes).sum::<u64>()
        );
    }

    #[tokio::test(flavor = "current_thread")]
    async fn cancellation_and_wrong_hash_fail_without_installing() {
        let (model, bytes) = fixture();
        let client = reqwest::Client::builder()
            .no_proxy()
            .timeout(Duration::from_secs(3))
            .build()
            .unwrap();
        let cancel = CancellationToken::new();
        cancel.cancel();
        assert_eq!(
            download_files(&client, "http://127.0.0.1:1", &model, &cancel, |_| panic!(
                "cancelled"
            ))
            .await
            .unwrap_err().message,
            "下载已取消"
        );
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let source = format!("http://{}", listener.local_addr().unwrap());
        let server = std::thread::spawn(move || {
            let (mut stream, _) = listener.accept().unwrap();
            let mut request = [0; 4096];
            let _ = stream.read(&mut request).unwrap();
            let mut body = bytes[0].clone();
            body[0] ^= 1;
            write!(
                stream,
                "HTTP/1.1 200 OK\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
                body.len()
            )
            .unwrap();
            stream.write_all(&body).unwrap();
        });
        let error = download_files(&client, &source, &model, &CancellationToken::new(), |_| {})
            .await
            .unwrap_err();
        server.join().unwrap();
        assert!(error.message.contains("校验失败"));
    }
}
