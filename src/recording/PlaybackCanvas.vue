<script setup lang="ts">
import {onBeforeUnmount,onMounted,ref,watch} from 'vue'
import { invoke } from '../api/invoke'
import {FrameCache,frameAt} from './playback-cache'
import {PlaybackAudio} from './playback-audio'
import {drawEffects,type Edit,type PreviewFrame,type InputEvent} from './playback-effects'
interface Chunk {id:string;epoch:number;start:number;end:number;duration:number;fps:number;region:{width:number;height:number};frames:PreviewFrame[];events:InputEvent[]}
const props=defineProps<{edit:Edit;position:number;playing:boolean;session:string;region:{width:number;height:number};audio?:boolean;muted?:boolean}>()
const emit=defineEmits<{position:[value:number];ended:[];loading:[value:boolean];error:[message:string]}>()
const canvas=ref<HTMLCanvasElement>()
const ratio=Math.min(1,1280/props.region.width,900/props.region.height)
const width=Math.max(1,Math.round(props.region.width*ratio)),height=Math.max(1,Math.round(props.region.height*ratio))
const capacity=Math.max(3,Math.min(40,Math.floor(64*1024*1024/(width*height*4))))
let chunk:Chunk|undefined,loadingChunk=false,chunkRequest=0,disposed=false,failed=false,raf=0,lastNow=0,mediaTime=props.position,reported=props.position,lastReport=0,drawn=-1,drawnTime=props.position,dirty=true,waitingAt=0
const sound=new PlaybackAudio(schedule,fail)
const cache=new FrameCache<ImageBitmap>(capacity,async index=>{
  const current=chunk!
  const bytes=await invoke<ArrayBuffer>('recording_source_frame',{id:current.id,epoch:current.epoch,index})
  return createImageBitmap(new Blob([bytes],{type:'image/jpeg'}),{resizeWidth:width,resizeHeight:height,resizeQuality:'low'})
},schedule,fail)
function fail(error:unknown){failed=true;cache.reset();sound.pause();emit('loading',false);emit('error',String(error));emit('ended')}
async function metadata(time:number){
  if(loadingChunk||disposed)return
  loadingChunk=true;const request=++chunkRequest
  try{
    const next=await invoke<Chunk>('recording_preview_chunk',{time})
    if(disposed||request!==chunkRequest)return
    if(next.id!==props.session)return
    if(chunk&&next.epoch!==chunk.epoch)cache.reset()
    chunk=next;if(props.audio)sound.configure(next.id,next.epoch,next.duration);plan(mediaTime);schedule()
  }catch(error){if(!disposed&&request===chunkRequest)fail(error)}finally{if(request===chunkRequest)loadingChunk=false}
}
function plan(time:number){
  if(!chunk||time<chunk.start||time>chunk.end){void metadata(time);return}
  const frame=frameAt(chunk.frames,time);if(!frame)return
  const first=chunk.frames.indexOf(frame)
  // Keep the current frame and enough future frames to absorb disk/decode jitter.
  cache.plan(chunk.frames.slice(first,first+capacity).map(f=>f.index))
  if(chunk.end<props.edit.end&&chunk.end-time<.75)void metadata(time)
}
function schedule(){if(!disposed&&!failed&&!raf)raf=requestAnimationFrame(tick)}
function tick(now:number){
  raf=0;if(disposed||failed)return
  const delta=lastNow?Math.min(.1,(now-lastNow)/1000):0;lastNow=now
  const target=props.playing?Math.min(props.edit.end,mediaTime+delta*props.edit.speed):mediaTime
  plan(target)
  const audioReady=!props.audio||props.muted||sound.ready(target)
  const frame=chunk&&target>=chunk.start&&target<=chunk.end?frameAt(chunk.frames,target):undefined
  const bitmap=frame&&cache.get(frame.index)
  if(frame&&bitmap&&canvas.value&&(!props.playing||audioReady)){
    mediaTime=target;waitingAt=0;emit('loading',false)
    if(props.audio)sound.sync(mediaTime,props.playing&&!props.muted&&mediaTime<props.edit.end,props.edit.speed)
    const animated=props.playing&&chunk!.events.some(event=>{
      const lifetime=event.kind==='click'?(props.edit.clicks ? .65 : 0):(props.edit.keys&&(!event.plain||props.edit.letters)?1.4:0)
      return lifetime>0&&event.time>=props.edit.start&&event.time<=mediaTime&&event.time>=drawnTime-lifetime
    })
    if(dirty||drawn!==frame.index||animated){
      const ctx=canvas.value.getContext('2d',{alpha:false})!
      ctx.setTransform(1,0,0,1,0,0);ctx.drawImage(bitmap,0,0,width,height)
      ctx.setTransform(width/props.region.width,0,0,height/props.region.height,0,0)
      drawEffects(ctx,frame,chunk!.events,mediaTime,props.edit,props.region.width,props.region.height)
      canvas.value.dataset.frame=String(frame.index)
      drawn=frame.index;drawnTime=mediaTime;dirty=false
    }
    canvas.value.dataset.time=String(mediaTime)
    if(now-lastReport>=80||!props.playing||mediaTime>=props.edit.end){reported=mediaTime;lastReport=now;emit('position',mediaTime)}
    if(props.playing&&mediaTime>=props.edit.end){emit('ended');return}
  }else{
    sound.pause()
    waitingAt||=now;if(drawn<0||now-waitingAt>150)emit('loading',true)
  }
  if(props.playing)schedule()
}
watch(()=>props.position,value=>{
  if(Math.abs(value-reported)<.000001)return
  mediaTime=value;reported=value;lastNow=0;dirty=true;waitingAt=0;failed=false;sound.pause()
  if(chunk&&(value<chunk.start||value>chunk.end)){chunkRequest++;loadingChunk=false;chunk=undefined;cache.reset()}
  schedule()
})
watch(()=>props.playing,value=>{lastNow=0;if(value)failed=false;else sound.pause();schedule()})
watch(()=>props.muted,()=>{sound.pause();schedule()})
watch(()=>props.edit,()=>{mediaTime=Math.max(props.edit.start,Math.min(props.edit.end,mediaTime));dirty=true;schedule()},{deep:true})
onMounted(()=>{emit('loading',true);schedule()})
onBeforeUnmount(()=>{disposed=true;chunkRequest++;cancelAnimationFrame(raf);cache.dispose();sound.dispose();if(canvas.value)canvas.value.width=canvas.value.height=0})
</script>
<template><canvas ref="canvas" class="playback-canvas" :width="width" :height="height" aria-label="录屏回放" role="img"/></template>
<style scoped>
.playback-canvas{width:100%;height:100%;object-fit:contain;display:block}
</style>
