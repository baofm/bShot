<script setup lang="ts">
import {computed} from 'vue'
import {pinShadowPaint,type PinShadow} from '../screenshot/pin-shadow'
const props=withDefaults(defineProps<{value:PinShadow;selected?:boolean;scale?:number}>(),{selected:true,scale:1})
const texture=computed(()=>{
  const paint=pinShadowPaint(props.value,props.selected),canvas=document.createElement('canvas')
  canvas.width=canvas.height=paint.width
  const context=canvas.getContext('2d')!
  context.putImageData(new ImageData(paint.data,paint.width,paint.width),0,0)
  return {extent:paint.extent,url:canvas.toDataURL()}
})
const style=computed(()=>{
  const dpi=Number.isFinite(props.scale)&&props.scale>0?props.scale:1
  const extent=texture.value.extent/dpi
  return {inset:`${-extent}px`,borderImageSource:props.value.enabled?`url("${texture.value.url}")`:'none',borderImageSlice:String(texture.value.extent),borderImageWidth:`${extent}px`}
})
</script>
<template>
  <span class="pin-shadow" aria-hidden="true"><span class="pin-shadow-glow" :style="style"/></span>
</template>
<style scoped>
.pin-shadow{position:absolute;inset:0;pointer-events:none}
.pin-shadow-glow{position:absolute;border:0 solid transparent;border-image-repeat:stretch;pointer-events:none}
</style>
