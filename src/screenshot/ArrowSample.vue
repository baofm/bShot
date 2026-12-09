<script setup lang="ts">
import { computed } from 'vue'
import { arrowPaths, type ArrowStyle } from './arrow'
const props = defineProps<{ value: ArrowStyle }>()
const paths = computed(() => arrowPaths({x:3,y:9,w:54,h:0,width:1.7,arrowStyle:props.value}))
</script>
<template>
  <svg width="60" height="18" viewBox="0 0 60 18" aria-hidden="true" fill="none" stroke="currentColor" :stroke-width="paths.strokeWidth" stroke-linejoin="round" stroke-linecap="round">
    <path :d="paths.shaft + paths.solid" /><path :d="paths.outline" stroke-width="1" />
    <path :d="paths.filled" fill="currentColor" stroke="none" />
  </svg>
</template>
