use serde::Deserialize;
use super::super::secrets;
use super::*;
use serde_json::{Map, Value};
use std::collections::BTreeMap;

#[derive(Default, Clone, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase", deny_unknown_fields)]
struct Values {
    values: Map<String, Value>,
    encrypted_secrets: BTreeMap<String, String>,
}
impl Store {
    fn values_path(&self, id: &str) -> PathBuf {
        self.root.join("plugin-settings").join(format!("{id}.json"))
    }
    fn values(&self, id: &str) -> Result<Values> {
        if !valid_id(id) {
            return Err("翻译插件标识无效".into());
        }
        let path = self.values_path(id);
        if !path.try_exists().map_err(crate::error::Error::io)? {
            return Ok(Values::default());
        }
        serde_json::from_slice(&read_limited(&path, 256 * 1024)?)
            .map_err(|_| "翻译插件配置文件无效".into())
    }
    fn write_values(&self, id: &str, values: &Values) -> Result<()> {
        fs::create_dir_all(self.root.join("plugin-settings")).map_err(crate::error::Error::io)?;
        let bytes = serde_json::to_vec(values).map_err(crate::error::Error::io)?;
        if bytes.len() > 256 * 1024 {
            return Err("加密后的插件设置过大".into());
        }
        storage::atomic_write(&self.values_path(id), &bytes)
    }
    pub(super) fn ready(&self, id: &str, manifest: &Manifest) -> Result<bool> {
        let values = self.values(id)?;
        Ok(manifest.settings.as_ref().is_none_or(|settings| {
            settings.required_fields.iter().all(|key| {
                if settings.secret_fields.contains(key) {
                    values
                        .encrypted_secrets
                        .get(key)
                        .is_some_and(|v| !v.is_empty())
                } else {
                    values.values.get(key).is_some_and(|v| {
                        !v.is_null() && v.as_str().is_none_or(|s| !s.trim().is_empty())
                    })
                }
            })
        }))
    }
    pub(super) fn public_settings(&self, id: &str) -> Result<(Value, BTreeMap<String, bool>)> {
        let mut values = self.values(id)?;
        let (_, manifest) = self.load(id)?;
        // A newly declared secret is never returned as an ordinary setting.
        if let Some(settings) = manifest.settings {
            for key in settings.secret_fields {
                values.values.remove(&key);
            }
        }
        Ok((
            Value::Object(values.values),
            values
                .encrypted_secrets
                .into_iter()
                .map(|(key, value)| (key, !value.is_empty()))
                .collect(),
        ))
    }
    pub(super) fn request_settings(
        &self,
        id: &str,
        manifest: &Manifest,
    ) -> Result<Map<String, Value>> {
        let stored = self.values(id)?;
        let mut values = stored.values;
        if let Some(settings) = &manifest.settings {
            for key in &settings.secret_fields {
                values.remove(key);
                if let Some(value) = stored.encrypted_secrets.get(key).filter(|v| !v.is_empty()) {
                    values.insert(key.clone(), Value::String(secrets::decrypt(value)?));
                }
            }
        }
        Ok(values)
    }
    pub(super) fn save_values(
        &self,
        id: &str,
        values: &Value,
        changes: &BTreeMap<String, String>,
    ) -> Result<()> {
        let (_, manifest) = self.load(id)?;
        let page = manifest.settings.ok_or("此插件未提供设置页")?;
        let Some(values) = values.as_object() else {
            return Err("插件设置必须是 JSON 对象".into());
        };
        if serde_json::to_vec(&(values, changes))
            .map_err(crate::error::Error::io)?
            .len()
            > 64 * 1024
            || changes.keys().any(|key| !page.secret_fields.contains(key))
            || page
                .secret_fields
                .iter()
                .any(|key| values.contains_key(key))
        {
            return Err("插件设置过大或密钥字段无效，请通过密钥接口保存".into());
        }
        let previous = self.values(id)?;
        let mut next = previous.clone();
        next.values = values.clone();
        let result = (|| {
            for (key, value) in changes {
                if value.len() > 4096 {
                    return Err("插件密钥过长".into());
                }
                if value.is_empty() {
                    next.encrypted_secrets.remove(key);
                } else {
                    next.encrypted_secrets
                        .insert(key.clone(), secrets::encrypt(value)?);
                }
            }
            self.write_values(id, &next)
        })();
        let (retired, retained) = if result.is_ok() {
            (&previous, &next)
        } else {
            (&next, &previous)
        };
        for value in retired.encrypted_secrets.values() {
            if !retained.encrypted_secrets.values().any(|v| v == value) {
                secrets::discard(value);
            }
        }
        result
    }
    pub(super) fn discard_secrets(&self, id: &str) -> Result<()> {
        for value in self.values(id)?.encrypted_secrets.values() {
            secrets::discard(value);
        }
        Ok(())
    }
    pub(super) fn migrate(&self, data_dir: &Path) -> Result<()> {
        let config_exists = self
            .root
            .join("settings.json")
            .try_exists()
            .map_err(crate::error::Error::io)?;
        let current = if config_exists {
            self.config()?.active
        } else {
            None
        };
        let old_provider = current
            .as_deref()
            .filter(|id| ["google", "baidu", "youdao"].contains(id));
        let id = "online-translation";
        if !self
            .values_path(id)
            .try_exists()
            .map_err(crate::error::Error::io)?
        {
            #[derive(Default, Deserialize)]
            #[serde(default, rename_all = "camelCase", deny_unknown_fields)]
            struct Account {
                app_id: String,
                encrypted_secret: String,
            }
            #[derive(Deserialize)]
            #[serde(rename_all = "camelCase", deny_unknown_fields)]
            struct Legacy {
                #[serde(default = "google")]
                default_engine: String,
                #[serde(default)]
                baidu: Account,
                #[serde(default)]
                youdao: Account,
            }
            fn google() -> String {
                "google".into()
            }
            let legacy = match fs::read(data_dir.join("translation.json")) {
                Ok(bytes) => serde_json::from_slice::<Legacy>(&bytes)
                    .map_err(|_| "旧翻译配置无效，请检查 translation.json")?,
                Err(e) if e.kind() == std::io::ErrorKind::NotFound => Legacy {
                    default_engine: google(),
                    baidu: Account::default(),
                    youdao: Account::default(),
                },
                Err(e) => return Err(crate::error::Error::io(e)),
            };
            let preferred = old_provider.unwrap_or(if config_exists {
                "google"
            } else {
                &legacy.default_engine
            });
            if !["google", "baidu", "youdao"].contains(&preferred) {
                return Err("旧翻译默认服务无效".into());
            }
            let mut combined = Values::default();
            combined
                .values
                .insert("defaultEngine".into(), Value::String(preferred.into()));
            for (provider, account) in [("baidu", legacy.baidu), ("youdao", legacy.youdao)] {
                let (app_id, encrypted) = if self
                    .values_path(provider)
                    .try_exists()
                    .map_err(crate::error::Error::io)?
                {
                    let split = self.values(provider)?;
                    (
                        split
                            .values
                            .get("appId")
                            .and_then(Value::as_str)
                            .unwrap_or("")
                            .to_owned(),
                        split
                            .encrypted_secrets
                            .get("secret")
                            .cloned()
                            .unwrap_or_default(),
                    )
                } else {
                    (account.app_id, account.encrypted_secret)
                };
                combined
                    .values
                    .insert(format!("{provider}AppId"), Value::String(app_id));
                if !encrypted.is_empty() {
                    combined
                        .encrypted_secrets
                        .insert(format!("{provider}Secret"), encrypted);
                }
            }
            self.write_values(id, &combined)?;
        }
        // Commit selection after credentials; retry preserves the new combined settings.
        if !config_exists || old_provider.is_some() {
            storage::atomic_write(
                &self.root.join("settings.json"),
                &serde_json::to_vec(&Config {
                    active: Some(id.into()),
                })
                .map_err(crate::error::Error::io)?,
            )?;
        }
        Ok(())
    }
}
