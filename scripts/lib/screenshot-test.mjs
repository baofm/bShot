import { until } from './webview-test.mjs'

// Exercise the real binary output IPC from a mounted editor without opening a save dialog.
export async function outputScreenshotEditor(page, action) {
  await until(() => page.evaluate('!!document.querySelector(".annotation-done")&&!document.querySelector(".annotation-done").disabled'), '截图编辑器就绪')
  return page.evaluate(`(async()=>{
    const info=await window.__TAURI_INTERNALS__.invoke('get_screenshot_editor');
    const canvas=document.querySelector('canvas');
    const blob=await new Promise(resolve=>canvas.toBlob(resolve,'image/png'));
    const png=new Uint8Array(await blob.arrayBuffer());
    const metadata=new TextEncoder().encode(JSON.stringify({action:${JSON.stringify(action)},document:info.document}));
    const payload=new Uint8Array(4+metadata.length+png.length);
    new DataView(payload.buffer).setUint32(0,metadata.length,true);
    payload.set(metadata,4);payload.set(png,4+metadata.length);
    return window.__TAURI_INTERNALS__.invoke('output_screenshot',payload);
  })()`)
}
