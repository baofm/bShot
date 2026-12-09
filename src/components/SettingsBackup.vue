<script setup lang="ts">
import {computed,ref} from 'vue'
import { invoke } from '../api/invoke'
import type {Settings} from '../types'
import {loadWatermarkPreferences,watermarkStorageKey} from '../screenshot/watermark'
const props=defineProps<{disabled:boolean}>(),emit=defineEmits<{restored:[]}>()
interface Preferences {watermark:ReturnType<typeof loadWatermarkPreferences>;translationTarget:string}
interface Backup {format:string;version:number;appVersion:string;createdAt:number;settings:Settings;preferences:Preferences;translationEngine:string|null}
const busy=ref(false),error=ref(''),notice=ref(''),pending=ref<{backup:Backup;warnings:string[]}>()
const engines={'online-translation':'在线翻译',google:'Google 翻译',baidu:'百度翻译',youdao:'有道翻译'}
const themes={light:'浅色',dark:'深色',system:'跟随系统'}
const shortcutCount=computed(()=>pending.value?Object.entries(pending.value.backup.settings).filter(([key,value])=>key.endsWith('Shortcut')&&value).length:0)
function preferences():Preferences {
 const target=localStorage.getItem('translation.target')||'zh-CN'
 return {watermark:loadWatermarkPreferences(),translationTarget:['zh-CN','zh-TW','en','ja','ko','fr','de','es','ru','pt','it','ar','th','vi'].includes(target)?target:'zh-CN'}
}
async function transfer(action:'export'|'read') {
 if(busy.value||props.disabled)return
 busy.value=true;error.value='';notice.value=''
 try{
  const result=await invoke<{cancelled?:boolean;path?:string;backup:Backup;warnings:string[]}>('settings_backup',{action,preferences:action==='export'?preferences():undefined})
  if(!result.cancelled){if(action==='export')notice.value=`备份已保存：${result.path}`;else pending.value=result}
 }catch(cause){error.value=String(cause)}finally{busy.value=false}
}
async function restore(){
 if(!pending.value||busy.value)return
 busy.value=true;error.value=''
 let previous:readonly (readonly [string,string|null])[]=[]
 try{
  previous=[[watermarkStorageKey,localStorage.getItem(watermarkStorageKey)],['translation.target',localStorage.getItem('translation.target')]]
  // Local storage must be writable before committing native preferences. If
  // native validation/registration/storage fails, restore both local values.
  localStorage.setItem(watermarkStorageKey,JSON.stringify(pending.value.backup.preferences.watermark))
  localStorage.setItem('translation.target',pending.value.backup.preferences.translationTarget)
  await invoke('settings_backup',{action:'apply',backup:pending.value.backup})
  pending.value=undefined;notice.value='设置已恢复；本机翻译账号与密钥已保留。'
  window.dispatchEvent(new Event('storage'));emit('restored')
 }catch(cause){
  error.value=String(cause)
  try{
   for(const [key,value] of previous){if(value===null)localStorage.removeItem(key);else localStorage.setItem(key,value)}
   window.dispatchEvent(new Event('storage'))
  }catch(rollback){error.value+=`；本地偏好恢复失败：${rollback}`}
 }finally{busy.value=false}
}
</script>
<template>
 <section class="settings-section"><h2 class="section-label">设置备份与恢复</h2>
  <div class="settings-card"><div class="setting-row"><div class="setting-copy"><span>迁移你的使用习惯</span><p>包含通用设置、快捷键、截图、贴图、水印及默认翻译引擎和目标语言。备份不包含翻译账号、密钥、截图历史或贴图图片。</p></div></div><div class="backup-actions"><button class="button secondary" :disabled="busy||disabled" @click="transfer('export')">导出设置备份</button><button class="button secondary" :disabled="busy||disabled" @click="transfer('read')">从备份恢复</button></div></div>
  <p v-if="notice" role="status" class="backup-notice">{{notice}}</p><p v-if="error" role="alert" class="inline-error">{{error}}</p>
  <div v-if="pending" class="backup-overlay"><section class="backup-dialog" role="dialog" aria-modal="true" aria-label="确认恢复设置">
   <h2>恢复设置</h2><p>备份来自 bShot {{pending.backup.appVersion}}，{{new Date(pending.backup.createdAt).toLocaleString('zh-CN')}}。</p>
   <dl><dt>外观</dt><dd>{{themes[pending.backup.settings.theme]}}</dd><dt>全局快捷键</dt><dd>{{shortcutCount}} 项</dd><dt>开机启动</dt><dd>{{pending.backup.settings.startAtLogin?'开启':'关闭'}}</dd><dt>启动时隐藏</dt><dd>{{pending.backup.settings.startHidden?'开启':'关闭'}}</dd><dt>重启恢复贴图</dt><dd>{{pending.backup.settings.restorePins?'开启':'关闭'}}</dd><dt>默认翻译插件</dt><dd>{{pending.backup.translationEngine ? (engines[pending.backup.translationEngine as keyof typeof engines] ?? pending.backup.translationEngine) : '不启用翻译'}}</dd><dt>图片保存目录</dt><dd>{{pending.backup.settings.save.directory||'使用系统对话框位置'}}</dd><dt>历史自动清理</dt><dd>{{pending.backup.settings.screenshot.historyLimit}} 条／{{pending.backup.settings.screenshot.historyMaxMb}} MiB（收藏除外）</dd></dl>
   <p>确认后替换当前设置；历史保留上限会立即生效。若关闭贴图恢复，会清除本机恢复数据。翻译账号与密钥保留本机配置。</p>
   <p v-for="warning in pending.warnings" :key="warning" class="backup-warning">{{warning}}</p><p v-if="error" role="alert" class="inline-error">{{error}}</p>
   <footer><button class="button secondary" :disabled="busy" @click="pending=undefined;error=''">取消</button><button class="button primary" :disabled="busy" @click="restore">{{busy?'正在恢复…':'确认恢复'}}</button></footer>
  </section></div>
 </section>
</template>
<style scoped>
.backup-actions{display:flex;gap:10px;flex-wrap:wrap;padding:0 16px 16px}.backup-notice{overflow-wrap:anywhere;font-size:12px;color:var(--accent);margin-top:10px}.backup-overlay{position:fixed;inset:0;z-index:50;display:grid;place-items:center;background:#0007;padding:20px}.backup-dialog{width:min(560px,100%);max-height:100%;overflow:auto;padding:24px;border-radius:12px;background:var(--surface);border:1px solid var(--line)}.backup-dialog h2{font-size:20px;margin:0 0 12px}.backup-dialog p{font-size:12px;line-height:1.8;color:var(--muted)}.backup-dialog dl{display:grid;grid-template-columns:120px minmax(0,1fr);gap:10px;font-size:12px;margin:20px 0}.backup-dialog dt{color:var(--muted)}.backup-dialog dd{margin:0;overflow-wrap:anywhere}.backup-dialog footer{display:flex;justify-content:flex-end;gap:10px;margin-top:20px}.backup-dialog .backup-warning{color:var(--accent)}
</style>
