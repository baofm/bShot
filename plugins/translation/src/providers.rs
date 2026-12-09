use super::{Engine, Translation};
use crate::Result;
use reqwest::{Client, RequestBuilder, StatusCode};
use serde_json::Value;
use sha2::{Digest, Sha256};
use std::time::Duration;

const MAX_RESPONSE_BYTES: usize = 1024 * 1024;

fn client() -> Result<Client> {
    // Re-read system proxy settings on retry after a network change.
    Client::builder()
        .connect_timeout(Duration::from_secs(10))
        .timeout(Duration::from_secs(25))
        .redirect(reqwest::redirect::Policy::none())
        .user_agent(concat!("bShot/", env!("CARGO_PKG_VERSION")))
        .build()
        .map_err(|_| "无法初始化翻译服务".into())
}

fn language(engine: Engine, code: &str) -> &str {
    match (engine, code) {
        (Engine::Baidu, "zh-CN") => "zh",
        (Engine::Baidu, "zh-TW") => "cht",
        (Engine::Baidu, "ja") => "jp",
        (Engine::Baidu, "ko") => "kor",
        (Engine::Baidu, "fr") => "fra",
        (Engine::Baidu, "es") => "spa",
        (Engine::Baidu, "ar") => "ara",
        (Engine::Baidu, "vi") => "vie",
        (Engine::Youdao, "zh-CN") => "zh-CHS",
        (Engine::Youdao, "zh-TW") => "zh-CHT",
        _ => code,
    }
}
fn detected(engine: Engine, code: &str) -> String {
    super::LANGUAGES
        .iter()
        .find(|value| language(engine, value).eq_ignore_ascii_case(code))
        .copied()
        .unwrap_or(code)
        .into()
}

fn youdao_input(text: &str) -> String {
    // The live v3 verifier uses Java String length/substring (UTF-16 units).
    // A substring can split a surrogate pair; Java's UTF-8 encoder replaces
    // that isolated surrogate with '?' when hashing. Keep q itself unchanged.
    let units: Vec<u16> = text.encode_utf16().collect();
    if units.len() <= 20 {
        return text.into();
    }
    let substring = |slice: &[u16]| {
        char::decode_utf16(slice.iter().copied())
            .map(|value| value.unwrap_or('?'))
            .collect::<String>()
    };
    format!(
        "{}{}{}",
        substring(&units[..10]),
        units.len(),
        substring(&units[units.len() - 10..])
    )
}

fn baidu_form(
    text: &str,
    source: &str,
    target: &str,
    app_id: &str,
    secret: &str,
    salt: &str,
) -> Vec<(&'static str, String)> {
    // Sign the original UTF-8 text; reqwest performs form encoding afterwards.
    let sign = format!(
        "{:x}",
        md5::Md5::digest(format!("{app_id}{text}{salt}{secret}"))
    );
    vec![
        ("q", text.into()),
        ("from", language(Engine::Baidu, source).into()),
        ("to", language(Engine::Baidu, target).into()),
        ("appid", app_id.into()),
        ("salt", salt.into()),
        ("sign", sign),
    ]
}
fn youdao_form(
    text: &str,
    source: &str,
    target: &str,
    app_id: &str,
    secret: &str,
    salt: &str,
    curtime: &str,
) -> Vec<(&'static str, String)> {
    let sign = format!(
        "{:x}",
        Sha256::digest(format!(
            "{app_id}{}{salt}{curtime}{secret}",
            youdao_input(text)
        ))
    );
    vec![
        ("q", text.into()),
        ("from", language(Engine::Youdao, source).into()),
        ("to", language(Engine::Youdao, target).into()),
        ("appKey", app_id.into()),
        ("salt", salt.into()),
        ("curtime", curtime.into()),
        ("signType", "v3".into()),
        ("sign", sign),
        ("strict", "true".into()),
    ]
}

fn invalid(engine: Engine) -> String {
    format!("{}返回了无法识别的结果，请稍后重试", engine.name())
}
fn service_error(engine: Engine, code: &str) -> String {
    let message = match (engine, code) {
        (Engine::Baidu, "52003" | "54001") => {
            "APP ID 或密钥错误，或尚未开通通用文本翻译服务，请检查翻译设置"
        }
        (Engine::Youdao, "108" | "202") => "应用 ID 或应用密钥错误，请检查翻译设置",
        (Engine::Youdao, "110" | "205") => {
            "应用未绑定文本翻译服务或接入方式不匹配，请在有道控制台配置 API 应用"
        }
        (Engine::Baidu, "54003" | "54005") | (Engine::Youdao, "411" | "412") => {
            "请求过于频繁，请稍后重试"
        }
        (Engine::Baidu, "54004") | (Engine::Youdao, "401") => {
            "账户余额不足，请到服务商控制台检查余额和用量"
        }
        (Engine::Baidu, "58000" | "58003") | (Engine::Youdao, "203") => {
            "当前 IP 无法访问，请检查服务商控制台的 IP 限制"
        }
        (Engine::Baidu, "58001") | (Engine::Youdao, "102") => {
            "不支持当前语言方向，请切换语言或引擎"
        }
        (Engine::Baidu, "58002") => "翻译服务已关闭，请在百度控制台开启",
        (Engine::Baidu, "90107") => "账号认证未通过或尚未生效，请检查百度控制台",
        (Engine::Baidu, "52001") => "请求超时，请稍后重试",
        (Engine::Youdao, "103") => "原文过长，请缩短后重试",
        (Engine::Youdao, "206") => "请求时间无效，请校准电脑时间后重试",
        _ => "服务暂不可用，请检查配置或稍后重试",
    };
    // Do not display upstream error messages, which may echo request data.
    let safe_code = if code.len() <= 10 && code.bytes().all(|v| v.is_ascii_digit()) {
        code
    } else {
        "未知"
    };
    format!("{}：{message}（{safe_code}）", engine.name())
}
fn error_code(value: &Value) -> String {
    match value {
        Value::String(v) => v.clone(),
        Value::Number(v) => v.to_string(),
        _ => String::new(),
    }
}
fn text_result(engine: Engine, parts: Vec<&str>, source: Option<&str>) -> Result<Translation> {
    let text = parts.join(if engine == Engine::Google { "" } else { "\n" });
    if text.trim().is_empty() {
        return Err(format!("{}未返回译文，请重试", engine.name()));
    }
    Ok(Translation {
        text,
        detected_language: source.map(|code| detected(engine, code)),
    })
}

fn parse(engine: Engine, bytes: &[u8]) -> Result<Translation> {
    let value: Value = serde_json::from_slice(bytes).map_err(|_| invalid(engine))?;
    let bad = || invalid(engine);
    match engine {
        Engine::Google => {
            let segments = value.get(0).and_then(Value::as_array).ok_or_else(bad)?;
            let parts = segments
                .iter()
                .map(|segment| segment.get(0).and_then(Value::as_str).ok_or_else(bad))
                .collect::<Result<Vec<_>>>()?;
            text_result(engine, parts, value.get(2).and_then(Value::as_str))
        }
        Engine::Baidu => {
            if let Some(code) = value.get("error_code") {
                let code = error_code(code);
                if code != "52000" {
                    return Err(service_error(engine, &code));
                }
            }
            let segments = value
                .get("trans_result")
                .and_then(Value::as_array)
                .ok_or_else(bad)?;
            let parts = segments
                .iter()
                .map(|segment| segment.get("dst").and_then(Value::as_str).ok_or_else(bad))
                .collect::<Result<Vec<_>>>()?;
            text_result(engine, parts, value.get("from").and_then(Value::as_str))
        }
        Engine::Youdao => {
            let code = error_code(value.get("errorCode").ok_or_else(bad)?);
            if code != "0" {
                return Err(service_error(engine, &code));
            }
            let segments = value
                .get("translation")
                .and_then(Value::as_array)
                .ok_or_else(bad)?;
            let parts = segments
                .iter()
                .map(|value| value.as_str().ok_or_else(bad))
                .collect::<Result<Vec<_>>>()?;
            text_result(
                engine,
                parts,
                value
                    .get("l")
                    .and_then(Value::as_str)
                    .and_then(|pair| pair.split_once('2').map(|(from, _)| from)),
            )
        }
    }
}

fn network_error(engine: Engine, error: reqwest::Error) -> String {
    if error.is_timeout() {
        format!("{}请求超时，请检查网络或系统代理后重试", engine.name())
    } else {
        format!("无法连接{}，请检查网络或系统代理后重试", engine.name())
    }
}
fn status_error(engine: Engine, status: StatusCode) -> String {
    match status {
        StatusCode::TOO_MANY_REQUESTS => format!("{}请求过于频繁，请稍后重试", engine.name()),
        StatusCode::FORBIDDEN | StatusCode::UNAUTHORIZED => {
            format!("{}暂时拒绝了请求，请检查服务配置", engine.name())
        }
        _ => format!(
            "{}暂不可用（HTTP {}），请稍后重试",
            engine.name(),
            status.as_u16()
        ),
    }
}

async fn execute(engine: Engine, request: RequestBuilder) -> Result<Translation> {
    let mut response = request
        .send()
        .await
        .map_err(|error| network_error(engine, error))?;
    if !response.status().is_success() {
        return Err(status_error(engine, response.status()));
    }
    let mut bytes = Vec::new();
    while let Some(chunk) = response
        .chunk()
        .await
        .map_err(|error| network_error(engine, error))?
    {
        if bytes.len() + chunk.len() > MAX_RESPONSE_BYTES {
            return Err(format!("{}返回的内容过大，请缩短原文后重试", engine.name()));
        }
        bytes.extend_from_slice(&chunk);
    }
    parse(engine, &bytes)
}

pub async fn translate(
    engine: Engine,
    text: &str,
    source: &str,
    target: &str,
    credentials: Option<(String, String)>,
) -> Result<Translation> {
    let client = client()?;
    let request = match engine {
        Engine::Google => client
            .post("https://translate.googleapis.com/translate_a/single")
            .query(&[
                ("client", "gtx"),
                ("sl", source),
                ("tl", target),
                ("dt", "t"),
            ])
            .form(&[("q", text)]),
        Engine::Baidu | Engine::Youdao => {
            let (app_id, secret) = credentials.ok_or("请先配置所选引擎的应用 ID 和密钥")?;
            let salt = uuid::Uuid::new_v4().to_string();
            if engine == Engine::Baidu {
                client
                    .post("https://fanyi-api.baidu.com/api/trans/vip/translate")
                    .form(&baidu_form(text, source, target, &app_id, &secret, &salt))
            } else {
                let curtime = chrono::Utc::now().timestamp().to_string();
                client
                    .post("https://openapi.youdao.com/api")
                    .form(&youdao_form(
                        text, source, target, &app_id, &secret, &salt, &curtime,
                    ))
            }
        }
    };
    execute(engine, request).await
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn google_preserves_segments_plain_text_and_rejects_partial_results() {
        let data = serde_json::json!([
            [["你好\n", "Hello"], ["<b>世界</b> & 🐈", "World"]],
            null,
            "en"
        ]);
        assert_eq!(
            parse(Engine::Google, &serde_json::to_vec(&data).unwrap())
                .unwrap()
                .text,
            "你好\n<b>世界</b> & 🐈"
        );
        for data in [
            "null",
            "{}",
            "[]",
            "[[]]",
            "[[[null]]]",
            "[[[\"\"]]]",
            "[[[\"ok\"],[null]]]",
            "<html>error</html>",
        ] {
            assert!(parse(Engine::Google, data.as_bytes()).is_err());
        }
    }
    #[test]
    fn parses_provider_multiline_and_normalizes_detected_languages() {
        let baidu = br#"{"from":"jp","to":"zh","trans_result":[{"dst":"first"},{"dst":"second"}]}"#;
        let result = parse(Engine::Baidu, baidu).unwrap();
        assert_eq!(result.text, "first\nsecond");
        assert_eq!(result.detected_language.as_deref(), Some("ja"));
        let youdao =
            br#"{"errorCode":"0","translation":["<text> & literal","second"],"l":"EN2zh-CHS"}"#;
        let result = parse(Engine::Youdao, youdao).unwrap();
        assert_eq!(result.text, "<text> & literal\nsecond");
        assert_eq!(result.detected_language.as_deref(), Some("en"));
        for (engine, data) in [
            (Engine::Baidu, r#"{"trans_result":[{}]}"#),
            (Engine::Youdao, r#"{"errorCode":"0","translation":[]}"#),
            (Engine::Youdao, r#"{"translation":["ok"]}"#),
        ] {
            assert!(parse(engine, data.as_bytes()).is_err());
        }
    }
    #[test]
    fn maps_service_errors_without_echoing_upstream_text() {
        let error = parse(
            Engine::Baidu,
            br#"{"error_code":54001,"error_msg":"sensitive-key"}"#,
        )
        .unwrap_err();
        assert!(error.contains("密钥") && !error.contains("sensitive-key"));
        assert!(
            parse(Engine::Youdao, br#"{"errorCode":"401"}"#)
                .unwrap_err()
                .contains("余额")
        );
        assert!(service_error(Engine::Youdao, "206").contains("时间"));
        assert!(service_error(Engine::Baidu, "54003").contains("频繁"));
        assert!(status_error(Engine::Google, StatusCode::BAD_GATEWAY).contains("502"));
    }
    #[test]
    fn signs_unencoded_text_for_baidu_and_youdao() {
        let form = baidu_form(
            "apple",
            "auto",
            "zh-CN",
            "2015063000000001",
            "12345678",
            "1435660288",
        );
        assert_eq!(
            form.iter().find(|(key, _)| *key == "sign").unwrap().1,
            "f89f9594663708c1605f3d736d01d2d4"
        );
        let form = youdao_form(
            "hello & world\n",
            "auto",
            "zh-TW",
            "app-id",
            "secret",
            "nonce",
            "1700000000",
        );
        assert_eq!(
            form.iter().find(|(key, _)| *key == "sign").unwrap().1,
            "01264f3dbc1a0e181e24a56c9740c8549180bcf22e26f4403cb3144997ba08b5"
        );
        assert_eq!(
            form.iter().find(|(key, _)| *key == "q").unwrap().1,
            "hello & world\n"
        );
        assert_eq!(
            form.iter().find(|(key, _)| *key == "to").unwrap().1,
            "zh-CHT"
        );
        assert_eq!(
            form.iter().find(|(key, _)| *key == "strict").unwrap().1,
            "true"
        );
        assert!(!form.iter().any(|(_, value)| value == "secret"));
    }
    #[test]
    fn youdao_utf16_signing_matches_live_verified_emoji_cases() {
        // These inputs returned errorCode=0 from the real v3 endpoint.
        // Counting Unicode scalar values instead produced errorCode=202.
        for (text, expected) in [
            ("你好，欢迎使用截图翻译。", "你好，欢迎使用截图翻译。"),
            (
                "Hello world!\nA cat 🐈 is sitting beside the computer & reading a book.",
                "Hello worl70ng a book.",
            ),
            (
                "123456789🐈 is a cat reading a book.",
                "123456789?36ng a book.",
            ),
            ("The animal is a cat 🐈123456789", "The animal31?123456789"),
            ("Hello 🐈🐈🐈🐈🐈🐈🐈🐈", "Hello 🐈🐈22🐈🐈🐈🐈🐈"),
            ("🐈🐈🐈🐈🐈🐈🐈🐈🐈🐈", "🐈🐈🐈🐈🐈🐈🐈🐈🐈🐈"),
        ] {
            assert_eq!(youdao_input(text), expected);
        }
    }
    #[test]
    fn language_codes_roundtrip_for_all_supported_languages() {
        for engine in [Engine::Google, Engine::Baidu, Engine::Youdao] {
            for code in super::super::LANGUAGES {
                assert_eq!(detected(engine, language(engine, code)), *code);
            }
        }
    }

    #[tokio::test]
    async fn posts_signed_forms_and_parses_http_responses() {
        use std::io::{Read, Write};
        for engine in [Engine::Baidu, Engine::Youdao] {
            let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
            let url = format!("http://{}/translate", listener.local_addr().unwrap());
            let server = std::thread::spawn(move || {
                let (mut stream, _) = listener.accept().unwrap();
                stream
                    .set_read_timeout(Some(Duration::from_secs(5)))
                    .unwrap();
                let mut request = Vec::new();
                loop {
                    let mut buffer = [0; 4096];
                    let size = stream.read(&mut buffer).unwrap();
                    assert!(size > 0);
                    request.extend_from_slice(&buffer[..size]);
                    if let Some(end) = request.windows(4).position(|value| value == b"\r\n\r\n") {
                        let headers = String::from_utf8_lossy(&request[..end]).to_ascii_lowercase();
                        let length: usize = headers
                            .lines()
                            .find_map(|line| line.strip_prefix("content-length:"))
                            .unwrap()
                            .trim()
                            .parse()
                            .unwrap();
                        if request.len() >= end + 4 + length {
                            break;
                        }
                    }
                }
                let body = match engine {
                    Engine::Baidu => r#"{"from":"en","trans_result":[{"dst":"translated"}]}"#,
                    _ => r#"{"errorCode":"0","translation":["translated"],"l":"EN2zh-CHS"}"#,
                };
                write!(stream,"HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",body.len(),body).unwrap();
                String::from_utf8(request).unwrap()
            });
            let form = if engine == Engine::Baidu {
                baidu_form(
                    "A & B\n中文",
                    "auto",
                    "zh-CN",
                    "test-app",
                    "test-secret",
                    "salt",
                )
            } else {
                youdao_form(
                    "A & B\n中文",
                    "auto",
                    "zh-CN",
                    "test-app",
                    "test-secret",
                    "salt",
                    "1700000000",
                )
            };
            let result = execute(
                engine,
                Client::builder()
                    .no_proxy()
                    .timeout(Duration::from_secs(5))
                    .build()
                    .unwrap()
                    .post(url)
                    .form(&form),
            )
            .await
            .unwrap();
            assert_eq!(result.text, "translated");
            let request = server.join().unwrap();
            assert!(request.starts_with("POST /translate HTTP/1.1"));
            assert!(request.contains("A+%26+B%0A%E4%B8%AD%E6%96%87"));
            assert!(request.contains("sign=") && !request.contains("test-secret"));
            if engine == Engine::Youdao {
                assert!(request.contains("signType=v3") && request.contains("curtime=1700000000"));
            }
        }
    }
}
