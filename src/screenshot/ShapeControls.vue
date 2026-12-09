<script setup lang="ts">
import { computed } from 'vue'
import { bounds, hasCorners, type Annotation } from './canvas'
import { arrowMiddle } from './arrow'
import { resizeHandles, type ResizeHandle, type ShapeControl } from './shapeTransform'

const props = defineProps<{ item: Annotation; scale: number }>()
const emit = defineEmits<{ start: [event: PointerEvent, control: ShapeControl]; straighten: [] }>()
const box = computed(() => bounds(props.item))
const corners = resizeHandles.filter(([,x,y]) => x && y)
const px = (value: number) => value * props.scale + 'px'
function handlePosition([,x,y]: ResizeHandle) { return { left: (x+1)*50+'%', top: (y+1)*50+'%' } }
function radiusPosition([,x,y]: ResizeHandle) {
  const inset = (props.item.cornerRadius ?? 0)*props.scale+9
  const offsetX = Math.min(box.value.w*props.scale/2,inset), offsetY = Math.min(box.value.h*props.scale/2,inset)
  return { left: x < 0 ? offsetX+'px' : `calc(100% - ${offsetX}px)`, top: y < 0 ? offsetY+'px' : `calc(100% - ${offsetY}px)` }
}
function resizeCursor([,x,y]: ResizeHandle) {
  const direction = Math.atan2(y,x) + (props.item.rotation ?? 0)*Math.PI/180
  return ['ew-resize','nwse-resize','ns-resize','nesw-resize'][(Math.round(direction/(Math.PI/4))+8)%4]
}
</script>
<template>
  <template v-if="item.kind === 'polyline'">
    <button v-for="([x,y],index) in item.points" :key="index" class="shape-handle vertex" :aria-label="`顶点 ${index+1}`"
      :style="{left:px(item.x+x),top:px(item.y+y)}" @pointerdown.stop="emit('start',$event,{kind:'vertex',index})" />
  </template>
  <template v-else-if="item.kind === 'arrow'">
    <button v-for="handle in (['start','end'] as const)" :key="handle" class="shape-handle vertex" :aria-label="handle === 'start' ? '箭尾端点' : '箭尖端点'"
      :style="{left:px(item.x + (handle === 'end' ? item.w : 0)),top:px(item.y + (handle === 'end' ? item.h : 0))}" @pointerdown.stop="emit('start',$event,{kind:'arrow',handle})" />
    <button class="shape-handle bend" aria-label="弯曲箭头" title="拖动弯曲，右键恢复直线" :style="{left:px(arrowMiddle(item)[0]),top:px(arrowMiddle(item)[1])}"
      @pointerdown.stop="emit('start',$event,{kind:'arrow',handle:'bend'})" @contextmenu.prevent.stop="emit('straighten')" />
  </template>
  <div v-else-if="item.kind === 'text'" class="shape-frame text-frame annotation-selected" :style="{left:px(box.x),top:px(box.y),width:px(box.w),height:px(box.h),transform:`rotate(${item.rotation ?? 0}deg)`}" >
    <div v-for="side in ['top','right','bottom','left']" :key="side" :class="['rotation-rim',side]" title="移动文字，Shift 约束方向" @pointerdown.stop="emit('start',$event,{kind:'text',handle:'move'})" />
    <button class="shape-handle text-rotate" aria-label="旋转文字" title="旋转文字，Shift 每 45° 吸附" @pointerdown.stop="emit('start',$event,{kind:'rotate'})">↻</button>
    <button class="shape-handle text-pointer" aria-label="文字指向箭头" title="添加或隐藏指向箭头" @pointerdown.stop="emit('start',$event,{kind:'text',handle:'pointer'})">↙</button>
    <button class="shape-handle text-scale" aria-label="缩放文字" title="等比缩放文字" @pointerdown.stop="emit('start',$event,{kind:'text',handle:'scale'})">⤡</button>
    <button v-if="item.textPointer" class="shape-handle vertex" aria-label="文字箭头尖端" title="拖回文字框隐藏箭头" :style="{left:px(item.textPointer[0]),top:px(item.textPointer[1])}" @pointerdown.stop="emit('start',$event,{kind:'text',handle:'tip'})" />
  </div>
  <div v-else class="shape-frame annotation-selected" :style="{left:px(box.x),top:px(box.y),width:px(box.w),height:px(box.h),transform:`rotate(${item.rotation ?? 0}deg)`}" >
    <div v-for="side in ['top','right','bottom','left']" :key="side" :class="['rotation-rim',side]" title="拖动旋转，Shift 每 15° 吸附" @pointerdown.stop="emit('start',$event,{kind:'rotate'})" />
    <button v-for="handle in resizeHandles" :key="handle[0]" class="shape-handle resize" :data-side="handle[0]" :aria-label="`缩放图形 ${handle[0]}`"
      :style="{...handlePosition(handle),cursor:resizeCursor(handle)}" @pointerdown.stop="emit('start',$event,{kind:'resize',handle})" />
    <button v-for="handle in hasCorners(item.kind) ? corners : []" :key="'radius'+handle[0]" class="shape-handle radius-handle" aria-label="拖动调整圆角"
      :style="radiusPosition(handle)" @pointerdown.stop="emit('start',$event,{kind:'radius',handle})" />
  </div>
</template>
<style scoped>
.shape-frame { position:absolute; pointer-events:none; }
.text-frame { outline:1px dashed #2686ff; }
.text-frame .rotation-rim { cursor:move; }
.text-frame .shape-handle { width:13px; height:13px; color:#174a7c; font:11px/1 sans-serif; }
.text-rotate { left:0; top:0; cursor:grab; }
.text-pointer { left:0; top:100%; cursor:pointer; }
.text-scale { left:100%; top:100%; cursor:nwse-resize; }
.shape-handle { position:absolute; transform:translate(-50%,-50%); width:9px; height:9px; padding:0; border:1px solid #2686ff; border-radius:1px; background:#fff; pointer-events:auto; touch-action:none; }
.vertex { cursor:move; border-color:#222; }
.bend { border:3px double #222; border-radius:50%; width:13px; height:13px; cursor:move; }
.radius-handle { border-radius:50%; cursor:ew-resize; background:radial-gradient(circle,#2686ff 1.3px,#fff 1.5px); }
.rotation-rim { position:absolute; pointer-events:auto; touch-action:none; cursor:url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24' width='24' height='24'%3E%3Cpath d='M4 11a8 8 0 1 1 2 7M2 6l2 6 6-2' fill='none' stroke='white' stroke-width='4'/%3E%3Cpath d='M4 11a8 8 0 1 1 2 7M2 6l2 6 6-2' fill='none' stroke='black' stroke-width='2'/%3E%3C/svg%3E") 12 12, grab; }
.rotation-rim.top,.rotation-rim.bottom { left:-10px; right:-10px; height:10px; }
.rotation-rim.top { bottom:100%; }.rotation-rim.bottom { top:100%; }
.rotation-rim.left,.rotation-rim.right { top:0; bottom:0; width:10px; }
.rotation-rim.left { right:100%; }.rotation-rim.right { left:100%; }
</style>
