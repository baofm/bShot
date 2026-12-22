<script setup lang="ts">
import {computed,nextTick,onBeforeUnmount,onMounted,reactive,ref,watch} from 'vue'
import { invoke } from '../api/invoke'
import {listen} from '@tauri-apps/api/event'
import {useTauriListeners} from '../composables/useTauriListeners'
import {modifierTap,shortcutMatches} from '../builtin-shortcut-runtime'
import {Circle,Square,Pause,Play,Scissors,MousePointer2,Keyboard,Download,RotateCcw,X,LoaderCircle,GripVertical,Hand,Volume2,VolumeX,Mic,MicOff} from '@lucide/vue'
import {getCurrentWindow} from '@tauri-apps/api/window'
import AnnotationToolbar from '../screenshot/AnnotationToolbar.vue'
import PlaybackCanvas from './PlaybackCanvas.vue'
import type {Edit} from './playback-effects'
import type {ToolbarCommand,ToolbarState} from '../screenshot/toolbar'
import {toolButtons} from '../screenshot/toolbar'
interface Options {fps:number;delay:number;recordKeys:boolean;systemAudio:boolean;microphone:boolean;microphoneDevice:string}
interface Status {id:string;phase:string;region:{x:number;y:number;width:number;height:number};options:Options;duration:number;frames:number;countdown:number;progress:number;audio:boolean;error?:string;saved?:string}
const state=ref<Status>(),error=ref(''),notice=ref(''),busy=ref(false),confirm=ref<'close'|'restart'>(),exporting=ref(false)
const drawing=ref<ToolbarState&{interactive:boolean}>(),capturePanel=ref<HTMLElement>()
const toolbar=ref<InstanceType<typeof AnnotationToolbar>>()
const toolbarState=computed(()=>drawing.value&&({...drawing.value,tool:drawing.value.interactive?drawing.value.tool:null,styleTool:drawing.value.interactive?drawing.value.styleTool:null}))
let observer:ResizeObserver|undefined,mutations:MutationObserver|undefined,lastHeight=0
const listeners=useTauriListeners()
async function draw(command:ToolbarCommand){try{await invoke('recording_annotation',{command})}catch(cause){error.value=String(cause)}}
function layout(){
  if(playback.value||disposed||!capturePanel.value)return
  const bounds=capturePanel.value.getBoundingClientRect()
  const bottom=Array.from(capturePanel.value.querySelectorAll('.line-options,.text-popup')).reduce((max,menu)=>Math.max(max,menu.getBoundingClientRect().bottom+8),bounds.bottom)
  const height=Math.max(confirm.value?240:61,Math.ceil(bottom-bounds.top))
  if(height!==lastHeight){lastHeight=height;void invoke('recording_layout',{height}).catch(cause=>{lastHeight=0;error.value=String(cause)})}
}
function toggle(){if(state.value?.phase==='recording')void action('pause');else if(state.value?.phase==='paused')void action('resume')}
const options=reactive<Options>({fps:24,delay:0,recordKeys:false,systemAudio:true,microphone:false,microphoneDevice:''})
const inputDevices=ref<{id:string;name:string}[]>([]),devicesBusy=ref(false)
async function refreshDevices(){devicesBusy.value=true;try{inputDevices.value=await invoke('recording_audio_devices')}catch(cause){error.value=String(cause)}finally{devicesBusy.value=false}}
watch(()=>options.microphone,enabled=>{if(enabled)void refreshDevices();void nextTick(layout)})
const edit=reactive<Edit>({start:0,end:0,speed:1,cursor:true,clicks:true,keys:true,letters:false,cursorSize:24,effectSize:32,color:'#3b9eff'})
const format=ref('mp4'),quality=ref(80),position=ref(0),playing=ref(false),loading=ref(false),effects=ref(true)
const muted=ref(false)
const playback=computed(()=>state.value&&['playback','exporting'].includes(state.value.phase))
watch([confirm,playback],()=>{lastHeight=0;void nextTick(layout)})
const duration=computed(()=>Math.max(0,state.value?.duration??0))
const trimBounds=computed(()=>({
  startMax:Math.max(0, edit.end-.01),
  endMin:Math.min(duration.value, edit.start+.01),
}))
const trimStyle=computed(()=>duration.value>0
  ? {left:`${edit.start/duration.value*100}%`,width:`${(edit.end-edit.start)/duration.value*100}%`}
  : {left:'0%',width:'0%'})
const kept=computed(()=>Math.max(0,(edit.end-edit.start)/edit.speed))
const phase=computed(()=>({ready:'准备录制',countdown:'即将开始',recording:'正在录制',paused:'已暂停',stopping:'正在整理画面',playback:'回放与剪辑',exporting:'正在导出'}[state.value?.phase??'']??'正在准备'))
let timer:ReturnType<typeof setInterval>,disposed=false,statusPending=false
function time(value:number) {const ms=Math.round(value*1000);return `${Math.floor(ms/60000).toString().padStart(2,'0')}:${Math.floor(ms/1000)%60<10?'0':''}${Math.floor(ms/1000)%60}.${Math.floor(ms%1000/10).toString().padStart(2,'0')}`}
function accept(next:Status){
  const entering=next.phase==='playback'&&state.value?.phase!=='playback'&&state.value?.phase!=='exporting'
  state.value=next
  if(entering){edit.start=0;edit.end=duration.value;position.value=0;playing.value=false}
  if(next.error)error.value=next.error
}
async function poll() {
  if(statusPending||disposed)return;statusPending=true
  try {
    const next=await invoke<Status>('recording_status')
    if(disposed)return
    accept(next)
  } catch(cause){if(!disposed)error.value=String(cause)} finally{statusPending=false}
}
async function action(name:string) {
  if(busy.value)return;busy.value=true;error.value=''
  try{accept(await invoke<Status>('recording_action',{action:name,options:name==='start'?{...options}:null}))}
  catch(cause){error.value=String(cause)}finally{busy.value=false}
}
watch(edit,()=>{position.value=Math.max(edit.start,Math.min(edit.end,position.value))})
function seek(value:number){playing.value=false;position.value=value}
function trim(which:'start'|'end',value:number){
  if(!Number.isFinite(value))return
  playing.value=false
  if(which==='start')edit.start=Math.max(0,Math.min(trimBounds.value.startMax,value))
  else edit.end=Math.min(duration.value,Math.max(trimBounds.value.endMin,value))
  position.value=edit.start
}
function play(){if(edit.end<=edit.start)return;if(position.value>=edit.end-.01)position.value=edit.start;playing.value=!playing.value}
async function save(){
  if(exporting.value||edit.end<=edit.start)return;playing.value=false;error.value='';notice.value='';exporting.value=true
  try{const saved=await invoke<string|null>('recording_export',{edit:{...edit},format:format.value,quality:quality.value});if(saved)notice.value=`已保存：${saved}`}
  catch(cause){error.value=String(cause)}finally{exporting.value=false;await poll()}
}
async function close(){if(state.value?.phase==='ready'){await action('close');return}playing.value=false;confirm.value='close'}
async function confirmed(){
  const choice=confirm.value;confirm.value=undefined;playing.value=false
  if(choice==='restart'){
    error.value='';notice.value=''
    if(['recording','paused','countdown'].includes(state.value?.phase??'')){
      await action('stop')
      while(state.value?.phase==='stopping'&&!disposed&&!error.value){await new Promise(resolve=>setTimeout(resolve,30));await poll()}
    }
    if(disposed||error.value)return
    if(state.value?.phase==='playback')await action('restart')
    else if(state.value?.phase==='ready')await draw({action:'clear'})
  }else await action('close')
}
function key(event:KeyboardEvent){
  if(event.defaultPrevented)return
  if(event.isComposing||event.repeat||event.target instanceof HTMLInputElement||event.target instanceof HTMLSelectElement)return
  if(confirm.value){if(shortcutMatches('recording.close',event)){event.preventDefault();confirm.value=undefined}return}
  if(!playback.value&&shortcutMatches('recording.close',event)&&toolbar.value?.escape()){event.preventDefault();return}
  if(shortcutMatches('recording.playPause',event)&&!exporting.value){
    event.preventDefault();if(playback.value)play();else if(state.value?.phase==='recording')void action('pause');else if(state.value?.phase==='paused')void action('resume')
  }
  if(shortcutMatches('recording.export',event)&&playback.value){event.preventDefault();void save()}
  if(shortcutMatches('recording.close',event)){event.preventDefault();void close()}
  if(!playback.value&&!event.defaultPrevented&&[
    ...toolButtons.filter(button=>button.id!=='mosaic').map(button=>`annotation.${button.id}`),
    'annotation.highlighter','annotation.spotlight','annotation.polyline','annotation.undo','annotation.redo','annotation.clear','annotation.delete','annotation.variant',
  ].some(id=>shortcutMatches(id,event))){
    event.preventDefault();void draw({action:'shortcut',value:JSON.stringify({key:event.key,code:event.code,ctrlKey:event.ctrlKey,altKey:event.altKey,shiftKey:event.shiftKey,metaKey:event.metaKey,modifierTap:modifierTap(event)})})
  }
}
onMounted(async()=>{
  if(!await listeners.add(listen<ToolbarState&{interactive:boolean}>('recording-annotation-state',event=>drawing.value=event.payload)))return
  if(!await listeners.add(listen<string>('recording-control',event=>event.payload==='toggle'?toggle():void close())))return
  if(!await listeners.add(listen('recording-close-requested',()=>void close())))return
  await poll();await nextTick()
  if(disposed)return
  observer=new ResizeObserver(layout);mutations=new MutationObserver(layout)
  if(capturePanel.value){observer.observe(capturePanel.value);mutations.observe(capturePanel.value,{subtree:true,childList:true,attributes:true})}
  layout();await draw({action:'sync'})
  if(disposed)return
  await action('show')
  if(disposed)return
  timer=setInterval(poll,200);window.addEventListener('keydown',key)
})
onBeforeUnmount(()=>{disposed=true;observer?.disconnect();mutations?.disconnect();clearInterval(timer);window.removeEventListener('keydown',key)})
</script>

<template>
  <main class="recorder" :class="{playback}" :data-phase="state?.phase">
    <header v-if="playback" class="record-header"><div><strong>{{phase}}</strong><span class="dimensions" v-if="state">{{state.region.width}} × {{state.region.height}} px</span></div><button aria-label="关闭录屏" title="关闭录屏" @click="close"><X :size="18"/></button></header>
    <p v-if="error&&playback" role="alert" class="error">{{error}}</p>
    <div v-show="!playback" ref="capturePanel" class="capture-panel">
      <AnnotationToolbar v-if="toolbarState" ref="toolbar" class="capture-controls" :state="toolbarState" recording @command="draw">
        <template #leading>
        <button class="grip" aria-label="移动操作栏" title="移动操作栏" @pointerdown="getCurrentWindow().startDragging()"><GripVertical :size="16"/></button>
        <strong class="timer" :title="phase">{{state?.phase==='countdown'?state.countdown+' s':time(duration).slice(0,5)}}</strong>
        <select aria-label="延迟开始" title="延迟开始" v-model.number="options.delay" :disabled="state?.phase!=='ready'"><option :value="0">无延迟</option><option v-for="delay in [1,2,3,5,10]" :value="delay">{{delay}} s</option></select>
        <select aria-label="帧率" v-model.number="options.fps" :disabled="state?.phase!=='ready'"><option v-for="fps in [5,16,24,30,60]" :value="fps">{{fps}} FPS</option></select>
        <button v-if="state?.phase==='ready'" class="record-start" aria-label="开始录制" title="开始录制" :disabled="busy" @click="action('start')"><Circle :size="20" fill="currentColor"/></button>
        <button v-else class="stop" aria-label="结束录制" title="结束录制" :disabled="busy||state?.phase==='stopping'" @click="action('stop')"><Square :size="16" fill="currentColor"/></button>
        <button :disabled="busy||!['recording','paused'].includes(state?.phase??'')" :aria-label="state?.phase==='paused'?'继续录制':'暂停录制'" :title="state?.phase==='paused'?'继续录制':'暂停录制'" @click="toggle"><Play v-if="state?.phase==='paused'" :size="18"/><Pause v-else :size="18"/></button>
        <button aria-label="记录按键" title="记录按键提示" :class="{active:options.recordKeys}" :aria-pressed="options.recordKeys" :disabled="state?.phase!=='ready'" @click="options.recordKeys=!options.recordKeys"><Keyboard :size="18"/></button>
        <button aria-label="录制电脑声音" :title="options.systemAudio?'电脑声音：开启':'电脑声音：关闭'" :class="{active:options.systemAudio}" :aria-pressed="options.systemAudio" :disabled="state?.phase!=='ready'" @click="options.systemAudio=!options.systemAudio"><Volume2 v-if="options.systemAudio" :size="18"/><VolumeX v-else :size="18"/></button>
        <button aria-label="录制麦克风" :title="options.microphone?'麦克风：开启':'麦克风：关闭'" :class="{active:options.microphone}" :aria-pressed="options.microphone" :disabled="state?.phase!=='ready'" @click="options.microphone=!options.microphone"><Mic v-if="options.microphone" :size="18"/><MicOff v-else :size="18"/></button>
        <i class="control-divider"/>
        </template>
        <template #trailing>
        <button aria-label="选择标注" title="选择和移动标注" :class="{active:drawing?.interactive&&!drawing.tool}" @click="draw({action:'select'})"><MousePointer2 :size="18" :stroke-width="1.7"/></button>
        <button aria-label="操作桌面" title="操作桌面（鼠标穿透绘制层）" :class="{active:drawing&&!drawing.interactive}" @click="draw({action:'interact'})"><Hand :size="18" :stroke-width="1.7"/></button>
        <i class="control-divider"/>
        <button aria-label="重新录制" title="重新录制此区域" :disabled="state?.phase==='stopping'" @click="confirm='restart'"><RotateCcw :size="18"/></button>
        <button aria-label="关闭录屏" title="关闭录屏" @click="close"><X :size="18"/></button>
        </template>
      </AnnotationToolbar>
      <div v-if="options.microphone" class="microphone-options"><label>麦克风 <select v-model="options.microphoneDevice" aria-label="麦克风设备" :disabled="devicesBusy||state?.phase!=='ready'"><option value="">系统默认输入设备</option><option v-for="device in inputDevices" :key="device.id" :value="device.id">{{device.name}}</option><option v-if="options.microphoneDevice&&!inputDevices.some(d=>d.id===options.microphoneDevice)" :value="options.microphoneDevice">所选设备不可用，请重新选择</option></select></label><button :disabled="devicesBusy||state?.phase!=='ready'" @click="refreshDevices">刷新设备</button><span>{{devicesBusy?'正在读取…':!inputDevices.length?'未检测到可用麦克风':options.systemAudio?'与电脑声音混合录制':'仅录制麦克风'}}</span></div>
      <p v-if="error" role="alert" class="error">{{error}}</p>
    </div>
    <template v-if="playback">
      <div class="editor-layout">
        <section class="preview-stage"><PlaybackCanvas v-if="state&&edit.end>edit.start" :session="state.id" :region="state.region" :edit="edit" :position="position" :playing="playing" :audio="state.audio" :muted="muted" @position="position=$event" @ended="playing=false" @loading="loading=$event" @error="error=$event;playing=false"/><LoaderCircle v-if="loading" class="spin loading" :size="28"/><span class="preview-note">{{time(position)}} / {{time(duration)}}</span></section>
        <aside class="effect-panel" v-if="effects"><h2><MousePointer2 :size="16"/>键鼠效果</h2>
          <label><input type="checkbox" v-model="edit.cursor" :disabled="exporting"/>显示光标</label>
          <label class="range-label">光标大小 <span>{{edit.cursorSize}} px</span><input type="range" min="12" max="80" v-model.number="edit.cursorSize" :disabled="exporting"/></label>
          <label><input type="checkbox" v-model="edit.clicks" :disabled="exporting"/>点击波纹</label>
          <label>波纹颜色 <input type="color" v-model="edit.color" :disabled="exporting"/></label>
          <label class="range-label">效果大小 <span>{{edit.effectSize}} px</span><input type="range" min="12" max="80" v-model.number="edit.effectSize" :disabled="exporting"/></label>
          <hr/><label><input type="checkbox" v-model="edit.keys" :disabled="exporting||!state?.options.recordKeys"/>按键提示</label>
          <label><input type="checkbox" v-model="edit.letters" :disabled="exporting||!state?.options.recordKeys||!edit.keys"/>包含字母、数字和空格</label>
          <p>{{state?.options.recordKeys?'组合键和功能键显示于画面底部；提示保留约 1.4 秒。':'本次未记录按键，重新录制前可开启。'}} 右键点击以橙色区分。</p>
        </aside>
      </div>
      <section class="timeline"><div class="timeline-heading"><strong><Scissors :size="16"/>保留片段</strong><span>{{time(edit.start)}} — {{time(edit.end)}} <i/>导出 {{time(kept)}}</span><button :disabled="exporting" @click="edit.start=0;edit.end=duration;seek(0)">重置剪辑</button></div>
        <div class="trim-track"><div class="trim-kept" :style="trimStyle"/><input type="range" aria-label="剪辑起点" min="0" :max="duration" step="0.01" :value="edit.start" :disabled="exporting" @input="trim('start',Number(($event.target as HTMLInputElement).value))"/><input type="range" aria-label="剪辑终点" min="0" :max="duration" step="0.01" :value="edit.end" :disabled="exporting" @input="trim('end',Number(($event.target as HTMLInputElement).value))"/></div>
        <input class="seek" type="range" aria-label="播放位置" :min="edit.start" :max="edit.end" step="0.01" :value="position" :disabled="exporting" @input="seek(Number(($event.target as HTMLInputElement).value))"/>
        <div class="edit-values"><label>起点 <input type="number" min="0" :max="trimBounds.startMax.toFixed(2)" step=".01" :value="edit.start.toFixed(2)" :disabled="exporting" @change="trim('start',Number(($event.target as HTMLInputElement).value))"/>秒</label><label>终点 <input type="number" :min="trimBounds.endMin.toFixed(2)" :max="duration.toFixed(2)" step=".01" :value="edit.end.toFixed(2)" :disabled="exporting" @change="trim('end',Number(($event.target as HTMLInputElement).value))"/>秒</label><span>拖动蓝色两端，导出时仅保留选中的片段</span></div>
      </section>
      <footer class="playback-controls"><button :disabled="exporting || edit.end <= edit.start" :aria-label="playing?'暂停回放':'播放回放'" @click="play"><Pause v-if="playing" :size="20"/><Play v-else :size="20"/></button><button v-if="state?.audio" :aria-label="muted?'开启回放声音':'静音回放'" :title="muted?'开启回放声音':'静音回放'" @click="muted=!muted"><VolumeX v-if="muted" :size="18"/><Volume2 v-else :size="18"/></button><label>倍速 <select v-model.number="edit.speed" :disabled="exporting"><option v-for="speed in [.2,.5,.8,1,1.2,1.5,1.8,2]" :value="speed">{{speed}}×</option></select></label><button :class="{active:effects}" @click="effects=!effects"><MousePointer2 :size="17"/>效果</button><button :disabled="exporting" @click="confirm='restart'"><RotateCcw :size="17"/>重录</button><span class="spacer"/><select aria-label="导出格式" v-model="format" :disabled="exporting"><option value="mp4">MP4 视频</option><option value="gif">GIF 动图</option><option value="webp">WebP 动图</option></select><label>质量 <select v-model.number="quality" :disabled="exporting"><option :value="50">标准</option><option :value="80">高</option><option :value="100">最高</option></select></label><button class="primary" :disabled="exporting || edit.end <= edit.start" @click="save"><Download :size="17"/>导出</button></footer>
      <div v-if="exporting" class="export-progress" role="status"><progress max="1" :value="state?.progress??0"/><span>{{Math.round((state?.progress??0)*100)}}%</span><button @click="action('cancel-export')">取消导出</button></div>
      <p class="notice" role="status" v-if="notice">{{notice}}</p>
      <p class="hint" v-if="state?.audio&&format!=='mp4'">GIF / WebP 动图不包含声音；需要保留电脑声音时请选择 MP4。</p>
    </template>
    <div class="confirm-shade" v-if="confirm"><section role="alertdialog" :aria-label="confirm==='restart'?'重新录制':'关闭录屏'"><h2>{{confirm==='restart'?'重新录制此区域？':'关闭本次录屏？'}}</h2><p>尚未导出的录制内容将丢弃，已经保存的文件会保留。</p><div><button @click="confirm=undefined">继续编辑</button><button class="primary" @click="confirmed">{{confirm==='restart'?'重新录制':'关闭'}}</button></div></section></div>
  </main>
</template>

<style scoped>
.microphone-options{display:flex;align-items:center;gap:10px;flex-wrap:wrap;padding:8px 12px;font-size:12px}.microphone-options select{max-width:300px;background:var(--surface-raised);color:var(--text);border:1px solid var(--line);padding:5px;border-radius:4px}.microphone-options span{color:var(--muted)}
</style>

<style scoped>
/* Share the exact annotation surface and menus used by the pin toolbar. */
:global(html:has(.recorder)),:global(body:has(.recorder)),:global(#app:has(.recorder)){background:transparent!important}
.recorder:not(.playback){padding:0;gap:0;overflow:hidden;background:transparent;border:0;border-radius:0;color:#e9edf4}
.capture-panel{flex:none;position:relative;padding:8px;box-sizing:border-box}
.capture-panel :deep(.annotation-toolbar){width:100%;max-width:none;box-sizing:border-box}
.capture-panel :deep(.annotation-primary){flex-wrap:nowrap}
.capture-panel :deep(.line-options){top:calc(100% + 3px)!important;bottom:auto!important}
.capture-panel :deep(.text-popup){top:100%!important;bottom:auto!important;padding:4px 0 0}
.recorder .capture-controls button{width:31px;height:31px;padding:0;border:0;border-radius:4px;background:transparent;color:inherit;gap:0;flex-shrink:0}
.recorder .capture-controls button:hover{background:#ffffff16}
.recorder .capture-controls button.active{background:#3c75bd;color:inherit}
.recorder .capture-controls button:disabled{opacity:.3}
.recorder .capture-controls .record-start,.recorder .capture-controls .stop{color:#f34e62}
.recorder .capture-controls .grip{width:18px;cursor:move;color:#9a9aa3;touch-action:none}
.capture-controls .timer{font-size:13px;min-width:43px;margin:0 6px;font-weight:500}
.recorder .capture-controls select{color-scheme:dark;color:inherit;background:#303640;border:1px solid #ffffff38;border-radius:3px;font-family:inherit;font-size:11px;padding:4px 2px;margin-right:3px}
.control-divider{height:18px;width:1px;background:#ffffff25;margin:0 5px;flex:none}
.recorder:not(.playback) .confirm-shade{margin:8px;border-radius:7px;background:#252a32;color:#e9edf4}
.recorder:not(.playback) .confirm-shade section{box-shadow:none;max-width:650px;padding:18px;background:#252a32;border-color:#ffffff40}
.recorder:not(.playback) .confirm-shade p{color:#b7c0ce}

.recorder{height:100%;box-sizing:border-box;background:var(--surface);color:var(--text);display:flex;flex-direction:column;padding:14px 18px;gap:12px;overflow:auto;font-size:12px}.record-header{display:flex;align-items:center;justify-content:space-between;flex-shrink:0}.record-header>div{display:flex;align-items:center;gap:10px}.dimensions,.hint{color:var(--muted)}.record-dot{width:8px;height:8px;background:#8a99ac;border-radius:50%}.record-dot.live{background:#ed5266;animation:pulse 1.2s infinite}.recorder button{display:inline-flex;align-items:center;justify-content:center;gap:6px;padding:8px 10px;border-radius:7px;background:var(--surface-raised);border:1px solid var(--line)}.recorder button:hover{background:var(--surface-hover)}.recorder button.primary{background:#2478dc;color:white;border-color:#2478dc}.recorder button.stop{color:#db3d54}.recorder button.active{color:var(--accent);background:var(--accent-soft)}.recorder button:disabled,.recorder input:disabled,.recorder select:disabled{opacity:.5;cursor:default}.playback-controls{display:flex;gap:10px;align-items:center;flex-wrap:wrap}.timer{font-variant-numeric:tabular-nums;font-size:24px;margin-right:6px}.recorder label{display:flex;align-items:center;gap:6px}.recorder select,.recorder input[type=number]{border:1px solid var(--line);background:var(--surface-raised);color:var(--text);border-radius:6px;padding:6px}.recorder input[type=checkbox],.recorder input[type=range]{accent-color:#398be9}.hint{font-size:11px;line-height:1.7;margin:0}.error{background:#ef52661a;color:#dc4057;padding:9px;border-radius:7px;margin:0}.editor-layout{display:flex;flex:1;gap:16px;min-height:160px}.preview-stage{position:relative;flex:1;background:#121722;border-radius:9px;display:flex;align-items:center;justify-content:center;min-width:0;overflow:hidden}.preview-note{position:absolute;bottom:10px;left:10px;background:#111b;color:#fff;border-radius:4px;padding:4px 7px;font-variant-numeric:tabular-nums}.loading{position:absolute;color:#fff}.effect-panel{width:205px;flex-shrink:0;overflow:auto;display:flex;flex-direction:column;gap:13px;padding:4px 0}.effect-panel h2{display:flex;align-items:center;gap:7px;font-size:13px;margin:0 0 4px}.effect-panel label{font-size:11px}.effect-panel input[type=color]{margin-left:auto;width:30px;height:22px;padding:0;border:none}.effect-panel .range-label{flex-wrap:wrap}.range-label span{margin-left:auto;color:var(--subtle)}.range-label input{width:100%}.effect-panel hr{border:0;border-top:1px solid var(--line);margin:0}.effect-panel p{font-size:10px;color:var(--muted);line-height:1.7;margin:0}.timeline{flex-shrink:0;border-top:1px solid var(--line);padding-top:10px}.timeline-heading{display:flex;align-items:center;gap:12px;margin-bottom:10px}.timeline-heading strong{display:flex;gap:6px;align-items:center}.timeline-heading span{color:var(--muted);font-variant-numeric:tabular-nums}.timeline-heading button{margin-left:auto;font-size:11px;padding:5px 8px}.trim-track{height:32px;position:relative;background:var(--surface-inset);border-radius:5px;margin:4px 9px}.trim-kept{position:absolute;height:100%;background:#398be944;border-top:2px solid #398be9;border-bottom:2px solid #398be9;box-sizing:border-box}.trim-track input{position:absolute;left:-9px;top:0;width:calc(100% + 18px);height:32px;margin:0;background:none;appearance:none;pointer-events:none}.trim-track input::-webkit-slider-thumb{pointer-events:auto;appearance:none;width:18px;height:32px;border:3px solid #398be9;border-radius:4px;background:#e2efff;cursor:ew-resize}.seek{width:100%;height:12px;margin:10px 0 5px}.edit-values{display:flex;align-items:center;gap:15px;color:var(--muted);font-size:10px}.edit-values input{width:73px}.edit-values>span{margin-left:auto}.playback-controls{border-top:1px solid var(--line);padding-top:10px;flex-shrink:0}.spacer{flex:1}.export-progress{display:flex;align-items:center;gap:10px}.export-progress progress{flex:1;height:8px}.notice{color:var(--accent);margin:0;font-size:11px;overflow-wrap:anywhere}.confirm-shade{position:fixed;inset:0;background:#10182780;display:grid;place-items:center;z-index:10}.confirm-shade section{background:var(--surface-raised);border:1px solid var(--line);border-radius:12px;padding:24px;max-width:360px;box-shadow:0 15px 50px #0003}.confirm-shade h2{font-size:17px;margin:0 0 12px}.confirm-shade p{line-height:1.8;color:var(--muted)}.confirm-shade section>div{display:flex;justify-content:flex-end;gap:10px;margin-top:20px}@keyframes pulse{50%{opacity:.4}}@media(max-width:780px){.effect-panel{width:170px}.edit-values>span{display:none}.recorder{padding:10px}.editor-layout{gap:8px}}
</style>
