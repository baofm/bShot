import assert from 'node:assert/strict'
import {until,pause} from './webview-test.mjs'

// Exercise the shipped WebView and real cache through the editor's public controls.
export async function verifyPlayback(main,page,status,{restart=false}={}) {
  const checks=[],check=text=>{checks.push(text);console.log('PASS '+text)}
  const input=async(selector,value,event='input')=>page.evaluate(`(()=>{const el=document.querySelector(${JSON.stringify(selector)});el.value=${JSON.stringify(String(value))};el.dispatchEvent(new Event(${JSON.stringify(event)},{bubbles:true}));return true})()`)
  const time=()=>page.evaluate('Number(document.querySelector(".playback-canvas").dataset.time)')
  async function seek(value){
    await input('.seek',value)
    await until(async()=>Math.abs(await time()-value)<.011,'seek '+value)
  }
  const click=selector=>page.evaluate(`document.querySelector(${JSON.stringify(selector)}).click();true`)
  const chunk=await page.invoke('recording_preview_chunk',{time:0})
  assert.ok(chunk.frames.length<=status.options.fps*4+5)
  await assert.rejects(()=>main.invoke('recording_preview_chunk',{time:0}))
  await assert.rejects(()=>main.invoke('recording_source_frame',{id:chunk.id,epoch:chunk.epoch,index:0}))
  for(const args of [{id:'wrong-session',epoch:chunk.epoch,index:0},{id:chunk.id,epoch:chunk.epoch+1,index:0},{id:chunk.id,epoch:chunk.epoch,index:status.frames}])await assert.rejects(()=>page.invoke('recording_source_frame',args))
  for(const value of [-1,status.duration+1])await assert.rejects(()=>page.invoke('recording_preview_chunk',{time:value}))
  const magic=await page.evaluate(`(async()=>Array.from(new Uint8Array(await window.__TAURI_INTERNALS__.invoke('recording_source_frame',${JSON.stringify({id:chunk.id,epoch:chunk.epoch,index:0})}))).slice(0,3))()`)
  assert.deepEqual(magic,[255,216,255]);check('原始 JPEG 读取、窗口权限及会话/帧索引校验通过')
  await page.evaluate(`(()=>{
    window.__previewReads=0;window.__previewDecodes=0;window.__previewLive=new Set();window.__previewMaxLive=0;
    const invoke=window.__TAURI_INTERNALS__.invoke,decode=window.createImageBitmap,close=ImageBitmap.prototype.close;
    window.__restorePreview=()=>{window.__TAURI_INTERNALS__.invoke=invoke;window.createImageBitmap=decode;ImageBitmap.prototype.close=close};
    window.__TAURI_INTERNALS__.invoke=function(cmd,args,...rest){if(cmd==='recording_source_frame')window.__previewReads++;return invoke.call(this,cmd,args,...rest)};
    window.createImageBitmap=async function(...args){const bitmap=await decode.apply(this,args);window.__previewDecodes++;window.__previewLive.add(bitmap);window.__previewMaxLive=Math.max(window.__previewMaxLive,window.__previewLive.size);return bitmap};
    ImageBitmap.prototype.close=function(){window.__previewLive.delete(this);return close.call(this)};
    return true
  })()`)
  try {
    const far=Math.floor((status.duration-.15)*100)/100
    for(const target of [far,.2,Math.min(2,far),.4,far,.3])await input('.seek',target)
    await until(async()=>Math.abs(await time()-.3)<.011,'latest seek wins')
    await pause(250);assert.ok(Math.abs(await time()-.3)<.011)
    check('连续前后拖动进度，最终画面停在最后一次指定的位置')
    for(const speed of [.5,2]){
      await seek(.2);await input('.playback-controls select',speed,'change')
      await click('[aria-label="播放回放"]');await pause(600);await click('[aria-label="暂停回放"]')
      const stopped=await time();assert.ok(stopped-.2>speed*.4&&stopped-.2<speed*.85,`speed ${speed}: ${stopped}`)
      await pause(150);assert.ok(Math.abs(await time()-stopped)<.02)
    }
    check('0.5× / 2× 回放计时、暂停和继续正常')
    await input('[aria-label="剪辑起点"]',.4);await input('[aria-label="剪辑终点"]',1.4)
    await seek(.4);await click('[aria-label="播放回放"]')
    await until(()=>page.evaluate('!!document.querySelector("[aria-label=播放回放]")'),'trim ended')
    assert.ok(Math.abs(await time()-1.4)<.011)
    await click('[aria-label="播放回放"]');await pause(100);await click('[aria-label="暂停回放"]')
    assert.ok(await time()<.8);check('剪辑终点准确停止，再次播放从剪辑起点开始')
    await click('.timeline-heading button');await input('.playback-controls select',1,'change');await seek(.3);await pause(500)
    const before=await page.evaluate('({reads:window.__previewReads,decodes:window.__previewDecodes})')
    await click('.effect-panel input[type=checkbox]');await input('.effect-panel input[type=color]','#e64a19');await input('.effect-panel input[type=range]',48)
    await pause(250)
    assert.deepEqual(await page.evaluate('({reads:window.__previewReads,decodes:window.__previewDecodes})'),before)
    check('暂停时修改键鼠效果，无需重新读取或解码录像帧')
    const allEvents=[]
    for(let t=0;t<status.duration;t+=3)allEvents.push(...(await page.invoke('recording_preview_chunk',{time:t})).events)
    const clickEvent=allEvents.find(e=>e.kind==='click'),keyEvent=allEvents.find(e=>e.kind==='key'&&!e.plain)
    if(clickEvent&&keyEvent&&status.region.width<=1280&&status.region.height<=900){
      for(const [name,event] of [['clicks',clickEvent],['keys',keyEvent]]){
        const at=Math.min(Math.round((event.time+.1)*100)/100,Math.floor(status.duration*100)/100)
        await page.evaluate(`(()=>{const el=document.querySelectorAll('.effect-panel input[type=checkbox]');for(const [i,value] of [false,${name==='clicks'},${name==='keys'},false].entries()){if(el[i].checked!==value)el[i].click()}return true})()`)
        await seek(at);await pause(100)
        const edit={start:0,end:status.duration,speed:1,cursor:false,clicks:name==='clicks',keys:name==='keys',letters:false,cursorSize:48,effectSize:32,color:'#e64a19'}
        const comparison=await page.evaluate(`(async()=>{
          const preview=document.querySelector('.playback-canvas'),ctx=preview.getContext('2d'),actual=ctx.getImageData(0,0,preview.width,preview.height).data;
          async function pixels(edit){const bytes=await window.__TAURI_INTERNALS__.invoke('recording_frame',{time:${at},edit});const image=await createImageBitmap(new Blob([bytes],{type:'image/png'}));const c=document.createElement('canvas');c.width=image.width;c.height=image.height;const x=c.getContext('2d');x.drawImage(image,0,0);image.close();return x.getImageData(0,0,c.width,c.height).data}
          const expected=await pixels(${JSON.stringify(edit)}),base=await pixels(${JSON.stringify({...edit,clicks:false,keys:false})});let intersection=0,union=0,total=0;
          for(let i=0;i<base.length;i+=4){const a=Math.max(...[0,1,2].map(k=>Math.abs(actual[i+k]-base[i+k])))>24,b=Math.max(...[0,1,2].map(k=>Math.abs(expected[i+k]-base[i+k])))>24;if(a||b)union++;if(a&&b)intersection++;total+=Math.abs(actual[i]-expected[i])+Math.abs(actual[i+1]-expected[i+1])+Math.abs(actual[i+2]-expected[i+2])}
          return {intersection,union,overlap:intersection/union,meanError:total/(base.length/4*3)}
        })()`)
        assert.ok(comparison.union>50,`${name} effect visible`);assert.ok(comparison.overlap>.65,JSON.stringify({name,...comparison}));assert.ok(comparison.meanError<3,JSON.stringify({name,...comparison}))
        checks.push({effect:name,...comparison})
      }
      check('Canvas 点击波纹与按键提示和原生导出画面一致（像素区域比较）')
    }
    const memory=await page.evaluate('({maxLive:window.__previewMaxLive,width:document.querySelector("canvas.playback-canvas").width,height:document.querySelector("canvas.playback-canvas").height})')
    assert.ok(memory.maxLive<=Math.min(40,Math.floor(64*1024*1024/(memory.width*memory.height*4)))+3,JSON.stringify(memory))
    checks.push({bitmapCache:memory});check('解码缓存有内存上限，快速跳转会释放旧画面')
    if(restart){
      await input('.seek',far)
      await page.invoke('recording_action',{action:'restart'})
      await until(()=>page.evaluate('!!document.querySelector(".capture-controls")'),'restart ready')
      await pause(200);assert.equal(await page.evaluate('window.__previewLive.size'),0)
      await assert.rejects(()=>page.invoke('recording_source_frame',{id:chunk.id,epoch:chunk.epoch,index:0}))
      check('重录时释放所有预览位图，旧会话帧请求失效')
    }
  } finally {await page.evaluate('window.__restorePreview();true')}
  return checks
}
