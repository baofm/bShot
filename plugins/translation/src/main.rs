use bshot_translation_plugin_api::{LANGUAGES, MAX_REQUEST, PROTOCOL_VERSION, Request, Response};
use serde::Deserialize;
use std::{io::Read, path::PathBuf};

mod providers;
type Result<T> = std::result::Result<T, String>;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "lowercase")]
enum Engine {
    Google,
    Baidu,
    Youdao,
}
impl Engine {
    fn name(self) -> &'static str {
        match self {
            Self::Google => "Google 翻译",
            Self::Baidu => "百度翻译",
            Self::Youdao => "有道翻译",
        }
    }
}
#[derive(Debug)]
struct Translation {
    text: String,
    detected_language: Option<String>,
}

async fn translate() -> Result<Translation> {
    let mut bytes = Vec::new();
    std::io::stdin()
        .take(MAX_REQUEST + 1)
        .read_to_end(&mut bytes)
        .map_err(|_| "无法读取翻译请求")?;
    if bytes.len() as u64 > MAX_REQUEST {
        return Err("翻译请求过大".into());
    }
    let request: Request = serde_json::from_slice(&bytes).map_err(|_| "翻译请求无效")?;
    if request.protocol_version != PROTOCOL_VERSION {
        return Err("翻译协议版本不兼容".into());
    }
    let selected = request
        .engine
        .as_deref()
        .or_else(|| {
            request
                .settings
                .get("defaultEngine")
                .and_then(serde_json::Value::as_str)
        })
        .unwrap_or("google");
    let engine: Engine = serde_json::from_value(serde_json::Value::String(selected.into()))
        .map_err(|_| "未知翻译服务")?;
    if request.text.trim().is_empty()
        || request.text.chars().count() > 5000
        || (request.source != "auto" && !LANGUAGES.contains(&request.source.as_str()))
        || !LANGUAGES.contains(&request.target.as_str())
    {
        return Err("翻译文字或语言无效".into());
    }
    let credentials = if engine == Engine::Google {
        None
    } else {
        let field = |name| {
            request
                .settings
                .get(name)
                .and_then(serde_json::Value::as_str)
                .filter(|v| !v.trim().is_empty())
                .map(str::to_owned)
                .ok_or("请先配置所选引擎的应用 ID 和密钥")
        };
        let (app, secret) = match engine {
            Engine::Baidu => ("baiduAppId", "baiduSecret"),
            Engine::Youdao => ("youdaoAppId", "youdaoSecret"),
            Engine::Google => unreachable!(),
        };
        Some((field(app)?, field(secret)?))
    };
    providers::translate(
        engine,
        &request.text,
        &request.source,
        &request.target,
        credentials,
    )
    .await
}

#[tokio::main(flavor = "current_thread")]
async fn main() {
    let mut args = std::env::args_os().skip(1);
    if args.next().as_deref() != Some(std::ffi::OsStr::new("--response")) {
        std::process::exit(2);
    }
    let Some(path) = args.next().map(PathBuf::from) else {
        std::process::exit(2);
    };
    if args.next().is_some() {
        std::process::exit(2);
    }
    let response = match translate().await {
        Ok(result) => Response {
            protocol_version: PROTOCOL_VERSION,
            text: result.text,
            detected_language: result.detected_language,
            error: None,
        },
        Err(error) => Response {
            protocol_version: PROTOCOL_VERSION,
            text: String::new(),
            detected_language: None,
            error: Some(error),
        },
    };
    if serde_json::to_vec(&response)
        .ok()
        .and_then(|bytes| std::fs::write(path, bytes).ok())
        .is_none()
    {
        std::process::exit(1);
    }
}
