<script setup lang="ts">
import {nextTick,onBeforeUnmount,onMounted,ref} from 'vue'
import { invoke } from '../api/invoke'
import {getCurrentWebviewWindow} from '@tauri-apps/api/webviewWindow'
import type {UnlistenFn} from '@tauri-apps/api/event'
import PinShadowControls from '../components/PinShadowControls.vue'
import {defaultPinShadow,type PinShadow} from './pin-shadow'
import {shortcutTitle} from '../builtin-shortcut-runtime'
import {trayLabel} from '../platform'
import type {PinWindowState} from '../types'
const groups=[
  [{id:'edit',label:'标注'},{id:'ocr',label:'识别文字 (OCR)'}],
  [{id:'rotate-left',label:'向左旋转'},{id:'rotate-right',label:'向右旋转'}],
  [{id:'toggle-collapse',label:'折叠贴图'},{id:'toggle-lock',label:'锁定位置'},{id:'toggle-click-through',label:'鼠标穿透'}],
  [{id:'shadow-toggle',label:'窗口阴影'},{id:'shadow-settings',label:'调节阴影…'}],
  [{id:'copy',label:'复制图像'},{id:'save',label:'保存 PNG'}],
  [{id:'close',label:'关闭'},{id:'close-all',label:'关闭全部贴图'}],
]
const items=groups.flat(),root=ref<HTMLElement>(),selected=ref(-1),error=ref('')
const shadow=ref(defaultPinShadow()),shadowPanel=ref(false)
const windowState=ref<PinWindowState>({locked:false,clickThrough:false,collapsed:false})
const checked=(id:string)=>id==='shadow-toggle'?shadow.value.enabled:id==='toggle-lock'?windowState.value.locked:id==='toggle-click-through'?windowState.value.clickThrough:undefined
let generation=0,active=false,busy=false,disposed=false,stop:UnlistenFn|undefined
let observer:ResizeObserver|undefined,lastSize=''
async function measure() {
  if(!active || disposed || !root.value)return
  const bounds=root.value.getBoundingClientRect(),size=[Math.ceil(bounds.width),Math.ceil(bounds.height)],key=size.join(',')
  if(key===lastSize)return
  lastSize=key
  try {await invoke('image_preview_menu',{action:'resize',generation,size})} catch(reason){error.value=String(reason)}
}
function focus(index:number){selected.value=index;root.value?.querySelectorAll<HTMLButtonElement>('[role^=menuitem]')[index]?.focus()}
async function showShadowPanel(show:boolean) {
  shadowPanel.value=show
  await nextTick()
  if(show)root.value?.querySelector<HTMLInputElement>('.shadow-options input')?.focus()
  else focus(items.findIndex(item=>item.id==='shadow-settings'))
}
async function open(value:number){
  generation=value;active=true;busy=false;selected.value=-1;error.value=''
  shadowPanel.value=false;lastSize=''
  try {const state=await invoke<{shadow:PinShadow;windowState:PinWindowState}>('image_preview_menu',{action:'state',generation:value});if(state.shadow)shadow.value=state.shadow;if(state.windowState)windowState.value=state.windowState}
  catch(reason){error.value=String(reason)}
  await nextTick();root.value?.focus()
  await new Promise<void>(resolve=>{const timer=setTimeout(resolve,40);requestAnimationFrame(()=>{clearTimeout(timer);resolve()})})
  if(disposed||value!==generation||!active)return
  const bounds=root.value!.getBoundingClientRect()
  lastSize=[Math.ceil(bounds.width),Math.ceil(bounds.height)].join(',')
  try{active=await invoke<boolean>('image_preview_menu',{action:'show',generation:value,size:[Math.ceil(bounds.width),Math.ceil(bounds.height)]})}
  catch(reason){error.value=String(reason)}
}
async function command(action:string){
  if(['toggle-lock','toggle-click-through','toggle-collapse'].includes(action)){
    if(busy||!active)return;busy=true
    try {const result=await invoke<{windowState:PinWindowState}>('image_preview_menu',{action,generation});if(result.windowState)windowState.value=result.windowState;if(action!=='toggle-lock')active=false}
    catch(reason){error.value=String(reason)}finally{busy=false}
    return
  }
  if(action==='shadow-toggle'){void setShadow({...shadow.value,enabled:!shadow.value.enabled});return}
  if(action==='shadow-settings'){void showShadowPanel(true);return}
  if(busy||!active)return;busy=true
  try{await invoke('image_preview_menu',{action,generation});active=false}
  catch(reason){error.value=String(reason)}finally{busy=false}
}
async function setShadow(value:PinShadow) {
  if(!active)return
  shadow.value=value
  try {await invoke('image_preview_menu',{action:'shadow',generation,shadow:value})}
  catch(reason){error.value=String(reason)}
}
function key(event:KeyboardEvent){
  if(event.isComposing||event.ctrlKey||event.altKey||event.metaKey)return
  if(shadowPanel.value){
    if(event.key==='Escape'){event.preventDefault();void showShadowPanel(false)}
    return
  }
  if(['ArrowDown','ArrowUp','Home','End','Escape','Tab','Enter',' '].includes(event.key))event.preventDefault()
  if(event.key==='ArrowDown')focus((selected.value+1)%items.length)
  else if(event.key==='ArrowUp')focus((Math.max(selected.value,0)+items.length-1)%items.length)
  else if(event.key==='Home')focus(0)
  else if(event.key==='End')focus(items.length-1)
  else if(event.key==='Escape'||event.key==='Tab')void command('dismiss')
  else if((event.key==='Enter'||event.key===' ')&&selected.value>=0)void command(items[selected.value]!.id)
}
onMounted(async()=>{
  addEventListener('keydown',key)
  stop=await getCurrentWebviewWindow().listen<number>('pin-menu-open',event=>void open(event.payload))
  if(disposed){stop();return}
  observer=new ResizeObserver(()=>void measure());if(root.value)observer.observe(root.value)
  const state=await invoke<{generation:number;active:boolean}>('image_preview_menu',{action:'ready'})
  if(!generation&&state.active)await open(state.generation)
})
onBeforeUnmount(()=>{disposed=true;observer?.disconnect();stop?.();removeEventListener('keydown',key)})
</script>
<template>
  <main ref="root" class="pin-context-root" tabindex="-1" @contextmenu.prevent @pointerdown.self="command('dismiss')">
    <div class="pin-context-menu" role="menu" aria-label="贴图菜单">
      <template v-for="(group,index) in shadowPanel?[]:groups" :key="index">
        <div v-if="index" class="separator" role="separator"/>
        <div role="group">
          <button v-for="item in group" :key="item.id" type="button" :role="checked(item.id)!==undefined?'menuitemcheckbox':'menuitem'" :aria-checked="checked(item.id)" :title="item.id==='shadow-toggle'?shortcutTitle('窗口阴影','pin.shadow'):undefined" tabindex="-1" :data-action="item.id" :class="{selected:items.indexOf(item)===selected}" @pointermove="selected=items.indexOf(item)" @click="command(item.id)">{{item.id==='toggle-collapse'&&windowState.collapsed?'展开贴图':item.label}}<span v-if="checked(item.id)!==undefined" class="shadow-check">{{checked(item.id)?'✓':''}}</span></button>
        </div>
      </template>
      <div v-if="shadowPanel" class="shadow-options" @keydown.esc.capture.stop.prevent="showShadowPanel(false)"><button class="shadow-back" type="button" @click="showShadowPanel(false)">‹ 返回贴图菜单</button><PinShadowControls :value="shadow" live @change="setShadow"/></div>
      <small v-else class="input-hint">穿透后可从{{ trayLabel }}恢复鼠标操作</small>
      <p v-if="error" role="alert">{{error}}</p>
    </div>
  </main>
</template>
<style scoped>
:global(html:has(.pin-context-root)),:global(body:has(.pin-context-root)),:global(#app:has(.pin-context-root)){background:transparent!important;border-radius:0}
.pin-context-root{width:max-content;padding:5px;outline:none;user-select:none}
.pin-context-menu{min-width:140px;padding:5px;border:1px solid #ffffff20;border-radius:8px;background:#292c31;color:#f2f3f6;box-shadow:0 2px 5px #00000028;font-size:12px;line-height:18px}
.pin-context-menu [role^=menuitem]{display:block;width:100%;min-height:28px;padding:5px 8px;border:0;border-radius:4px;background:transparent;color:inherit;text-align:left;white-space:nowrap;outline:none}
.shadow-check{float:right;margin-left:18px}.shadow-options{padding:5px 8px 8px}
.input-hint{display:block;padding:5px 8px;color:#b9bec8;font-size:10px}
.shadow-back{display:block;margin-bottom:12px;padding:0;border:0;background:transparent;color:inherit;font:inherit;cursor:pointer}
.shadow-back:hover{color:#8bbcff}.shadow-back:focus-visible{outline:1px solid #8bbcff;outline-offset:3px}
.pin-context-menu button.selected{background:#ffffff15}
.separator{height:1px;margin:4px 3px;background:#ffffff13}
.pin-context-menu p{max-width:220px;margin:5px 8px;color:#ffb7b7;white-space:normal}
</style>
