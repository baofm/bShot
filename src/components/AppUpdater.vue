<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import { ArrowDownToLine, RefreshCw, LoaderCircle } from '@lucide/vue'
import { invoke } from '../api/invoke'

interface Status {
  phase: 'idle' | 'checking' | 'current' | 'available' | 'downloading' | 'ready' | 'installing'
  release: { version: string; notes: string } | null
  downloaded: number
  total: number | null
  message: string
  installDisabledReason: string | null
}
const status = ref<Status>(), error = ref(''), invoking = ref(false), confirming = ref(false)
const busy = computed(() => invoking.value || ['checking', 'downloading', 'installing'].includes(status.value?.phase ?? ''))
const percent = computed(() => status.value?.total ? Math.min(100, Math.floor(status.value.downloaded / status.value.total * 100)) : undefined)
const mib = (bytes: number) => (bytes / 1024 / 1024).toFixed(1)
let timer: ReturnType<typeof setTimeout> | undefined, disposed = false, revision = 0
async function refresh() {
  const current = revision
  try {
    const next = await invoke<Status>('app_update_status')
    if (!disposed && current === revision) status.value = next
  } catch (reason) { if (!disposed) error.value = String(reason) }
  finally { if (!disposed) timer = setTimeout(refresh, busy.value ? 300 : 1500) }
}
async function run(command: string) {
  if (invoking.value) return
  invoking.value = true; error.value = ''; revision++
  try { const next = await invoke<Status>(command); if (!disposed) status.value = next }
  catch (reason) { if (!disposed) error.value = String(reason) }
  finally { invoking.value = false; revision++; confirming.value = false }
}
async function cancel() {
  try { await invoke('cancel_app_update') }
  catch (reason) { error.value = String(reason) }
}
onMounted(refresh)
onBeforeUnmount(() => { disposed = true; clearTimeout(timer) })
</script>

<template>
  <section class="app-updater" aria-label="应用更新" :aria-busy="busy">
    <div class="update-heading"><div><h2>应用更新</h2><p>从 GitHub 获取正式版，下载后由你决定何时安装。</p></div>
      <button class="button secondary" :disabled="busy || !status" @click="run('check_app_update')"><RefreshCw :size="14" />检查更新</button>
    </div>
    <p v-if="error" class="inline-error" role="alert">{{ error }}</p>
    <p v-if="status?.message" class="update-message" role="status">{{ status.message }}</p>
    <p v-if="status?.phase === 'checking'" class="update-status" role="status"><LoaderCircle :size="15" class="spin" />正在检查更新…<button class="text-button" @click="cancel">取消</button></p>
    <template v-if="status?.release">
      <h3>新版本 {{ status.release.version }}</h3>
      <details class="release-notes" open><summary>更新说明</summary><pre>{{ status.release.notes || '此版本未提供更新说明。' }}</pre></details>
      <div v-if="status.phase === 'downloading'" class="download-progress" role="status">
        <progress :value="percent" max="100" aria-label="更新下载进度" />
        <span>已下载 {{ mib(status.downloaded) }} MiB<span v-if="status.total"> / {{ mib(status.total) }} MiB（{{ percent }}%）</span></span>
        <button class="button secondary" @click="cancel">取消下载</button>
      </div>
      <button v-if="status.phase === 'available'" class="button primary" :disabled="busy" @click="run('download_app_update')"><ArrowDownToLine :size="15" />下载更新</button>
      <template v-if="status.phase === 'ready'">
        <p class="update-message">更新已下载并通过签名校验。</p>
        <p v-if="status.installDisabledReason" class="update-message">{{ status.installDisabledReason }}</p>
        <button v-else-if="!confirming" class="button primary" :disabled="busy" @click="confirming = true">安装并重启</button>
        <div v-else class="install-confirmation" role="alert">
          <p>安装将关闭 bShot。请先保存未完成的截图、标注和录屏；未开启“重启后恢复贴图”时，当前贴图会关闭。</p>
          <div class="update-actions"><button class="button primary" :disabled="busy" @click="run('install_app_update')">确认安装并重启</button><button class="button secondary" :disabled="busy" @click="confirming = false">稍后安装</button></div>
        </div>
      </template>
      <p v-if="status.phase === 'installing'" class="update-status" role="status"><LoaderCircle :size="15" class="spin" />正在启动安装程序…</p>
    </template>
  </section>
</template>

<style scoped>
.app-updater{margin:0 0 20px;padding:18px;border:2px solid var(--line);border-radius:10px;background:var(--surface-raised)}
.update-heading{display:flex;align-items:center;justify-content:space-between;gap:16px}.update-heading h2{font-size:14px;font-weight:600}.update-heading p,.update-message,.install-confirmation p{font-size:11px;line-height:1.8;color:var(--muted);margin:6px 0 12px}.update-heading button{flex-shrink:0}.app-updater h3{font-size:13px;margin:14px 0 10px}
.release-notes{margin:10px 0 16px;font-size:11px;color:var(--muted)}.release-notes summary{cursor:pointer}.release-notes pre{font:inherit;line-height:1.8;white-space:pre-wrap;overflow-wrap:anywhere;max-height:230px;overflow:auto;padding:12px;background:var(--surface-inset);border-radius:6px;margin-top:8px}
.update-status,.update-actions{display:flex;align-items:center;gap:10px;font-size:12px}.text-button{margin-left:auto;color:var(--accent)}.download-progress{display:flex;flex-wrap:wrap;align-items:center;gap:10px;font-size:11px;color:var(--muted)}progress{width:100%;height:8px;accent-color:var(--accent)}.download-progress button{margin-left:auto}.install-confirmation{padding:12px;background:var(--accent-soft);border-radius:6px}
</style>
