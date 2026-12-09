import {spawn} from 'node:child_process'
import {mkdir,writeFile,readFile} from 'node:fs/promises'
import {resolve,join} from 'node:path'
import {connect,targets,until} from './lib/webview-test.mjs'
const root=resolve(`artifacts/recording-entry/${process.argv[2]??Date.now()}`),data=join(root,'data')
await mkdir(data,{recursive:true})
await writeFile(join(data,'settings.json'),JSON.stringify({captureShortcut:'',pinShortcut:'',clipboardShortcut:'',closeAllPinsShortcut:'',screenshot:{windowSnapping:false}}))
const build=JSON.parse(await readFile('artifacts/debug-test/build.json','utf8'))
const host=spawn(build.executable,[],{windowsHide:true,env:{...process.env,BSHOT_DATA_DIR:data,WEBVIEW2_USER_DATA_FOLDER:join(data,'webview'),WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS:'--remote-debugging-port=0'},stdio:'ignore'})
const discover=()=>targets([data]),pages=[],times=[]
let main
try{
  main=await connect(await until(async()=>(await discover()).find(t=>t.url==='http://tauri.localhost/'),'main',60000));pages.push(main)
  await until(()=>main.evaluate('!!document.querySelector(".dashboard")'),'dashboard')
  for(let i=0;i<3;i++){
    await main.evaluate(`window.__TAURI_INTERNALS__.invoke('app_action',{action:'record-screen'});true`)
    const target=await until(async()=>(await discover()).find(t=>t.url.includes('window=frozen-screen')),'selection',60000)
    const selection=await connect(target);pages.push(selection)
    await until(()=>selection.evaluate('document.querySelector(".frozen-overlay")?.dataset.ready==="true"'),'ready')
    const info=await selection.invoke('get_frozen_screen_info',{id:new URL(target.url).searchParams.get('request')})
    const x=(200-info.origin[0])/info.scale,y=(230-info.origin[1])/info.scale
    await selection.send('Input.dispatchMouseEvent',{type:'mousePressed',x,y,button:'left',buttons:1,clickCount:1})
    await selection.send('Input.dispatchMouseEvent',{type:'mouseMoved',x:x+600/info.scale,y:y+350/info.scale,button:'left',buttons:1})
    const started=performance.now()
    await selection.send('Input.dispatchMouseEvent',{type:'mouseReleased',x:x+600/info.scale,y:y+350/info.scale,button:'left',buttons:0,clickCount:1})
    const recorder=await connect(await until(async()=>(await discover()).find(t=>t.url.includes('window=recording&')||t.url.endsWith('window=recording')),'recorder',60000));pages.push(recorder)
    await until(()=>recorder.evaluate('document.querySelector(".recorder")?.dataset.phase==="ready"'),'controls ready')
    times.push(Math.round(performance.now()-started))
    await recorder.evaluate(`window.__TAURI_INTERNALS__.invoke('recording_action',{action:'close'});true`)
    await until(async()=>!(await discover()).some(t=>t.url.endsWith('window=recording')),'closed')
  }
  await writeFile(join(root,'report.json'),JSON.stringify({build,times},null,2));console.log({root,times})
}finally{try{await main?.evaluate(`window.__TAURI_INTERNALS__.invoke('app_action',{action:'exit'});true`)}catch{}for(const page of pages)page.socket.close()}
