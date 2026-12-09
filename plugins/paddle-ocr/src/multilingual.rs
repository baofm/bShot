//! Detect once, recognize each region with the built-in and added languages.
use bshot_ocr_plugin_api::{Glyph, paddle_models};
use image::DynamicImage;
use ocr_rs::{
    AlignedRecognitionResult, CharacterSpan, InferenceConfig, OcrEngine, RecModel, TextBox,
};
use std::{fs, path::Path};

type Result<T> = std::result::Result<T, Box<dyn std::error::Error>>;

struct Recognizer {
    id: String,
    model: RecModel,
    _bytes: Vec<u8>,
    _dictionary: Vec<u8>,
}

fn script(c: char) -> u8 {
    match c as u32 {
        0x3040..=0x30ff | 0x3400..=0x9fff | 0xf900..=0xfaff => 1,
        0x1100..=0x11ff | 0x3130..=0x318f | 0xac00..=0xd7af => 2,
        0x0400..=0x052f => 3,
        0x0600..=0x06ff | 0x0750..=0x077f | 0x08a0..=0x08ff => 4,
        0x0900..=0x097f => 5,
        0x0e00..=0x0e7f => 6,
        0x0370..=0x03ff => 7,
        0x0b80..=0x0bff => 8,
        0x0c00..=0x0c7f => 9,
        0x00c0..=0x024f | 0x1e00..=0x1eff => 10,
        _ => 0,
    }
}

fn choose(
    crop: &DynamicImage,
    models: &[(&str, &RecModel)],
) -> Result<(AlignedRecognitionResult, String, bool)> {
    let mut best = None;
    let mut best_score = -1.0;
    let mut winner = String::new();
    let mut scripts = std::collections::HashSet::new();
    for (id, model) in models {
        let candidate = model.recognize_with_alignment(crop)?;
        let mut counts = [0; 11];
        for span in &candidate.characters {
            if span.confidence >= 0.9 {
                counts[script(span.character) as usize] += 1;
            }
        }
        for (script, count) in counts.iter().enumerate().skip(1) {
            if *count >= 2 {
                scripts.insert(script);
            }
        }
        let native = candidate.characters.iter().filter(|span| script(span.character) != 0 && span.confidence >= 0.75).count();
        // Small-script recognizers can correctly distinguish Cyrillic/Greek
        // letters that the base model confidently transliterates into Latin.
        // Require multiple native letters; digits alone do not get a bonus.
        let script_bonus = if *id != paddle_models::BUILTIN && native >= 2 { 0.12 } else { 0.0 };
        let value = score(&candidate, crop) + script_bonus
            + if *id == paddle_models::BUILTIN {
                0.015
            } else {
                0.0
            };
        if std::env::var_os("BSHOT_OCR_TIMINGS").is_some() {
            eprintln!("candidate {id}: {value:.3} confidence={:.3} text={:?}", candidate.confidence, candidate.text);
        }
        if value > best_score {
            best_score = value;
            best = Some(candidate);
            winner = (*id).to_owned();
        }
    }
    Ok((best.ok_or("没有可用的语言模型")?, winner, scripts.len() > 1))
}

// Mixed scripts within a detected line need separate decisions. Only split
// when different recognizers provide strong script evidence, and only at
// visible word gaps. Keep full lines for ordinary single-language text.
fn word_regions(image: &DynamicImage) -> Vec<(u32, u32)> {
    let gray = image.to_luma8();
    let (width, height) = gray.dimensions();
    let mut histogram = [0u32; 256];
    for pixel in gray.pixels() {
        histogram[pixel[0] as usize] += 1;
    }
    let background = histogram
        .iter()
        .enumerate()
        .max_by_key(|(_, count)| *count)
        .map(|(luma, _)| luma as i32)
        .unwrap_or(255);
    let ink = (0..width)
        .map(|x| {
            (0..height)
                .filter(|y| (gray.get_pixel(x, *y)[0] as i32 - background).abs() > 55)
                .count()
                >= (height / 25).max(1) as usize
        })
        .collect::<Vec<_>>();
    let mut cuts = vec![0];
    let mut x = 0;
    while x < width {
        if ink[x as usize] {
            x += 1;
            continue;
        }
        let start = x;
        while x < width && !ink[x as usize] {
            x += 1;
        }
        if start > 0 && x < width && x - start >= (height / 5).max(3) {
            cuts.push((start + x) / 2);
        }
    }
    cuts.push(width);
    cuts.windows(2).map(|pair| (pair[0], pair[1])).collect()
}

fn reading_order(mut result: AlignedRecognitionResult, winner: &str) -> AlignedRecognitionResult {
    if winner == "arabic" {
        result.text = paddle_models::arabic_reading_order(result.text.chars().collect(), |c| *c)
            .into_iter()
            .collect();
        result.characters =
            paddle_models::arabic_reading_order(result.characters, |span| span.character);
    }
    result
}

fn recognize_region(
    crop: &DynamicImage,
    models: &[(&str, &RecModel)],
) -> Result<AlignedRecognitionResult> {
    let (best, winner, mixed) = choose(crop, models)?;
    let words = if mixed {
        word_regions(crop)
    } else {
        Vec::new()
    };
    if words.len() < 2 {
        return Ok(reading_order(best, &winner));
    }
    let mut merged = AlignedRecognitionResult {
        text: String::new(),
        confidence: 0.0,
        char_scores: Vec::new(),
        characters: Vec::new(),
    };
    for (left, right) in words {
        let image = crop.crop_imm(left, 0, right - left, crop.height());
        let (candidate, winner, _) = choose(&image, models)?;
        if candidate.text.is_empty() {
            continue;
        }
        let mut candidate = reading_order(candidate, &winner);
        while candidate
            .characters
            .first()
            .is_some_and(|span| span.character.is_whitespace())
        {
            candidate.characters.remove(0);
        }
        while candidate
            .characters
            .last()
            .is_some_and(|span| span.character.is_whitespace())
        {
            candidate.characters.pop();
        }
        for span in &mut candidate.characters {
            span.start = (left as f32 + span.start * (right - left) as f32) / crop.width() as f32;
            span.end = (left as f32 + span.end * (right - left) as f32) / crop.width() as f32;
        }
        let cjk_join = merged
            .characters
            .last()
            .is_some_and(|span| script(span.character) == 1)
            && candidate
                .characters
                .first()
                .is_some_and(|span| script(span.character) == 1);
        if !merged.text.is_empty() && !cjk_join {
            merged.text.push(' ');
            let position = left as f32 / crop.width() as f32;
            merged.characters.push(CharacterSpan {
                character: ' ',
                confidence: 1.0,
                start: position,
                end: position,
            });
        }
        merged
            .text
            .extend(candidate.characters.iter().map(|span| span.character));
        merged.char_scores.extend(candidate.char_scores);
        merged.characters.extend(candidate.characters);
    }
    merged.confidence = merged
        .characters
        .iter()
        .map(|span| span.confidence)
        .sum::<f32>()
        / merged.characters.len().max(1) as f32;
    // A split must not make the recognized coverage worse.
    if score(&merged, crop) + 0.015 < score(&best, crop) {
        return Ok(reading_order(best, &winner));
    }
    Ok(merged)
}

fn score(result: &AlignedRecognitionResult, image: &DynamicImage) -> f32 {
    // A model that drops unknown letters can confidently return just a digit.
    // Cap each character's contribution to avoid rewarding such omissions.
    let cap = 1.5 * image.height() as f32 / image.width().max(1) as f32;
    result
        .characters
        .iter()
        .map(|span| (span.end - span.start).min(cap) * span.confidence)
        .sum()
}

fn glyphs(result: &AlignedRecognitionResult, bbox: &TextBox) -> Vec<Glyph> {
    let corners = bbox
        .points
        .map(|points| points.map(|p| [p.x, p.y]))
        .unwrap_or_else(|| {
            let left = bbox.rect.left() as f32;
            let top = bbox.rect.top() as f32;
            let right = left + bbox.rect.width().saturating_sub(1) as f32;
            let bottom = top + bbox.rect.height().saturating_sub(1) as f32;
            [[left, top], [right, top], [right, bottom], [left, bottom]]
        });
    let lerp = |a: [f32; 2], b: [f32; 2], t: f32| {
        let t = t.clamp(0.0, 1.0);
        [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]
    };
    result
        .characters
        .iter()
        .map(|span| Glyph {
            text: span.character,
            points: [
                lerp(corners[0], corners[1], span.start),
                lerp(corners[0], corners[1], span.end),
                lerp(corners[3], corners[2], span.end),
                lerp(corners[3], corners[2], span.start),
            ],
        })
        .collect()
}

pub fn recognize(
    engine: &OcrEngine,
    image: &DynamicImage,
    active: &[String],
    root: &Path,
    threads: i32,
    characters: bool,
) -> Result<(String, Vec<Vec<Glyph>>)> {
    let regions = engine.det_model().detect_and_crop(image)?;
    let mut loaded = Vec::new();
    for id in active {
        if id == paddle_models::BUILTIN {
            continue;
        }
        let model = paddle_models::model(id)?;
        let directory = root.join(id);
        let model_bytes = fs::read(directory.join(&model.files[0].name))?;
        let dictionary = fs::read(directory.join(&model.files[1].name))?;
        let recognizer = RecModel::from_bytes_with_charset(
            &model_bytes,
            &dictionary,
            Some(InferenceConfig::new().with_threads(threads)),
        )?;
        loaded.push(Recognizer {
            id: id.clone(),
            model: recognizer,
            _bytes: model_bytes,
            _dictionary: dictionary,
        });
    }
    let mut models = Vec::new();
    if active.iter().any(|id| id == paddle_models::BUILTIN) {
        models.push((paddle_models::BUILTIN, engine.rec_model()));
    }
    models.extend(loaded.iter().map(|item| (item.id.as_str(), &item.model)));
    let mut text = Vec::new();
    let mut lines = Vec::new();
    for (crop, bbox) in regions {
        let result = recognize_region(&crop, &models)?;
        if result.text.is_empty() || result.confidence < 0.5 {
            continue;
        }
        if characters {
            lines.push(glyphs(&result, &bbox));
        }
        text.push(result.text);
    }
    Ok((text.join("\n"), lines))
}
