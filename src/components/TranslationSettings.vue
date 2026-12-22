<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import { invoke } from '../api/invoke'

import { type TranslationSettings as Settings } from '../translation/settings'
import { listen, type UnlistenFn } from '@tauri-apps/api/event'
const settings = ref<Settings>(), busy = ref(false), error = ref(''), message = ref('')
const active = computed(() => settings.value?.plugins.find(plugin => plugin.id === settings.value?.defaultEngine))
async function run(command: string, args: Record<string, unknown> = {}, success = '') {
  busy.value = true; error.value = ''; message.value = ''
  try { settings.value = await invoke<Settings>(command, args); message.value = success }
  catch (reason) { error.value = String(reason) }
  finally { busy.value = false }
}
function select(event: Event) {
  const id = (event.target as HTMLSelectElement).value || null
  void run('save_translation_settings', { settings: { defaultEngine: id } }, id ? '默认翻译插件已更新' : '翻译已停用')
}
async function openSettings(id: string) {
  busy.value = true; error.value = ''
  try { await invoke('open_translation_plugin_settings', { id }) }
  catch (reason) { error.value = String(reason) }
  finally { busy.value = false }
}
let disposed = false, stop: UnlistenFn | undefined
onMounted(async () => {
  stop = await listen<Settings>('translation-settings-changed', event => { settings.value = event.payload })
  if (disposed) { stop(); return }
  void run('get_translation_settings')
})
onBeforeUnmount(() => { disposed = true; stop?.() })
</script>

<template>
  <div class="translation-settings">
    <div class="page-heading"><div><h1>翻译设置</h1><p>已附带“在线翻译”插件，在插件窗口中切换 Google、百度、有道。</p></div></div>
    <section class="translation-card">
      <label for="translation-default-engine">默认翻译插件</label>
      <select id="translation-default-engine" aria-label="默认翻译插件" :value="settings?.defaultEngine ?? ''" :disabled="busy || !settings" @change="select">
        <option value="">不启用翻译</option>
        <option v-if="settings?.defaultEngine && !active" :value="settings.defaultEngine" disabled>当前插件已缺失</option>
        <option v-for="plugin in settings?.plugins" :key="plugin.id" :value="plugin.id" :disabled="!!plugin.error || !plugin.ready">{{ plugin.name }}{{ plugin.error ? '（不可用）' : !plugin.ready ? '（未配置）' : '' }}</option>
      </select>
      <p>用于新打开的翻译窗口。窗口界面由所选插件提供；服务商与凭据在插件的“设置”中配置。选择后立即生效。</p>
      <p v-if="active && !active.error">{{ active.offline ? '此插件声明在本机离线翻译。' : '翻译时仅向所选插件发送文字，该插件需要联网。' }}</p>
      <p v-if="settings?.defaultEngine && (!active || active.error)" class="error" role="alert">当前插件不可用，请重新安装或选择其他插件。</p>
      <p v-else-if="active && !active.ready" class="error" role="alert">当前插件配置不完整，请先打开插件设置填写必填项，或选择其他插件。</p>
    </section>
    <section class="translation-card">
      <div class="translation-heading"><h2>已安装插件</h2><button class="button" :disabled="busy" @click="run('install_translation_plugin')">安装插件…</button></div>
      <p>解压插件包后，选择插件文件夹。安装后在上方选择插件即可使用；请仅安装信任来源的插件。</p>
      <p v-if="settings && !settings.plugins.length" class="empty">尚未安装翻译插件。</p>
      <article v-for="plugin in settings?.plugins" :key="plugin.id">
        <div><strong>{{ plugin.name }}</strong><span v-if="plugin.version"> v{{ plugin.version }}</span><span v-if="plugin.builtin" class="builtin-badge">内置</span>
          <p>{{ plugin.offline ? '离线翻译' : '在线翻译' }} · {{ plugin.ready ? '配置完整' : '未配置' }}</p>
          <p v-if="plugin.error" class="error" role="alert">{{ plugin.error }}</p>
        </div>
        <div class="plugin-actions">
          <button class="button secondary" :disabled="busy || !!plugin.error || !plugin.hasSettings" :aria-label="`设置 ${plugin.name}`" :title="plugin.hasSettings ? '打开插件设置' : '此插件未提供设置页，可安装新版插件'" @click="openSettings(plugin.id)">设置</button>
          <button class="button secondary" :disabled="busy || plugin.builtin" :title="plugin.builtin ? '内置插件随 bShot 更新，可在上方停用' : '卸载插件'" :aria-label="`卸载 ${plugin.name}`" @click="run('remove_translation_plugin', { id: plugin.id }, '插件已卸载')">卸载</button>
        </div>
      </article>
    </section>
    <p v-if="error" class="error" role="alert">{{ error }}</p>
    <p v-if="message" role="status">{{ message }}</p>
    <p v-if="settings" class="location">外部插件位置：<code>{{ settings.directory }}</code></p>
  </div>
</template>

<style scoped>
.builtin-badge{display:inline-block;margin-left:8px;padding:2px 6px;border:1px solid var(--line);border-radius:4px}
.plugin-actions{display:flex;gap:8px;flex-shrink:0}
.translation-card{padding:18px;margin-bottom:14px;border:2px solid var(--line);border-radius:10px;background:var(--surface-raised)}
.translation-card label,.translation-card h2{font-size:13px;font-weight:500}.translation-card select{display:block;max-width:100%;min-width:220px;margin:12px 0;padding:8px;border:1px solid var(--line);border-radius:6px;background:var(--surface);color:var(--text)}
.translation-card p,.location{font-size:11px;line-height:1.8;color:var(--subtle);margin-top:8px}.translation-heading,article{display:flex;align-items:center;justify-content:space-between;gap:16px}article{margin-top:14px;padding-top:14px;border-top:1px solid var(--line)}article>div{min-width:0}article strong{font-size:12px}article span{font-size:11px;color:var(--subtle)}.error{color:var(--danger,#d04949)!important;overflow-wrap:anywhere}.empty{padding:16px 0}.location code{overflow-wrap:anywhere}
</style>
