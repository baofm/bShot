<script setup lang="ts">
import {computed,onMounted,ref} from 'vue'
import { invoke } from '../api/invoke'
const props=defineProps<{ids:string[]}>(),emit=defineEmits<{close:[]}>()
interface Source{id:string;width:number;height:number;url:string}
const sources=ref<Source[]>([]),vertical=ref(true),align=ref('center'),gap=ref(0),background=ref('transparent'),busy=ref(true),error=ref('')
const geometry=computed(()=>{
 const cross=Math.max(1,...sources.value.map(s=>vertical.value?s.width:s.height))
 let position=0
 const items=sources.value.map(s=>{const extra=cross-(vertical.value?s.width:s.height),offset=align.value==='center'?Math.floor(extra/2):align.value==='end'?extra:0;const item={...s,x:vertical.value?offset:position,y:vertical.value?position:offset};position+=(vertical.value?s.height:s.width)+(Number(gap.value)||0);return item})
 const main=Math.max(1,position-(Number(gap.value)||0)),width=vertical.value?cross:main,height=vertical.value?main:cross,scale=Math.min(1,520/width,320/height)
 return {items,width,height,scale}
})
const valid=computed(()=>sources.value.length>=2&&Number.isInteger(gap.value)&&gap.value>=0&&gap.value<=200&&geometry.value.width*geometry.value.height<=16000000)
function move(index:number,offset:number){const next=[...sources.value];[next[index],next[index+offset]]=[next[index+offset]!,next[index]!];sources.value=next}
async function create(){
 busy.value=true;error.value=''
 try{await invoke('screenshot_collage',{action:'create',ids:sources.value.map(s=>s.id),layout:{vertical:vertical.value,align:align.value,gap:gap.value,background:background.value}});emit('close')}
 catch(cause){error.value=String(cause)}finally{busy.value=false}
}
onMounted(async()=>{try{sources.value=await invoke('screenshot_collage',{action:'sources',ids:props.ids})}catch(cause){error.value=String(cause)}finally{busy.value=false}})
</script>
<template>
 <div class="collage-overlay"><section class="collage-dialog" role="dialog" aria-modal="true" aria-label="多图拼接">
  <header><h2>多图拼接</h2><button :disabled="busy" @click="emit('close')">关闭</button></header>
  <div class="collage-controls"><label>方向<select v-model="vertical" :disabled="busy"><option :value="true">纵向</option><option :value="false">横向</option></select></label><label>对齐<select v-model="align" :disabled="busy"><option value="start">{{vertical?'左侧':'顶部'}}</option><option value="center">居中</option><option value="end">{{vertical?'右侧':'底部'}}</option></select></label><label>间距<input v-model.number="gap" type="number" min="0" max="200" :disabled="busy"/>px</label><label>背景<select v-model="background" :disabled="busy"><option value="transparent">透明</option><option value="white">白色</option><option value="black">黑色</option></select></label></div>
  <div class="collage-preview"><div :style="{position:'relative',width:geometry.width*geometry.scale+'px',height:geometry.height*geometry.scale+'px',background:background==='transparent'?'transparent':background}"><img v-for="source in geometry.items" :key="source.id" :src="source.url" alt="拼接预览" :style="{position:'absolute',left:source.x*geometry.scale+'px',top:source.y*geometry.scale+'px',width:source.width*geometry.scale+'px',height:source.height*geometry.scale+'px'}"/></div></div>
  <p>输出 {{geometry.width}} × {{geometry.height}} px · 保持原图尺寸，最多 1600 万像素</p>
  <ol class="collage-order"><li v-for="(source,index) in sources" :key="source.id"><img :src="source.url" alt=""/><span>{{index+1}} · {{source.width}} × {{source.height}}</span><button :disabled="busy||index===0" aria-label="前移" @click="move(index,-1)">前移</button><button :disabled="busy||index===sources.length-1" aria-label="后移" @click="move(index,1)">后移</button></li></ol>
  <p v-if="error" role="alert">{{error}}</p><p v-if="!valid&&!busy">请将间距设为 0–200 px，并将输出控制在 1600 万像素以内。</p>
  <footer><span>生成后可继续标注、复制、保存或贴图。</span><button :disabled="busy||!valid" @click="create">{{busy?'正在处理…':'生成并编辑'}}</button></footer>
 </section></div>
</template>
<style scoped>
.collage-overlay{position:fixed;inset:0;background:#0007;z-index:20;display:grid;place-items:center;padding:16px}.collage-dialog{background:var(--surface);border:1px solid var(--line);border-radius:12px;width:min(660px,100%);max-height:100%;overflow:auto;padding:20px}.collage-dialog header,.collage-dialog footer,.collage-controls,.collage-order li{display:flex;align-items:center;gap:10px}.collage-dialog header{justify-content:space-between}.collage-dialog h2{margin:0;font-size:18px}.collage-controls{flex-wrap:wrap;margin:16px 0}.collage-controls label{display:flex;align-items:center;gap:5px;font-size:12px}.collage-controls select,.collage-controls input{color:var(--text);background:var(--surface-raised);border:1px solid var(--line);padding:5px;border-radius:4px}.collage-controls input{width:65px}.collage-preview{display:grid;place-items:center;min-height:100px;overflow:hidden;padding:12px;background:repeating-conic-gradient(#8b8b8b 0% 25%,#a0a0a0 0% 50%) 0/16px 16px}.collage-order{padding:0;max-height:160px;overflow:auto;list-style:none}.collage-order li{padding:5px 0}.collage-order img{width:32px;height:32px;object-fit:contain}.collage-order span{flex:1;font-size:12px}.collage-dialog footer{justify-content:space-between;font-size:12px}.collage-dialog [role=alert]{color:var(--danger)}
</style>
