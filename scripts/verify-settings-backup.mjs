import { loadVerifiedBuild, reviewEnvironment, writeReviewReport } from './lib/review-harness.mjs'
import assert from 'node:assert/strict'
import {spawn,spawnSync} from 'node:child_process'
import {mkdir,readFile,writeFile,rename,rmdir} from 'node:fs/promises'
import {join,resolve} from 'node:path'
import {connect,targets,until,pause} from './lib/webview-test.mjs'
const build=await loadVerifiedBuild()
const root=resolve(`artifacts/settings-backup/run-${Date.now()}`),data=join(root,'data'),backupPath=join(root,'settings.json')
await mkdir(data,{recursive:true});await writeFile(join(data,'settings.json'),JSON.stringify({captureShortcut:'',pinShortcut:'',clipboardShortcut:'',closeAllPinsShortcut:''}))
const report={build,checks:[]},pages=[];let host,main,log=''
const check=s=>{report.checks.push(s);console.log('PASS '+s)}
const click=text=>main.evaluate(`Array.from(document.querySelectorAll('button')).find(b=>b.textContent.trim()===${JSON.stringify(text)}).click();true`)
async function select(title,path){await until(()=>{const r=spawnSync('powershell.exe',['-NoProfile','-File',resolve('scripts/window-test-native.ps1'),'-ProcessId',String(host.pid),'-Action','select-file','-DialogTitle',title,'-FilePath',path],{windowsHide:true,encoding:'utf8'});if(r.status===2)return false;assert.equal(r.status,0,r.stderr);return true},'native file dialog')}
async function load(path){await click('从备份恢复');await select('选择 bShot 设置备份',path);await until(()=>main.evaluate('!!document.querySelector(".backup-dialog")'),'restore review')}
const settings=async()=>(await main.invoke('get_app_info')).settings
const local=()=>main.evaluate('({watermark:localStorage.getItem("annotation.watermark"),target:localStorage.getItem("translation.target")})')
const translation=engine=>main.invoke('save_translation_settings',{settings:{defaultEngine:engine}})
try{
 host=spawn(build.executable,[],{windowsHide:true,env:reviewEnvironment(data, join(data,'webview')),stdio:['ignore','pipe','pipe']})
 host.stdout.on('data',b=>log+=b);host.stderr.on('data',b=>log+=b)
 main=await connect(await until(async()=>(await targets([data])).find(t=>t.url==='http://tauri.localhost/'),'main'));pages.push(main)
 await until(()=>main.evaluate('!!document.querySelector(".home")'),'ready')
 await main.invoke('open_translation_plugin_settings',{id:'online-translation'})
 const pluginPage=await connect(await until(async()=>(await targets([data])).find(t=>t.url.includes('window=translate-plugin-settings')),'translation plugin settings'));pages.push(pluginPage)
 await until(()=>pluginPage.evaluate('!!document.querySelector("iframe")'),'plugin ready')
 await pluginPage.invoke('save_translation_plugin_settings',{values:{defaultEngine:'baidu',baiduAppId:'fixture-app'},secrets:{baiduSecret:'fixture-secret-backup-test'}})
 await translation('online-translation')
 await main.invoke('save_settings',{settings:{...await settings(),theme:'dark',pinAutoOcr:false,confirmPinClose:false,togglePinsShortcut:'Ctrl+Alt+Shift+F11',save:{directory:root,template:'backup_{width}x{height}'}}})
 const watermark={auto:true,timeFormat:'date',style:{content:'backup review',position:'bottomRight',opacity:40,size:24,spacing:30,color:'#112233',outline:true,family:'Arial'}}
 await main.evaluate(`localStorage.setItem('annotation.watermark',${JSON.stringify(JSON.stringify(watermark))});localStorage.setItem('translation.target','ja');true`)
 await click('通用设置');await click('导出设置备份');await select('导出 bShot 设置',backupPath)
 await until(()=>main.evaluate('document.body.textContent.includes("备份已保存")'),'exported')
 const text=await readFile(backupPath,'utf8'),backup=JSON.parse(text)
 assert.ok(!text.includes('fixture-app')&&!text.includes('fixture-secret')&&!text.includes('encryptedSecret')&&!text.includes('hasSecret'))
 assert.deepEqual(backup.preferences,{watermark,translationTarget:'ja'});assert.equal(backup.translationEngine,'online-translation');assert.equal(backup.settings.pinAutoOcr,false)
 assert.equal(backup.settings.confirmPinClose,false)
 check('真实保存对话框导出主题、快捷键、保存规则、水印和翻译偏好；备份不含应用 ID、密钥或密文')
 await main.invoke('save_settings',{settings:{...await settings(),theme:'light',pinAutoOcr:true,confirmPinClose:true,togglePinsShortcut:'',save:{directory:'',template:'changed'}}});await translation(null)
 await main.evaluate("localStorage.removeItem('annotation.watermark');localStorage.setItem('translation.target','en');true")
 const before=await settings(),beforeLocal=await local(),beforeTranslation=await readFile(join(data,'translation/settings.json'))
 await load(backupPath);assert.match(await main.evaluate('document.querySelector(".backup-dialog").textContent'),/历史保留上限会立即生效/)
 await click('取消');assert.deepEqual(await settings(),before);assert.deepEqual(await local(),beforeLocal)
 check('恢复前显示摘要和历史清理影响，取消不修改设置')
 const badPath=join(root,'bad.json')
 for(const change of [{version:2},{settings:{...backup.settings,captureShortcut:'Ctrl+Alt+Shift+F11'}},{preferences:{...backup.preferences,translationTarget:'bad'}}]){
  const bad={...backup,...change};await assert.rejects(main.invoke('settings_backup',{action:'apply',backup:bad}));assert.deepEqual(await settings(),before)
 }
 await writeFile(badPath,'not json');await click('从备份恢复');await select('选择 bShot 设置备份',badPath);await until(()=>main.evaluate('document.body.textContent.includes("备份格式无效")'),'invalid file')
 check('不支持的版本、损坏 JSON、快捷键冲突和无效偏好均拒绝，原配置保留')
 await load(backupPath)
 const settingsPath=join(data,'settings.json');await rename(settingsPath,settingsPath+'.saved');await mkdir(settingsPath)
 try{
  await click('确认恢复');await until(()=>main.evaluate('!!document.querySelector(".backup-dialog [role=alert]")&&!Array.from(document.querySelectorAll("button")).find(b=>b.textContent.trim()==="确认恢复").disabled'),'rollback')
  assert.deepEqual(await settings(),before);assert.deepEqual(await local(),beforeLocal);assert.deepEqual(await readFile(join(data,'translation/settings.json')),beforeTranslation)
 }finally{await rmdir(settingsPath);await rename(settingsPath+'.saved',settingsPath)}
 check('模拟设置文件写入失败：主题、快捷键、翻译引擎及密文、水印和目标语言全部回滚')
 await click('确认恢复');await until(()=>main.evaluate('!document.querySelector(".backup-dialog")&&document.body.textContent.includes("设置已恢复")'),'restored')
 assert.equal((await settings()).pinAutoOcr,false);assert.equal((await settings()).theme,'dark');assert.equal((await settings()).togglePinsShortcut,'Ctrl+Alt+Shift+F11');assert.equal((await settings()).save.template,'backup_{width}x{height}')
 assert.equal((await main.invoke('get_translation_settings')).defaultEngine,'online-translation');assert.equal((await main.invoke('get_translation_settings')).plugins.find(p=>p.id==='online-translation').ready,true)
 assert.deepEqual(JSON.parse((await local()).watermark),watermark);assert.equal((await local()).target,'ja')
 assert.equal(await main.evaluate('document.querySelector("[aria-label=深色主题]").getAttribute("aria-pressed")'),'true')
 check('确认恢复后界面和后端同步，默认翻译引擎恢复且本机密钥保留')
 const legacy={...backup,settings:{...backup.settings,builtinShortcuts:{'capture.finish':['F6','F7'],'pin.copy':[]}}}
 await main.invoke('settings_backup',{action:'apply',backup:legacy})
 assert.deepEqual((await settings()).builtinShortcuts,{'capture.finish':['F6'],'pin.copy':[]})
 check('直接恢复旧双按键备份时只保留第一组，已禁用的快捷键保持禁用')
 const portable={...legacy,translationEngine:'missing-plugin',settings:{...legacy.settings,save:{...legacy.settings.save,directory:join(root,'missing')}}}
 const portablePath=join(root,'portable.json');await writeFile(portablePath,JSON.stringify(portable));await load(portablePath)
 assert.match(await main.evaluate('document.querySelector(".backup-dialog").textContent'),/停用翻译/);assert.equal(await main.evaluate('document.querySelectorAll(".backup-warning").length'),3)
 assert.match(await main.evaluate('document.querySelector(".backup-dialog").textContent'),/保留第一组按键/)
 await click('确认恢复');await until(()=>main.evaluate('!document.querySelector(".backup-dialog")'),'portable applied')
 assert.equal((await settings()).save.directory,'');assert.equal((await main.invoke('get_translation_settings')).defaultEngine,null)
 assert.deepEqual((await settings()).builtinShortcuts,{'capture.finish':['F6'],'pin.copy':[]})
 check('跨机器的失效目录和未配置翻译引擎在确认页说明，恢复时清除目录并停用翻译')
 assert.equal((await settings()).confirmPinClose,false)
 const oldBackup=structuredClone(portable);delete oldBackup.settings.pinAutoOcr;delete oldBackup.settings.confirmPinClose
 await main.invoke('settings_backup',{action:'apply',backup:{...oldBackup,translationEngine:null,settings:{...oldBackup.settings,save:{...oldBackup.settings.save,directory:''}}}})
 assert.equal((await settings()).pinAutoOcr,true)
 assert.equal((await settings()).confirmPinClose,true)
 check('关闭贴图确认偏好随备份保存和恢复，旧备份缺少该选项时默认开启')
 check('贴图自动识别开关随备份保存和恢复，旧备份缺少该选项时默认开启')
 const picture=await main.send('Page.captureScreenshot',{format:'png'});await writeFile(join(root,'settings-backup.png'),Buffer.from(picture.data,'base64'))
 report.passed=true
}catch(error){report.passed=false;report.error=error.stack;console.error(error);process.exitCode=1}
finally{
 if(host?.exitCode===null){await main?.evaluate("window.__TAURI_INTERNALS__.invoke('app_action',{action:'exit'}).catch(()=>{});true").catch(()=>{});await until(()=>host.exitCode!==null,'exit',5000).catch(()=>host.kill())}
 pages.forEach(p=>p.socket.close());await writeReviewReport(root, report);await writeFile(join(root,'app.log'),log);console.log('Report: '+join(root,'report.json'))
}
