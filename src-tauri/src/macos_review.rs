//! Opt-in native/WebKit integration checks, absent from ordinary builds.
mod keyboard;
mod plugins;
use serde_json::{Value, json};
use std::{ffi::{CStr, CString, c_char, c_void}, sync::Arc, time::Duration};
use tauri::{AppHandle, Emitter, Manager, WebviewWindow};
use crate::error::Result;
unsafe extern "C" {
    fn bshot_review_eval(view: *mut c_void, script: *const c_char, context: *mut c_void, complete: unsafe extern "C" fn(*mut c_void, *const c_char, *const c_char));
    fn bshot_review_fixture(show: bool) -> *mut c_char;
    fn bshot_free(pointer: *mut c_void);
    fn bshot_review_clipboard(restore: bool);
    fn bshot_review_tone(enabled: bool);
    fn bshot_review_scroll_fixture(offset: i32);
    fn bshot_review_drag(x: f64, y: f64, right: f64, bottom: f64) -> bool;
    fn bshot_review_activate(window: *mut c_void);
    fn bshot_review_key(window: *mut c_void, code: u16, modifiers: u64, characters: *const c_char);
    fn bshot_review_window_info(window: *mut c_void) -> *mut c_char;
}
unsafe extern "C" fn evaluated(context: *mut c_void, value: *const c_char, error: *const c_char) {
    let sender = unsafe { Box::from_raw(context.cast::<tokio::sync::oneshot::Sender<Result<Value>>>()) };
    let result = if !error.is_null() {
        Err(unsafe { CStr::from_ptr(error) }.to_string_lossy().into_owned().into())
    } else if value.is_null() { Ok(Value::Null) }
    else { serde_json::from_slice(unsafe { CStr::from_ptr(value) }.to_bytes()).map_err(crate::error::Error::io) };
    let _ = sender.send(result);
}
async fn eval(window: &WebviewWindow, script: &str) -> Result<Value> {
    let diagnostic = script.to_owned();
    let script = CString::new(script).map_err(crate::error::Error::io)?;
    let (sender, receiver) = tokio::sync::oneshot::channel::<Result<Value>>();
    window.with_webview(move |view| {
        let context = Box::into_raw(Box::new(sender));
        unsafe { bshot_review_eval(view.inner(), script.as_ptr(), context.cast(), evaluated) };
    }).map_err(crate::error::Error::io)?;
    tokio::time::timeout(Duration::from_secs(30), receiver).await.map_err(|_| "WebKit 测试超时")?.map_err(crate::error::Error::io)?.map_err(|error| crate::error::Error::io(format!("{error} [script: {diagnostic}]")))
}
async fn key(window: &WebviewWindow, code: u16, modifiers: u64, text: &str) -> Result<()> {
    // App activation is asynchronous. Wait for AppKit's focus notification
    // and the product's responder update, without focusing the WebView here.
    window.set_focus().map_err(crate::error::Error::io)?;
    let pointer = window.ns_window().map_err(crate::error::Error::io)? as usize;
    tauri::async_runtime::spawn_blocking(move || unsafe {
        bshot_review_activate(pointer as *mut c_void);
    }).await.map_err(crate::error::Error::io)?;
    until(window, "return document.hasFocus();", "原生窗口未获得键盘焦点").await?;
    let text = CString::new(text).map_err(crate::error::Error::io)?;
    tauri::async_runtime::spawn_blocking(move || unsafe {
        bshot_review_key(pointer as *mut c_void, code, modifiers, text.as_ptr());
    }).await.map_err(crate::error::Error::io)?;
    Ok(())
}
async fn until(window: &WebviewWindow, script: &str, message: &str) -> Result<()> {
    for _ in 0..100 {
        if eval(window, script).await? == true { return Ok(()); }
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
    let details=eval(window,"return {keys:window.__reviewKeys,field:document.querySelector('#native-key-review')?.value,focus:document.hasFocus(),active:document.activeElement?.tagName};").await.unwrap_or(Value::Null);
    let native = window_info(window).await.unwrap_or(Value::Null);
    Err(format!("{message}: {details}; native={native}").into())
}
async fn window_info(window: &WebviewWindow) -> Result<Value> {
    let pointer = window.ns_window().map_err(crate::error::Error::io)? as usize;
    tauri::async_runtime::spawn_blocking(move || unsafe {
        let text = bshot_review_window_info(pointer as *mut c_void);
        let result = serde_json::from_slice(CStr::from_ptr(text).to_bytes()).map_err(crate::error::Error::io);
        bshot_free(text.cast());
        result
    }).await.map_err(crate::error::Error::io)?
}
fn fixture(show: bool) -> Result<Value> {
    let value = unsafe { bshot_review_fixture(show) };
    let text = unsafe { CStr::from_ptr(value) }.to_bytes().to_vec();
    unsafe { bshot_free(value.cast()) };
    serde_json::from_slice(&text).map_err(crate::error::Error::io)
}
fn require(value: bool, message: &str) -> Result<()> { if value { Ok(()) } else { Err(message.into()) } }
async fn selection_geometry(window: &WebviewWindow) -> Result<Value> {
    let info = eval(window, "const id=new URLSearchParams(location.search).get('request');return await window.__TAURI_INTERNALS__.invoke('get_frozen_screen_info',{id});").await?;
    let expected = json!([info["origin"][0], info["origin"][1], info["width"], info["height"]]);
    let native = window_info(window).await?;
    let actual = native["desktopBounds"].clone();
    require(actual == expected, &format!("截图窗口与冻结桌面坐标不一致：expected={expected}, actual={actual}"))?;
    require(native["opaque"] == true && native["backgroundAlpha"].as_f64() == Some(1.0), "冻结截图缺少防止鼠标穿透的原生背景")?;
    Ok(actual)
}
async fn check(app: &AppHandle, directory: &std::path::Path, checks: &mut Vec<Value>) -> Result<()> {
    let main = app.get_webview_window("main").ok_or("缺少主窗口")?;
    let mut loaded = false;
    for _ in 0..100 {
        if eval(&main, "return !!document.querySelector('.dashboard .capture') && !document.querySelector('.inline-error')").await.unwrap_or(Value::Bool(false)) == true { loaded = true; break; }
        tokio::time::sleep(Duration::from_millis(100)).await;
    }
    require(loaded, "主窗口未完成加载或出现错误")?;
    crate::windows::show(app)?;
    let info = eval(&main, "return await window.__TAURI_INTERNALS__.invoke('get_app_info')").await?;
    require(info["capabilities"]["platform"] == "macos", "平台能力信息错误")?;
    for key in ["screen", "accessibility", "inputMonitoring"] {
        require(info["permissions"][key].is_boolean(), &format!("权限状态 {key} 不是布尔值"))?;
    }
    require(matches!(info["permissions"]["microphone"].as_str(),
        Some("notDetermined" | "authorized" | "denied" | "restricted")), "麦克风授权状态缺失")?;
    until(&main, "return document.querySelector('.dashboard .capture kbd')?.textContent === '⌥⌘A' && document.querySelector('.dashboard .pin kbd')?.textContent === '⌥⌘T'", "工作台未显示 Mac 快捷键").await?;
    eval(&main, "document.querySelector('.settings-toggle').click();return true;").await?;
    until(&main, "return Array.from(document.querySelectorAll('.setting-copy')).some(e=>e.querySelector('span')?.textContent==='麦克风' && e.querySelector('p')?.textContent.length>0)", "通用设置未显示麦克风授权说明").await?;
    eval(&main, "document.querySelector('.brand').click();return true;").await?;
    checks.push(json!({"name":"工作台 Command 快捷键与系统权限状态", "passed":true}));
    checks.push(json!({"name":"WKWebView 主界面与 IPC", "passed":true,"info":info}));
    let saved = eval(&main, "const invoke=window.__TAURI_INTERNALS__.invoke; const old=(await invoke('get_app_info')).settings; await invoke('save_settings',{settings:{...old,theme:'dark'}}); const changed=(await invoke('get_app_info')).settings.theme; await invoke('save_settings',{settings:old}); return changed;").await?;
    require(saved == "dark", "设置保存失败")?;
    checks.push(json!({"name":"设置修改与恢复", "passed":true}));
    let login = eval(&main, "const invoke=window.__TAURI_INTERNALS__.invoke;const old=(await invoke('get_app_info')).settings;await invoke('save_settings',{settings:{...old,startAtLogin:true}});const enabled=(await invoke('get_app_info')).settings.startAtLogin;await invoke('save_settings',{settings:old});return enabled;").await?;
    require(login == true, "隔离登录项设置失败")?;
    checks.push(json!({"name":"登录项设置读写与恢复（隔离存储）", "passed":true}));
    let secret = crate::platform::macos::store_secret("bshot-review-credential")?;
    let read = crate::platform::macos::read_secret(&secret);
    crate::platform::macos::delete_secret(&secret);
    require(read.as_deref() == Ok("bshot-review-credential"),"钥匙串密钥读写失败")?;
    require(crate::platform::macos::read_secret(&secret).is_err(),"钥匙串密钥删除失败")?;
    checks.push(json!({"name":"Keychain 凭据创建、读取与删除", "passed":true}));
    checks.push(json!({"name":"原生 Command 文本编辑与应用菜单", "passed":true,"result":keyboard::text_editing(&main).await?}));
    plugins::check(app, &main, directory, checks).await?;
    if std::env::var_os("BSHOT_REVIEW_PLUGINS_ONLY").is_some() { return Ok(()); }
    main.hide().map_err(crate::error::Error::io)?;
    let region = fixture(true)?;
    tokio::time::sleep(Duration::from_millis(350)).await;
    let capture_region = region.clone();
    let captured = tauri::async_runtime::spawn_blocking(move || crate::desktop::capture_rgba(&capture_region))
        .await.map_err(crate::error::Error::io)?;
    if let Err(error) = &captured && error.code == "SCREEN_PERMISSION_DENIED" {
        // Exercise the global shortcut error path without prompting for access.
        // The full suite must still fail when real capture cannot run.
        crate::windows::show(app)?;
        app.emit_to("main", "input-error", error).map_err(crate::error::Error::io)?;
        until(&main, "return document.querySelector('.inline-error button')?.textContent === '打开屏幕录制设置'", "缺少屏幕录制授权入口").await?;
        checks.push(json!({"name":"屏幕录制未授权时显示系统设置入口", "passed":true}));
    }
    let pixels = captured?;
    let top = pixels.get_pixel(10,10).0;
    let bottom = pixels.get_pixel(10,pixels.height()-10).0;
    pixels.save(directory.join("native-capture.png")).map_err(crate::error::Error::io)?;
    require(top[0] > 170 && top[2] < 90 && bottom[0] < 90 && bottom[2] > 170, &format!("截图方向或颜色异常：top={top:?}, bottom={bottom:?}"))?;
    checks.push(json!({"name":"ScreenCaptureKit 真实桌面像素、方向与颜色", "passed":true,"top":top,"bottom":bottom}));
    let image = Arc::new(crate::capture_image::CapturedImage::from_capture(pixels).map_err(crate::error::Error::io)?);
    let ocr_image = image.clone();
    let text = tauri::async_runtime::spawn_blocking(move || crate::screenshot::ocr::recognize_image(|| Ok(ocr_image))).await.map_err(crate::error::Error::io)??;
    require(text.contains("123"), &format!("离线 OCR 未识别测试数字：{text}"))?;
    checks.push(json!({"name":"内置模型离线 OCR", "passed":true,"text":text}));
    let label = crate::image_preview::open_at(app,image.clone(),image,Default::default(),None)?;
    crate::image_preview::wait_ready(app,&label).await?;
    let pin = app.get_webview_window(&label).ok_or("贴图未创建")?;
    let dimensions = eval(&pin,"return await window.__TAURI_INTERNALS__.invoke('get_image_preview')").await?;
    require(dimensions["width"] == region["width"] && dimensions["height"] == region["height"],"贴图尺寸不一致")?;
    checks.push(json!({"name":"透明贴图加载与像素尺寸", "passed":true,"dimensions":dimensions}));
    let keyboard = keyboard::pin(app, &pin, &region).await?;
    std::fs::write(directory.join("native-keyboard.json"),serde_json::to_vec_pretty(&keyboard).unwrap()).map_err(crate::error::Error::io)?;
    checks.push(json!({"name":"贴图原生快捷键、焦点、工具栏及隐藏恢复", "passed":true,"result":keyboard}));
    crate::commands::run_action(app,"close-all-pins").await?;
    for _ in 0..50 {
        if app.get_webview_window(&label).is_none() { break; }
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
    require(app.get_webview_window(&label).is_none(),"贴图关闭后未销毁")?;
    checks.push(json!({"name":"贴图生命周期", "passed":true}));
    // Exercise the actual frozen overlay, binary IPC and frontend canvas.
    let capture_app = app.clone();
    let task = tokio::spawn(async move { crate::commands::run_action(&capture_app,"screenshot").await });
    let mut selection = None;
    for _ in 0..200 {
        for (label, window) in app.webview_windows() {
            if label.starts_with("screen-") && window.is_visible().unwrap_or(false)
                && eval(&window,"return document.querySelector('.frozen-overlay')?.dataset.ready === 'true'").await.unwrap_or(Value::Bool(false)) == true { selection = Some(window); break; }
        }
        if selection.is_some() { break; }
        if task.is_finished() { return Err(format!("截图提前结束：{:?}",task.await).into()); }
        tokio::time::sleep(Duration::from_millis(100)).await;
    }
    let selection = selection.ok_or("冻结截图界面未就绪")?;
    let geometry = selection_geometry(&selection).await?;
    let canvas = eval(&selection,"const canvas=document.querySelector('.frozen-background');return {width:canvas.width,height:canvas.height,painted:canvas.getContext('2d').getImageData(110,210,1,1).data[3]};").await?;
    require(canvas["painted"] == 255,"冻结画布未绘制")?;
    crate::platform::macos::scroll_region(&selection.as_ref().window(), [100,200,360,220], &[], true)?;
    let transparent = window_info(&selection).await?;
    require(transparent["opaque"] == false && transparent["backgroundAlpha"].as_f64() == Some(0.0), "长截图未恢复透明背景")?;
    crate::platform::macos::scroll_region(&selection.as_ref().window(), [0;4], &[], false)?;
    selection_geometry(&selection).await?;
    eval(&selection,"const id=new URLSearchParams(location.search).get('request');setTimeout(()=>{void window.__TAURI_INTERNALS__.invoke('finish_screen_selection',{id,rectangle:null})},50);return true;").await?;
    let result = tokio::time::timeout(Duration::from_secs(10),task).await.map_err(|_|"截图取消超时")?.map_err(crate::error::Error::io)??;
    require(result["kind"] == "cancelled","截图取消状态错误")?;
    checks.push(json!({"name":"冻结截图窗口、二进制 IPC、绘制与取消", "passed":true,"canvas":canvas,"desktopBounds":geometry}));
    let x = region["x"].as_f64().unwrap(); let y = region["y"].as_f64().unwrap();
    let width = region["width"].as_f64().unwrap(); let height = region["height"].as_f64().unwrap();
    let rounds = std::env::var("BSHOT_REVIEW_CAPTURE_ROUNDS").ok().and_then(|v| v.parse::<usize>().ok()).unwrap_or(3).clamp(1, 20);
    for round in 0..rounds {
        let capture_app = app.clone();
        let task = tokio::spawn(async move { crate::commands::run_action(&capture_app,"screenshot").await });
        let mut selection = None;
        for _ in 0..200 {
            for (label, window) in app.webview_windows() {
                if label.starts_with("screen-") && window.is_visible().unwrap_or(false)
                    && eval(&window,"return document.querySelector('.frozen-overlay')?.dataset.ready === 'true'").await.unwrap_or(Value::Bool(false)) == true { selection = Some(window); break; }
            }
            if selection.is_some() { break; }
            tokio::time::sleep(Duration::from_millis(100)).await;
        }
        let selection = selection.ok_or("连续截图界面未就绪")?;
        let geometry = selection_geometry(&selection).await?;
        until(&selection, "return document.hasFocus();", "截图窗口尚未获得原生输入焦点").await?;
        eval(&selection, "window.__reviewPointer=[];window.__reviewLoupeReads=0;const read=CanvasRenderingContext2D.prototype.getImageData;CanvasRenderingContext2D.prototype.getImageData=function(...args){if(this.canvas.classList.contains('frozen-background'))window.__reviewLoupeReads++;return read.apply(this,args)};for(const type of ['pointerdown','pointermove','pointerup'])document.addEventListener(type,e=>window.__reviewPointer.push({type,x:e.clientX,y:e.clientY,trusted:e.isTrusted}),true);return true;").await?;
        // A transparent WebKit frame must still receive native input instead of
        // forwarding a click to the fixture beneath it after a GPU restart.
        if round == 2 {
            eval(&selection, "document.documentElement.style.opacity='0';await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));return true;").await?;
        }
        let dragged = tauri::async_runtime::spawn_blocking(move || unsafe { bshot_review_drag(x,y,x+width,y+height) }).await.map_err(crate::error::Error::io)?;
        if round == 2 { eval(&selection, "document.documentElement.style.opacity='';return true;").await?; }
        require(dragged || std::env::var_os("BSHOT_REVIEW_REQUIRE_NATIVE_INPUT").is_none(), "原生拖选需要辅助功能权限，本次验收不允许跳过")?;
        if !dragged {
            checks.push(json!({"name":"原生鼠标拖选", "passed":false,"skipped":true,"reason":"未授予事件发送权限；不触发系统授权"}));
            eval(&selection,"const root=document.querySelector('.frozen-overlay');root.setPointerCapture=()=>{};const send=(type,x,y)=>root.dispatchEvent(new PointerEvent(type,{bubbles:true,button:0,buttons:type==='pointerup'?0:1,pointerId:1,clientX:x,clientY:y}));send('pointerdown',100,200);send('pointermove',460,420);send('pointerup',460,420);return true;").await?;
        }
        let mut editor_ready = false;
        for _ in 0..100 {
            if eval(&selection,"return !!document.querySelector('.annotation-done:not(:disabled)')").await? == true { editor_ready = true; break; }
            tokio::time::sleep(Duration::from_millis(100)).await;
        }
        let mut pointer = eval(&selection,"return {events:window.__reviewPointer,loupeReads:window.__reviewLoupeReads,focus:document.hasFocus(),size:document.querySelector('.frozen-size')?.textContent,hint:document.querySelector('.frozen-hint')?.textContent};").await?;
        pointer["native"] = window_info(&selection).await?;
        std::fs::write(directory.join(format!("native-drag-{}.json", round + 1)),serde_json::to_vec_pretty(&pointer).unwrap()).map_err(crate::error::Error::io)?;
        require(editor_ready,&format!("原生拖选后标注工具栏未就绪：{pointer}"))?;
        require(pointer["loupeReads"] == 0, "鼠标取色仍在同步读取 GPU 画布")?;
        eval(&selection, include_str!("macos_review/canvas-events.js")).await?;
        eval(&selection,"document.querySelector('[aria-label=几何图形]').click();return true;").await?;
        tokio::time::sleep(Duration::from_millis(100)).await;
        eval(&selection,"const canvas=document.querySelector('.annotation-surface canvas');canvas.setPointerCapture=()=>{};const r=canvas.getBoundingClientRect();const send=(type,x,y)=>canvas.dispatchEvent(new PointerEvent(type,{bubbles:true,button:0,buttons:type==='pointerup'?0:1,pointerId:2,clientX:r.x+x,clientY:r.y+y}));send('pointerdown',40,140);send('pointermove',130,190);send('pointerup',130,190);return true;").await?;
        let undo = eval(&selection,"return !document.querySelector('[aria-label=撤销]').disabled").await?;
        require(undo == true,"标注未进入撤销历史")?;
        if round == 0 { eval(&selection, include_str!("macos_review/canvas-loss.js")).await?; }
        let recovered = eval(&selection,"document.querySelector('.annotation-done').click();return await (window.__reviewCanvasLoss ?? Promise.resolve(false));").await?;
        if round == 0 { require(recovered == true, "未触发画布丢失恢复测试")?; }
        for _ in 0..100 {
            if task.is_finished() { break; }
            let failure = eval(&selection,"return document.querySelector('.frozen-hint.error')?.textContent || null").await.unwrap_or(Value::Null);
            if failure.is_string() {
                let details = eval(&selection, "return window.__reviewCanvasEvents;").await.unwrap_or(Value::Null);
                std::fs::write(directory.join("canvas-errors.json"),serde_json::to_vec_pretty(&details).unwrap()).map_err(crate::error::Error::io)?;
                return Err(format!("第 {} 轮截图输出失败：{failure}", round + 1).into());
            }
            tokio::time::sleep(Duration::from_millis(100)).await;
        }
        let result = match tokio::time::timeout(Duration::from_secs(20),task).await {
            Ok(result) => result.map_err(crate::error::Error::io)??,
            Err(_) => return Err(format!("截图复制超时：{}", eval(&selection,"return {canvases:Array.from(document.querySelectorAll('canvas')).map(c=>({width:c.width,height:c.height,cls:c.className})),hint:document.querySelector('.frozen-hint')?.textContent,notice:document.querySelector('.frozen-output-notice')?.textContent,buttons:Array.from(document.querySelectorAll('.annotation-toolbar button')).map(b=>({label:b.ariaLabel,disabled:b.disabled}))};").await.unwrap_or(Value::Null)).into()),
        };
        require(result["kind"] == "completed","截图复制未完成")?;
        let clipboard = tauri::async_runtime::spawn_blocking(|| crate::clipboard_image::read().map_err(crate::error::Error::io)).await.map_err(crate::error::Error::io)??.ok_or("剪贴板缺少截图")?;
        clipboard.save(directory.join(format!("clipboard-capture-{}.png", round + 1))).map_err(crate::error::Error::io)?;
        require(clipboard.width() == width as u32 && clipboard.height() == height as u32,"剪贴板截图尺寸错误")?;
        require(clipboard.get_pixel(10,10).0[0] > 170 && clipboard.get_pixel(10,clipboard.height()-10).0[2] > 170,"复制截图像素错误")?;
        let annotation = clipboard.get_pixel((40. * crate::platform::macos::scale()) as u32, (160. * crate::platform::macos::scale()) as u32).0;
        require(annotation[0] > 180 && annotation[2] < 130,"复制截图缺少绘制的矩形标注")?;
        clipboard.save(directory.join("clipboard-capture.png")).map_err(crate::error::Error::io)?;
        if round == 0 { checks.push(json!({"name":"画布丢失后恢复冻结原图与标注像素", "passed":true})); }
        checks.push(json!({"name":"框选界面、标注工具栏、完成复制与剪贴板像素", "round":round+1, "nativeInput":dragged, "transparentWebview":round == 2, "desktopBounds":geometry, "passed":true}));
    }

    unsafe { bshot_review_scroll_fixture(0) };
    tokio::time::sleep(Duration::from_millis(200)).await;
    let long_region = [x as i32, y as i32, width as i32, height as i32];
    let mut long = tauri::async_runtime::spawn_blocking(move || crate::screenshot::scroll::Capture::new(long_region,crate::screenshot::windows::Target { handle:0,rectangle:long_region },false,tokio_util::sync::CancellationToken::new())).await.map_err(crate::error::Error::io)??;
    unsafe { bshot_review_scroll_fixture(70) };
    tokio::time::sleep(Duration::from_millis(200)).await;
    long = tauri::async_runtime::spawn_blocking(move || { long.step(0)?;Ok::<_, crate::error::Error>(long) }).await.map_err(crate::error::Error::io)??;
    require(long.dimensions().1 > height as u32,"长截图未拼接新内容")?;
    long.image().save(directory.join("long-capture.png")).map_err(crate::error::Error::io)?;
    checks.push(json!({"name":"真实屏幕连续采集与长截图拼接", "passed":true,"dimensions":long.dimensions()}));
    unsafe { bshot_review_scroll_fixture(-1) };
    tokio::time::sleep(Duration::from_millis(150)).await;
    unsafe { bshot_review_tone(true) };
    let recording = crate::recording::review(app,region.clone(),directory).await;
    unsafe { bshot_review_tone(false) };
    checks.push(json!({"name":"SCStream 录屏、系统声音、暂停、MP4/GIF/WebP 导出", "passed":true,"result":recording?}));
    let stopped = crate::recording::review_startup_stop(app, region.clone()).await?;
    std::fs::write(directory.join("recording-startup-stop.json"),serde_json::to_vec_pretty(&stopped).unwrap()).map_err(crate::error::Error::io)?;
    checks.push(json!({"name":"录屏初始化期间停止与再次启动", "passed":true,"result":stopped}));
    Ok(())
}
pub fn start(app: &AppHandle) {
    let Some(directory) = std::env::var_os("BSHOT_REVIEW_DIR").map(std::path::PathBuf::from) else { return; };
    if std::env::var_os("BSHOT_DATA_DIR").is_none() { return; }
    if std::fs::create_dir_all(&directory).and_then(|_| std::fs::write(directory.join("process.json"), json!({"pid":std::process::id()}).to_string())).is_err() {
        app.exit(1);
        return;
    }
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        unsafe { bshot_review_clipboard(false) };
        let mut checks = vec![];
        let result = check(&app,&directory,&mut checks).await;
        let _ = fixture(false);
        unsafe { bshot_review_tone(false) };
        unsafe { bshot_review_clipboard(true) };
        let report = json!({"passed":result.is_ok(),"checks":checks,"error":result.err()});
        let _ = std::fs::create_dir_all(&directory);
        let _ = std::fs::write(directory.join("report.json"),serde_json::to_vec_pretty(&report).unwrap());
        app.exit(if report["passed"] == true { 0 } else { 1 });
    });
}
