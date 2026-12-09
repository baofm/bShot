<script setup lang="ts">
import { computed, nextTick, onMounted, onBeforeUnmount, ref, watch } from 'vue'
import { invoke } from '../api/invoke'
import { listen, type UnlistenFn } from '@tauri-apps/api/event'
import { Copy, Pin, Save, Pencil, Pause, Play, RotateCcw, X, Scissors, ChevronDown, GripVertical, ArrowDown, ArrowUp, ArrowLeft, ArrowRight, MoreHorizontal, Check } from '@lucide/vue'
import { clampPanel, monitorFor, scrollToolbar, scrollPreview, scrollPopup } from './scroll-layout'
import type { Rect } from './geometry'
import { PreviewRate } from './preview-rate'
import { shortcutMatches, shortcutTitle, shortcutLabel, shortcutHint, modifierTap } from '../builtin-shortcut-runtime'
const props=defineProps<{id:string;rectangle:number[];displays:Rect[];scale:number;horizontal:boolean}>()
const emit=defineEmits<{cancel:[];complete:[];stopped:[];failed:[message:string]}>()
interface Progress {width:number;height:number;frames:number;message:string;stopAuto:boolean;waiting:boolean;matched:boolean;viewport:[number,number];direction:number}
const ready=ref(false), busy=ref(false), automatic=ref(false), paused=ref(false), message=ref('正在准备滚动截图…'), preview=ref('')
const result=ref<Progress>(), displayed=ref<Progress>(), viewport=ref<HTMLElement>(), completed=ref(false)
const horizontal=ref(props.horizontal), root=ref<HTMLElement>(), bar=ref<HTMLElement>(), barSize=ref({width:580,height:42})
const menu=ref<'axis'|'trim'|'more'|''>(''), restart=ref<{horizontal:boolean;stop?:boolean}>(), manualPosition=ref<Rect>()
const direction=ref(1)
const size=computed(()=>result.value?result.value.width+' × '+result.value.height+' px':'')
const viewportStyle=computed(()=>{
  const r=displayed.value;if(!r)return {}
  const total=horizontal.value?r.width:r.height, start=100*r.viewport[0]/total, extent=100*r.viewport[1]/total
  return horizontal.value?{left:start+'%',width:extent+'%',top:0,height:'100%'}:{top:start+'%',height:extent+'%',left:0,width:'100%'}
})
const selection=computed<Rect>(()=>({x:props.rectangle[0]!/props.scale,y:props.rectangle[1]!/props.scale,width:props.rectangle[2]!/props.scale,height:props.rectangle[3]!/props.scale}))
const screens=computed(()=>props.displays.length?props.displays:[{x:0,y:0,width:innerWidth,height:innerHeight}])
const monitor=computed(()=>monitorFor(selection.value,screens.value))
const toolbar=computed(()=>manualPosition.value?clampPanel({...manualPosition.value,...barSize.value},monitorFor(manualPosition.value,screens.value)):scrollToolbar(selection.value,monitor.value,barSize.value.width,barSize.value.height))
const popup=computed(()=>scrollPopup(toolbar.value,monitorFor(toolbar.value,screens.value),240,restart.value?132:menu.value==='more'?146:menu.value==='trim'?108:92))
const previewBox=computed(()=>{
  const r=displayed.value,w=r?.width??props.rectangle[2]!,h=r?.height??props.rectangle[3]!
  const factor=Math.min(1/props.scale,horizontal.value?180/h:200/w)
  return scrollPreview(selection.value,screens.value,toolbar.value,w*factor+4,h*factor+4,horizontal.value)
})
const statusBox=computed(()=>{
  const t=toolbar.value,d=monitorFor(t,screens.value),height=30
  const below=t.y+t.height+5,above=t.y-height-5
  const y=below+height<=d.y+d.height-8&&(t.y>=selection.value.y+selection.value.height||above<d.y+8)?below:above
  return clampPanel({x:t.x,y,width:t.width,height},d)
})
const directionLabel=computed(()=>horizontal.value?(direction.value<0?'向左':'向右'):(direction.value<0?'向上':'向下'))
const directionIcon=computed(()=>horizontal.value?(direction.value<0?ArrowLeft:ArrowRight):(direction.value<0?ArrowUp:ArrowDown))
const status=computed(()=>{
  if(completed.value||!ready.value||!result.value?.matched||message.value!==result.value.message)return message.value
  if(paused.value)return ['已暂停',shortcutHint('继续采集','scroll.pause')].filter(Boolean).join(' · ')
  if(automatic.value)return result.value.waiting?'移入选区自动滚动 · 移出暂歇':['正在自动滚动',shortcutHint('停止自动','scroll.auto')].filter(Boolean).join(' · ')
  return ['在选区内滚动',shortcutHint('自动','scroll.auto'),shortcutHint('停止','scroll.toggle')].filter(Boolean).join(' · ')
})
const style=(r:Rect)=>({left:r.x+'px',top:r.y+'px',width:r.width+'px',height:r.height+'px'})
let observer:ResizeObserver|undefined,layoutPending=false,layoutRunning=false,lastRegions=''
function regions(){
  return Array.from(root.value?.querySelectorAll<HTMLElement>('.scroll-hit')??[]).map(el=>{
    const r=el.getBoundingClientRect(),x=Math.max(0,Math.floor(r.x*props.scale)),y=Math.max(0,Math.floor(r.y*props.scale))
    return [x,y,Math.max(1,Math.min(Math.round(innerWidth*props.scale),Math.ceil(r.right*props.scale))-x),Math.max(1,Math.min(Math.round(innerHeight*props.scale),Math.ceil(r.bottom*props.scale))-y)]
  })
}
async function syncLayout(){
  layoutPending=true;if(layoutRunning||!ready.value)return
  layoutRunning=true
  try{while(layoutPending&&!disposed){
    layoutPending=false;await nextTick();const controls=regions(),version=JSON.stringify(controls)
    if(version!==lastRegions){await invoke('screenshot_scroll',{id:props.id,action:'layout',rectangle:props.rectangle,regions:controls});lastRegions=version}
  }}catch(error){if(!disposed)message.value=String(error)}finally{layoutRunning=false}
}
watch([toolbar,previewBox,statusBox,popup,menu,restart],()=>{void syncLayout()},{flush:'post'})
function toggleMenu(value:typeof menu.value){if(busy.value)return;menu.value=menu.value===value?'':value;restart.value=undefined}
function requestRestart(across=horizontal.value){menu.value='';restart.value={horizontal:across}}
let drag:{x:number;y:number;rect:Rect}|undefined
function dragStart(event:PointerEvent){if(event.button!==0)return;event.preventDefault();drag={x:event.clientX,y:event.clientY,rect:toolbar.value};(event.currentTarget as HTMLElement).setPointerCapture(event.pointerId)}
function dragMove(event:PointerEvent){if(!drag)return;const next={...drag.rect,x:drag.rect.x+event.clientX-drag.x,y:drag.rect.y+event.clientY-drag.y};manualPosition.value=clampPanel(next,monitorFor({x:event.clientX,y:event.clientY,width:1,height:1},screens.value))}
let timer=0, disposed=false, inFlight:Promise<void>|undefined, previewVersion=''
const previewRate = new PreviewRate()
let previewTimer = 0
let unlisten:UnlistenFn|undefined
async function update(next:Progress,force=false) {
  if(disposed)return
  const moved=result.value?.viewport[0]!==next.viewport[0] || !result.value?.matched
  const shifted=result.value && (next.frames!==result.value.frames || next.viewport[0]!==result.value.viewport[0])
  result.value=next;message.value=next.message
  if(!automatic.value && shifted && next.matched)direction.value=next.direction
  if(next.stopAuto)automatic.value=false
  const version=[next.width,next.height,next.frames].join(',')
  if(force||version!==previewVersion||!preview.value){
    const delay = previewRate.remaining(performance.now(), force || !preview.value || next.stopAuto)
    if (delay > 0) {
      // Keep the old bitmap and its matching viewport together until refreshed.
      if (!previewTimer) previewTimer = window.setTimeout(() => {
        previewTimer = 0
        void tick(true).catch(error => { if (!disposed) message.value = String(error) })
      }, delay)
      return
    }
    clearTimeout(previewTimer); previewTimer = 0
    previewRate.sent(performance.now())
    const bytes=await invoke<ArrayBuffer>('read_scroll_preview',{id:props.id})
    const url=URL.createObjectURL(new Blob([bytes],{type:'image/png'})), image=new Image();image.src=url
    try{await image.decode()}catch(error){URL.revokeObjectURL(url);throw error}
    if(disposed){URL.revokeObjectURL(url);return}
    const previous=preview.value;preview.value=url;previewVersion=version;displayed.value=next
    await nextTick();if(previous)URL.revokeObjectURL(previous)
    viewport.value?.scrollIntoView({block:'nearest',inline:'nearest'})
  }
  else {displayed.value=next;if(moved && next.matched){await nextTick();viewport.value?.scrollIntoView({block:'nearest',inline:'nearest'})}}
}
async function poll() {
  if(disposed||busy.value||paused.value||menu.value||restart.value)return
  try{await update(await invoke<Progress>('screenshot_scroll',{id:props.id,action:'step',delta:automatic.value?direction.value:0}))}
  catch(error){if(!disposed){message.value=String(error);automatic.value=false}}
}
async function tick(forcePreview=false):Promise<void>{
  if(inFlight){await inFlight;if(forcePreview)return tick(true);return}
  if(disposed||busy.value)return
  const pending=forcePreview&&result.value?update(result.value,true):poll();inFlight=pending
  try{await pending}finally{if(inFlight===pending)inFlight=undefined}
}
function schedule(){clearTimeout(timer);if(disposed||busy.value)return;timer=window.setTimeout(()=>{void tick().finally(schedule)},automatic.value?90:120)}
function toggleAuto(){if(!ready.value||busy.value)return;automatic.value=!automatic.value;paused.value=false;menu.value='';restart.value=undefined}
function togglePause(){if(!ready.value||busy.value)return;paused.value=!paused.value;automatic.value=false;menu.value='';if(paused.value)void tick(true).catch(error=>{if(!disposed)message.value=String(error)})}
async function adjust(action:string,across=horizontal.value){
  if(busy.value||!ready.value)return
  busy.value=true;clearTimeout(timer);automatic.value=false;restart.value=undefined;menu.value=''
  try{await inFlight;const next=await invoke<Progress>('screenshot_scroll',{id:props.id,action,horizontal:across});horizontal.value=across;if(action==='restart')direction.value=1;await update(next,true);paused.value=false}
  catch(error){message.value=String(error)}finally{busy.value=false;if(!disposed)schedule()}
}
async function finish(action='finish'){
  if(busy.value||!ready.value)return
  busy.value=true;automatic.value=false;clearTimeout(timer);menu.value='';restart.value=undefined
  try{
    await inFlight
    if(!paused.value)await update(await invoke<Progress>('screenshot_scroll',{id:props.id,action:'step',delta:0}),true)
    else if(result.value)await update(result.value,true)
    const output=await invoke<{cancelled?:boolean;warning?:string;textCopied?:boolean}>('screenshot_scroll',{id:props.id,action})
    if(output.cancelled){if(output.textCopied)message.value='识别文字已复制';busy.value=false;schedule();return}
    if(output.warning){message.value=output.warning;completed.value=true;return}
    emit('complete')
  }catch(error){message.value=String(error);busy.value=false;schedule()}
}
async function stopCapture(){
  if(busy.value)return
  busy.value=true;clearTimeout(timer)
  try{await inFlight;await invoke('screenshot_scroll',{id:props.id,action:'stop'});emit('stopped')}
  catch(error){message.value=String(error);busy.value=false;restart.value=undefined;schedule()}
}
function shortcut(action:string){
  if(action==='scroll.cancel'){emit('cancel');return}
  if(busy.value)return
  if(restart.value){if(action==='scroll.toggle')restart.value=undefined;return}
  if(action==='scroll.pin')void finish('pin')
  else if(action==='scroll.copy')void finish('copy')
  else if(action==='scroll.save')void finish('png')
  else if(action==='scroll.ocr')void finish('ocr-copy')
  else if(action==='scroll.edit')void finish()
  else if(action==='scroll.auto')toggleAuto()
  else if(action==='scroll.pause')togglePause()
  else if(action==='scroll.toggle'){menu.value='';restart.value={horizontal:horizontal.value,stop:true}}
  else if(action==='scroll.trimStart')void adjust('trim-start')
  else if(action==='scroll.trimEnd')void adjust('trim-end')
}
function key(event:KeyboardEvent){
  if(event.isComposing||event.repeat||modifierTap(event)||event.target instanceof HTMLInputElement||event.target instanceof HTMLTextAreaElement||event.target instanceof HTMLSelectElement)return
  const action=['cancel','pin','copy','save','ocr','edit','auto','pause','toggle','trimStart','trimEnd'].map(value=>'scroll.'+value).find(value=>shortcutMatches(value,event))
  if(action){event.preventDefault();shortcut(action)}
}
function outsideMenu(event:PointerEvent){if(!(event.target instanceof Element)||event.target.closest('.scroll-toolbar,.scroll-popup'))return;menu.value='';restart.value=undefined}
onMounted(async()=>{
  addEventListener('keydown',key)
  addEventListener('pointerdown',outsideMenu,true)
  try{
    const stop=await listen<string>('scroll-action',event=>shortcut(event.payload))
    if(disposed){stop();return}unlisten=stop
    observer=new ResizeObserver(()=>{if(bar.value)barSize.value={width:bar.value.offsetWidth,height:bar.value.offsetHeight}})
    if(bar.value)observer.observe(bar.value)
    await nextTick();if(bar.value)barSize.value={width:bar.value.offsetWidth,height:bar.value.offsetHeight};await nextTick()
    const controls=regions()
    await invoke('screenshot_scroll',{id:props.id,action:'start',rectangle:props.rectangle,regions:controls,horizontal:horizontal.value})
    if(disposed)return;lastRegions=JSON.stringify(controls);ready.value=true;await syncLayout();await tick();schedule()
  }catch(error){if(!disposed)emit('failed',String(error))}
})
onBeforeUnmount(()=>{disposed=true;clearTimeout(timer);clearTimeout(previewTimer);unlisten?.();observer?.disconnect();removeEventListener('keydown',key);removeEventListener('pointerdown',outsideMenu,true);if(preview.value)URL.revokeObjectURL(preview.value)})
</script>
<template>
  <section ref="root" class="scroll-panel" :data-ready="ready" :data-automatic="automatic" :data-paused="paused" :data-frames="result?.frames??0" :data-horizontal="horizontal" :data-busy="busy" @pointerdown.stop @pointermove.stop @pointerup.stop @wheel.stop @contextmenu.prevent.stop>
    <div ref="bar" class="scroll-toolbar scroll-hit" role="toolbar" aria-label="长截图工具栏" :style="{left:toolbar.x+'px',top:toolbar.y+'px',maxWidth:monitorFor(toolbar,screens).width-16+'px'}">
      <button class="scroll-grip" title="拖动工具栏" aria-label="移动长截图工具栏" @pointerdown="dragStart" @pointermove="dragMove" @pointerup="drag=undefined" @pointercancel="drag=undefined"><GripVertical :size="15" /></button>
      <span class="scroll-size">{{size||'正在准备…'}}</span><i />
      <button class="scroll-axis" :disabled="!ready||busy" :aria-expanded="menu==='axis'" aria-label="长截图方向" @click="toggleMenu('axis')">{{horizontal?'横向':'纵向'}}<ChevronDown :size="13" /></button>
      <button :title="'自动滚动'+directionLabel+' · 点击反向'" aria-label="切换自动滚动方向" :data-direction="directionLabel" :disabled="!ready||busy" @click="direction*=-1"><component :is="directionIcon" :size="18" /></button>
      <button class="scroll-auto" :class="{active:automatic}" :aria-pressed="automatic" :disabled="!ready||busy" :title="shortcutTitle(automatic?'停止自动滚动':'自动滚动','scroll.auto')" aria-label="自动滚动" @click="toggleAuto"><Play :size="18" /></button>
      <button :class="{active:paused}" :aria-pressed="paused" :disabled="!ready||busy" :title="shortcutTitle(paused?'继续采集':'暂停采集','scroll.pause')" aria-label="暂停或继续采集" @click="togglePause"><component :is="paused?Play:Pause" :size="18" /></button>
      <button :disabled="!ready||busy" :title="shortcutTitle('裁剪开头','scroll.trimStart')+' / '+shortcutTitle('裁剪末尾','scroll.trimEnd')" aria-label="裁剪长截图" :aria-expanded="menu==='trim'" @click="toggleMenu('trim')"><Scissors :size="19" /></button>
      <button :disabled="!ready||busy" title="更多操作" aria-label="长截图更多操作" :aria-expanded="menu==='more'" @click="toggleMenu('more')"><MoreHorizontal :size="19" /></button><i />
      <button class="scroll-finish" :disabled="!ready||busy" :title="shortcutTitle('编辑','scroll.edit')" aria-label="编辑" @click="finish()"><Pencil :size="18" /></button>
      <button :disabled="!ready||busy" :title="shortcutTitle('贴图','scroll.pin')" aria-label="长截图贴图" @click="finish('pin')"><Pin :size="18" /></button>
      <button :disabled="!ready||busy" :title="shortcutTitle('保存','scroll.save')" aria-label="保存长截图" @click="finish('png')"><Save :size="18" /></button>
      <button :title="shortcutTitle('取消','scroll.cancel')" aria-label="取消长截图" @click="emit('cancel')"><X :size="19" /></button>
      <button v-if="!completed" :disabled="!ready||busy" :title="shortcutTitle('复制并关闭','scroll.copy')" aria-label="复制长截图" @click="finish('copy')"><Copy :size="19" /></button>
      <button v-else title="图片已输出，关闭长截图" @click="emit('complete')"><Check :size="19" /></button>
    </div>
    <div class="scroll-preview scroll-hit" :class="{horizontal,unmatched:result&&!result.matched}" :style="style(previewBox)" aria-label="长截图预览">
      <div v-if="preview" class="scroll-preview-image"><img :src="preview" alt="长截图拼接预览" draggable="false" /><div v-if="displayed?.matched" ref="viewport" class="scroll-viewport" :style="viewportStyle" /></div><span v-else>正在获取画面…</span>
    </div>
    <p class="scroll-status scroll-hit" :class="{error:result&&!result.matched}" :style="style(statusBox)" role="status" :title="message">{{status}}</p>
    <div v-if="restart" class="scroll-popup scroll-restart scroll-hit" :style="style(popup)" role="dialog" :aria-label="restart.stop?'停止长截图确认':'重新截取确认'"><p>{{restart.stop?'停止并清空当前拼接？返回后可调整选区，再开始长截图。':restart.horizontal!==horizontal?'切换方向会从当前画面重新截取。':'清空当前拼接，从当前画面重新截取？'}}</p><div><button :disabled="busy" @click="restart.stop?stopCapture():adjust('restart',restart.horizontal)">{{restart.stop?'停止并清空':'重新截取'}}</button><button :disabled="busy" @click="restart=undefined">保留</button></div></div>
    <div v-else-if="menu" class="scroll-popup scroll-hit" :style="style(popup)">
      <template v-if="menu==='axis'"><button v-for="across in [false,true]" :key="String(across)" :aria-pressed="horizontal===across" @click="across===horizontal?menu='':requestRestart(across)"><span>{{across?'横向':'纵向'}}</span><Check v-if="horizontal===across" :size="15" /></button></template>
      <template v-else-if="menu==='trim'"><button :disabled="!result?.matched" @click="adjust('trim-start')">裁掉{{horizontal?'左侧':'上方'}}<kbd>{{shortcutLabel('scroll.trimStart')}}</kbd></button><button :disabled="!result?.matched" @click="adjust('trim-end')">裁掉{{horizontal?'右侧':'下方'}}<kbd>{{shortcutLabel('scroll.trimEnd')}}</kbd></button></template>
      <template v-else><button aria-label="重新截取" @click="requestRestart()"><RotateCcw :size="15" />重新截取</button><p>绿框是当前画面。滚回已采集内容时保留完整长图，可用裁剪去掉多余部分。</p></template>
    </div>
  </section>
</template>

<style scoped>
.scroll-panel{font:12px "Segoe UI","Microsoft YaHei",sans-serif;color:#f4f4f5;cursor:default}
.scroll-toolbar{position:fixed;z-index:34;box-sizing:border-box;display:flex;align-items:center;width:max-content;gap:2px;padding:5px 7px;background:#19191cf5;border:1px solid #ffffff28;border-radius:9px;outline:2px solid #7799bf;flex-wrap:wrap}
.scroll-toolbar button{width:29px;height:30px;padding:5px;flex-shrink:0}.scroll-toolbar .scroll-grip{width:18px;cursor:move;color:#9a9aa3;touch-action:none}.scroll-toolbar .scroll-axis{width:65px;gap:7px}.scroll-toolbar i{height:20px;width:1px;background:#ffffff20;margin:0 5px}.scroll-size{font:12px Consolas,monospace;white-space:nowrap;padding:0 7px;min-width:105px;text-align:center}
button{display:inline-flex;align-items:center;justify-content:center;border:0;border-radius:5px;background:transparent;color:inherit;cursor:pointer;white-space:nowrap}button:hover{background:#ffffff17}button:focus-visible{outline:2px solid #69a9ff;outline-offset:-2px}button:disabled{opacity:.35;cursor:default}.active{color:#62acff;background:#2084ff18}
.scroll-preview{position:fixed;z-index:31;box-sizing:border-box;border:2px solid #5b9fff;background:#17171b;overflow:auto;overscroll-behavior:contain;scrollbar-width:none;outline:2px solid #7799bf}.scroll-preview::-webkit-scrollbar{display:none}.scroll-preview.unmatched{border-color:#e5aa59}.scroll-preview-image{position:relative;width:100%;min-width:1px}.scroll-preview img{display:block;width:100%;height:auto}.scroll-preview.horizontal .scroll-preview-image{width:max-content;height:100%}.scroll-preview.horizontal img{height:100%;width:auto}.scroll-viewport{position:absolute;pointer-events:none;border:2px solid #9ee36b;box-sizing:border-box;background:#9ee36b12}
.scroll-status{position:fixed;z-index:32;margin:0;box-sizing:border-box;padding:6px 9px;border-radius:5px;background:#19191ce8;color:#c5c7ce;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:11px}.scroll-status.error{color:#ffd09a}
.scroll-popup{position:fixed;z-index:36;box-sizing:border-box;padding:7px;background:#202024;border:1px solid #ffffff30;border-radius:8px;outline:2px solid #7799bf;display:flex;flex-direction:column;justify-content:center;gap:4px}.scroll-popup>button{width:100%;justify-content:flex-start;gap:9px;padding:8px 10px;text-align:left}.scroll-popup>button>svg:last-child,.scroll-popup kbd{margin-left:auto}.scroll-popup kbd{font:11px Consolas,monospace;color:#a1a1aa}.scroll-popup p{margin:5px 8px;font-size:11px;line-height:1.65;color:#c5c7ce}.scroll-restart>div{display:flex;justify-content:flex-end;gap:6px;padding:5px}.scroll-restart button{padding:7px 10px;background:#ffffff12}
</style>
