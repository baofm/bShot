<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import { invoke } from '../api/invoke'

interface Plugin { id: string; name: string; version: string; offline: boolean; characters: boolean; hasSettings: boolean; builtin: boolean; error: string | null }
interface Settings { active: string | null; directory: string; plugins: Plugin[] }
const settings = ref<Settings>(), busy = ref(false), error = ref(''), message = ref('')
const active = computed(() => settings.value?.plugins.find(plugin => plugin.id === settings.value?.active))
async function run(command: string, args: Record<string, unknown> = {}, success = '') {
  busy.value = true; error.value = ''; message.value = ''
  try { settings.value = await invoke<Settings>(command, args); message.value = success }
  catch (reason) { error.value = String(reason) }
  finally { busy.value = false }
}
function select(event: Event) {
  const id = (event.target as HTMLSelectElement).value || null
  void run('select_ocr_plugin', { id }, id ? '默认 OCR 引擎已更新' : '文字识别已停用')
}
async function openSettings(id: string) {
  busy.value = true; error.value = ''
  try { await invoke('open_ocr_plugin_settings', { id }) }
  catch (reason) { error.value = String(reason) }
  finally { busy.value = false }
}
onMounted(() => void run('get_ocr_plugins'))
</script>

<template>
  <div class="ocr-settings">
    <div class="page-heading"><div><h1>文字识别</h1><p>已内置 PaddleOCR，开箱即可离线识别，也可安装其他 OCR 引擎。</p></div></div>
    <section class="ocr-card">
      <label for="ocr-default-engine">默认 OCR 引擎</label>
      <select id="ocr-default-engine" aria-label="默认 OCR 引擎" :value="settings?.active ?? ''" :disabled="busy || !settings" @change="select">
        <option value="">不启用文字识别</option>
        <option v-if="settings?.active && !active" :value="settings.active" disabled>当前插件已缺失</option>
        <option v-for="plugin in settings?.plugins" :key="plugin.id" :value="plugin.id" :disabled="!!plugin.error">{{ plugin.name }}{{ plugin.error ? '（不可用）' : '' }}</option>
      </select>
      <p>用于截图、贴图、历史文字索引，以及图片翻译前的文字提取。选择后立即生效。</p>
      <p v-if="active && !active.error">{{ active.offline ? '此插件声明在本机离线识别。' : '此插件需要联网，主动识别时可能向服务商发送图片。' }}{{ active.offline && active.characters ? '支持贴图自动划词。' : '此引擎不用于贴图自动划词。' }}</p>
      <p v-if="settings?.active && (!active || active.error)" class="error" role="alert">当前引擎不可用，请重新安装或选择其他插件。</p>
    </section>
    <section class="ocr-card">
      <div class="ocr-heading"><h2>已安装插件</h2><button class="button" :disabled="busy" @click="run('install_ocr_plugin')">安装插件…</button></div>
      <p>解压插件包后，选择插件文件夹。安装后在上方选择引擎即可使用；请仅安装信任来源的插件。</p>
      <p v-if="settings && !settings.plugins.length" class="empty">尚未安装 OCR 插件。截图、标注和贴图仍可正常使用。</p>
      <article v-for="plugin in settings?.plugins" :key="plugin.id">
        <div><strong>{{ plugin.name }}</strong><span v-if="plugin.version"> v{{ plugin.version }}</span><span v-if="plugin.builtin" class="builtin-badge">内置</span>
          <p>{{ plugin.offline ? '离线识别' : '联网识别' }} · {{ plugin.characters ? '支持字符位置' : '仅识别文字' }}</p>
          <p v-if="plugin.error" class="error" role="alert">{{ plugin.error }}</p>
        </div>
        <div class="plugin-actions">
          <button class="button secondary" :disabled="busy || !!plugin.error || !plugin.hasSettings" :aria-label="`设置 ${plugin.name}`" :title="plugin.hasSettings ? '打开插件设置' : '此插件未提供设置页，可安装新版插件'" @click="openSettings(plugin.id)">设置</button>
          <button class="button secondary" :disabled="busy || plugin.builtin" :title="plugin.builtin ? '内置插件随 bShot 更新，可在上方停用' : '卸载插件'" :aria-label="`卸载 ${plugin.name}`" @click="run('remove_ocr_plugin', { id: plugin.id }, '插件已卸载')">卸载</button>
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
.ocr-card{padding:18px;margin-bottom:14px;border:2px solid var(--line);border-radius:10px;background:var(--surface-raised)}
.ocr-card label,.ocr-card h2{font-size:13px;font-weight:500}.ocr-card select{display:block;max-width:100%;min-width:220px;margin:12px 0;padding:8px;border:1px solid var(--line);border-radius:6px;background:var(--surface);color:var(--text)}
.ocr-card p,.location{font-size:11px;line-height:1.8;color:var(--subtle);margin-top:8px}.ocr-heading,article{display:flex;align-items:center;justify-content:space-between;gap:16px}article{margin-top:14px;padding-top:14px;border-top:1px solid var(--line)}article>div{min-width:0}article strong{font-size:12px}article span{font-size:11px;color:var(--subtle)}.error{color:var(--danger,#d04949)!important;overflow-wrap:anywhere}.empty{padding:16px 0}.location code{overflow-wrap:anywhere}
</style>
