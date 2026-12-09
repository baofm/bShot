<script setup lang="ts">
import { ref, watch } from 'vue'
import { defaultPinShadow, type PinShadow as PinShadowValue } from '../screenshot/pin-shadow'
import PinShadow from './PinShadow.vue'
const props=defineProps<{value:PinShadowValue;disabled?:boolean;live?:boolean}>()
const emit=defineEmits<{change:[value:PinShadowValue]}>()
const draft=ref({...props.value})
watch(()=>props.value,value=>draft.value={...value},{deep:true})
function change(patch:Partial<PinShadowValue>,save=true) {
  draft.value={...draft.value,...patch}
  if(save || props.live)emit('change',{...draft.value})
}
function range(event:Event,key:'size'|'strength') {
  const input=event.target as HTMLInputElement
  if(!input.checkValidity() || !Number.isFinite(input.valueAsNumber))return
  change({[key]:input.valueAsNumber},event.type==='change')
}
</script>
<template>
  <div class="pin-shadow-controls" @keydown.stop>
    <label class="shadow-toggle"><input type="checkbox" aria-label="显示贴图窗口阴影" :checked="draft.enabled" :disabled="disabled" @change="change({enabled:($event.target as HTMLInputElement).checked})"/>显示窗口阴影</label>
    <div class="shadow-preview" aria-hidden="true"><div><PinShadow :value="draft"/>选中</div><div><PinShadow :value="draft" :selected="false"/>未选中</div></div>
    <label class="shadow-range">大小<input type="range" min="1" max="30" step="1" aria-label="贴图阴影大小" :value="draft.size" :disabled="disabled || !draft.enabled" @input="range($event,'size')" @change="range($event,'size')"/><output>{{draft.size}} px</output></label>
    <label class="shadow-range">强度<input type="range" min="1" max="50" step="1" aria-label="贴图阴影强度" :value="draft.strength" :disabled="disabled || !draft.enabled" @input="range($event,'strength')" @change="range($event,'strength')"/><output>{{draft.strength}}</output></label>
    <div class="shadow-color"><label>选中颜色<input type="color" aria-label="贴图阴影颜色" :value="draft.color" :disabled="disabled || !draft.enabled" @input="change({color:($event.target as HTMLInputElement).value},false)" @change="change({color:($event.target as HTMLInputElement).value})"/></label><button type="button" :disabled="disabled" @click="change(defaultPinShadow())">恢复默认</button></div>
    <small>未选中时显示白色阴影，复制和保存不带窗口阴影。</small>
  </div>
</template>
<style scoped>
.pin-shadow-controls{min-width:220px;max-width:340px;font-size:12px;color:inherit}
.shadow-toggle{display:flex;gap:7px;align-items:center}.shadow-toggle input{margin:0;accent-color:#3388ff}
.shadow-preview{display:grid;grid-template-columns:1fr 1fr;gap:24px;margin:12px 0;background:#344050;border-radius:6px;padding:26px 20px;overflow:hidden}.shadow-preview>div{position:relative;background:#fff;color:#526070;padding:15px 5px;text-align:center;font-size:12px}
.shadow-range{display:flex;align-items:center;gap:10px}.shadow-range+.shadow-range{margin-top:8px}.shadow-range input{min-width:80px;flex:1;width:110px;accent-color:#3388ff}.shadow-range output{width:3.5em;text-align:right;font-variant-numeric:tabular-nums;white-space:nowrap}
.shadow-color{display:flex;justify-content:space-between;align-items:center;gap:15px;margin-top:10px}.shadow-color label{display:flex;align-items:center;gap:10px}.shadow-color input{width:34px;height:24px;padding:0;border:1px solid #8885;background:transparent;border-radius:3px;cursor:pointer}
.shadow-color button{border:1px solid #8885;background:transparent;color:inherit;border-radius:4px;padding:4px 8px;font:inherit;cursor:pointer}
small{display:block;max-width:260px;font-size:11px;line-height:1.6;opacity:.65;margin-top:9px}input:disabled,button:disabled{opacity:.4;cursor:default}
</style>
