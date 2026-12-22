use crate::sync_ext::MutexExt;
use crate::error::Result;
use serde::{Deserialize,Serialize};
use tauri::{AppHandle,Manager,Window};

#[derive(Clone,Serialize,Deserialize)]
#[serde(default,rename_all="camelCase",deny_unknown_fields)]
pub struct SaveSettings { pub directory:String, pub template:String }
impl Default for SaveSettings {
    fn default()->Self{Self{directory:String::new(),template:"截图_{date}_{time}_{ms}".into()}}
}
impl SaveSettings {
    pub fn existing_directory(&self)->Option<&std::path::Path>{
        if self.directory.is_empty(){return None}
        let path=std::path::Path::new(&self.directory);
        (path.is_absolute()&&path.is_dir()).then_some(path)
    }
    #[cfg(test)]
    pub fn validate(&self)->Result<()>{self.validate_update(None)}
    pub fn validate_update(&self,previous:Option<&Self>)->Result<()>{
        if !self.directory.is_empty(){
            let path=std::path::Path::new(&self.directory);
            let unchanged_missing=previous.is_some_and(|prev|prev.directory==self.directory)&&path.is_absolute();
            if !unchanged_missing&&self.existing_directory().is_none(){
                return Err("保存目录必须是已存在的绝对路径".into())
            }
        }
        self.file_name(1920,1080,"png").map(|_|())
    }
    pub fn file_name(&self,width:u32,height:u32,extension:&str)->Result<String>{
        let now=chrono::Local::now();
        let mut name=self.template.trim().to_owned();
        if name.is_empty()||name.chars().count()>120{return Err("文件命名规则应为 1–120 个字符".into())}
        for (token,value) in [("{date}",now.format("%Y%m%d").to_string()),("{time}",now.format("%H%M%S").to_string()),("{ms}",now.format("%3f").to_string()),("{width}",width.to_string()),("{height}",height.to_string())]{name=name.replace(token,&value)}
        let stem=name.split('.').next().unwrap_or("").to_ascii_uppercase();
        let reserved=["CON","PRN","AUX","NUL","COM1","COM2","COM3","COM4","COM5","COM6","COM7","COM8","COM9","LPT1","LPT2","LPT3","LPT4","LPT5","LPT6","LPT7","LPT8","LPT9"];
        if name.chars().any(|c|c.is_control()||"<>:\"/\\|?*{}".contains(c))||name.ends_with(['.',' '])||reserved.contains(&stem.as_str()){
            return Err("文件命名包含无效字符、保留名称或未知变量".into())
        }
        Ok(format!("{name}.{extension}"))
    }
}

pub fn dialog(app:&AppHandle,owner:&Window,width:u32,height:u32,extension:&str,title:&str)->Result<rfd::AsyncFileDialog>{
    let settings=app.state::<crate::state::AppState>().settings.lock_unpoisoned().save.clone();
    let file_name=settings.file_name(width,height,extension)?;
    let mut dialog=rfd::AsyncFileDialog::new().set_parent(owner).set_title(title)
        .set_file_name(file_name).add_filter(if extension=="jpg"{"JPEG 图片"}else{"PNG 图片"},&[extension]);
    if let Some(directory)=settings.existing_directory(){dialog=dialog.set_directory(directory)}
    Ok(dialog)
}

#[cfg(test)]mod tests{
    use super::*;
    #[test]fn filenames_reject_windows_paths_devices_and_unknown_tokens(){
        for template in ["", "../x", "a/b", "a\\b", "CON", "nul.png", "COM1", "LPT9", "x.", "{unknown}", "a:b", "a?b"]{
            assert!(SaveSettings{template:template.into(),..Default::default()}.validate().is_err(),"{template}");
        }
        let value=SaveSettings{template:"参考_{width}x{height}_{date}_{time}_{ms}".into(),..Default::default()}.file_name(620,340,"png").unwrap();
        assert!(value.starts_with("参考_620x340_"));assert!(value.ends_with(".png"));assert!(!value.contains('{'));
        assert!(SaveSettings{directory:"relative".into(),..Default::default()}.validate().is_err());
    }
    #[test]fn missing_default_directory_falls_back_for_dialogs_and_unrelated_updates(){
        let dir=tempfile::tempdir().unwrap();
        let valid=SaveSettings{directory:dir.path().to_string_lossy().into_owned(),..Default::default()};
        assert_eq!(valid.existing_directory(),Some(dir.path()));
        assert!(valid.validate().is_ok());

        let missing_path=dir.path().join("removed-folder");
        let missing=SaveSettings{directory:missing_path.to_string_lossy().into_owned(),..Default::default()};
        assert_eq!(missing.existing_directory(),None);
        assert!(missing.validate().is_err());
        assert!(missing.validate_update(Some(&valid)).is_err());
        assert!(missing.validate_update(Some(&missing)).is_ok());
        assert!(missing.file_name(800,600,"png").is_ok());

        let relative=SaveSettings{directory:"relative".into(),..Default::default()};
        assert_eq!(relative.existing_directory(),None);
        assert!(relative.validate_update(Some(&relative)).is_err());
    }
}
