//! Real WKWebView/plugin-process checks that do not need screen capture access.
use super::{Result, eval, evaluated, require, until};
use serde_json::{Value, json};
use std::{ffi::{CString, CStr, c_char, c_void}, path::Path, sync::Arc, time::Duration};
use tauri::{AppHandle, Manager, WebviewWindow};
unsafe extern "C" {
    fn bshot_review_prepare_frame(view: *mut c_void);
    fn bshot_review_eval_frame(view: *mut c_void, script: *const c_char, context: *mut c_void, complete: unsafe extern "C" fn(*mut c_void, *const c_char, *const c_char));
    fn bshot_review_snapshot(view: *mut c_void, path: *const c_char, context: *mut c_void, complete: unsafe extern "C" fn(*mut c_void, *const c_char, *const c_char));
    fn bshot_review_text_fixture(path: *const c_char) -> *mut c_char;
    fn bshot_free(pointer: *mut c_void);
}
async fn snapshot(window: &WebviewWindow, path: &Path) -> Result<()> {
    let path=CString::new(path.to_string_lossy().as_bytes()).map_err(crate::error::Error::io)?;
    let (sender,receiver)=tokio::sync::oneshot::channel::<Result<Value>>();
    window.with_webview(move |view| unsafe {bshot_review_snapshot(view.inner(),path.as_ptr(),Box::into_raw(Box::new(sender)).cast(),evaluated);}).map_err(crate::error::Error::io)?;
    tokio::time::timeout(Duration::from_secs(10),receiver).await.map_err(|_|"插件快照超时")?.map_err(crate::error::Error::io)??;
    Ok(())
}
async fn frame(window: &WebviewWindow, script: &str) -> Result<Value> {
    let script = CString::new(script).map_err(crate::error::Error::io)?;
    let (sender, receiver) = tokio::sync::oneshot::channel::<Result<Value>>();
    window.with_webview(move |view| unsafe {
        bshot_review_eval_frame(view.inner(), script.as_ptr(), Box::into_raw(Box::new(sender)).cast(), evaluated);
    }).map_err(crate::error::Error::io)?;
    tokio::time::timeout(Duration::from_secs(90), receiver).await.map_err(|_| "插件页面执行超时")?.map_err(crate::error::Error::io)?
}
async fn frame_until(window: &WebviewWindow, script: &str, message: &str) -> Result<()> {
    let mut last = Value::Null;
    for _ in 0..300 {
        last = frame(window, script).await.unwrap_or_else(|error| Value::String(error.to_string()));
        if last == true { return Ok(()); }
        tokio::time::sleep(Duration::from_millis(100)).await;
    }
    Err(format!("{message}: {last}").into())
}
async fn ready_frame(window: &WebviewWindow, predicate: &str) -> Result<()> {
    until(window, "return !!document.querySelector('iframe');", "插件容器未显示 iframe").await?;
    window.with_webview(|view| unsafe { bshot_review_prepare_frame(view.inner()); }).map_err(crate::error::Error::io)?;
    frame_until(window, predicate, "插件子页面未就绪").await
}
async fn recognize(image: Arc<crate::capture_image::CapturedImage>, characters: bool) -> Result<Value> {
    tauri::async_runtime::spawn_blocking(move || {
        let result = crate::ocr_plugins::recognize(|| Ok(image), characters, false)?;
        serde_json::to_value(result).map_err(crate::error::Error::io)
    }).await.map_err(crate::error::Error::io)?
}
async fn pin(app: &AppHandle, image: Arc<crate::capture_image::CapturedImage>) -> Result<WebviewWindow> {
    let label = crate::image_preview::open_at(app, image.clone(), image, Default::default(), None)?;
    crate::image_preview::wait_ready(app, &label).await?;
    let window = app.get_webview_window(&label).ok_or("贴图窗口缺失")?;
    until(&window, "return document.querySelector('.image-preview')?.getAttribute('aria-busy') === 'false';", "贴图加载失败").await?;
    Ok(window)
}
async fn text_ready(window: &WebviewWindow) -> Result<()> {
    let mut state=Value::Null;
    for _ in 0..600 {
        state=eval(window,"return {count:document.querySelectorAll('.pin-text-line').length,layer:!!document.querySelector('.pin-text-layer'),error:document.querySelector('.image-preview-error')?.textContent,busy:document.querySelector('.image-preview')?.getAttribute('aria-busy')}").await?;
        if state["count"].as_u64().unwrap_or(0)>0 {return Ok(());}
        tokio::time::sleep(Duration::from_millis(100)).await;
    }
    Err(format!("贴图自动识别未完成：{state}").into())
}
async fn toggle(main: &WebviewWindow, enabled: bool) -> Result<()> {
    eval(main, "Array.from(document.querySelectorAll('nav button')).find(b=>b.textContent.trim()==='截图与贴图').click();return true;").await?;
    until(main, "return !!document.querySelector('[aria-label=贴图时自动识别文字]') && !document.querySelector('[aria-label=贴图时自动识别文字]').disabled", "自动识字开关不可用").await?;
    eval(main, &format!("const b=document.querySelector('[aria-label=贴图时自动识别文字]');if(b.getAttribute('aria-checked')!=='{enabled}')b.click();return true;")).await?;
    until(main, &format!("return (await window.__TAURI_INTERNALS__.invoke('get_app_info')).settings.pinAutoOcr==={enabled} && !document.querySelector('[aria-label=贴图时自动识别文字]').disabled"), "自动识字开关未保存").await?;
    Ok(())
}
pub(super) async fn check(app: &AppHandle, main: &WebviewWindow, directory: &Path, checks: &mut Vec<Value>) -> Result<()> {
    let fixture = directory.join("multilingual.png");
    let path = CString::new(fixture.to_string_lossy().as_bytes()).map_err(crate::error::Error::io)?;
    let error = unsafe { bshot_review_text_fixture(path.as_ptr()) };
    if !error.is_null() {
        let text = unsafe { CStr::from_ptr(error) }.to_string_lossy().into_owned();
        unsafe { bshot_free(error.cast()); }
        return Err(text.into());
    }
    let image = Arc::new(crate::capture_image::CapturedImage::from_capture(image::open(&fixture).map_err(crate::error::Error::io)?.into_rgba8()).map_err(crate::error::Error::io)?);
    eprintln!("macOS review: built-in OCR");
    let info = eval(main, "return await window.__TAURI_INTERNALS__.invoke('get_ocr_plugins');").await?;
    require(info["active"] == "paddle-ocr" && info["plugins"].as_array().is_some_and(|p| p.iter().any(|p|p["builtin"] == true && p["error"].is_null())), "内置 OCR 插件加载失败")?;
    let text = recognize(image.clone(), true).await?;
    require(text["text"].as_str().is_some_and(|s|s.contains("Hello") && s.contains("中文")), &format!("内置中英文 OCR 失败：{text}"))?;
    checks.push(json!({"name":"内置 OCR 独立进程、中英文识别与字符坐标", "passed":true,"result":text}));
    eprintln!("macOS review: pin auto OCR");
    let preview = pin(app, image.clone()).await?;
    text_ready(&preview).await?;
    toggle(main, false).await?;
    until(&preview, "return !document.querySelector('.pin-text-layer')", "关闭自动识别未清除文字层").await?;
    let second = pin(app, image.clone()).await?;
    require(eval(&second, "return await window.__TAURI_INTERNALS__.invoke('recognize_pin_text')").await? == json!([]), "关闭后新贴图仍自动识别")?;
    require(recognize(image.clone(), false).await?["text"].as_str().is_some_and(|s| s.contains("Hello")), "关闭自动识别后手动 OCR 不可用")?;
    toggle(main, true).await?;
    text_ready(&preview).await?;
    text_ready(&second).await?;
    close_confirmation(app, main, &preview, &second, directory).await?;
    checks.push(json!({"name":"原生 Esc 关闭贴图确认、取消、不再提示与后续关闭", "passed":true}));
    crate::commands::run_action(app,"close-all-pins").await?;
    checks.push(json!({"name":"贴图自动识字关闭、清层、新贴图、手动识字与重新开启", "passed":true}));

    eprintln!("macOS review: OCR settings frame");
    eval(main, "await window.__TAURI_INTERNALS__.invoke('open_ocr_plugin_settings',{id:'paddle-ocr'});return true;").await?;
    let settings = app.get_webview_window("ocr-plugin-settings-paddle-ocr").ok_or("OCR 设置窗口缺失")?;
    ready_frame(&settings, "return !!document.querySelector('.model-row[data-model-id=builtin]');").await?;
    require(frame(&settings, "try {void parent.document.body;return false;}catch {return !window.__TAURI_INTERNALS__;}").await? == true, "插件页面缺少来源隔离")?;
    let status = eval(&settings, "return await window.__TAURI_INTERNALS__.invoke('paddle_model_action',{action:'list'})").await?;
    require(status["models"].as_array().is_some_and(|m|m.len()==12), "OCR 模型清单不完整")?;
    require(eval(main,"try{await window.__TAURI_INTERNALS__.invoke('paddle_model_action',{action:'list'});return false}catch{return true}").await? == true,"主窗口可以越权操作模型")?;
    frame(&settings, "document.querySelector('#threads').value='2';document.querySelector('form').requestSubmit();return true;").await?;
    frame_until(&settings, "return document.querySelector('#message').textContent==='设置已保存';", "OCR 设置保存失败").await?;
    require(eval(&settings,"return (await window.__TAURI_INTERNALS__.invoke('get_ocr_plugin_settings')).values.threads").await? == 2,"OCR 参数未传递给宿主")?;
    checks.push(json!({"name":"真实 OCR 插件 iframe、设置保存、模型清单及权限隔离", "passed":true}));

    eprintln!("macOS review: Korean model download");
    // Exercise the real fixed-source download through the plugin's message bridge.
    frame(&settings, "document.querySelector('#model').value='korean';document.querySelector('#model').dispatchEvent(new Event('change'));document.querySelector('#download').click();return true;").await?;
    let mut downloaded = false;
    for _ in 0..900 {
        let value = eval(&settings,"return await window.__TAURI_INTERNALS__.invoke('paddle_model_action',{action:'list'})").await?;
        if value["models"].as_array().is_some_and(|m|m.iter().any(|m|m["id"]=="korean" && m["installed"]==true)) {downloaded=true;break;}
        if value["download"]["state"]=="failed" || value["download"]["state"]=="error" {return Err(format!("模型下载失败：{value}").into());}
        tokio::time::sleep(Duration::from_millis(100)).await;
    }
    require(downloaded,"韩语模型下载超时")?;
    let mixed = recognize(image.clone(), true).await?;
    require(mixed["text"].as_str().is_some_and(|s|s.contains("한국어") && s.contains("中文") && s.contains("Hello")),&format!("中英韩混合识别失败：{mixed}"))?;
    for line in mixed["lines"].as_array().ok_or("缺少字符行")? {
        for glyph in line.as_array().ok_or("字符行无效")? {
            for point in glyph["points"].as_array().ok_or("缺少字符坐标")? {
                require(point[0].as_f64().is_some_and(|x|(0.0..=1200.0).contains(&x)) && point[1].as_f64().is_some_and(|y|(0.0..=540.0).contains(&y)),"字符坐标越界")?;
            }
        }
    }
    frame_until(&settings, "return !!document.querySelector('.model-row[data-model-id=korean] input[type=checkbox]')", "下载模型未出现在页面").await?;
    frame(&settings,"document.querySelector('.model-row[data-model-id=korean] input[type=checkbox]').click();document.querySelector('form').requestSubmit();return true;").await?;
    frame_until(&settings,"return document.querySelector('#message').textContent==='设置已保存'", "多选保存失败").await?;
    require(eval(&settings,"return (await window.__TAURI_INTERNALS__.invoke('get_ocr_plugin_settings')).values.disabledModels.includes('korean')").await? == true,"取消勾选未保存")?;
    frame(&settings,"document.querySelector('.model-row[data-model-id=korean] button').click();return true").await?;
    frame_until(&settings,"return !document.querySelector('.model-row[data-model-id=korean]')","清理后模型列表未更新").await?;
    let cleaned = eval(&settings,"return await window.__TAURI_INTERNALS__.invoke('paddle_model_action',{action:'list'})").await?;
    require(cleaned["models"].as_array().is_some_and(|m|m.iter().any(|m|m["id"]=="korean" && m["installed"]==false) && m.iter().any(|m|m["id"]=="builtin" && m["installed"]==true)),"模型清理异常")?;
    checks.push(json!({"name":"实际下载韩语模型、中英韩叠加识别、字符坐标、多选保存与清理", "passed":true,"result":mixed}));
    snapshot(&settings,&directory.join("ocr-settings.png")).await?;
    settings.close().map_err(crate::error::Error::io)?;
    translation(app, main, directory, checks).await?;
    Ok(())
}

async fn translation(app: &AppHandle, main: &WebviewWindow, directory: &Path, checks: &mut Vec<Value>) -> Result<()> {
    eprintln!("macOS review: translation settings");
    let plugins=eval(main,"return await window.__TAURI_INTERNALS__.invoke('get_translation_settings')").await?;
    require(plugins["plugins"].as_array().is_some_and(|p|p.len()==1 && p[0]["id"]=="online-translation"),"翻译插件列表错误")?;
    eval(main,"await window.__TAURI_INTERNALS__.invoke('open_translation_plugin_settings',{id:'online-translation'});return true").await?;
    let settings=app.get_webview_window("translate-plugin-settings-online-translation").ok_or("翻译设置窗口缺失")?;
    ready_frame(&settings,"return !!document.querySelector('#baidu-secret')").await?;
    frame(&settings,"document.querySelector('#baidu-app-id').value='macos-review-id';document.querySelector('#baidu-secret').value='macos-review-secret';document.querySelector('form').requestSubmit();return true;").await?;
    frame_until(&settings,"return document.querySelector('#status').textContent==='设置已保存'","翻译设置保存失败").await?;
    let saved=eval(&settings,"return await window.__TAURI_INTERNALS__.invoke('get_translation_plugin_settings')").await?;
    require(saved["secrets"]["baiduSecret"]==true && !saved.to_string().contains("macos-review-secret"),"翻译密钥回显")?;
    require(frame(&settings,"return document.querySelector('#baidu-secret').value===''").await?==true,"插件未清空密码框")?;
    frame(&settings,"document.querySelector('#baidu-remove').click();document.querySelector('form').requestSubmit();return true").await?;
    frame_until(&settings,"return document.querySelector('#status').textContent==='设置已保存'","移除翻译密钥失败").await?;
    require(eval(&settings,"return !!(await window.__TAURI_INTERNALS__.invoke('get_translation_plugin_settings')).secrets.baiduSecret").await?==false,"翻译密钥未移除")?;
    settings.close().map_err(crate::error::Error::io)?;
    checks.push(json!({"name":"在线翻译插件设置页、Keychain 保存、密钥不回显与移除", "passed":true}));
    eprintln!("macOS review: live translation window");
    crate::translation::open_text(app,"Hello world".into())?;
    let window=app.webview_windows().into_iter().find(|(label,_)|label.starts_with("translation-")).map(|(_,w)|w).ok_or("翻译窗口缺失")?;
    ready_frame(&window,"return document.querySelector('#original')?.value==='Hello world'").await?;
    frame_until(&window,"return !!document.querySelector('#translated')?.value || !!document.querySelector('.failure')?.textContent","翻译请求未结束").await?;
    // Attaching the native subframe inspector reloads the iframe. Its fresh
    // request IDs can receive the preceding page's cancelled response. Retry
    // once through the actual UI, then require a successful live response.
    if frame(&window,"return document.querySelector('#status').textContent.includes('已取消')").await? == true {
        frame(&window,"document.querySelector('#translate').click();return true").await?;
        frame_until(&window,"return !!document.querySelector('#translated')?.value || !!document.querySelector('.failure')?.textContent","翻译重试未结束").await?;
    }
    snapshot(&window,&directory.join("translation.png")).await?;
    let result=frame(&window,"return {text:document.querySelector('#translated').value,status:document.querySelector('#status').textContent,source:document.querySelector('#original').value}").await?;
    require(result["text"].as_str().is_some_and(|s|s.chars().any(|c|('\u{4e00}'..='\u{9fff}').contains(&c))),&format!("真实 Google 中文翻译失败：{result}"))?;
    frame(&window,"document.querySelector('#engine').value='baidu';document.querySelector('#engine').dispatchEvent(new Event('change'));return true").await?;
    frame_until(&window,"return document.querySelector('#translated').value==='' && !document.querySelector('#configure').hidden","缺少凭据时未清理旧结果并引导设置").await?;
    frame(&window,"document.querySelector('#engine').value='google';document.querySelector('#engine').dispatchEvent(new Event('change'));return true").await?;
    frame_until(&window,"return !!document.querySelector('#translated').value","切回 Google 未恢复翻译").await?;
    let expected_clipboard=frame(&window,"return document.querySelector('#translated').value").await?;
    frame(&window,"document.querySelector('#copy').click();return true").await?;
    frame_until(&window,"return document.querySelector('#status').textContent==='已复制译文'","复制消息桥失败").await?;
    let clipboard=tauri::async_runtime::spawn_blocking(||arboard::Clipboard::new().and_then(|mut c|c.get_text()).map_err(crate::error::Error::io)).await.map_err(crate::error::Error::io)??;
    require(expected_clipboard.as_str()==Some(clipboard.as_str()),"剪贴板内容与当前译文不一致")?;
    frame(&window,"window.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape'}));return true").await?;
    for _ in 0..100 {
        if app.get_webview_window(window.label()).is_none() {break;}
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
    require(app.get_webview_window(window.label()).is_none(),"Esc 未关闭翻译窗口")?;
    checks.push(json!({"name":"真实插件翻译页面、Google 中文翻译、切换服务、复制与关闭", "passed":true,"result":result}));
    Ok(())
}

async fn wait_closed(app: &AppHandle, label: &str) -> Result<()> {
    for _ in 0..100 {
        if app.get_webview_window(label).is_none() { return Ok(()); }
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
    Err(format!("窗口未关闭：{label}").into())
}
async fn close_dialog(app: &AppHandle, pin: &WebviewWindow) -> Result<WebviewWindow> {
    super::key(pin, 53, 0, "\u{1b}").await?;
    let label = pin.label().replacen("image-preview-", "pin-close-", 1);
    for _ in 0..100 {
        if let Some(dialog) = app.get_webview_window(&label) {
            until(&dialog, "return !!document.querySelector('button.confirm:not(:disabled)')", "贴图关闭确认未就绪").await?;
            return Ok(dialog);
        }
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
    Err("Esc 未显示贴图关闭确认".into())
}
async fn close_confirmation(app: &AppHandle, main: &WebviewWindow, first: &WebviewWindow, second: &WebviewWindow, directory: &Path) -> Result<()> {
    eprintln!("macOS review: pin close confirmation");
    require(eval(main, "return (await window.__TAURI_INTERNALS__.invoke('get_app_info')).settings.confirmPinClose").await? == true, "贴图关闭确认未默认启用")?;
    let dialog = close_dialog(app, second).await?;
    snapshot(&dialog, &directory.join("pin-close-confirmation.png")).await?;
    super::key(&dialog, 53, 0, "\u{1b}").await?;
    wait_closed(app, dialog.label()).await?;
    require(app.get_webview_window(second.label()).is_some(), "取消确认时贴图被关闭")?;
    let dialog = close_dialog(app, second).await?;
    eval(&dialog, "document.querySelector('input[type=checkbox]').click();document.querySelector('button.confirm').click();return true").await?;
    wait_closed(app, second.label()).await?;
    wait_closed(app, dialog.label()).await?;
    require(eval(main, "return (await window.__TAURI_INTERNALS__.invoke('get_app_info')).settings.confirmPinClose").await? == false, "不再提示未保存")?;
    let data = app.state::<crate::state::AppState>().data_dir.clone();
    let persisted: Value = serde_json::from_slice(&std::fs::read(data.join("settings.json"))?).map_err(crate::error::Error::io)?;
    require(persisted["confirmPinClose"] == false, "不再提示未持久化")?;
    super::key(first, 53, 0, "\u{1b}").await?;
    wait_closed(app, first.label()).await?;
    require(!app.webview_windows().keys().any(|label| label.starts_with("pin-close-")), "关闭提示禁用后仍出现确认窗口")?;
    eval(main, "const invoke=window.__TAURI_INTERNALS__.invoke;const settings=(await invoke('get_app_info')).settings;await invoke('save_settings',{settings:{...settings,confirmPinClose:true}});return true").await?;
    Ok(())
}
