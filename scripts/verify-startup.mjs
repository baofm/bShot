import { loadVerifiedBuild, reviewEnvironment, writeReviewReport } from './lib/review-harness.mjs'
import assert from 'node:assert/strict'
import {spawn,spawnSync} from 'node:child_process'
import {mkdir,readFile,writeFile,rename,rmdir} from 'node:fs/promises'
import {join,resolve} from 'node:path'
import {createHash} from 'node:crypto'
import {connect,targets,until,pause} from './lib/webview-test.mjs'
const build=await loadVerifiedBuild()
assert.equal(build.identifier,'dev.baofm.bshot.review')
const root=resolve(`artifacts/startup/run-${Date.now()}`),data=join(root,'data')
await mkdir(data,{recursive:true});await writeFile(join(data,'settings.json'),JSON.stringify({captureShortcut:'',pinShortcut:'',clipboardShortcut:'',closeAllPinsShortcut:''}))
const report={build,checks:[]},pages=[],discover=()=>targets([data])
const registry='HKCU:\\Software\\bShot\\StartupTests\\'+createHash('sha256').update(data).digest('hex')
const registryScript=join(root,'registry.ps1')
await writeFile(registryScript,`param([string]$RegistryPath,[string]$ValueName,[switch]$Cleanup)
$ErrorActionPreference='Stop'
[Console]::OutputEncoding=[Text.UTF8Encoding]::new($false)
if($RegistryPath -notmatch '^HKCU:\\\\Software\\\\bShot\\\\StartupTests\\\\[a-f0-9]{64}$'){throw 'Unexpected test registry path'}
if($Cleanup){if(Test-Path -LiteralPath $RegistryPath){Remove-Item -LiteralPath $RegistryPath};exit}
if(Test-Path -LiteralPath $RegistryPath){$value=(Get-Item -LiteralPath $RegistryPath).GetValue($ValueName,$null);if($null -eq $value){'null'}else{ConvertTo-Json -InputObject $value -Compress}}else{'null'}
`)
function ps(script,args){const r=spawnSync('powershell.exe',['-NoProfile','-File',script,...args],{windowsHide:true,encoding:'utf8',timeout:15000});assert.equal(r.status,0,r.stderr);return r.stdout}
const readRegistry=()=>JSON.parse(ps(registryScript,['-RegistryPath',registry,'-ValueName',build.identifier]))
let host,main,log='',launch=0
const check=text=>{report.checks.push(text);console.log('PASS '+text)}
const native=()=>[JSON.parse(ps(resolve('scripts/window-test-native.ps1'),['-ProcessId',String(host.pid),'-Action','list']))].flat().find(w=>w.Title==='bShot · 截图与贴图')
const env=()=>(reviewEnvironment(data, join(data,`webview-${launch}`)))
async function start(args=[]){launch++;host=spawn(build.executable,args,{windowsHide:true,env:env(),stdio:['ignore','pipe','pipe']});host.stdout.on('data',b=>log+=b);host.stderr.on('data',b=>log+=b);main=await connect(await until(async()=>(await discover()).find(t=>t.url==='http://tauri.localhost/'),'main'));pages.push(main);await until(()=>main.evaluate('!!document.querySelector(".dashboard")'),'dashboard');await pause(200)}
async function stop(){await main.evaluate("window.__TAURI_INTERNALS__.invoke('app_action',{action:'exit'}).catch(()=>{});true");await until(()=>host.exitCode!==null,'exit');main.socket.close()}
async function save(change){const s=(await main.invoke('get_app_info')).settings;await main.invoke('save_settings',{settings:{...s,...change}})}
async function second(args=[]){const p=spawn(build.executable,args,{windowsHide:true,env:env(),stdio:'ignore'});await until(()=>p.exitCode!==null,'second instance');await pause(200)}
try{
  await start();assert.equal(native().Visible,true)
  await save({startAtLogin:true,startHidden:true,showMainShortcut:'Ctrl+Alt+Shift+F12'})
  assert.equal(readRegistry(),`"${build.executable}" --background`)
  assert.equal((await main.invoke('get_app_info')).settings.startAtLogin,true)
  const settingsPath=join(data,'settings.json');await rename(settingsPath,settingsPath+'.backup');await mkdir(settingsPath)
  try{await assert.rejects(save({startAtLogin:false}));assert.equal(readRegistry(),`"${build.executable}" --background`)}
  finally{await rmdir(settingsPath);await rename(settingsPath+'.backup',settingsPath)}
  check('开机启动项带完整引用路径及后台参数；设置保存失败回滚启动项（隔离测试注册表）')
  await stop();await start();assert.equal(native().Visible,false)
  await second(['--background']);assert.equal(native().Visible,false)
  await second();await until(()=>native().Visible,'second launch activates main')
  await main.invoke('app_action',{action:'hide-main'})
  const hotkeyScript=join(root,'shortcut.ps1')
  await writeFile(hotkeyScript,`Add-Type -TypeDefinition @'
using System;using System.Runtime.InteropServices;
public static class StartupKeys{[DllImport("user32.dll")] public static extern void keybd_event(byte key,byte scan,uint flags,UIntPtr extra);}
'@
foreach($key in @(0x11,0x12,0x10,0x7B)){[StartupKeys]::keybd_event([byte]$key,0,0,[UIntPtr]::Zero)}
foreach($key in @(0x7B,0x10,0x12,0x11)){[StartupKeys]::keybd_event([byte]$key,0,2,[UIntPtr]::Zero)}
`)
  ps(hotkeyScript,[]);await until(()=>native().Visible,'global shortcut from hidden startup')
  check('静默启动不显示主窗口；后台重复启动保持隐藏；手动重复启动和全局快捷键可以唤起')
  await save({startAtLogin:false,startHidden:false});assert.equal(readRegistry(),null)
  await stop();await start(['--background']);assert.equal(native().Visible,false)
  await stop();await start();assert.equal(native().Visible,true)
  check('关闭开机启动移除条目；后台参数优先；关闭静默启动后正常显示')
  report.passed=true
}catch(error){report.passed=false;report.error=error.stack;console.error(error);process.exitCode=1}
finally{
  if(host?.exitCode===null)await stop().catch(()=>host.kill())
  pages.forEach(p=>p.socket.close())
  try{ps(registryScript,['-RegistryPath',registry,'-ValueName',build.identifier,'-Cleanup'])}catch(error){report.cleanupError=error.message;process.exitCode=1}
  await writeReviewReport(root, report);await writeFile(join(root,'app.log'),log);console.log('Report: '+join(root,'report.json'))
}
