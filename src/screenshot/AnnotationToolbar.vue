<script setup lang="ts">
import { computed, nextTick, onMounted, onBeforeUnmount, ref, watch } from 'vue'
import { Square, Circle, MoveUpRight, Pencil, Type, Eraser, ListOrdered, Undo2, Redo2, Copy, Pin, Save, X, Check, ChevronDown, ScanLine, Highlighter, Spline, Flashlight, ListFilter, Hexagon } from '@lucide/vue'
import { arrowStyles, lineStyles, polylineStyles, supportsLine } from './canvas'
import LineSample from './LineSample.vue'
import ArrowSample from './ArrowSample.vue'
import { ScanText, Languages } from '@lucide/vue'
import TextStyles from './TextStyles.vue'
import WatermarkStyles from './WatermarkStyles.vue'
import { Droplet } from '@lucide/vue'
import { hasVariants, toolGroup, toolButtons, toolVariants, type ToolGroup, type VariantGroup, type ToolbarState, type ToolbarCommand } from './toolbar'
import { shortcutTitle } from '../builtin-shortcut-runtime'
const props = defineProps<{ state: ToolbarState; toolbarStyle?: Record<string,string>; recording?: boolean }>()
const emit = defineEmits<{ command: [command: ToolbarCommand]; resize: [size: {width:number;height:number}] }>()
const toolbar = ref<HTMLElement>(), more = ref(false), moreAbove = ref(false)
const watermark = ref<InstanceType<typeof WatermarkStyles>>()
const menu = ref<VariantGroup>()
type Picker = 'arrowStyle' | 'lineStyle'
const openPicker = ref<Picker>(), linesAbove = ref(false)
const group = computed(() => props.recording && props.state.tool && props.state.polygon ? 'geometry' : toolGroup(props.state.tool))
const buttons = computed(() => toolButtons.filter(item => !props.recording || item.id !== 'mosaic'))
const variants = (group: VariantGroup) => props.recording && group === 'geometry' ? [...toolVariants.geometry, 'polygon'] as const : props.recording && group === 'text' ? ['text'] as const : toolVariants[group]
const variant = (group: ToolGroup) => props.recording && props.state.polygon && group === 'geometry' ? 'polygon' : hasVariants(group) ? props.state.variants[group] : group
function choose(group: ToolGroup) { if (variant(group) === 'polygon') send('polygon'); else send('choose', group) }
const styleTool = computed(() => props.state.styleTool)
const styles = computed(() => styleTool.value === 'polyline' ? polylineStyles : lineStyles)
const pickers = computed<Picker[]>(() => styleTool.value === 'arrow' ? ['arrowStyle','lineStyle'] : ['lineStyle'])
watch(styleTool,()=>{ openPicker.value=undefined })
const geometry = computed(() => styleTool.value === 'rect' || styleTool.value === 'ellipse')
const hasColor = computed(() => styleTool.value !== 'spotlight' && !['mosaic','eraser'].includes(toolGroup(styleTool.value) ?? ''))
const shapeModes = ['rect','ellipse'] as const
const variantButtons = {
  rect: { label: '矩形', icon: Square }, ellipse: { label: '椭圆', icon: Circle },
  spotlight: { label: '聚光灯', icon: Flashlight },
  pen: { label: '铅笔', icon: Pencil }, highlighter: { label: '荧光笔', icon: Highlighter },
  arrow: { label: '箭头', icon: MoveUpRight }, polyline: { label: '折线', icon: Spline },
  mosaicBrush: { label: '马赛克画笔', icon: Pencil }, mosaic: { label: '矩形马赛克', icon: Square },
  eraser: { label: '涂抹', icon: Eraser }, eraserRect: { label: '矩形范围', icon: Square },
  text: { label: '文本', icon: Type }, serial: { label: '序号', icon: ListOrdered },
  watermark: { label: '水印', icon: Droplet },
  polygon: { label: '多边形', icon: Hexagon },
}
const palette = ['#ff4545', '#ff9800', '#ffd23f', '#42cf69', '#2789ff', '#a366ff', '#ffffff', '#161616']

function send(action: string, value?: string | number | boolean) { if(props.state.busy)return; menu.value = undefined; more.value=false; openPicker.value=undefined; emit('command',{action,value}) }
function toggleMenu(group: VariantGroup) { if(props.state.watermarkEditing)emit('command',{action:'watermark.cancel'}); openPicker.value=undefined; more.value = false; menu.value = menu.value === group ? undefined : group }
function toggleMore() { if(props.state.watermarkEditing)emit('command',{action:'watermark.cancel'}); openPicker.value=undefined; menu.value = undefined; moreAbove.value = (toolbar.value?.getBoundingClientRect().bottom ?? 0) + 150 > innerHeight; more.value = !more.value }
function togglePicker(kind: Picker, button: HTMLButtonElement) {
  more.value=false; menu.value=undefined
  const count = Object.keys(kind === 'arrowStyle' ? arrowStyles : styles.value).length
  linesAbove.value = button.getBoundingClientRect().bottom + count*25 + 12 > innerHeight
  openPicker.value = openPicker.value === kind ? undefined : kind
  if (openPicker.value) void nextTick(()=>button.parentElement?.querySelector<HTMLButtonElement>('[aria-selected=true]')?.focus({preventScroll:true}))
}
function pickerKey(event: KeyboardEvent, kind: Picker) {
  const root = event.currentTarget as HTMLElement, button = root.querySelector('button')!
  if (event.key === 'Escape') { openPicker.value=undefined; button.focus(); event.preventDefault(); return }
  if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return
  event.preventDefault()
  if (!openPicker.value) { togglePicker(kind,button); return }
  const options=Array.from(root.querySelectorAll<HTMLButtonElement>('[role=option]'))
  const offset=event.key === 'ArrowDown' ? 1 : -1
  options[(options.indexOf(document.activeElement as HTMLButtonElement)+offset+options.length)%options.length]?.focus()
}
function closeMenus() { if (!more.value && !menu.value && !openPicker.value)return false; more.value=false; menu.value=undefined; openPicker.value=undefined; return true }
function escape() { return watermark.value?.escape() || closeMenus() }
function outside(event: PointerEvent) { if (!toolbar.value?.contains(event.target as Node)) closeMenus() }
let observer: ResizeObserver | undefined
onMounted(async()=>{ await nextTick(); observer=new ResizeObserver(()=>{if(toolbar.value)emit('resize',{width:toolbar.value.offsetWidth,height:toolbar.value.offsetHeight})});if(toolbar.value)observer.observe(toolbar.value) })
onMounted(()=>{window.addEventListener('pointerdown',outside,true); window.addEventListener('blur',closeMenus)})
onBeforeUnmount(()=>{observer?.disconnect();window.removeEventListener('pointerdown',outside,true); window.removeEventListener('blur',closeMenus)})
defineExpose({escape})
</script>
<template>
    <div ref="toolbar" class="annotation-toolbar" :class="{inline:state.inline}" :style="toolbarStyle" @pointerdown.stop @pointermove.stop @pointerup.stop @wheel.stop @dblclick.stop @contextmenu.prevent.stop>
      <div class="annotation-primary" role="toolbar" :aria-label="recording ? '录屏工具栏' : '截图工具栏'">
        <slot name="leading" />
        <div v-for="item in buttons" :key="item.id" class="tool-pair" :class="{ active: group === item.id }" @keydown.enter.stop @keydown.space.stop>
          <button :title="variant(item.id) === 'polygon' ? '多边形' : shortcutTitle(item.id !== 'mosaic' && hasVariants(item.id) ? variantButtons[state.variants[item.id]].label : item.title, `annotation.${hasVariants(item.id) && ['highlighter','spotlight','polyline','watermark'].includes(state.variants[item.id]) ? state.variants[item.id] : item.id}`)" :aria-label="item.title" :aria-pressed="group === item.id" :disabled="state.busy" @click="choose(item.id)">
            <svg v-if="item.id === 'mosaic'" width="18" height="18" viewBox="0 0 20 20" aria-hidden="true" fill="currentColor"><path fill-rule="evenodd" d="M1 1h18v18H1zM3 3v5h5V3zm5 5v5h5V8zm5 5v4h4v-4z"/></svg>
            <component v-else :is="variantButtons[variant(item.id)].icon" :size="18" :stroke-width="1.7" />
          </button>
          <button v-if="item.id !== 'mosaic' && hasVariants(item.id)" class="tool-chevron" :title="`更多${item.title}工具`" :aria-label="`更多${item.title}工具`" :aria-expanded="menu === item.id" :disabled="state.busy" @click="toggleMenu(item.id)"><ChevronDown :size="12" /></button>
        </div>
        <i class="separator" /><button :title="shortcutTitle('撤销','annotation.undo')" aria-label="撤销" :disabled="state.busy || !state.undo" @click="send('undo')"><Undo2 :size="18" /></button><button :title="shortcutTitle('重做','annotation.redo')" aria-label="重做" :disabled="state.busy || !state.redo" @click="send('redo')"><Redo2 :size="18" /></button>
        <slot name="trailing" />
        <template v-if="!recording">
        <button v-if="state.inline" :title="shortcutTitle('长截图，请先清除标注','capture.long')" aria-label="长截图" :disabled="state.busy || state.annotated || state.supportsLongScreenshot === false" @click="send('long', false)"><ScanLine :size="18" /></button>
        <button title="识别文字 (OCR)" aria-label="识别文字" :disabled="state.busy" @click="send('output','ocr')"><ScanText :size="18" /></button>
        <button title="识别并翻译文字" aria-label="翻译" :disabled="state.busy" @click="send('output','translate')"><Languages :size="18" /></button>
        <i class="separator" /><button :title="shortcutTitle('贴图','capture.pin')" aria-label="贴图" :disabled="state.busy" @click="send('output', 'pin')"><Pin :size="18" /></button><button :title="shortcutTitle('保存 PNG',`${state.shortcutScope ?? 'capture'}.save`)" aria-label="保存 PNG" :disabled="state.busy" @click="send('output', 'png')"><Save :size="18" /></button><button title="更多操作" aria-label="更多操作" :disabled="state.busy" @click="toggleMore"><ChevronDown :size="16" /></button>
        <button :title="shortcutTitle('取消',state.shortcutScope === 'pin' ? 'pin.close' : 'capture.cancel')" aria-label="取消截图" :disabled="state.busy" @click="send('cancel')"><X :size="19" /></button><button class="annotation-done" :title="shortcutTitle(state.defaultAction === 'pin' ? '完成并贴图' : '完成并复制','capture.finish')" aria-label="完成截图" :disabled="state.busy" @click="send('output', state.defaultAction ?? 'copy')"><Check :size="21" /></button>
        </template>
      </div>
      <div v-if="menu" class="annotation-options" role="group" aria-label="同组工具" @keydown.enter.stop @keydown.space.stop>
        <button v-for="option in variants(menu)" :key="option" :class="{active: variant(menu) === option}" :aria-pressed="variant(menu) === option" :disabled="state.busy" @click="option === 'polygon' ? send('polygon') : send('variant',option)">
          <component :is="variantButtons[option].icon" :size="15" />{{ variantButtons[option].label }}
        </button>
      </div>
      <WatermarkStyles v-else-if="styleTool === 'watermark'" ref="watermark" :style-value="state.watermark" :editing="state.watermarkEditing" :busy="state.busy" :palette="palette" @command="emit('command',$event)" />
      <div v-else-if="toolGroup(styleTool) === 'mosaic'" class="annotation-styles mosaic-styles">
        <button v-for="mode in toolVariants.mosaic" :key="mode" :title="variantButtons[mode].label" :aria-label="variantButtons[mode].label"
          :aria-pressed="styleTool === mode" :class="{active:styleTool === mode}" :disabled="state.busy" @click="send('variant',mode)">
          <svg width="18" height="18" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <path v-if="mode === 'mosaic'" d="M1.5 3.5h17v13h-17z M2 10l5-6m-3 12L14 4m-3 12l7-8" />
            <path v-else d="M2 16C5 10 7 3 9 3c2 0-3 12-1 12s5-8 6-8-1 6 0 7c1 1 2 0 4-2" />
          </svg>
        </button>
        <label title="画笔粗细" :class="{inactive:styleTool === 'mosaic'}"><ListFilter :size="16" /><input type="number" min="1" max="128" :value="state.mosaicBrushWidth" aria-label="马赛克笔宽"
          :disabled="state.busy || styleTool === 'mosaic'" @change="send('mosaicBrushWidth', ($event.target as HTMLInputElement).valueAsNumber)" /></label>
        <i class="separator" />
        <select :value="state.mosaicEffect" aria-label="马赛克效果" :disabled="state.busy" @change="send('mosaicEffect', ($event.target as HTMLSelectElement).value)">
          <option value="pixelate">马赛克</option><option value="blur">模糊</option>
        </select>
        <input type="range" min="1" max="64" :value="state.mosaicStrength" aria-label="马赛克强度" :title="`强度 ${state.mosaicStrength}`" :disabled="state.busy"
          @input="send('previewStrength', ($event.target as HTMLInputElement).valueAsNumber)" @change="send('mosaicStrength', ($event.target as HTMLInputElement).valueAsNumber)" />
      </div>
      <div v-else-if="styleTool && styleTool !== 'spotlight' && styleTool !== 'eraserRect'" class="annotation-styles">
        <TextStyles v-if="styleTool === 'text'" :style-value="state.textStyle" :palette="palette" :busy="state.busy" @command="emit('command',$event)" />
        <template v-if="geometry">
        <button v-for="variant in shapeModes" :key="variant" :aria-label="variantButtons[variant].label" :title="variantButtons[variant].label"
          :aria-pressed="styleTool === variant" :class="{active:styleTool === variant}" :disabled="state.busy" @click="send('variant', variant)">
          <component :is="variantButtons[variant].icon" :size="16" />
        </button>
        <label><input type="checkbox" :checked="state.filled" :disabled="state.busy" @change="send('fill', ($event.target as HTMLInputElement).checked)" />填充</label>
        </template>
        <label v-if="styleTool === 'rect'">圆角<input type="number" min="0" :max="state.maxRadius" :value="state.cornerRadius" aria-label="矩形圆角" :disabled="state.busy" @change="send('radius', ($event.target as HTMLInputElement).valueAsNumber)" /></label>
        <template v-if="supportsLine(styleTool)">
        <div v-for="kind in pickers" :key="kind" class="line-picker" @keydown.stop="pickerKey($event,kind)" @focusout="(openPicker === kind && $event.relatedTarget && !($event.currentTarget as HTMLElement).contains($event.relatedTarget as Node)) && (openPicker=undefined)">
          <button :aria-label="kind === 'arrowStyle' ? '箭头样式' : '线型'" :title="kind === 'arrowStyle' ? arrowStyles[state.arrowStyle] : polylineStyles[state.lineStyle]" aria-haspopup="listbox" :aria-expanded="openPicker === kind" :disabled="state.busy || geometry && state.filled" @click="togglePicker(kind,$event.currentTarget as HTMLButtonElement)">
            <ArrowSample v-if="kind === 'arrowStyle'" :value="state.arrowStyle"/><LineSample v-else :value="state.lineStyle"/><ChevronDown :size="12"/>
          </button>
          <div v-if="openPicker === kind" class="line-options" :class="{above:linesAbove}" role="listbox" :aria-label="kind === 'arrowStyle' ? '箭头样式选项' : '线型选项'">
            <button v-for="(label,id) in (kind === 'arrowStyle' ? arrowStyles : styles)" :key="id" role="option" tabindex="-1" :aria-selected="state[kind] === id" :aria-label="label" :title="label" @click="($event.currentTarget as HTMLElement).closest('.line-picker')?.querySelector('button')?.focus();send(kind,id)">
              <ArrowSample v-if="kind === 'arrowStyle'" :value="id as keyof typeof arrowStyles"/><LineSample v-else :value="id as keyof typeof polylineStyles"/>
            </button>
          </div>
        </div>
        </template>
        <span v-if="styleTool === 'polyline'">单击加点，双击完成</span>
        <label v-if="styleTool === 'serial'">下个序号 <input type="number" min="1" max="99999" :value="state.nextNumber" aria-label="下个序号" @change="send('number', Number(($event.target as HTMLInputElement).value))" /></label>
        <template v-if="hasColor">
        <button v-for="value in palette" :key="value" class="color-swatch" :class="{ chosen: state.color === value }" :style="{ background: value }" :aria-label="`颜色 ${value}`" :disabled="state.busy" @pointerdown.prevent @click="send('color', value)" />
        <input :value="state.color" type="color" title="自定义颜色" aria-label="标注颜色" :disabled="state.busy" @input="send('color', ($event.target as HTMLInputElement).value)" />
        </template>
        <template v-if="styleTool !== 'text'"><i class="separator" /><label>{{ styleTool === 'serial' ? '大小' : '粗细' }} <input :value="state.width" type="range" min="1" max="32" aria-label="标注粗细" :disabled="state.busy || geometry && state.filled" @input="send('width', Number(($event.target as HTMLInputElement).value))" /></label><span>{{ state.width }}</span></template>
        <button v-if="recording && state.annotated" class="clear-drawing" title="清空当前绘制内容" :disabled="state.busy" @click="send('clear')">清空绘制</button>
      </div>
      <div v-if="more" class="annotation-more" :style="moreAbove ? { top: 'auto', bottom: 'calc(100% + 4px)' } : {}"><button @click="send('output', 'copy')"><Copy :size="15" />复制图片</button><button @click="send('output', 'jpeg')"><Save :size="15" />保存 JPEG</button><button v-if="state.inline" :disabled="state.annotated || state.supportsLongScreenshot === false" @click="send('long', true)"><ScanLine :size="15" />横向长截图</button></div>
    </div>
</template>
<style scoped>
.annotation-toolbar button.clear-drawing { width:auto; padding:0 8px; font-size:11px; }
.mosaic-styles label.inactive { opacity:.35; }
.mosaic-styles select { min-width:6em; }
.annotation-toolbar .mosaic-styles input[type=range] { width:95px; }
.annotation-toolbar .mosaic-styles input[type=number] { width:3.5em; }
.line-picker { position:relative; }
.annotation-toolbar .line-picker button { width:auto; height:25px; padding:0 6px; gap:4px; }
.line-picker > button { background:#16191f; }
.line-options { position:absolute; z-index:2; top:calc(100% + 3px); left:0; padding:4px; background:#252a32; border:1px solid #ffffff38; border-radius:5px; }
.line-options.above { top:auto; bottom:calc(100% + 3px); }
.annotation-toolbar .line-options button { display:flex; width:100%; }
.line-options button[aria-selected=true] { background:#3c75bd; }
.tool-pair { display:flex; border-radius:4px; }
.tool-pair.active { background:#3c75bd; }
.annotation-toolbar button.tool-chevron { width:15px; }
.annotation-options { display:flex; flex-wrap:wrap; gap:4px; border-top:1px solid #ffffff25; padding-top:5px; margin-top:4px; }
.annotation-toolbar .annotation-options button { width:auto; gap:6px; padding:0 9px; }
.annotation-styles select, .annotation-styles input[type=number] { color-scheme:dark; color:inherit; background:#303640; border:1px solid #ffffff38; border-radius:3px; font-family:inherit; font-size:12px; }
.annotation-styles input[type=number] { width: 4.5em; }
.annotation-toolbar { color: #e9edf4; font-family: "Segoe UI","Microsoft YaHei",sans-serif; background: #252a32; border: 2px solid #ffffff40; border-radius: 7px; padding: 5px; user-select: none; z-index: 10; width: max-content; max-width: calc(100vw - 16px); }
 .annotation-toolbar.inline { position: fixed; }.annotation-primary,.annotation-styles { display: flex; flex-wrap: wrap; align-items: center; gap: 2px; }.annotation-toolbar button { display: inline-flex; align-items: center; justify-content: center; width: 31px; height: 31px; padding: 0; border: 0; border-radius: 4px; color: inherit; background: transparent; cursor: pointer; }.annotation-toolbar button:hover { background: #ffffff16; }.annotation-toolbar button.active { background: #3c75bd; }.annotation-toolbar button:disabled { opacity: .3; cursor: default; }.annotation-toolbar .annotation-done { color: #70e49b; }.separator { width: 1px; height: 18px; background: #ffffff25; margin: 0 5px; }.annotation-styles { padding: 7px 3px 2px; margin-top: 4px; border-top: 1px solid #ffffff15; gap: 7px; }.annotation-styles .color-swatch { width: 16px; height: 16px; border: 1px solid #fff5; border-radius: 2px; }.color-swatch.chosen { outline: 2px solid #acd4ff; outline-offset: 2px; }.annotation-styles input[type=color] { width: 21px; height: 23px; border: none; padding: 0; background: none; }.annotation-styles label { display: flex; align-items: center; gap: 4px; font-size: 11px; }.annotation-styles input[type=range] { width: 65px; }.annotation-styles span { font-size: 11px; min-width: 21px; }.annotation-more { position: absolute; right: 0; top: 100%; margin-top: 4px; background: #252a32; border: 2px solid #ffffff40; border-radius: 6px; padding: 5px; }.annotation-more button { justify-content: flex-start; gap: 9px; padding: 0 10px; width: 135px; font-size: 12px; }
</style>
