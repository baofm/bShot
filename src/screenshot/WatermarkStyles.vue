<script lang="ts">
import { invoke } from '../api/invoke'
let fontRequest: Promise<string[]> | undefined
</script>
<script setup lang="ts">
import { computed, nextTick, onMounted, ref, watch } from 'vue'
import { Droplet, Trash2, TypeOutline } from '@lucide/vue'
import { loadWatermarkPreferences, saveWatermarkPreferences, watermarkPositions, watermarkTimeFormats, type WatermarkStyle, type WatermarkTimeFormat } from './watermark'
import { isMac, isApplyShortcut } from '../platform'
import type { ToolbarCommand } from './toolbar'
const props = defineProps<{ styleValue: WatermarkStyle; editing: boolean; busy: boolean; palette: string[] }>()
const emit = defineEmits<{ command: [value: ToolbarCommand] }>()
const fonts = ref<string[]>([]), panel = ref(false), above = ref(false), draft = ref(''), field = ref<HTMLTextAreaElement>()
const timeFormat = ref(loadWatermarkPreferences().timeFormat)
const options = computed(() => [...new Set([props.styleValue.family,...fonts.value])].sort((a,b)=>a.localeCompare(b)))
onMounted(async()=>{ try { fonts.value = await (fontRequest ??= invoke<string[]>('screenshot_fonts')) } catch { fontRequest=undefined } })
watch(()=>props.editing, async editing=>{
  panel.value=false
  if (editing) { draft.value=props.styleValue.content; await nextTick(); field.value?.focus({preventScroll:true}) }
}, {immediate:true})
function send(action: string, value?: ToolbarCommand['value']) { emit('command',{action:'watermark.'+action,value}) }
function applyKey(event: KeyboardEvent) {
  if (!isApplyShortcut(event)) return
  event.preventDefault()
  send('apply')
}
function preview() { send('preview',draft.value) }
function insertTime() {
  const input=field.value
  if (!input) return
  const start=input.selectionStart, end=input.selectionEnd, value=watermarkTimeFormats[timeFormat.value].value
  if (draft.value.length-(end-start)+value.length>1024) return
  draft.value=draft.value.slice(0,start)+value+draft.value.slice(end); preview()
  void nextTick(()=>{input.focus();input.setSelectionRange(start+value.length,start+value.length)})
}
function format(event: Event) {
  timeFormat.value=(event.target as HTMLSelectElement).value as WatermarkTimeFormat
  saveWatermarkPreferences({timeFormat:timeFormat.value}); insertTime()
}
function show(event: Event) {
  if (props.editing || props.busy) return
  above.value=(event.currentTarget as HTMLElement).getBoundingClientRect().bottom+170>innerHeight
  panel.value=true
}
function number(key: 'opacity' | 'size' | 'spacing', event: Event) {
  const input=event.target as HTMLInputElement
  if (input.checkValidity() && Number.isFinite(input.valueAsNumber)) send((event.type==='input'?'stylePreview.':'style.')+key,input.valueAsNumber)
  else input.value=String(props.styleValue[key])
}
function escape() {
  if (props.editing) { send('cancel'); return true }
  if (panel.value) { panel.value=false; return true }
  return false
}
defineExpose({escape})
</script>
<template>
  <div class="watermark-tools" @keydown.esc.stop.prevent="escape">
    <div class="watermark-row">
      <button class="watermark-content" aria-label="输入水印内容" :title="styleValue.content || '输入水印内容'" :disabled="busy || editing" @click="send('begin')">{{ styleValue.content.replace(/\n/g,' / ') || '输入水印内容…' }}</button>
      <select aria-label="水印位置" :value="styleValue.position" :disabled="busy || editing" @change="send('style.position',($event.target as HTMLSelectElement).value)"><option v-for="(label,value) in watermarkPositions" :key="value" :value="value">{{ label }}</option></select>
      <div class="watermark-effect" @pointerenter="show" @pointerleave="panel=false" @focusout="!($event.currentTarget as HTMLElement).contains($event.relatedTarget as Node) && (panel=false)">
        <button aria-label="水印样式" title="透明度、大小、间距和颜色" :aria-expanded="panel" :disabled="busy || editing" @click="show"><Droplet :size="17" /></button>
        <div v-if="panel" class="watermark-popup" :class="{above}" role="group" aria-label="水印样式设置" @keydown.enter.stop @keydown.space.stop>
          <div class="watermark-settings">
            <label>不透明度<input aria-label="水印不透明度" type="range" min="10" max="100" :value="styleValue.opacity" @input="number('opacity',$event)" @change="number('opacity',$event)"/><output>{{styleValue.opacity}}%</output></label>
            <label>大小<input aria-label="水印大小" type="range" min="8" max="80" :value="styleValue.size" @input="number('size',$event)" @change="number('size',$event)"/><output>{{styleValue.size}}</output></label>
            <label v-if="styleValue.position==='tile'">间距<input aria-label="水印间距" type="range" min="0" max="100" :value="styleValue.spacing" @input="number('spacing',$event)" @change="number('spacing',$event)"/><output>{{styleValue.spacing}}</output></label>
            <div class="watermark-colors"><input type="color" aria-label="水印颜色" :value="styleValue.color" @input="send('style.color',($event.target as HTMLInputElement).value)"/><button v-for="color in palette" :key="color" :aria-label="'水印颜色 '+color" :style="{background:color}" :aria-pressed="color===styleValue.color" @pointerdown.prevent @click="send('style.color',color)"/></div>
          </div>
        </div>
      </div>
      <button aria-label="水印描边" title="自动使用对比色描边" :aria-pressed="styleValue.outline" :class="{active:styleValue.outline}" :disabled="busy || editing" @click="send('style.outline',!styleValue.outline)"><TypeOutline :size="17"/></button>
      <select aria-label="水印字体" :value="styleValue.family" :disabled="busy || editing" @change="send('style.family',($event.target as HTMLSelectElement).value)"><option v-for="name in options" :key="name" :value="name">{{name==='Microsoft YaHei'?'微软雅黑':name}}</option></select>
      <button aria-label="清除水印" title="清除水印及记忆的文字" :disabled="busy || editing || !styleValue.content" @click="send('clear')"><Trash2 :size="16"/></button>
    </div>
    <div v-if="editing" class="watermark-editor" role="group" aria-label="编辑水印内容" @keydown.stop>
      <textarea ref="field" v-model="draft" aria-label="水印内容" placeholder="输入水印文字，Enter 换行" maxlength="1024" :disabled="busy" @input="preview" @keydown.esc.stop.prevent="send('cancel')" @keydown.enter="applyKey"/>
      <div class="watermark-editor-actions"><button :disabled="busy" @pointerdown.prevent @click="insertTime">插入时间</button><select aria-label="水印时间格式" :value="timeFormat" :disabled="busy" @change="format"><option v-for="(value,id) in watermarkTimeFormats" :key="id" :value="id">{{value.label}}</option></select><span class="watermark-hint">实时预览 · {{ isMac ? '⌘↩' : 'Ctrl+Enter' }} 应用</span><button :disabled="busy" @click="send('cancel')">取消</button><button class="apply" :disabled="busy" @click="send('apply')">应用</button></div>
    </div>
  </div>
</template>
<style scoped>
.watermark-tools{margin-top:4px;border-top:1px solid #ffffff20;padding:6px 3px 2px;font-size:12px}
.watermark-row{display:flex;align-items:center;gap:7px;flex-wrap:wrap}
button{display:inline-flex;align-items:center;justify-content:center;height:27px;min-width:27px;border:0;border-radius:4px;background:transparent;color:inherit;cursor:pointer;padding:0 5px;font:inherit}
button:hover{background:#ffffff16}button.active,.apply{background:#3c75bd}button:disabled{opacity:.35;cursor:default}
.watermark-content{width:154px;display:block;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;text-align:left;background:#16191f;padding:0 8px}
select{max-width:116px;color-scheme:dark;color:inherit;background:#303640;border:1px solid #ffffff38;border-radius:3px;font:inherit;height:25px}
.watermark-effect{position:relative}.watermark-popup{position:absolute;left:-120px;top:100%;padding-top:4px;z-index:4}.watermark-popup.above{top:auto;bottom:100%;padding:0 0 4px}
.watermark-settings{display:grid;gap:9px;padding:10px;border:1px solid #ffffff38;border-radius:5px;background:#252a32;width:max-content}
.watermark-settings label{display:grid;grid-template-columns:4em 120px 3em;align-items:center}.watermark-settings input[type=range]{width:120px}.watermark-settings output{text-align:right}
.watermark-colors{display:flex;gap:7px;align-items:center;border-top:1px solid #ffffff25;padding-top:7px}.watermark-colors button{width:16px;height:16px;min-width:16px;border:1px solid #ffffff60;border-radius:50%}.watermark-colors button[aria-pressed=true]{outline:1px solid #acd4ff;outline-offset:1px}.watermark-colors input{width:24px;height:24px;padding:0;border:0;background:none}
.watermark-editor{margin-top:7px;width:100%}.watermark-editor textarea{box-sizing:border-box;display:block;width:100%;height:104px;resize:none;padding:9px;border:1px solid #ffffff38;border-radius:4px;background:#16191f;color:#e9edf4;font:13px/1.5 'Segoe UI','Microsoft YaHei',sans-serif;user-select:text}
.watermark-editor-actions{display:flex;gap:6px;align-items:center;margin-top:6px}.watermark-hint{flex:1;color:#aeb6c2;font-size:11px}.watermark-editor-actions button{padding:0 9px}
</style>
