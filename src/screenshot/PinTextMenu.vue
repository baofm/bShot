<script setup lang="ts">
import { Copy, Languages, X } from '@lucide/vue'
import { colors, markLabels, type SelectionMenu } from './pinText'
import type { ToolbarCommand } from './toolbar'
defineProps<{ state: SelectionMenu }>()
const emit = defineEmits<{ command: [value: ToolbarCommand] }>()
</script>
<template>
  <div class="selection-menu" role="toolbar" aria-label="划词菜单">
    <div v-if="state.mark" class="swatches" aria-label="标记颜色">
      <button v-for="color in colors" :key="color" :aria-label="'标记颜色 '+color" :aria-pressed="state.color===color" :style="{background:color}" @click="emit('command',{action:'selectionColor',value:color})" />
    </div>
    <div class="actions">
      <button @click="emit('command',{action:'selectionCopy'})"><Copy :size="18"/>复制</button>
      <button title="翻译选中文字" @click="emit('command',{action:'selectionTranslate'})"><Languages :size="18"/>翻译</button>
      <button v-for="(label,mark) in markLabels" :key="mark" :aria-pressed="state.mark===mark" @click="emit('command',{action:'selectionMark',value:mark})">
        <svg aria-hidden="true" viewBox="0 0 20 20" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.6">
          <rect v-if="mark==='highlight'" x="1" y="1" width="18" height="18" rx="2" fill="currentColor" stroke="none"/>
          <path d="m4 15 6-12 6 12 M7 10h6" :stroke="mark==='highlight' ? '#292c31' : 'currentColor'"/>
          <path v-if="mark==='wave'" d="M1 17q2-3 4 0t4 0t4 0t4 0"/>
          <path v-else-if="mark==='underline'" d="M1 18h18"/>
          <path v-else-if="mark==='strike'" d="M1 11h18"/>
        </svg>
        {{ label }}
      </button>
      <button class="dismiss" title="关闭" aria-label="关闭划词菜单" @click="emit('command',{action:'selectionClose'})"><X :size="12"/></button>
    </div>
  </div>
</template>
<style scoped>
.selection-menu { color:#f2f3f6; width:max-content; user-select:none; }
.actions,.swatches { display:flex; gap:2px; border:1px solid #ffffff24; border-radius:8px; background:#292c31; padding:5px; }
.actions { position:relative; padding-right:13px; border-radius:11px; }
.actions button { display:grid; gap:6px; place-items:center; min-width:48px; padding:5px 4px; border-radius:6px; font-size:12px; }
.actions button:hover,.actions button[aria-pressed=true] { background:#ffffff21; }
.actions .dismiss { position:absolute; top:2px; right:2px; min-width:0; padding:1px; }
.swatches { width:max-content; margin-bottom:3px; gap:6px; border-radius:16px; }
.swatches button { width:19px; height:19px; border-radius:50%; }
.swatches button[aria-pressed=true] { outline:1px solid white; outline-offset:1px; }
</style>
