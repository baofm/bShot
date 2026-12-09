use super::{Result, eval, key, require, until, window_info};
use serde_json::{Value, json};
use tauri::{AppHandle, Manager, WebviewWindow};
use std::time::Duration;

const COMMAND: u64 = 1 << 20;
const SHIFT: u64 = 1 << 17;

async fn clipboard_dimensions() -> Result<Option<(u32, u32)>> {
    tauri::async_runtime::spawn_blocking(|| {
        crate::clipboard_image::read()
            .map(|image| image.map(|image| image.dimensions()))
            .map_err(crate::error::Error::io)
    }).await.map_err(crate::error::Error::io)?
}

pub(super) async fn text_editing(main: &WebviewWindow) -> Result<Value> {
    eval(main, r#"
        window.__reviewKeys=[];
        window.addEventListener('keydown',e=>window.__reviewKeys.push({code:e.code,meta:e.metaKey,trusted:e.isTrusted}),true);
        const field = document.createElement('textarea');
        field.id = 'native-key-review'; field.value = 'native edit 123';
        field.style = 'position:fixed;left:20px;top:20px;z-index:99999';
        document.body.append(field); field.focus(); field.setSelectionRange(2, 2);
        return true;
    "#).await?;
    key(main, 0, COMMAND, "a").await?;
    until(main, "const e=document.querySelector('#native-key-review');return e.selectionStart===0 && e.selectionEnd===e.value.length", "Cmd+A 未全选文本").await?;
    key(main, 8, COMMAND, "c").await?;
    tokio::time::sleep(Duration::from_millis(150)).await;
    let copied = tauri::async_runtime::spawn_blocking(|| {
        arboard::Clipboard::new().and_then(|mut clipboard| clipboard.get_text()).map_err(crate::error::Error::io)
    }).await.map_err(crate::error::Error::io)??;
    require(copied == "native edit 123", "Cmd+C 未复制输入框中的文本")?;
    key(main, 7, COMMAND, "x").await?;
    until(main, "return document.querySelector('#native-key-review').value==='';", "Cmd+X 未剪切文本").await?;
    crate::commands::write_clipboard("native paste 456")?;
    key(main, 9, COMMAND, "v").await?;
    until(main, "return document.querySelector('#native-key-review').value==='native paste 456';", "Cmd+V 未粘贴文本").await?;
    key(main, 6, COMMAND, "z").await?;
    until(main, "return ['', 'native edit 123'].includes(document.querySelector('#native-key-review').value);", "Cmd+Z 未撤销粘贴").await?;
    key(main, 6, COMMAND | SHIFT, "z").await?;
    until(main, "return document.querySelector('#native-key-review').value==='native paste 456';", "Cmd+Shift+Z 未重做粘贴").await?;
    eval(main, "document.querySelector('#native-key-review').remove();return true;").await?;
    // Cmd+M belongs to the native application menu, not a webpage shortcut.
    key(main, 46, COMMAND, "m").await?;
    for _ in 0..60 {
        if main.is_minimized().map_err(crate::error::Error::io)? { break; }
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
    let minimized = main.is_minimized().map_err(crate::error::Error::io)?;
    main.unminimize().map_err(crate::error::Error::io)?;
    crate::windows::focus(main)?;
    require(minimized, "原生菜单 Cmd+M 未最小化窗口")?;
    Ok(json!({"selectAll":true,"copy":true,"cut":true,"paste":true,"undo":true,"redo":true,"menuMinimize":true}))
}

pub(super) async fn pin(app: &AppHandle, pin: &WebviewWindow, region: &Value) -> Result<Value> {
    until(pin, "return document.querySelector('.image-preview')?.getAttribute('aria-busy')==='false';", "贴图仍在加载").await?;
    eval(pin, "window.__reviewKeys=[];window.addEventListener('keydown',e=>window.__reviewKeys.push({code:e.code,meta:e.metaKey,trusted:e.isTrusted}),true);return true;").await?;
    crate::commands::write_clipboard("native-pin-key-review")?;
    key(pin, 8, COMMAND, "c").await?;
    let expected = Some((region["width"].as_u64().unwrap() as u32, region["height"].as_u64().unwrap() as u32));
    let mut copied = None;
    for _ in 0..100 {
        copied = clipboard_dimensions().await?;
        if copied == expected { break; }
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
    require(copied == expected, "贴图 Cmd+C 未复制图片")?;
    key(pin, 49, 0, " ").await?;
    until(pin, "return !!document.querySelector('.image-preview.editing .annotation-surface canvas');", "贴图 Space 未进入标注").await?;
    let label = format!("pin-toolbar-{}", pin.label().strip_prefix("image-preview-").unwrap());
    let toolbar = app.get_webview_window(&label).ok_or("贴图工具栏未创建")?;
    until(&toolbar, "return !!document.querySelector('[aria-label=几何图形]');", "贴图工具栏尚未就绪").await?;
    let native = window_info(&toolbar).await?;
    require(native["allSpaces"].as_i64() == Some(1) && native["fullScreenAuxiliary"].as_i64() == Some(1), "贴图工具栏未配置全屏空间行为")?;
    eval(&toolbar, "document.querySelector('[aria-label=几何图形]').click();return true;").await?;
    tokio::time::sleep(Duration::from_millis(100)).await;
    eval(pin, r#"
        const canvas=document.querySelector('.annotation-surface canvas');
        canvas.setPointerCapture=()=>{};const r=canvas.getBoundingClientRect();
        const send=(type,x,y)=>canvas.dispatchEvent(new PointerEvent(type,{bubbles:true,button:0,buttons:type==='pointerup'?0:1,pointerId:2,clientX:r.x+x,clientY:r.y+y}));
        send('pointerdown',40,140);send('pointermove',130,190);send('pointerup',130,190);return true;
    "#).await?;
    until(&toolbar, "return document.querySelector('[aria-label=撤销]')?.disabled===false;", "贴图标注未进入撤销历史").await?;
    key(&toolbar, 6, COMMAND, "z").await?;
    until(&toolbar, "return document.querySelector('[aria-label=撤销]')?.disabled===true && document.querySelector('[aria-label=重做]')?.disabled===false;", "工具栏 Cmd+Z 未撤销标注").await?;
    key(&toolbar, 6, COMMAND | SHIFT, "z").await?;
    until(&toolbar, "return document.querySelector('[aria-label=撤销]')?.disabled===false && document.querySelector('[aria-label=重做]')?.disabled===true;", "工具栏 Cmd+Shift+Z 未重做标注").await?;
    // Cancel first leaves the active drawing tool, then exits annotation.
    key(&toolbar, 53, 0, "\u{1b}").await?;
    until(&toolbar, "return !document.querySelector('[aria-label=几何图形]')?.closest('.tool-pair')?.classList.contains('active');", "工具栏 Esc 未退出绘制工具").await?;
    require(eval(pin, "return !!document.querySelector('.image-preview.editing');").await? == true, "退出绘制工具时误关闭标注")?;
    key(&toolbar, 53, 0, "\u{1b}").await?;
    until(pin, "return !document.querySelector('.image-preview.editing');", "工具栏 Esc 未退出标注").await?;
    require(app.get_webview_window(pin.label()).is_some(), "退出标注时误关闭贴图")?;
    let hidden = crate::image_preview::visibility::toggle_all(app).await?;
    require(hidden["hidden"] == true, "贴图隐藏失败")?;
    let shown = crate::image_preview::visibility::toggle_all(app).await?;
    require(shown["hidden"] == false, "贴图恢复失败")?;
    key(pin, 49, 0, " ").await?;
    until(pin, "return !!document.querySelector('.image-preview.editing .annotation-surface canvas');", "恢复贴图后 Space 未进入标注").await?;
    until(&toolbar, "return !!document.querySelector('[aria-label=几何图形]');", "恢复贴图后工具栏未就绪").await?;
    key(pin, 53, 0, "\u{1b}").await?;
    until(pin, "return !document.querySelector('.image-preview.editing');", "Esc 未退出标注").await?;
    let keys = eval(pin, "return window.__reviewKeys;").await?;
    require(keys.as_array().is_some_and(|events| events.iter().any(|event|event["code"]=="KeyC" && event["meta"]==true && event["trusted"]==true)), "Cmd+C 未经原生事件路径")?;
    Ok(json!({"copyDimensions":copied,"space":true,"undo":true,"redo":true,"exitEditing":true,"restore":true,"keys":keys,"toolbar":native}))
}
