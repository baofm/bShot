<script setup lang="ts">
import { modifierTap } from '../builtin-shortcut-runtime'
import { nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { invoke } from '../api/invoke'
import type { UnlistenFn } from '@tauri-apps/api/event'
import { getCurrentWebviewWindow } from '@tauri-apps/api/webviewWindow'
import { GripVertical } from '@lucide/vue'
import AnnotationToolbar from './AnnotationToolbar.vue'
import type { ToolbarCommand, ToolbarState } from './toolbar'
import PinTextMenu from './PinTextMenu.vue'
import { shortcutMatches } from '../builtin-shortcut-runtime'
import type { SelectionMenu } from './pinText'
type State = ToolbarState | {selection:SelectionMenu}
const state = ref<State>(), toolbar = ref<InstanceType<typeof AnnotationToolbar>>()
const error = ref('')
const root=ref<HTMLElement>()
let observer:ResizeObserver|undefined, mutations:MutationObserver|undefined, lastSize=''
let stop: UnlistenFn | undefined, disposed = false
function measure(){
  if(disposed || !state.value || !root.value)return
  const bounds=root.value.getBoundingClientRect(), menu=root.value.querySelector('.annotation-more,.line-options,.text-popup,.watermark-popup')?.getBoundingClientRect()
  const size=[Math.ceil(bounds.width),Math.ceil(Math.max(bounds.bottom,menu?menu.bottom+8:0)-bounds.top)]
  const key=size.join(',');if(key===lastSize)return;lastSize=key
  void invoke('image_preview_toolbar',{action:'resize',value:size}).catch(reason=>{if(!disposed){lastSize='';error.value=String(reason)}})
}
watch(state,async()=>{await nextTick();measure()},{flush:'post'})
async function command(value: ToolbarCommand) {
  try { await invoke('image_preview_toolbar', { action:'command', value }) }
  catch(reason) { error.value=String(reason) }
}
function drag(event: PointerEvent) {
  if(event.button!==0 || state.value && 'busy' in state.value && state.value.busy)return
  event.preventDefault()
  void invoke('image_preview_toolbar',{action:'drag'}).catch(reason=>error.value=String(reason))
}
function key(event: KeyboardEvent) {
  if(event.defaultPrevented || event.isComposing || event.repeat || event.target instanceof HTMLInputElement || event.target instanceof HTMLSelectElement || event.target instanceof HTMLTextAreaElement)return
  if((event.key==='Enter' || event.key===' ') && event.target instanceof HTMLButtonElement && state.value && 'selection' in state.value)return
  if(shortcutMatches('pin.close', event) && toolbar.value?.escape()){event.preventDefault();return}
  event.preventDefault()
  void invoke('image_preview_toolbar',{action:'key',value:{modifierTap:modifierTap(event),key:event.key,code:event.code,ctrlKey:event.ctrlKey,shiftKey:event.shiftKey,altKey:event.altKey,metaKey:event.metaKey}}).catch(reason=>error.value=String(reason))
}
function copy(event: ClipboardEvent) {
  // AppKit's Copy menu action can reach WKWebView without a DOM keydown.
  if (event.defaultPrevented || !state.value || !('selection' in state.value)) return
  event.preventDefault()
  void command({action:'selectionCopy'})
}
onMounted(async()=>{
  addEventListener('keydown',key)
  addEventListener('copy',copy)
  try {
    stop=await getCurrentWebviewWindow().listen<State>('pin-toolbar-state', event=>state.value=event.payload)
    if(disposed){stop();return}
    const initial=await invoke<State|null>('image_preview_toolbar',{action:'ready'})
    if(initial && !state.value)state.value=initial
    await nextTick()
    observer=new ResizeObserver(measure);if(root.value)observer.observe(root.value)
    mutations=new MutationObserver(measure);if(root.value)mutations.observe(root.value,{subtree:true,childList:true,attributes:true})
    measure()
  } catch(reason) { error.value=String(reason) }
})
onBeforeUnmount(()=>{disposed=true;observer?.disconnect();mutations?.disconnect();stop?.();removeEventListener('keydown',key);removeEventListener('copy',copy)})
</script>
<template><main ref="root" class="pin-toolbar"><PinTextMenu v-if="state && 'selection' in state" :state="state.selection" @command="command" /><AnnotationToolbar v-else-if="state" ref="toolbar" :state="state" @command="command"><template #leading><button class="pin-toolbar-grip" title="拖动编辑栏" aria-label="移动贴图编辑栏" :disabled="state.busy" @pointerdown="drag"><GripVertical :size="15" /></button></template></AnnotationToolbar><p v-if="error" role="alert">{{error}}</p></main></template>
<style scoped>
:global(html:has(.pin-toolbar)),:global(body:has(.pin-toolbar)),:global(#app:has(.pin-toolbar)){background:transparent!important;border-radius:0}
.pin-toolbar :deep(.annotation-more){top:100%!important;bottom:auto!important}
.pin-toolbar :deep(.line-options){top:calc(100% + 3px)!important;bottom:auto!important}
.pin-toolbar :deep(.text-popup){top:100%!important;bottom:auto!important;padding:4px 0 0}
.pin-toolbar :deep(.watermark-popup){top:100%!important;bottom:auto!important;padding:4px 0 0}
/* Measure intrinsic content, not the previous native viewport. Otherwise a
   DPI change feeds a smaller viewport back into successive resize requests. */
.pin-toolbar :deep(.annotation-toolbar){max-width:none}
.pin-toolbar{padding:8px;background:transparent;width:max-content;position:relative}.pin-toolbar p{background:#252a32;color:#ffb7b7;padding:8px;font-size:12px}
.pin-toolbar-grip{display:inline-flex;flex-shrink:0;align-items:center;justify-content:center;width:18px;height:31px;padding:0;border:0;border-radius:4px;background:transparent;color:#9a9aa3;cursor:move;touch-action:none}.pin-toolbar-grip:hover{background:#ffffff16}.pin-toolbar-grip:disabled{opacity:.3;cursor:default}
</style>
