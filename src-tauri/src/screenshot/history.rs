use super::{ScreenshotSettings, document::Document};
use crate::{capture_image::CapturedImage, error::Result};
use serde::{Deserialize, Serialize};
use std::{
    fs,
    io::Read,
    path::{Path, PathBuf},
    sync::Arc,
};

const MAGIC: &[u8; 8] = b"BTSHOT01";
const MAX_HEADER: usize = 4 * 1024 * 1024;
const MAX_FILE: u64 = 70 * 1024 * 1024;

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Record {
    pub id: String,
    pub width: u32,
    pub height: u32,
    pub updated_at: i64,
    pub document: Document,
    #[serde(default)]
    pub favorite: bool,
    #[serde(default)]
    pub note: String,
    #[serde(default)]
    pub ocr_text: Option<String>,
    original_bytes: usize,
    rendered_bytes: usize,
    thumbnail_bytes: usize,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Entry {
    pub id: String,
    pub width: u32,
    pub height: u32,
    pub updated_at: i64,
    pub bytes: u64,
    pub error: Option<String>,
    pub favorite: bool,
    pub note: String,
    pub indexed: bool,
}

pub fn path(root: &Path, id: &str) -> Result<PathBuf> {
    let parsed = uuid::Uuid::parse_str(id).map_err(|_| "截图历史标识无效")?;
    if parsed.simple().to_string() != id {
        return Err("截图历史标识无效".into());
    }
    Ok(root.join(format!("{id}.bshot")))
}

fn header(file: &mut fs::File) -> Result<Record> {
    if file.metadata().map_err(crate::error::Error::io)?.len() > MAX_FILE {
        return Err("截图历史文件过大".into());
    }
    let mut prefix = [0u8; 12];
    file.read_exact(&mut prefix).map_err(crate::error::Error::io)?;
    if &prefix[..8] != MAGIC {
        return Err("截图历史文件格式不支持".into());
    }
    let len = u32::from_le_bytes(prefix[8..].try_into().unwrap()) as usize;
    if len > MAX_HEADER {
        return Err("截图历史标注过大".into());
    }
    let mut bytes = vec![0; len];
    file.read_exact(&mut bytes).map_err(crate::error::Error::io)?;
    let record: Record = serde_json::from_slice(&bytes).map_err(crate::error::Error::io)?;
    if record.width == 0
        || record.height == 0
        || u64::from(record.width) * u64::from(record.height)
            > crate::clipboard_image::MAX_PIXELS as u64
        || record.original_bytes > 32 * 1024 * 1024
        || record.rendered_bytes > 32 * 1024 * 1024
        || record.thumbnail_bytes > 1024 * 1024
        || file.metadata().map_err(crate::error::Error::io)?.len()
            != (12 + len + record.original_bytes + record.rendered_bytes + record.thumbnail_bytes)
                as u64
    {
        return Err("截图历史文件不完整".into());
    }
    record.document.validate(record.width, record.height)?;
    Ok(record)
}

pub fn list(root: &Path) -> Result<Vec<Entry>> {
    list_matching(root, None)
}

fn list_matching(root: &Path, query: Option<&str>) -> Result<Vec<Entry>> {
    let query = query.map(|text| text.trim().to_lowercase());
    if query.as_ref().is_some_and(|q| q.chars().count() > 500) { return Err("搜索文字最多 500 个字符".into()); }
    if !root.exists() {
        return Ok(vec![]);
    }
    let mut entries = vec![];
    for item in fs::read_dir(root).map_err(crate::error::Error::io)? {
        let item = item.map_err(crate::error::Error::io)?;
        let file_path = item.path();
        if file_path.extension().and_then(|e| e.to_str()) != Some("bshot") {
            continue;
        }
        let id = file_path
            .file_stem()
            .unwrap()
            .to_string_lossy()
            .into_owned();
        if path(root, &id).is_err() {
            continue;
        }
        let bytes = item.metadata().map_err(crate::error::Error::io)?.len();
        match fs::File::open(&file_path)
            .map_err(crate::error::Error::io)
            .and_then(|mut file| header(&mut file))
        {
            Ok(record) if record.id == id => {
                if query.as_ref().is_some_and(|q| !record.note.to_lowercase().contains(q)
                    && !record.ocr_text.as_ref().is_some_and(|text| text.to_lowercase().contains(q))) { continue; }
                entries.push(Entry {
                id,
                width: record.width,
                height: record.height,
                updated_at: record.updated_at,
                bytes,
                error: None,
                favorite: record.favorite,
                note: record.note,
                indexed: record.ocr_text.is_some(),
            }); },
            result if query.is_none() => entries.push(Entry {
                id,
                width: 0,
                height: 0,
                updated_at: 0,
                bytes,
                error: Some(result.err().map_or_else(|| "截图历史标识不匹配".to_owned(), |e| e.to_string())),
                favorite: false,
                note: String::new(),
                indexed: false,
            }),
            _ => (),
        }
    }
    entries.sort_by(|a, b| {
        b.updated_at
            .cmp(&a.updated_at)
            .then_with(|| a.id.cmp(&b.id))
    });
    Ok(entries)
}

pub fn read(root: &Path, id: &str, kind: &str) -> Result<(Record, Vec<u8>)> {
    use std::io::{Seek, SeekFrom};
    let mut file = fs::File::open(path(root, id)?).map_err(crate::error::Error::io)?;
    let record = header(&mut file)?;
    if record.id != id {
        return Err("截图历史标识不匹配".into());
    }
    let (skip, count) = match kind {
        "original" => (0, record.original_bytes),
        "rendered" => (record.original_bytes, record.rendered_bytes),
        "thumbnail" => (
            record.original_bytes + record.rendered_bytes,
            record.thumbnail_bytes,
        ),
        _ => return Err("截图图片类型无效".into()),
    };
    file.seek(SeekFrom::Current(skip as i64))
        .map_err(crate::error::Error::io)?;
    let mut bytes = vec![0; count];
    file.read_exact(&mut bytes).map_err(crate::error::Error::io)?;
    Ok((record, bytes))
}

pub fn remove(root: &Path, id: &str) -> Result<()> {
    match fs::remove_file(path(root, id)?) {
        Ok(()) => Ok(()),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(()),
        Err(error) => Err(crate::error::Error::io(error)),
    }
}

pub fn cleanup(root: &Path, settings: &ScreenshotSettings) -> Result<()> {
    list_cleaned(root, settings).map(|_| ())
}

pub fn list_cleaned(root: &Path, settings: &ScreenshotSettings) -> Result<Vec<Entry>> {
    let mut entries = list(root)?;
    // Favorites are explicitly retained outside the automatic cleanup budget.
    let mut count = entries.iter().filter(|e| !e.favorite).count();
    let mut bytes: u64 = entries.iter().filter(|e| !e.favorite).map(|e| e.bytes).sum();
    while let Some(index) = entries.iter().rposition(|e| !e.favorite) {
        if count <= settings.history_limit as usize
            && bytes <= u64::from(settings.history_max_mb) * 1024 * 1024
        {
            break;
        }
        let entry = &entries[index];
        remove(root, &entry.id)?;
        bytes = bytes.saturating_sub(entry.bytes);
        count -= 1;
        entries.remove(index);
    }
    Ok(entries)
}

pub fn save(
    root: &Path,
    id: &str,
    original: &Arc<CapturedImage>,
    rendered: &Arc<CapturedImage>,
    document: Document,
    settings: &ScreenshotSettings,
) -> Result<bool> {
    if !settings.history_enabled {
        return Ok(false);
    }
    fs::create_dir_all(root).map_err(crate::error::Error::io)?;
    let decoded;
    let thumbnail = if let Some(cached) = &rendered.history_thumbnail {
        cached
    } else {
        decoded = image::DynamicImage::ImageRgba8(rendered.rgba()?)
            .thumbnail(240, 160)
            .into_rgba8();
        &decoded
    };
    let thumbnail =
        crate::capture_image::encode_png_mode(thumbnail, true)?;
    let previous = match fs::File::open(path(root, id)?) {
        Ok(mut file) => Some(header(&mut file)?),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => None,
        Err(error) => return Err(crate::error::Error::io(error)),
    };
    let record = Record {
        id: id.into(),
        width: original.summary.width,
        height: original.summary.height,
        updated_at: chrono::Utc::now().timestamp_millis(),
        document,
        favorite: previous.as_ref().is_some_and(|r| r.favorite),
        note: previous.map(|r| r.note).unwrap_or_default(),
        ocr_text: None,
        original_bytes: original.png.len(),
        rendered_bytes: rendered.png.len(),
        thumbnail_bytes: thumbnail.len(),
    };
    let metadata = serde_json::to_vec(&record).map_err(crate::error::Error::io)?;
    if metadata.len() > MAX_HEADER {
        return Err("截图标注过大，无法保存历史".into());
    }
    let size = 12 + metadata.len() + original.png.len() + rendered.png.len() + thumbnail.len();
    if !record.favorite && size as u64 > u64::from(settings.history_max_mb) * 1024 * 1024 {
        return Err("此图片超过历史容量限制，本次输出成功但未保存历史".into());
    }
    crate::storage::atomic_write_parts(&path(root, id)?, &[
        MAGIC, &(metadata.len() as u32).to_le_bytes(), &metadata,
        original.png.as_slice(), rendered.png.as_slice(), &thumbnail,
    ])?;
    cleanup(root, settings)?;
    Ok(true)
}

pub fn update_metadata(root: &Path, id: &str, note: Option<String>, favorite: Option<bool>) -> Result<()> {
    if note.is_none() && favorite.is_none() { return Err("缺少历史修改内容".into()); }
    if note.as_ref().is_some_and(|value| value.chars().count() > 500) {
        return Err("截图备注最多 500 个字符".into());
    }
    rewrite_header(root, id, |record| {
        if let Some(note) = note { record.note = note.trim().to_owned(); }
        if let Some(favorite) = favorite { record.favorite = favorite; }
        Ok(())
    })
}

fn rewrite_header(root: &Path, id: &str, change: impl FnOnce(&mut Record) -> Result<()>) -> Result<()> {
    let target = path(root, id)?;
    let mut source = fs::File::open(&target).map_err(crate::error::Error::io)?;
    let mut record = header(&mut source)?;
    if record.id != id { return Err("截图历史标识不匹配".into()); }
    change(&mut record)?;
    let metadata = serde_json::to_vec(&record).map_err(crate::error::Error::io)?;
    if metadata.len() > MAX_HEADER { return Err("截图历史标注过大".into()); }
    // Stream unchanged image payloads; editing a note must not decode or retain
    // full-sized source/rendered images in memory, or change the capture date.
    crate::storage::atomic_write_with(&target, |file| {
        use std::io::Write;
        file.write_all(MAGIC)?;
        file.write_all(&(metadata.len() as u32).to_le_bytes())?;
        file.write_all(&metadata)?;
        std::io::copy(&mut source, file)?;
        // Release the old file handle before the atomic replacement on Windows.
        drop(source);
        Ok(())
    })
}

pub fn save_index(root: &Path, id: &str, expected: &Record, text: String) -> Result<()> {
    rewrite_header(root, id, |record| {
        if record.updated_at != expected.updated_at || record.document.revision != expected.document.revision
            || record.rendered_bytes != expected.rendered_bytes {
            return Err("截图已更新，请重新建立文字索引".into());
        }
        record.ocr_text = Some(text.chars().take(50_000).collect());
        Ok(())
    })
}

pub fn search(root: &Path, query: &str) -> Result<Vec<Entry>> {
    list_matching(root, Some(query))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn image() -> Arc<CapturedImage> {
        Arc::new(
            CapturedImage::from_rgba(image::RgbaImage::from_pixel(
                8,
                6,
                image::Rgba([255, 0, 0, 255]),
            ))
            .unwrap(),
        )
    }

    #[test]
    fn history_roundtrip_retains_source_and_revision_and_replaces_one_record() {
        let root = tempfile::tempdir().unwrap();
        let image = image();
        let id = uuid::Uuid::new_v4().simple().to_string();
        let document = Document {
            revision: 7,
            ..Default::default()
        };
        assert!(
            save(
                root.path(),
                &id,
                &image,
                &image,
                document.clone(),
                &Default::default()
            )
            .unwrap()
        );
        let (record, bytes) = read(root.path(), &id, "original").unwrap();
        assert_eq!(bytes, *image.png);
        assert_eq!(record.document.revision, 7);
        assert_eq!(read(root.path(), &id, "rendered").unwrap().1, *image.png);
        let thumbnail = read(root.path(), &id, "thumbnail").unwrap().1;
        assert!(crate::image_file::decode(&thumbnail, "image/png").is_ok());
        save(
            root.path(),
            &id,
            &image,
            &image,
            Document {
                revision: 8,
                ..document
            },
            &Default::default(),
        )
        .unwrap();
        assert_eq!(list(root.path()).unwrap().len(), 1);
        assert_eq!(
            read(root.path(), &id, "original")
                .unwrap()
                .0
                .document
                .revision,
            8
        );
        remove(root.path(), &id).unwrap();
        assert!(list(root.path()).unwrap().is_empty());
        assert_eq!(image.rgba().unwrap().dimensions(), (8, 6));
    }

    #[test]
    fn count_and_byte_limits_cleanup_existing_records_and_keep_corruption_removable() {
        let root = tempfile::tempdir().unwrap();
        let image = image();
        for _ in 0..3 {
            save(
                root.path(),
                &uuid::Uuid::new_v4().simple().to_string(),
                &image,
                &image,
                Document::default(),
                &Default::default(),
            )
            .unwrap();
        }
        let remaining = list_cleaned(
            root.path(),
            &ScreenshotSettings {
                history_limit: 2,
                ..Default::default()
            },
        )
        .unwrap();
        assert_eq!(remaining.iter().map(|e| &e.id).collect::<Vec<_>>(), list(root.path()).unwrap().iter().map(|e| &e.id).collect::<Vec<_>>());
        assert_eq!(list(root.path()).unwrap().len(), 2);
        let broken = uuid::Uuid::new_v4().simple().to_string();
        let file = fs::File::create(path(root.path(), &broken).unwrap()).unwrap();
        file.set_len(17 * 1024 * 1024).unwrap();
        assert!(
            list(root.path())
                .unwrap()
                .iter()
                .any(|entry| entry.id == broken && entry.error.is_some())
        );
        cleanup(
            root.path(),
            &ScreenshotSettings {
                history_max_mb: 16,
                ..Default::default()
            },
        )
        .unwrap();
        assert!(!path(root.path(), &broken).unwrap().exists());
        assert_eq!(list(root.path()).unwrap().len(), 2);
    }

    #[test]
    fn disabled_history_does_not_create_files_and_path_traversal_is_rejected() {
        let root = tempfile::tempdir().unwrap();
        let image = image();
        assert!(
            !save(
                root.path(),
                &uuid::Uuid::new_v4().simple().to_string(),
                &image,
                &image,
                Document::default(),
                &ScreenshotSettings {
                    history_enabled: false,
                    ..Default::default()
                }
            )
            .unwrap()
        );
        assert!(list(root.path()).unwrap().is_empty());
        for id in [
            "../private",
            "",
            "00000000-0000-0000-0000-000000000000",
            "C:\\private",
        ] {
            assert!(path(root.path(), id).is_err());
        }
    }

    #[test]
    fn truncated_history_is_reported_without_breaking_the_list() {
        let root = tempfile::tempdir().unwrap();
        let image = image();
        let id = uuid::Uuid::new_v4().simple().to_string();
        save(
            root.path(),
            &id,
            &image,
            &image,
            Document::default(),
            &Default::default(),
        )
        .unwrap();
        let file = fs::OpenOptions::new()
            .write(true)
            .open(path(root.path(), &id).unwrap())
            .unwrap();
        file.set_len(14).unwrap();
        assert!(read(root.path(), &id, "original").is_err());
        assert!(list(root.path()).unwrap()[0].error.is_some());
        remove(root.path(), &id).unwrap();
    }

    #[test]
    fn favorite_and_note_survive_edits_and_protect_records_from_automatic_cleanup() {
        let root = tempfile::tempdir().unwrap();
        let image = image();
        let settings = ScreenshotSettings { history_limit: 1, ..Default::default() };
        let favorite = uuid::Uuid::new_v4().simple().to_string();
        save(root.path(), &favorite, &image, &image, Default::default(), &settings).unwrap();
        let before = read(root.path(), &favorite, "original").unwrap().0;
        let payloads = ["original", "rendered", "thumbnail"].map(|kind| read(root.path(), &favorite, kind).unwrap().1);
        update_metadata(root.path(), &favorite, Some(" 工作参考 ".into()), Some(true)).unwrap();
        for (kind, bytes) in ["original", "rendered", "thumbnail"].into_iter().zip(&payloads) {
            let (record, after) = read(root.path(), &favorite, kind).unwrap();
            assert_eq!(&after, bytes);
            assert_eq!(record.updated_at, before.updated_at);
            assert_eq!(record.note, "工作参考");
            assert!(record.favorite);
        }
        let protected = fs::read(path(root.path(), &favorite).unwrap()).unwrap();
        assert!(update_metadata(root.path(), &favorite, Some("字".repeat(501)), Some(false)).is_err());
        assert_eq!(fs::read(path(root.path(), &favorite).unwrap()).unwrap(), protected);
        for _ in 0..3 {
            let id = uuid::Uuid::new_v4().simple().to_string();
            save(root.path(), &id, &image, &image, Default::default(), &settings).unwrap();
        }
        let entries = list_cleaned(root.path(), &settings).unwrap();
        assert_eq!(entries.len(), 2);
        assert!(entries.iter().any(|e| e.id == favorite && e.favorite && e.note == "工作参考"));
        save(root.path(), &favorite, &image, &image, Document { revision: 2, ..Default::default() }, &settings).unwrap();
        let record = read(root.path(), &favorite, "rendered").unwrap().0;
        assert!(record.favorite);assert_eq!(record.note, "工作参考");assert_eq!(record.document.revision, 2);
        remove(root.path(), &favorite).unwrap();
        assert_eq!(list(root.path()).unwrap().len(), 1);
    }

    #[test]
    fn legacy_header_without_metadata_stays_readable_and_upgrade_preserves_payload() {
        let root = tempfile::tempdir().unwrap();
        let image = image();
        let id = uuid::Uuid::new_v4().simple().to_string();
        save(root.path(), &id, &image, &image, Default::default(), &Default::default()).unwrap();
        let target = path(root.path(), &id).unwrap();
        let bytes = fs::read(&target).unwrap();
        let size = u32::from_le_bytes(bytes[8..12].try_into().unwrap()) as usize;
        let mut header: serde_json::Value = serde_json::from_slice(&bytes[12..12+size]).unwrap();
        header.as_object_mut().unwrap().remove("favorite");header.as_object_mut().unwrap().remove("note");
        let legacy = serde_json::to_vec(&header).unwrap();
        crate::storage::atomic_write_parts(&target, &[MAGIC, &(legacy.len() as u32).to_le_bytes(), &legacy, &bytes[12+size..]]).unwrap();
        assert!(!list(root.path()).unwrap()[0].favorite);
        update_metadata(root.path(), &id, None, Some(true)).unwrap();
        assert_eq!(read(root.path(), &id, "original").unwrap().1, *image.png);
        assert!(list(root.path()).unwrap()[0].favorite);
    }

    #[test]
    fn search_uses_index_without_decoding_and_rejects_stale_index() {
        let root = tempfile::tempdir().unwrap();
        let image = image();
        let id = uuid::Uuid::new_v4().simple().to_string();
        save(root.path(), &id, &image, &image, Default::default(), &Default::default()).unwrap();
        let original = read(root.path(), &id, "rendered").unwrap().0;
        save_index(root.path(), &id, &original, "Invoice 订单 12345".into()).unwrap();
        assert_eq!(search(root.path(), "invoice").unwrap()[0].id, id);
        assert_eq!(search(root.path(), "订单").unwrap().len(), 1);
        assert!(search(root.path(), "missing").unwrap().is_empty());
        update_metadata(root.path(), &id, Some("项目".into()), Some(true)).unwrap();
        assert_eq!(search(root.path(), "项目").unwrap().len(), 1);
        assert_eq!(search(root.path(), "12345").unwrap().len(), 1);
        fs::write(path(root.path(), &uuid::Uuid::new_v4().simple().to_string()).unwrap(), b"bad").unwrap();
        assert_eq!(search(root.path(), "Invoice").unwrap().len(), 1);
        save(root.path(), &id, &image, &image, Document { revision:1,..Default::default() }, &Default::default()).unwrap();
        assert!(search(root.path(), "12345").unwrap().is_empty());
        assert!(save_index(root.path(), &id, &original, "stale".into()).is_err());
        assert!(!list(root.path()).unwrap().iter().find(|e|e.id==id).unwrap().indexed);
    }
}
