<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import { invoke } from './api/invoke'
import { commandError, CommandError } from './api/error'
import { shortcutText } from './shortcuts'
import { trayLabel } from './platform'
import { listen } from '@tauri-apps/api/event'
import { useTauriListeners } from './composables/useTauriListeners'
import { ScanLine, Video, Pin, Clipboard, FolderOpen, History, Pipette, Settings2, RotateCcw, Keyboard, HardDrive, Info, House, Power, Check, LoaderCircle, ChevronRight, ArrowUpRight, X } from '@lucide/vue'
import SettingsPanel from './components/SettingsPanel.vue'
import { Languages } from '@lucide/vue'
import appIcon from './assets/app-icon.svg'
import { applyTheme } from './appearance'
import { shortcutHint } from './builtin-shortcut-runtime'
import type { AppInfo, Settings } from './types'

const info = ref<AppInfo>()
const pendingAction = ref<string>()
// Opening a separate history window must not briefly dim the launcher controls.
const busy = computed(() => pendingAction.value !== undefined && pendingAction.value !== 'history')
const saving = ref(false), error = ref(''), notice = ref('')
const screenPermissionDenied = ref(false)
function actionError(reason: unknown) {
  const failure = commandError(reason)
  screenPermissionDenied.value = failure instanceof CommandError && failure.code === 'SCREEN_PERMISSION_DENIED'
  error.value = failure.message
}
const page = ref('home')
const navigation = [
  { id: 'general', label: '通用设置', icon: Settings2 },
  { id: 'shortcuts', label: '快捷键 / 动作', icon: Keyboard },
  { id: 'builtin', label: '内置快捷键', icon: Keyboard },
  { id: 'capture', label: '截图与贴图', icon: ScanLine },
  { id: 'ocr', label: '文字识别', icon: ScanLine },
  { id: 'translation', label: '翻译设置', icon: Languages },
  { id: 'history', label: '历史记录', icon: HardDrive },
  { id: 'about', label: '关于 bShot', icon: Info },
]
const currentTitle = computed(() => navigation.find(item => item.id === page.value)?.label ?? '截图工作台')
const listeners = useTauriListeners()
let noticeTimer: ReturnType<typeof setTimeout> | undefined
function notify(message: string) {
  clearTimeout(noticeTimer); notice.value = message
  noticeTimer = setTimeout(() => notice.value = '', 3500)
}
async function refresh() {
  info.value = await invoke<AppInfo>('get_app_info')
  if (screenPermissionDenied.value && info.value.permissions?.screen) {
    screenPermissionDenied.value = false
    error.value = ''
  }
  applyTheme(info.value.settings.theme)
}
async function run(action: string) {
  if (pendingAction.value !== undefined) return
  pendingAction.value = action; error.value = ''; notice.value = ''
  screenPermissionDenied.value = false
  try {
    const result = await invoke<{ color?: string; hidden?: boolean; count?: number }>('app_action', { action })
    if (result.color) notify(`颜色 ${result.color} 已复制`)
    if (action === 'close-all-pins') notify('已关闭全部贴图')
    if (action === 'toggle-pins') notify(result.count ? `已${result.hidden ? '隐藏' : '恢复'} ${result.count} 张贴图` : '当前没有需要切换显示的贴图')
    if (action === 'restore-pin-input') notify(result.count ? `已恢复 ${result.count} 张贴图的鼠标操作` : '当前没有启用鼠标穿透的贴图')
  } catch (reason) { actionError(reason) }
  finally { pendingAction.value = undefined }
}
async function save(change: Partial<Settings>) {
  if (!info.value || saving.value) return
  screenPermissionDenied.value = false
  saving.value = true; error.value = ''; notice.value = ''
  const settings = { ...info.value.settings, ...change }
  try {
    await invoke('save_settings', { settings })
    await refresh()
    notify('设置已保存')
  } catch (reason) {
    error.value = String(reason)
    await refresh().catch(() => {})
  } finally { saving.value = false }
}
function navigate(destination: string) { page.value = destination; screenPermissionDenied.value = false; error.value = ''; notice.value = '' }
function refreshPermissions() { if (!busy.value && !saving.value) void refresh().catch(() => {}) }
onMounted(async () => {
  window.addEventListener('focus', refreshPermissions)
  try {
    await Promise.all([
      listeners.add(listen<unknown>('input-error', event => actionError(event.payload))),
      listeners.add(listen<boolean>('pin-close-confirmation-changed', event => { if (info.value) info.value.settings.confirmPinClose = event.payload })),
      listeners.add(listen<string>('open-settings-page', event => { if (event.payload === 'translation' || event.payload === 'ocr') navigate(event.payload) })),
    ])
    if (listeners.isDisposed()) return
    await refresh()
    await invoke('app_action',{action:'startup-ready'})
  }
  catch (reason) { error.value = String(reason);await invoke('app_action',{action:'show-main'}).catch(()=>{}) }
})
onBeforeUnmount(() => { window.removeEventListener('focus', refreshPermissions); clearTimeout(noticeTimer) })
</script>

<template>
  <main class="home">
    <aside class="sidebar">
      <button class="brand" aria-label="返回截图工作台" @click="navigate('home')"><img :src="appIcon" alt="" /><span><strong>bShot</strong><small>截图，让想法留在手边</small></span></button>
      <div class="nav-group"><span class="nav-label">工作空间</span><nav aria-label="工作空间">
        <button :class="{ active: page === 'home' }" :aria-current="page === 'home' ? 'page' : undefined" @click="navigate('home')"><House :size="18" />截图工作台</button>
        <button :disabled="busy" @click="run('history')"><History :size="18" />浏览截图历史<ArrowUpRight :size="13" class="nav-arrow" /></button>
      </nav></div>
      <div class="nav-group"><span class="nav-label">偏好设置</span><nav aria-label="偏好设置">
        <button v-for="item in navigation" :key="item.id" :class="{ active: page === item.id }" :aria-current="page === item.id ? 'page' : undefined" @click="navigate(item.id)"><component :is="item.icon" :size="18" :stroke-width="1.7" />{{ item.label }}</button>
      </nav></div>
      <div class="sidebar-bottom"><div class="version"><span class="status-dot" />本地运行<span>v{{ info?.version ?? '…' }}</span></div><button class="exit" @click="run('exit')"><Power :size="15" />退出程序</button></div>
    </aside>
    <div class="main-pane">
      <header class="topbar"><span>{{ page === 'home' ? '工作空间' : '偏好设置' }}</span><ChevronRight :size="13" /><strong>{{ currentTitle }}</strong><span class="save-status" role="status"><LoaderCircle v-if="saving" :size="14" class="spin" /><Check v-else-if="notice" :size="14" />{{ saving ? '正在保存…' : notice }}</span></header>
      <div class="page-scroll" :key="page">
        <p v-for="item in info?.shortcutErrors" :key="item" class="inline-error" role="alert">{{ item }}</p>
        <p v-if="error && screenPermissionDenied" class="inline-error" role="alert">{{ error }} <button class="button secondary" :disabled="busy" @click="run('screen-permission')">打开屏幕录制设置</button></p>
        <p v-else-if="error && page !== 'shortcuts' && page !== 'builtin'" class="inline-error" role="alert">{{ error }}</p>
        <section v-if="page === 'home'" class="dashboard">
          <div class="page-heading"><div><h1>随手截取，轻松记录</h1><p>从一张截图开始，标注、贴图与文字识别都在这里。</p></div><button class="icon-button settings-toggle" aria-label="打开设置" title="设置" @click="navigate('general')"><Settings2 :size="18" /></button></div>
          <div class="primary-actions">
            <button class="capture" :disabled="busy || !info?.settings.screenshot.enabled" @click="run('screenshot')"><span class="action-icon"><ScanLine :size="25" /></span><strong>开始截图</strong><span>框选屏幕，标注后复制或保存</span><kbd>{{ shortcutText(info?.settings.captureShortcut) || '未设置快捷键' }}</kbd><ArrowUpRight class="action-arrow" :size="18" /></button>
            <button class="pin" :disabled="busy || !info?.settings.screenshot.enabled" @click="run('screenshot-pin')"><span class="action-icon"><Pin :size="25" /></span><strong>截图并贴图</strong><span>悬浮在桌面，随时参考和划词</span><kbd>{{ shortcutText(info?.settings.pinShortcut) || '未设置快捷键' }}</kbd><ArrowUpRight class="action-arrow" :size="18" /></button>
          </div>
          <h2 class="section-label">常用工具</h2>
          <div class="utilities">
            <button :disabled="busy || !info?.settings.screenshot.enabled || !info?.capabilities.recording" @click="run('record-screen')"><Video /><span>录制屏幕<small>{{ info?.capabilities.recording ? shortcutText(info.settings.screenRecordShortcut) || '剪辑、倍速与键鼠效果' : 'macOS 录屏适配中' }}</small></span></button>
            <button :disabled="busy" @click="run('pin-clipboard')"><Clipboard /><span>剪贴板贴图<small>{{ shortcutText(info?.settings.clipboardShortcut) || '将图片贴到桌面' }}</small></span></button>
            <button :disabled="busy" @click="run('open-file')"><FolderOpen /><span>打开图片<small>标注本地图片</small></span></button>
            <button :disabled="busy" @click="run('history')"><History /><span>截图历史<small>继续编辑已有记录</small></span></button>
            <button :disabled="busy" @click="run('restore-pin')"><RotateCcw /><span>恢复最近贴图<small>找回本次使用的贴图</small></span></button>
            <button :disabled="busy" aria-label="关闭全部贴图" @click="run('close-all-pins')"><X /><span>关闭全部贴图<small>{{ shortcutText(info?.settings.closeAllPinsShortcut) || '清空桌面贴图，保留历史' }}</small></span></button>
            <button :disabled="busy" @click="run('toggle-pins')"><Pin /><span>隐藏／恢复全部贴图<small>{{ shortcutText(info?.settings.togglePinsShortcut) || '暂时收起，再次点击恢复' }}</small></span></button>
            <button :disabled="busy" @click="run('restore-pin-input')"><Pin /><span>恢复贴图鼠标操作<small>{{ shortcutText(info?.settings.restorePinInputShortcut) || '解除全部贴图的鼠标穿透' }}</small></span></button>
            <button :disabled="busy || !info?.settings.screenshot.enabled" @click="run('color')"><Pipette /><span>屏幕取色<small>复制 HEX 颜色值</small></span></button>
            <button :disabled="busy" @click="run('edit-clipboard')"><Clipboard /><span>编辑剪贴板图片<small>标注、保存与文字识别</small></span></button>
          </div>
          <div class="tip-card"><span class="tip-icon"><Pin :size="18" /></span><div><strong>贴图，也可以直接选中文字</strong><p>拖选文字即可复制或标记。{{ [shortcutHint('进入标注','pin.edit'), shortcutHint('+ 拖动移动','pin.move'), shortcutHint('关闭','pin.close')].filter(Boolean).join('，') }}</p></div></div>
          <p class="home-footnote">离线识别，图片留在本机。关闭主窗口后，bShot 会继续驻留{{ trayLabel }}。</p>
        </section>
        <SettingsPanel v-else-if="info" :page="page" :info="info" :busy="saving" :error="screenPermissionDenied ? undefined : error" @change="save" @action="run" @restored="refresh" />
        <div v-else class="loading-state" role="status"><LoaderCircle :size="20" class="spin" />正在加载设置…</div>
      </div>
    </div>
  </main>
</template>

<style scoped>
.home { height:100%; display:grid; grid-template-columns:194px minmax(0,1fr); background:var(--surface); }
.sidebar { display:flex; flex-direction:column; padding:25px 13px 16px; border-right:1px solid var(--line-soft); background:var(--surface-sidebar); min-height:0; overflow:auto; }
.brand { display:flex; gap:10px; align-items:center; text-align:left; padding:0 6px 25px; }.brand img { width:40px; height:40px; }.brand strong { font-size:20px; font-weight:650; letter-spacing:-.5px; }.brand small { display:block; font-size:10px; color:var(--subtle); margin-top:4px; white-space:nowrap; }
.nav-group+.nav-group { margin-top:25px; }.nav-label { display:block; color:var(--subtle); font-size:10px; font-weight:600; letter-spacing:.7px; padding:0 12px 9px; }nav { display:grid; gap:4px; }nav button { position:relative; display:flex; gap:10px; align-items:center; min-height:40px; border-radius:8px; padding:0 12px; text-align:left; color:var(--muted); font-size:12px; white-space:nowrap; }nav button:hover { background:var(--surface-hover); color:var(--text); }nav button.active { background:var(--accent-soft); color:var(--accent); font-weight:600; }nav button.active::before { content:''; position:absolute; left:0; width:3px; height:17px; border-radius:3px; background:var(--accent); }.nav-arrow { margin-left:auto; opacity:.6; }
.sidebar-bottom { margin-top:auto; padding:28px 10px 0; }.version { display:flex; align-items:center; gap:6px; font-size:10px; color:var(--subtle); }.version>span:last-child { margin-left:auto; }.status-dot { width:5px; height:5px; background:#568bc7; border-radius:50%; }.exit { display:flex; align-items:center; gap:9px; margin-top:17px; padding:0; color:var(--muted); font-size:11px; }.exit:hover { color:var(--danger); }
.main-pane { display:grid; grid-template-rows:54px minmax(0,1fr); min-width:0; min-height:0; }.topbar { border-bottom:1px solid var(--line-soft); display:flex; align-items:center; gap:10px; padding:0 28px; font-size:11px; color:var(--subtle); background:var(--surface-bar); }.topbar strong { color:var(--muted); font-weight:500; }.save-status { margin-left:auto; display:flex; align-items:center; gap:6px; color:var(--accent); max-width:50%; }.page-scroll { overflow:auto; padding:27px 28px 22px; scrollbar-gutter:stable; }.page-heading { margin-bottom:24px; }
.primary-actions { display:grid; grid-template-columns:1fr 1fr; gap:14px; margin-bottom:25px; }.primary-actions>button { position:relative; display:flex; flex-direction:column; align-items:flex-start; padding:19px; gap:9px; border:2px solid var(--line); border-radius:12px; text-align:left; transition:transform 140ms,border-color 140ms; }.primary-actions>button:hover:not(:disabled) { transform:translateY(-2px); border-color:var(--accent); }.capture { background:var(--hero); color:#fff; border-color:transparent!important; }.pin { background:var(--surface-raised); }.action-icon { width:42px; height:42px; border-radius:11px; display:grid; place-items:center; margin-bottom:5px; background:#ffffff22; }.pin .action-icon { color:var(--accent); background:var(--accent-soft); }.primary-actions strong { font-size:17px; font-weight:600; }.primary-actions>button>span:not(.action-icon) { font-size:11px; color:#dbeafe; }.primary-actions .pin>span:not(.action-icon) { color:var(--subtle); }.primary-actions kbd { font-family:inherit; font-size:10px; padding:4px 7px; border-radius:4px; background:#ffffff1d; margin-top:6px; }.pin kbd { background:var(--surface-inset); color:var(--muted); }.action-arrow { position:absolute; right:17px; top:20px; opacity:.65; }
.utilities { display:grid; grid-template-columns:1fr 1fr; border:1px solid var(--line-soft); border-radius:10px; overflow:hidden; background:var(--surface-raised); margin-top:10px; }.utilities button { display:flex; align-items:center; gap:12px; text-align:left; padding:16px; }.utilities button:nth-child(n+3) { border-top:1px solid var(--line-soft); }.utilities button:nth-child(2n) { border-left:1px solid var(--line-soft); }.utilities button:hover { background:var(--surface-hover); }.utilities svg { color:var(--accent); width:19px; }.utilities span { font-size:12px; }.utilities small { display:block; color:var(--subtle); font-size:10px; margin-top:5px; }
.tip-card { display:flex; align-items:center; gap:12px; margin-top:20px; padding:15px; border-radius:9px; background:var(--accent-soft); }.tip-icon { color:var(--accent); }.tip-card strong { font-size:12px; font-weight:500; }.tip-card p { font-size:11px; color:var(--muted); line-height:1.8; margin-top:4px; }.home-footnote { margin-top:18px; font-size:10px; color:var(--subtle); line-height:1.7; }.loading-state { display:flex; gap:10px; align-items:center; padding:40px; color:var(--muted); }
@media(max-width:800px) { .home { grid-template-columns:172px minmax(0,1fr); }.sidebar { padding-left:9px; padding-right:9px; }.brand small { font-size:9px; }.page-scroll { padding:22px 20px; }.topbar { padding:0 20px; }.primary-actions>button { padding:16px; }.utilities button { padding:14px 11px; gap:9px; } }
</style>
