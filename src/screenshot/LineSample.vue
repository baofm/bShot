<script setup lang="ts">
import { dashPatterns, type LineStyle } from './canvas'
defineProps<{ value: LineStyle }>()
</script>
<template>
  <span v-if="value === 'fill'">填充</span>
  <svg v-else viewBox="0 0 66 14" width="62" height="14" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round">
    <path v-if="value === 'wave'" d="M1 7q4 -5 8 0t8 0t8 0t8 0t8 0t8 0t8 0t8 0"/>
    <path v-else d="M1 7h64" :stroke-dasharray="dashPatterns[value].map(n=>n*1.8).join(' ') || undefined"/>
  </svg>
</template>
