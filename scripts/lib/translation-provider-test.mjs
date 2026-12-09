import assert from 'node:assert/strict'
import { readFile, writeFile, stat } from 'node:fs/promises'
import { join, dirname } from 'node:path'
import { spawnSync } from 'node:child_process'
import { connect, targets, until, pause } from './webview-test.mjs'
import { prepareTranslationFixture } from './translation-test-plugin.mjs'

export async function verifyProviders({main, editor, translation, data, pageFor, click, shot, close, check}) {
 const extra=[],read=()=>main.invoke('get_translation_settings'),choose=id=>main.invoke('save_translation_settings',{settings:{defaultEngine:id}})
 const select=(page,value)=>page.evaluate(`document.querySelector('[aria-label="翻译引擎"]').value=${JSON.stringify(value)};document.querySelector('[aria-label="翻译引擎"]').dispatchEvent(new Event('change',{bubbles:true}));true`)
 async function settings(id){
  await main.invoke('open_translation_plugin_settings',{id})
  const frame=await connect(await until(async()=>(await targets([data])).find(t=>t.type==='iframe'&&t.url===`http://translate-settings.localhost/${id}`),'plugin settings frame'));extra.push(frame)
  const shell=await until(async()=>{for(const t of (await targets([data])).filter(t=>t.url.includes('window=translate-plugin-settings'))){const p=await connect(t);if(await p.evaluate(`document.querySelector('iframe')?.src===${JSON.stringify('http://translate-settings.localhost/'+id)}`).catch(()=>false)){extra.push(p);return p}p.socket.close()}},'settings shell')
  return {frame,shell}
 }
 async function saveUI(frame){await frame.evaluate('document.getElementById("save").click();true');await until(()=>frame.evaluate('document.getElementById("status").textContent==="设置已保存"'),'save')}
 const activeWorker=join(data,'translation/plugins/fixture-translation/worker.pid');let lastPid=''
 async function started(){lastPid=await until(async()=>{const p=await readFile(activeWorker,'utf8').catch(()=>'');return p&&p!==lastPid&&p},'worker started');return lastPid}
 async function stopped(pid){await until(()=>spawnSync('powershell.exe',['-NoProfile','-Command','if (Get-Process -Id '+Number(pid)+' -ErrorAction SilentlyContinue) { exit 1 }'],{windowsHide:true,stdio:'ignore'}).status===0,'worker stopped')}
 try{
  await until(()=>translation.evaluate('document.querySelector("[aria-label=翻译结果]")?.getAttribute("aria-busy")==="false"'),'offline request',35000)
  const initial=await read();assert.equal(initial.defaultEngine,'online-translation');assert.equal(initial.plugins.length,1);assert.equal(initial.plugins[0].name,'在线翻译')
  assert.equal(await translation.evaluate('location.href'),'http://translate-window.localhost/online-translation')
  assert.equal(await translation.shell.evaluate('document.querySelector("iframe").contentDocument===null'),true)
  assert.equal(await translation.shell.evaluate('document.querySelector("textarea")'),null)
  assert.equal(await translation.evaluate("Promise.race([window.__TAURI_INTERNALS__.invoke('get_translation_page').then(()=>false,()=>true),new Promise(resolve=>setTimeout(()=>resolve(true),300))])"),true)
  assert.equal(await translation.evaluate("Promise.race([window.__TAURI_INTERNALS__.invoke('translate_text',{text:'Hello',source:'auto',target:'en'}).then(()=>false,()=>true),new Promise(resolve=>setTimeout(()=>resolve(true),300))])"),true)
  assert.equal(await translation.evaluate("fetch('https://example.invalid').then(()=>false,()=>true)"),true)
  await assert.rejects(main.invoke('get_translation_page'));await assert.rejects(translation.invoke('get_translation_plugin_settings'))
  await assert.rejects(translation.invoke('open_translation_plugin_settings',{id:'unrelated-plugin'}))
  await assert.rejects(main.invoke('remove_translation_plugin',{id:'online-translation'}),/内置/)
  await assert.rejects(main.invoke('install_translation_plugin',{path:join(data,'translation/builtin/online-translation')}),/内置/)
  await click(translation,'打开翻译设置')
  const combined=await settings('online-translation');await until(()=>combined.frame.evaluate('initialized'),'combined settings initialized')
  assert.equal(await combined.frame.evaluate('document.getElementById("baidu-secret").type'),'password')
  await combined.frame.evaluate("document.getElementById('baidu-app-id').value='test-baidu-id';document.getElementById('baidu-secret').value='test-baidu-secret';document.getElementById('youdao-app-id').value='test-youdao-id';document.getElementById('youdao-secret').value='test-youdao-secret';document.getElementById('default-engine').value='youdao';true")
  await saveUI(combined.frame)
  const publicPage=await combined.shell.invoke('get_translation_plugin_settings');assert.equal(publicPage.secrets.baiduSecret,true);assert.equal(publicPage.secrets.youdaoSecret,true)
  assert.equal(publicPage.values.defaultEngine,'youdao');assert.ok(!JSON.stringify(publicPage).includes('test-youdao-secret'))
  const configPath=join(data,'translation/plugin-settings/online-translation.json'),disk=await readFile(configPath,'utf8');assert.ok(!disk.includes('test-baidu-secret')&&!disk.includes('test-youdao-secret'))
  assert.equal(await combined.frame.evaluate('document.getElementById("baidu-secret").value'), '')
  await assert.rejects(combined.shell.invoke('save_translation_plugin_settings',{values:{baiduSecret:'plaintext'}}))
  await assert.rejects(combined.shell.invoke('translate_text',{text:'Hello',source:'auto',target:'en'}))
  const common=(await main.invoke('get_app_info')).settings;await main.invoke('save_settings',{settings:{...common,theme:'dark'}});assert.equal(await readFile(configPath,'utf8'),disk)
  await click(editor,'翻译');const fresh=await pageFor('translation',[translation.target.id]);await until(()=>fresh.evaluate('document.getElementById("engine").value==="youdao"'),'plugin default provider');await close(fresh)
  await shot(combined.shell,'combined-plugin-settings');await main.evaluate("Array.from(document.querySelectorAll('nav button')).find(b=>b.textContent.trim()==='翻译设置').click();true");await until(()=>main.evaluate('!!document.querySelector(".translation-settings")'),'plugin list');await shot(main,'single-translation-plugin')
  check('仅一个内置翻译插件；窗口 HTML 来自插件，宿主无翻译控件；三服务共用设置页，默认服务和两组加密密钥保留，窗口和设置页权限隔离')

  await translation.shell.evaluate(`window.__nativeFetch=window.fetch.bind(window);window.__calls=[];window.fetch=(url,...args)=>{if(!String(url).endsWith('/translate_text'))return window.__nativeFetch(url,...args);const request=JSON.parse(args[0].body);window.__calls.push(request);return new Promise(resolve=>setTimeout(()=>resolve(new Response(JSON.stringify({text:'模拟译文 '+request.engine,detectedLanguage:'en'}),{headers:{'Content-Type':'application/json','Tauri-Response':'ok'}})),request.engine==='baidu'?350:20));};true`)
  await select(translation,'google');await until(()=>translation.evaluate('document.getElementById("translated").value==="模拟译文 google"'),'Google')
  await select(translation,'baidu');await until(()=>translation.shell.evaluate('window.__calls.at(-1)?.engine==="baidu"'),'Baidu started');await select(translation,'youdao');await until(()=>translation.evaluate('document.getElementById("translated").value==="模拟译文 youdao"'),'Youdao wins');await pause(450);assert.equal(await translation.evaluate('document.getElementById("translated").value'),'模拟译文 youdao')
  assert.ok((await translation.shell.evaluate('window.__calls')).every(v=>!('secret' in v)&&!('settings' in v)))
  await translation.shell.evaluate('window.fetch=window.__nativeFetch;true')
  await shot(translation,'combined-plugin-window')
  await translation.send('Emulation.setDeviceMetricsOverride',{width:420,height:420,deviceScaleFactor:1,mobile:false});assert.ok(await translation.evaluate('document.documentElement.scrollWidth<=document.documentElement.clientWidth+1'));await shot(translation,'plugin-window-minimum');await translation.send('Emulation.clearDeviceMetricsOverride')
  check('同一插件窗口内切换 Google/百度/有道；迟到请求不覆盖新译文，切换不修改插件默认服务；最小尺寸无横向溢出')

  const fixture=await prepareTranslationFixture(dirname(data));await writeFile(join(fixture.output,'plugin.json'),JSON.stringify({...fixture.manifest,window:{...fixture.manifest.window,page:'missing.html'}}));await assert.rejects(main.invoke('install_translation_plugin',{path:fixture.output}));await writeFile(join(fixture.output,'plugin.json'),JSON.stringify(fixture.manifest));await main.invoke('install_translation_plugin',{path:fixture.output});await assert.rejects(stat(activeWorker));assert.equal((await read()).defaultEngine,'online-translation')
  const fixtureSettings=await settings('fixture-translation');await fixtureSettings.shell.invoke('save_translation_plugin_settings',{values:{appId:'fixture-app'},secrets:{secret:'fixture-secret-selected'}});await choose('fixture-translation')
  await click(editor,'翻译');const custom=await pageFor('translation',[translation.target.id]);assert.equal(await custom.evaluate('document.getElementById("custom-ui").textContent'),'第三方自己的窗口');await until(()=>custom.evaluate('document.getElementById("source").textContent.includes("Hello")'),'custom source');await custom.evaluate('document.getElementById("run").click();true');await until(()=>custom.evaluate('document.getElementById("result").textContent.includes("模拟译文")'),'custom result');await shot(custom,'third-party-owned-window')
  // Supplying another plugin ID in the service field cannot change this session's plugin.
  const invoke=text=>custom.invoke('translate_text',{text,source:'auto',target:'zh-CN',engine:'online-translation'})
  assert.match((await invoke('Hello 世界🐈')).text,/模拟译文/)
  for(const [text,error] of [['fixture-crash',/异常退出/],['fixture-invalid',/无效/],['fixture-oversize',/过大|大小限制/],['fixture-error',/fixture service error/]])await assert.rejects(invoke(text),error)
  check('外部插件提供完全不同的翻译窗口；安装不运行，绑定会话不能切换到其他插件；真实进程只收到本插件凭据，异常响应被拦截')
  lastPid=await readFile(activeWorker,'utf8');let request=invoke('fixture-slow').then(()=>'',e=>String(e));let pid=await started();await custom.invoke('cancel_translation');assert.match(await request,/取消/);await stopped(pid)
  lastPid=await readFile(activeWorker,'utf8');request=invoke('fixture-slow').then(()=>'',e=>String(e));pid=await started();assert.match((await invoke('new request')).text,/模拟译文/);assert.match(await request,/取消/);await stopped(pid)
  lastPid=await readFile(activeWorker,'utf8');await custom.shell.evaluate("window.__timeout='';window.__TAURI_INTERNALS__.invoke('translate_text',{text:'fixture-slow',source:'auto',target:'en'}).then(()=>window.__timeout='success',e=>window.__timeout=String(e?.message??e));true");pid=await started();assert.match(await until(()=>custom.shell.evaluate('window.__timeout'),'timeout',40000),/超时/);await stopped(pid)
  lastPid=await readFile(activeWorker,'utf8');await custom.shell.evaluate("window.__TAURI_INTERNALS__.invoke('translate_text',{text:'fixture-slow',source:'auto',target:'en'}).catch(()=>{});true");pid=await started();await close(custom);await stopped(pid)
  await click(editor,'翻译');const removal=await pageFor('translation',[translation.target.id]);lastPid=await readFile(activeWorker,'utf8');await removal.shell.evaluate("window.__TAURI_INTERNALS__.invoke('translate_text',{text:'fixture-slow',source:'auto',target:'en'}).catch(()=>{});true");pid=await started();await main.invoke('remove_translation_plugin',{id:'fixture-translation'});await stopped(pid);assert.equal((await read()).defaultEngine,null);await until(async()=>!(await targets([data])).some(t=>t.id===removal.target.id),'uninstall closes owned window');await assert.rejects(stat(join(data,'translation/plugins/fixture-translation')));await assert.rejects(stat(join(data,'translation/plugin-settings/fixture-translation.json')))
  const count=(await targets([data])).filter(t=>t.url.includes('window=translation')).length;await click(editor,'翻译');await until(()=>main.evaluate('!!document.querySelector(".translation-settings")'),'disabled plugin guidance');await pause(200);assert.equal((await targets([data])).filter(t=>t.url.includes('window=translation')).length,count)
  await choose('online-translation')
  check('取消、新请求、30 秒超时、关闭窗口和卸载均回收 worker；卸载关闭该插件窗口及设置页并清理配置')
 } finally {extra.forEach(page=>page.socket.close())}
}
