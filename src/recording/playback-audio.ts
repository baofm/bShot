import { invoke } from '../api/invoke'

const RATE=48000,CHANNELS=2,SECONDS=16
interface Clip {element:HTMLAudioElement;url:string;ready:boolean;starting:boolean}
// IEEE float WAV lets the media element preserve pitch at every editor speed.
// Sixteen-second windows overlap by one second so the next preloaded element
// can start at the current media time before the previous element stops.
function wav(bytes:ArrayBuffer){
  const header=new ArrayBuffer(44),view=new DataView(header)
  const text=(offset:number,value:string)=>Array.from(value).forEach((c,i)=>view.setUint8(offset+i,c.charCodeAt(0)))
  text(0,'RIFF');view.setUint32(4,36+bytes.byteLength,true);text(8,'WAVE');text(12,'fmt ')
  view.setUint32(16,16,true);view.setUint16(20,3,true);view.setUint16(22,CHANNELS,true)
  view.setUint32(24,RATE,true);view.setUint32(28,RATE*CHANNELS*4,true);view.setUint16(32,CHANNELS*4,true);view.setUint16(34,32,true)
  text(36,'data');view.setUint32(40,bytes.byteLength,true)
  return new Blob([header,bytes],{type:'audio/wav'})
}
export class PlaybackAudio {
  private clips=new Map<number,Clip>()
  private pending=new Set<number>()
  private wanted=new Set<number>()
  private active:Clip|undefined
  private generation=0
  private running=0
  private disposed=false
  private identity:{id:string;epoch:number;duration:number}|undefined
  private changed:()=>void
  private failed:(error:unknown)=>void
  constructor(changed:()=>void,failed:(error:unknown)=>void){this.changed=changed;this.failed=failed}
  configure(id:string,epoch:number,duration:number){
    if(this.identity&&(this.identity.id!==id||this.identity.epoch!==epoch))this.reset()
    this.identity={id,epoch,duration}
  }
  private close(clip:Clip){clip.element.pause();clip.element.removeAttribute('src');clip.element.load();clip.element.remove();URL.revokeObjectURL(clip.url)}
  private reset(){this.generation++;this.pause();for(const clip of this.clips.values())this.close(clip);this.clips.clear();this.pending.clear();this.wanted.clear()}
  private plan(time:number){
    if(!this.identity||this.disposed)return
    const index=Math.floor(Math.min(time,Math.max(0,this.identity.duration-.0001))/SECONDS)
    this.wanted=new Set([index,...((index+1)*SECONDS<this.identity.duration?[index+1]:[])])
    for(const [key,clip] of this.clips)if(!this.wanted.has(key)&&clip!==this.active){this.close(clip);this.clips.delete(key)}
    this.pump()
  }
  private pump(){
    if(this.disposed)return
    while(this.running<2){
      const index=Array.from(this.wanted).find(key=>!this.clips.has(key)&&!this.pending.has(key))
      if(index===undefined)return
      void this.load(index)
    }
  }
  private async load(index:number){
    const identity=this.identity!,generation=this.generation;this.pending.add(index);this.running++
    try{
      const bytes=await invoke<ArrayBuffer>('recording_audio_chunk',{id:identity.id,epoch:identity.epoch,index})
      if(this.disposed||generation!==this.generation||!this.wanted.has(index))return
      const url=URL.createObjectURL(wav(bytes)),element=new Audio()
      element.preload='auto';element.preservesPitch=true;element.className='recording-audio';element.hidden=true;element.dataset.chunk=String(index)
      const clip={element,url,ready:false,starting:false};this.clips.set(index,clip)
      element.oncanplay=()=>{if(this.disposed||generation!==this.generation||this.clips.get(index)!==clip)return;clip.ready=true;this.changed()}
      element.onerror=()=>{if(!this.disposed&&generation===this.generation&&this.clips.get(index)===clip){this.clips.delete(index);this.close(clip);this.wanted.clear();this.failed('录屏声音无法播放')}}
      document.body.append(element);element.src=url;element.load()
    }catch(error){if(!this.disposed&&generation===this.generation){this.wanted.clear();this.failed(error)}}
    finally{this.running--;if(generation===this.generation)this.pending.delete(index);this.pump()}
  }
  ready(time:number){
    this.plan(time)
    const index=Math.floor(Math.min(time,Math.max(0,(this.identity?.duration??0)-.0001))/SECONDS)
    return !!this.clips.get(index)?.ready
  }
  sync(time:number,playing:boolean,speed:number){
    this.plan(time)
    if(!playing){this.pause();return}
    const index=Math.floor(Math.min(time,Math.max(0,(this.identity?.duration??0)-.0001))/SECONDS),clip=this.clips.get(index)
    if(!clip?.ready){this.pause();return}
    const local=time-index*SECONDS
    clip.element.playbackRate=speed
    if(clip!==this.active||Math.abs(clip.element.currentTime-local)>.1)clip.element.currentTime=local
    if(clip===this.active&&!clip.element.paused)return
    if(clip.starting)return
    const previous=this.active;this.active=clip;clip.starting=true
    void clip.element.play().then(()=>{
      if(this.active!==clip||this.disposed)clip.element.pause()
      if(previous&&previous!==clip&&previous!==this.active)previous.element.pause()
    }).catch(error=>{if(!this.disposed&&this.active===clip)this.failed(String(error))}).finally(()=>clip.starting=false)
  }
  pause(){for(const clip of this.clips.values())clip.element.pause();this.active=undefined}
  dispose(){this.disposed=true;this.reset()}
}
