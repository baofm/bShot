//! A single request per process: model/native memory is released on exit.
use bshot_ocr_plugin_api::paddle_models::{self, Settings};
use bshot_ocr_plugin_api::{Glyph, PROTOCOL_VERSION, Request, Response};
use ocr_rs::{DetOptions, OcrEngine, OcrEngineConfig};
use std::{fs, path::Path};

mod multilingual;

fn recognize(request: &Path) -> Result<Response, Box<dyn std::error::Error>> {
    let request: Request = serde_json::from_slice(&fs::read(request)?)?;
    if request.protocol_version != PROTOCOL_VERSION {
        return Err("不支持的 OCR 协议版本".into());
    }
    let settings = Settings::parse(request.settings)?;
    let root = std::env::current_exe()?
        .parent()
        .ok_or("插件目录不可用")?
        .join("models");
    // Rust handles Unicode Windows paths; native narrow-character file APIs
    // may not. Keep the external model bytes alive for the entire inference.
    let detector = fs::read(root.join("PP-OCRv5_mobile_det_fp16.mnn"))?;
    let recognizer = fs::read(root.join("PP-OCRv5_mobile_rec_fp16.mnn"))?;
    let dictionary = fs::read(root.join("ppocr_keys_v5.txt"))?;
    // The host supplies only selected, verified models. Legacy single-model
    // settings no longer replace the built-in recognizer.
    let active: Vec<String> = match std::env::var(paddle_models::ACTIVE_MODELS_ENV) {
        Ok(value) => serde_json::from_str(&value)?,
        Err(_) => vec![paddle_models::BUILTIN.into()],
    };
    if active.is_empty() {
        return Err("请至少勾选一个可用的语言模型".into());
    }
    let engine = OcrEngine::from_bytes(
        &detector,
        &recognizer,
        &dictionary,
        Some(
            OcrEngineConfig::new()
                .with_threads(settings.threads)
                .with_det_options(DetOptions::new().with_max_side_len(settings.max_side_len)),
        ),
    )?;
    let image = image::open(&request.image)?;
    let (text, lines) = if active != [paddle_models::BUILTIN] {
        let directory = std::env::var_os(paddle_models::MODEL_DIRECTORY_ENV)
            .ok_or("语言模型未准备好，请在 PaddleOCR 设置中下载")?;
        multilingual::recognize(
            &engine,
            &image,
            &active,
            Path::new(&directory),
            settings.threads,
            request.characters,
        )?
    } else if request.characters {
        let lines = engine.recognize_with_alignment(&image)?;
        let text = lines
            .iter()
            .map(|line| line.text.as_str())
            .collect::<Vec<_>>()
            .join("\n");
        let lines = lines
            .into_iter()
            .map(|line| {
                line.characters
                    .into_iter()
                    .map(|glyph| Glyph {
                        text: glyph.character,
                        points: glyph.points.map(|point| [point.x, point.y]),
                    })
                    .collect()
            })
            .collect();
        (text, lines)
    } else {
        (
            engine
                .recognize(&image)?
                .into_iter()
                .map(|line| line.text)
                .collect::<Vec<_>>()
                .join("\n"),
            Vec::new(),
        )
    };
    Ok(Response {
        protocol_version: PROTOCOL_VERSION,
        text,
        lines,
        error: None,
    })
}

fn main() {
    let args = std::env::args_os().skip(1).collect::<Vec<_>>();
    if args.len() != 4 || args[0] != "--request" || args[2] != "--response" {
        eprintln!("Usage: bshot-ocr-paddle --request request.json --response response.json");
        std::process::exit(2);
    }
    let result = recognize(Path::new(&args[1])).unwrap_or_else(|error| Response {
        protocol_version: PROTOCOL_VERSION,
        text: String::new(),
        lines: Vec::new(),
        error: Some(error.to_string()),
    });
    if let Err(error) = fs::write(
        &args[3],
        serde_json::to_vec(&result).expect("serialize OCR response"),
    ) {
        eprintln!("{error}");
        std::process::exit(1);
    }
}
