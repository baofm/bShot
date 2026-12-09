<script lang="ts">
import { invoke } from '../api/invoke'
let fontRequest: Promise<string[]> | undefined
</script>
<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import { Bold, Italic } from '@lucide/vue'
import type { TextStyle } from './text'
import type { ToolbarCommand } from './toolbar'
const props = defineProps<{ styleValue: TextStyle; busy: boolean; palette: string[] }>()
const emit = defineEmits<{command: [command: ToolbarCommand]}>()
const fonts = ref<string[]>([])
const options = computed(() => [...new Set([props.styleValue.family, ...fonts.value])].sort((a,b)=>a.localeCompare(b)))
onMounted(async () => {
  try { fonts.value = await (fontRequest ??= invoke<string[]>('screenshot_fonts')) }
  catch { fontRequest = undefined }
})
const panel = ref<'outline' | 'background'>(), above = ref(false)
function show(kind: 'outline' | 'background', event: Event) {
  above.value = (event.currentTarget as HTMLElement).getBoundingClientRect().bottom + 132 > innerHeight
  panel.value = kind
}
function set(key: keyof TextStyle, value: string | number | boolean) {
  emit('command', { action: 'text.' + key, value })
}
function number(key: keyof TextStyle, event: Event) {
  const input = event.target as HTMLInputElement
  if (!input.checkValidity() || !Number.isFinite(input.valueAsNumber)) {
    input.value = String(props.styleValue[key])
    return
  }
  if (event.type === 'input') emit('command', {action:'textPreview.' + key, value:input.valueAsNumber})
  else set(key,input.valueAsNumber)
}
const format = (value: number) => Math.round(value*100)/100
const effects = {outline:'文字描边',background:'文字背景'} as const
</script>
<template>
  <button v-for="(icon,key) in {bold:Bold,italic:Italic}" :key="key" :class="{active:styleValue[key]}" :aria-pressed="styleValue[key]" :aria-label="key==='bold'?'粗体':'斜体'" :title="key==='bold'?'粗体':'斜体'" :disabled="busy" @pointerdown.prevent @click="set(key,!styleValue[key])"><component :is="icon" :size="17" /></button>
  <div v-for="(label,kind) in effects" :key="kind" class="text-effect" @pointerenter="show(kind,$event)" @pointerleave="panel=undefined" @focusin="show(kind,$event)" @focusout="!($event.currentTarget as HTMLElement).contains($event.relatedTarget as Node) && (panel=undefined)" @keydown.esc.stop="panel=undefined">
    <button :aria-label="label" :title="label" :aria-pressed="styleValue[kind]" :class="{active:styleValue[kind]}" :disabled="busy" @pointerdown.prevent @click="set(kind,!styleValue[kind]);show(kind,$event)">
      <svg width="19" height="19" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.6" aria-hidden="true">
        <path v-if="kind==='outline'" d="M2 3h16v4h-5.5v10h-5V7H2z" />
        <rect v-else x="2" y="2" width="16" height="16" rx="3" stroke-dasharray="3 1.5"/>
      </svg>
    </button>
    <div v-if="panel===kind && styleValue[kind]" class="text-popup" :class="{above}" role="group" :aria-label="label+'设置'" @keydown.enter.stop @keydown.space.stop>
      <div class="text-settings">
        <label v-if="kind==='outline'">描边宽度<input type="range" min="0.5" max="32" step="0.5" :value="styleValue.outlineWidth" aria-label="描边宽度" @input="number('outlineWidth',$event)" @change="number('outlineWidth',$event)" /><output>{{ format(styleValue.outlineWidth) }}</output></label>
        <template v-else>
          <label>不透明度<input aria-label="背景不透明度" type="range" min="0" max="100" :value="styleValue.opacity" @input="number('opacity',$event)" @change="number('opacity',$event)" /><output>{{ format(styleValue.opacity) }}%</output></label>
          <label>圆角<input aria-label="背景圆角" type="range" min="0" max="128" :value="styleValue.radius" @input="number('radius',$event)" @change="number('radius',$event)" /><output>{{ format(styleValue.radius) }}</output></label>
          <label>内边距<input aria-label="背景内边距" type="range" min="0" max="128" :value="styleValue.padding" @input="number('padding',$event)" @change="number('padding',$event)" /><output>{{ format(styleValue.padding) }}</output></label>
        </template>
        <div class="effect-palette">
          <input type="color" :aria-label="kind==='outline'?'描边颜色':'背景颜色'" :value="kind==='outline'?styleValue.outlineColor:styleValue.backgroundColor" @input="set(kind==='outline'?'outlineColor':'backgroundColor',($event.target as HTMLInputElement).value)" />
          <button v-for="color in palette" :key="color" :aria-label="label+'颜色 '+color" :title="color"
            :style="{background:color}" :aria-pressed="color===(kind==='outline'?styleValue.outlineColor:styleValue.backgroundColor)"
            @pointerdown.prevent @click="set(kind==='outline'?'outlineColor':'backgroundColor',color)" />
        </div>
      </div>
    </div>
  </div>
  <select aria-label="文字字体" title="字体" :value="styleValue.family" :disabled="busy" @change="set('family',($event.target as HTMLSelectElement).value)">
    <option v-for="name in options" :key="name" :value="name">{{ name==='Microsoft YaHei'?'微软雅黑':name }}</option>
  </select>
  <input aria-label="文字字号" title="字号" type="number" min="4" max="384" step="any" list="annotation-font-sizes" :value="styleValue.size" :disabled="busy" @change="number('size',$event)" />
  <datalist id="annotation-font-sizes"><option v-for="size in [8,10,12,14,16,18,20,24,28,32,36,48,64,72,96]" :key="size" :value="size" /></datalist>
</template>
<style scoped>
.text-effect { position:relative; }
.text-effect button,button[aria-label=粗体],button[aria-label=斜体] { width:26px; height:26px; }
.text-settings label { display:grid; grid-template-columns:4em 110px 3em; align-items:center; font-size:12px; }
.text-settings input[type=range] { width:110px; }
.text-settings output { text-align:right; font-variant-numeric:tabular-nums; }
.effect-palette { display:flex; align-items:center; gap:6px; border-top:1px solid #ffffff25; padding-top:6px; }
.effect-palette button { width:16px; height:16px; border:1px solid #ffffff60; border-radius:50%; }
.effect-palette button[aria-pressed=true] { outline:1px solid #acd4ff; outline-offset:1px; }
.effect-palette input { width:22px; height:22px; border:0; padding:0; background:none; }
select,input[type=number] { color-scheme:dark; color:inherit; background:#303640; border:1px solid #ffffff38; border-radius:3px; font-family:inherit; font-size:12px; }
select { width:105px; }
input[type=number] { width:4.5em; }
.text-popup { position:absolute; top:100%; left:-8px; z-index:3; padding-top:4px; }
.text-popup.above { top:auto; bottom:100%; padding:0 0 4px; }
.text-settings { display:grid; gap:6px; width:max-content; padding:8px; border:1px solid #ffffff38; border-radius:5px; background:#252a32; }
</style>
