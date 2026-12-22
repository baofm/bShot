<script setup lang="ts">
import {canvasPng} from '../screenshot/canvas-png'
import {computed,nextTick,onBeforeUnmount,onMounted,ref,shallowRef} from 'vue'
import { invoke } from '../api/invoke'
import {emitTo,listen} from '@tauri-apps/api/event'
import {useTauriListeners} from '../composables/useTauriListeners'
import AnnotationEditor from '../screenshot/AnnotationEditor.vue'
import type {ToolbarCommand,ToolbarState} from '../screenshot/toolbar'
import {forwardedKey,shortcutMatches} from '../builtin-shortcut-runtime'
const editor=ref<InstanceType<typeof AnnotationEditor>>(),base=shallowRef<HTMLCanvasElement>(),interactive=ref(false),generation=ref(0)
const scale=ref(1/devicePixelRatio),error=ref('')
const crop=computed(()=>({x:0,y:0,width:base.value?.width??0,height:base.value?.height??0}))
let state:ToolbarState|undefined,disposed=false,pending=false,dirty=false,surface:HTMLCanvasElement|undefined
const listeners=useTauriListeners()
let timer:ReturnType<typeof setTimeout>|undefined
async function publish(next?:ToolbarState){
  if(next)state=next
  if(!state||disposed)return
  try{await invoke('recording_annotation_state',{state:{...state,interactive:interactive.value},interactive:interactive.value})}
  catch(cause){error.value=String(cause)}
}
// Keep one encode/IPC in flight and coalesce pointer moves to the latest paint.
function painted(canvas:HTMLCanvasElement){surface=canvas;dirty=true;if(!pending&&!timer)timer=setTimeout(()=>{timer=undefined;void upload()},25)}
async function upload(){
  if(!surface||disposed||!dirty)return
  dirty=false;pending=true;const epoch=generation.value
  try{
    const blob=await canvasPng(surface!)
    if(blob&&!disposed&&epoch===generation.value){
      const bytes=new Uint8Array(4+blob.size);new DataView(bytes.buffer).setUint32(0,epoch,true);bytes.set(new Uint8Array(await blob.arrayBuffer()),4)
      await invoke('recording_overlay',bytes)
    }
  }catch(cause){error.value=String(cause)}finally{pending=false;if(dirty&&!disposed)timer=setTimeout(()=>{timer=undefined;void upload()},25)}
}
function command(value:ToolbarCommand){
  if(value.action==='shortcut'){
    const event=forwardedKey(JSON.parse(String(value.value)))
    editor.value?.key(event);if(editor.value?.tool)interactive.value=true;void publish();return
  }
  if(value.action==='interact'){editor.value?.command(value);interactive.value=false}
  else {if(['choose','variant','polygon','select'].includes(value.action))interactive.value=true;editor.value?.command(value)}
  void publish()
}
function key(event:KeyboardEvent){
  if(event.defaultPrevented||event.isComposing)return
  if(event.target instanceof HTMLTextAreaElement||event.target instanceof HTMLInputElement)return
  if(shortcutMatches('recording.playPause',event)||shortcutMatches('recording.close',event)){
    if(shortcutMatches('recording.close',event)&&editor.value?.escape()){event.preventDefault();return}
    event.preventDefault();void emitTo('recording','recording-control',shortcutMatches('recording.playPause',event)?'toggle':'close');return
  }
  editor.value?.key(event)
  if(editor.value?.tool)interactive.value=true
}
function resized(){
  const width=innerWidth-4/devicePixelRatio
  scale.value=base.value && base.value.width>0 && width>0 ? width/base.value.width : 1/devicePixelRatio
}
onMounted(async()=>{
  if(!await listeners.add(listen<ToolbarCommand>('recording-annotation-command',event=>command(event.payload))))return
  if(!await listeners.add(listen<number>('recording-annotation-reset',async event=>{generation.value=event.payload;interactive.value=false;await nextTick();void publish()})))return
  const region=await invoke<{width:number;height:number}>('recording_wait')
  if(disposed)return
  const image=document.createElement('canvas');image.width=region.width;image.height=region.height;base.value=image
  resized();window.addEventListener('resize',resized);window.addEventListener('keydown',key)
})
onBeforeUnmount(()=>{disposed=true;clearTimeout(timer);window.removeEventListener('resize',resized);window.removeEventListener('keydown',key)})
</script>
<template>
  <div class="recording-boundary" :class="{interactive}" :data-interactive="interactive">
    <AnnotationEditor v-if="base" :key="generation" ref="editor" :image="base" :crop="crop" :scale="scale" :busy="false" external-toolbar recording @toolbar="publish" @painted="painted"/>
    <span v-if="error" class="draw-error">{{error}}</span>
  </div>
</template>
<style>
html,body,#app{background:transparent!important;overflow:hidden}
.recording-boundary{position:fixed;inset:0;border:calc(2px * v-bind(scale)) solid #f34e62;box-sizing:border-box}
.recording-boundary:not(.interactive) .shape-overlay,.recording-boundary:not(.interactive) .annotation-selected{display:none}
.draw-error{position:absolute;top:5px;left:5px;color:white;background:#a52636;padding:6px}
</style>
