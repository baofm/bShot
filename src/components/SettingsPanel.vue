<script setup lang="ts">
import { Sun, Moon, Monitor, Check, ArrowUpRight, ScanLine, Pin, ShieldCheck, FolderOpen } from '@lucide/vue'
import type { AppInfo, Settings, Theme } from '../types'
import appIcon from '../assets/app-icon.svg'
import ShortcutSettings from './ShortcutSettings.vue'
import TranslationSettings from './TranslationSettings.vue'
import OcrSettings from './OcrSettings.vue'
import SettingsBackup from './SettingsBackup.vue'
import AppUpdater from './AppUpdater.vue'
import { shortcutHint } from '../builtin-shortcut-runtime'
import { onBeforeUnmount, onMounted, ref } from 'vue'
import { loadWatermarkPreferences, saveWatermarkPreferences } from '../screenshot/watermark'
import PinShadowControls from './PinShadowControls.vue'
import { invoke } from '../api/invoke'
import { trayLabel } from '../platform'
const microphoneStatus = {
  notDetermined: '首次开启麦克风录制时请求权限。',
  authorized: '已允许。仅在开启麦克风录制时采集声音。',
  denied: '尚未允许。需要录制麦克风时，请在系统设置中开启。',
  restricted: '系统限制了麦克风访问，请联系设备管理员。',
  unknown: '无法读取权限状态，请在系统设置中检查。',
}
const directoryBusy=ref(false),saveError=ref('')
async function chooseDirectory(){
  directoryBusy.value=true;saveError.value=''
  try{const result=await invoke<{directory:string|null}>('app_action',{action:'choose-save-directory'});if(result.directory)emit('change',{save:{...props.info.settings.save,directory:result.directory}})}
  catch(reason){saveError.value=String(reason)}finally{directoryBusy.value=false}
}

const autoWatermark = ref(loadWatermarkPreferences().auto)
function syncWatermark() { autoWatermark.value = loadWatermarkPreferences().auto }
function toggleWatermark() { autoWatermark.value=!autoWatermark.value; saveWatermarkPreferences({auto:autoWatermark.value}) }
onMounted(()=>{window.addEventListener('storage',syncWatermark);window.addEventListener('focus',syncWatermark)})
onBeforeUnmount(()=>{window.removeEventListener('storage',syncWatermark);window.removeEventListener('focus',syncWatermark)})

const props = defineProps<{ page: string; info: AppInfo; busy: boolean; error?: string }>()
const emit = defineEmits<{ change: [value: Partial<Settings>]; action: [value: string]; restored: [] }>()
const themes: { value: Theme; label: string; icon: typeof Sun }[] = [
  { value: 'light', label: '浅色', icon: Sun }, { value: 'dark', label: '深色', icon: Moon }, { value: 'system', label: '跟随系统', icon: Monitor },
]
function screenshot(change: Partial<Settings['screenshot']>) { emit('change', { screenshot: { ...props.info.settings.screenshot, ...change } }) }
function number(event: Event, key: 'borderWidth' | 'historyLimit' | 'historyMaxMb') {
  const input = event.target as HTMLInputElement
  if (input.checkValidity()) screenshot({ [key]: input.valueAsNumber })
  else { input.reportValidity(); input.value = String(props.info.settings.screenshot[key]) }
}
</script>

<template>
  <section class="settings-page">
    <template v-if="page === 'general'">
      <div class="page-heading"><div><h1>通用设置</h1><p>让 bShot 更符合你的习惯，修改后自动保存。</p></div></div>
      <section class="settings-section"><h2 class="section-label">外观</h2>
        <div class="theme-options" role="group" aria-label="外观主题">
          <button v-for="theme in themes" :key="theme.value" class="theme-choice" :class="{ active: info.settings.theme === theme.value }" :aria-pressed="info.settings.theme === theme.value" :aria-label="`${theme.label}主题`" :disabled="busy" @click="emit('change', { theme: theme.value })">
            <span class="theme-preview" :data-preview="theme.value" aria-hidden="true"><span class="preview-sidebar"><i /><i /><i /></span><span class="preview-main"><i /><span><i /><i /></span><i /></span></span>
            <span class="theme-choice-label"><component :is="theme.icon" :size="15" /><span>{{ theme.label }}</span><Check v-if="info.settings.theme === theme.value" :size="14" class="theme-check" /></span>
          </button>
        </div>
        <p class="setting-note">外观应用于主界面、设置和结果窗口；跟随系统时会自动切换。</p>
      </section>
      <section v-if="info.permissions" class="settings-section"><h2 class="section-label">macOS 系统权限</h2><div class="settings-card">
        <div class="setting-row"><div class="setting-copy"><span>屏幕录制</span><p>用于截图、取色和录屏。{{ info.permissions.screen ? '已允许。' : '尚未允许，授权后请按系统提示重新启动。' }}</p></div><button @click="emit('action','screen-permission')">系统设置</button></div>
        <div class="setting-row"><div class="setting-copy"><span>辅助功能</span><p>用于控件检测和自动滚动；手动框选无需此权限。{{ info.permissions.accessibility ? '已允许。' : '尚未允许。' }}</p></div><button @click="emit('action','accessibility-permission')">系统设置</button></div>
        <div class="setting-row"><div class="setting-copy"><span>输入监控</span><p>仅在录屏前开启“记录按键”时需要。{{ info.permissions.inputMonitoring ? '已允许。' : '尚未允许。' }}</p></div><button @click="emit('action','input-permission')">系统设置</button></div>
        <div class="setting-row"><div class="setting-copy"><span>麦克风</span><p>{{ microphoneStatus[info.permissions.microphone] }}</p></div><button @click="emit('action','microphone-permission')">系统设置</button></div>
      </div></section>
      <section class="settings-section"><h2 class="section-label">窗口与运行</h2><div class="settings-card">
        <div class="setting-row"><div class="setting-copy"><span>开机启动</span><p v-if="info.loginStatus === 'requiresApproval'">已申请登录启动，请在系统设置中允许 bShot。<button @click="emit('action','login-settings')">打开登录项设置</button></p><p v-else>登录后自动运行，随时使用截图快捷键；可配合“启动时隐藏主窗口”。</p></div><button class="switch" :class="{checked:info.settings.startAtLogin}" role="switch" :aria-checked="info.settings.startAtLogin" aria-label="开机启动" :disabled="busy" @click="emit('change',{startAtLogin:!info.settings.startAtLogin})"><span/></button></div>
        <div class="setting-row"><div class="setting-copy"><span>启动时隐藏主窗口</span><p>手动启动时也驻留{{ trayLabel }}，再次打开程序或点击{{ trayLabel }}图标可显示主界面。</p></div><button class="switch" :class="{checked:info.settings.startHidden}" role="switch" :aria-checked="info.settings.startHidden" aria-label="启动时隐藏主窗口" :disabled="busy" @click="emit('change',{startHidden:!info.settings.startHidden})"><span/></button></div>
        <div class="setting-row"><div class="setting-copy"><span>重启后恢复贴图</span><p>在本机保存贴图、已完成的标注、位置和窗口状态（最多 100 张、256 MiB）。约每秒保存变动；关闭后清除恢复数据，不影响截图历史。</p></div><button class="switch" :class="{checked:info.settings.restorePins}" role="switch" :aria-checked="info.settings.restorePins" aria-label="重启后恢复贴图" :disabled="busy" @click="emit('change',{restorePins:!info.settings.restorePins})"><span/></button></div>
        <div class="setting-row"><div class="setting-copy"><span>关闭窗口后驻留{{ trayLabel }}</span><p>继续使用全局快捷键，点击{{ trayLabel }}图标可重新打开主界面。</p></div><span class="state-label">默认开启</span></div>
        <div class="setting-row"><div class="setting-copy"><span>离线文字识别</span><p>内置识别模型，截图和贴图无需联网即可识字。</p></div><span class="state-label"><ShieldCheck :size="14" />本地处理</span></div>
      </div></section>
      <section class="settings-section"><h2 class="section-label">图片保存</h2><div class="settings-card">
        <div class="setting-row"><div class="setting-copy"><span>默认保存目录</span><p>{{info.settings.save.directory||'未指定，使用系统保存对话框的位置'}}</p></div><div class="save-buttons"><button class="button secondary" :disabled="busy||directoryBusy" @click="chooseDirectory">选择目录</button><button class="button secondary" :disabled="busy||!info.settings.save.directory" @click="emit('change',{save:{...info.settings.save,directory:''}})">清除</button></div></div>
        <div class="setting-row"><div class="setting-copy"><label for="save-template">文件命名规则</label><p>不含扩展名。支持 {date} 日期、{time} 时间、{ms} 毫秒、{width} 宽度、{height} 高度。</p></div><input id="save-template" class="save-template" aria-label="文件命名规则" :value="info.settings.save.template" maxlength="120" :disabled="busy" @change="emit('change',{save:{...info.settings.save,template:($event.target as HTMLInputElement).value}})"/></div>
      </div><p v-if="saveError" class="inline-error">{{saveError}}</p></section>
      <SettingsBackup :disabled="busy" @restored="syncWatermark();emit('restored')"/>
      <div class="settings-tip"><Pin :size="17" /><p>贴图后拖选文字，即可复制或标记；{{ [shortcutHint('进入标注','pin.edit'), shortcutHint('关闭贴图','pin.close')].filter(Boolean).join('，') }}</p></div>
    </template>
    <ShortcutSettings v-else-if="page === 'shortcuts' || page === 'builtin'" :info="info" :busy="busy" :builtin="page === 'builtin'" :error="error" @change="emit('change', $event)" />
    <TranslationSettings v-else-if="page === 'translation'" />
    <OcrSettings v-else-if="page === 'ocr'" />
    <template v-else-if="page === 'capture'">
      <div class="page-heading"><div><h1>截图与贴图</h1><p>调整屏幕捕获方式，保留顺手的操作习惯。</p></div></div>
      <section class="settings-section"><h2 class="section-label">贴图关闭</h2><div class="settings-card"><div class="setting-row"><div class="setting-copy"><span>关闭贴图前确认</span><p>按关闭贴图快捷键时先询问，避免误关；也可在弹窗中选择「不再提示」。</p></div><button class="switch" :class="{ checked: info.settings.confirmPinClose }" role="switch" :aria-checked="info.settings.confirmPinClose" aria-label="关闭贴图前确认" :disabled="busy" @click="emit('change', { confirmPinClose: !info.settings.confirmPinClose })"><span /></button></div></div></section>
      <section class="settings-section"><h2 class="section-label">屏幕捕获</h2><div class="settings-card">
        <div class="setting-row"><div class="setting-copy"><span>启用截图和屏幕取色</span><p>关闭后仍可编辑图片、使用贴图和浏览已有历史。</p></div><button class="switch" :class="{ checked: info.settings.screenshot.enabled }" role="switch" :aria-checked="info.settings.screenshot.enabled" aria-label="启用截图和屏幕取色" :disabled="busy" @click="screenshot({ enabled: !info.settings.screenshot.enabled })"><span /></button></div>
        <div class="setting-row"><div class="setting-copy"><span>自动检测窗口与控件</span><p>悬停显示窗口或控件边界，单击选中；{{ shortcutHint('临时切换','capture.detect') }}</p></div><button class="switch" :class="{ checked: info.settings.screenshot.windowSnapping }" role="switch" :aria-checked="info.settings.screenshot.windowSnapping" aria-label="自动检测窗口与控件" :disabled="busy" @click="screenshot({ windowSnapping: !info.settings.screenshot.windowSnapping })"><span /></button></div>
      </div></section>
      <section class="settings-section"><h2 class="section-label">截图外观</h2><div class="settings-card">
        <div class="setting-row"><div class="setting-copy"><span>截图时自动添加水印</span><p>框选后使用上次应用的水印文字和样式。可在编辑栏「文本」展开菜单中设置水印，默认关闭。</p></div><button class="switch" :class="{ checked: autoWatermark }" role="switch" :aria-checked="autoWatermark" aria-label="截图时自动添加水印" :disabled="busy" @click="toggleWatermark"><span /></button></div>
        <div class="setting-row"><div class="setting-copy"><label for="screenshot-border-width">图片边框宽度</label><p>0–8 px，默认 0（无边框）。主动添加的图片边框会随复制、保存一起输出。</p></div><div class="number-field"><input id="screenshot-border-width" aria-label="截图边框宽度" :value="info.settings.screenshot.borderWidth" type="number" min="0" max="8" step="1" required :disabled="busy" @change="number($event, 'borderWidth')" /><span>px</span><button class="button secondary" :disabled="busy || info.settings.screenshot.borderWidth === 0" @click="screenshot({ borderWidth: 0 })">恢复默认</button></div></div>
      </div></section>
      <section class="settings-section"><h2 class="section-label">贴图文字识别</h2><div class="settings-card"><div class="setting-row"><div class="setting-copy"><span>贴图时自动识别文字</span><p>默认开启，识别后可拖选文字复制或标记。关闭后仍可手动点击「识别文字」或使用翻译。</p></div><button class="switch" :class="{ checked: info.settings.pinAutoOcr }" role="switch" :aria-checked="info.settings.pinAutoOcr" aria-label="贴图时自动识别文字" :disabled="busy" @click="emit('change', { pinAutoOcr: !info.settings.pinAutoOcr })"><span /></button></div></div></section>
      <section class="settings-section"><h2 class="section-label">贴图窗口阴影</h2><div class="settings-card"><div class="setting-row"><div class="setting-copy"><span>柔和阴影与选中光晕</span><p>调整后应用于当前和新建贴图；也可在贴图右键菜单中单独调节。默认按 Y 显示或隐藏阴影。</p></div><PinShadowControls :value="info.settings.pinShadow" :disabled="busy" @change="emit('change',{pinShadow:$event})"/></div></div></section>
      <section class="settings-section"><h2 class="section-label">使用技巧</h2><div class="feature-note"><ScanLine :size="20" /><div><h3>框选后，直接标注</h3><p>{{ [shortcutHint('选择当前屏幕，再按选择全部屏幕','capture.selectAll'), shortcutHint('复制','capture.copy'), shortcutHint('保存','capture.save'), shortcutHint('贴到桌面','capture.pin')].filter(Boolean).join('；') }}</p></div></div><div class="feature-note"><Pin :size="20" /><div><h3>贴图始终在手边</h3><p>{{ [shortcutHint('缩放','pin.zoom'), shortcutHint('恢复原始大小','pin.reset'), shortcutHint('+ 拖动移动','pin.move')].filter(Boolean).join('；') }}。文字识别完成后，直接拖选文字复制或标记。</p></div></div></section>
    </template>
    <template v-else-if="page === 'history'">
      <div class="page-heading"><div><h1>历史记录</h1><p>保留截图与标注，下次需要时继续编辑。</p></div></div>
      <section class="settings-section"><h2 class="section-label">存储设置</h2><div class="settings-card">
        <div class="setting-row"><div class="setting-copy"><span>保留可编辑的截图历史</span><p>复制、保存或贴图后自动记录；关闭后保留已有历史。</p></div><button class="switch" :class="{ checked: info.settings.screenshot.historyEnabled }" role="switch" :aria-checked="info.settings.screenshot.historyEnabled" aria-label="保留可编辑的截图历史" :disabled="busy" @click="screenshot({ historyEnabled: !info.settings.screenshot.historyEnabled })"><span /></button></div>
        <div class="setting-row"><div class="setting-copy"><label for="history-limit">未收藏历史条数上限</label><p>超出时自动删除最旧的未收藏记录，1–1000 条。</p></div><div class="number-field"><input id="history-limit" :value="info.settings.screenshot.historyLimit" type="number" min="1" max="1000" step="1" required :disabled="busy" @change="number($event, 'historyLimit')" /><span>条</span></div></div>
        <div class="setting-row"><div class="setting-copy"><label for="history-capacity">未收藏历史容量上限</label><p>包含原图、合成图和标注，16–2048 MiB。收藏单独保留，不计入自动清理上限。</p></div><div class="number-field"><input id="history-capacity" :value="info.settings.screenshot.historyMaxMb" type="number" min="16" max="2048" step="1" required :disabled="busy" @change="number($event, 'historyMaxMb')" /><span>MiB</span></div></div>
        <div class="setting-row"><div class="setting-copy"><span>管理截图历史</span><p>浏览、重新编辑、贴图或删除已有记录。</p></div><button class="button secondary" @click="emit('action', 'history')">打开历史<ArrowUpRight :size="14" /></button></div>
      </div><p class="setting-note">可编辑历史会保留未遮盖的原图，需要移除原图时请删除对应记录。</p></section>
      <section class="settings-section"><h2 class="section-label">数据位置</h2><div class="data-location"><FolderOpen :size="18" /><code>{{ info.dataDir }}</code></div></section>
    </template>
    <template v-else-if="page === 'about'">
      <div class="page-heading"><div><h1>关于 bShot</h1><p>轻松截图，随手贴图。</p></div></div>
      <div class="about-brand"><img :src="appIcon" alt="蓝柄剪刀应用图标" /><h2>bShot</h2><span>版本 {{ info.version }}</span><p>轻量级截图与贴图工具。<br />截图、标注，并按需安装文字识别插件。</p></div>
      <AppUpdater />
      <div class="settings-card"><div class="setting-row"><div class="setting-copy"><span>内置 PaddleOCR 插件</span><p>开箱即可本机离线识别；在“文字识别”中调整插件设置或选择其他引擎。</p></div><ShieldCheck :size="19" class="accent-icon" /></div><div class="setting-row"><div class="setting-copy"><span>数据保存在本机</span><p>设置、截图历史与标注都保存在本地。</p></div><FolderOpen :size="19" class="accent-icon" /></div></div>
    </template>
  </section>
</template>

<style scoped>
.save-buttons{display:flex;gap:6px;flex-shrink:0}.save-template{width:210px;max-width:45%;padding:8px;border:1px solid var(--line);border-radius:5px;background:var(--surface);color:var(--text)}
.settings-section+.settings-section { margin-top:25px; }.settings-section>.section-label { margin-bottom:10px; }.settings-card { border:2px solid var(--line); background:var(--surface-raised); border-radius:10px; overflow:hidden; }.setting-row { display:flex; align-items:center; justify-content:space-between; gap:18px; padding:17px 18px; min-height:77px; }.setting-row+.setting-row { border-top:1px solid var(--line-soft); }.setting-copy { min-width:0; }.setting-copy>span,.setting-copy>label { font-size:12px; font-weight:500; }.setting-copy p { font-size:11px; line-height:1.75; color:var(--subtle); margin-top:5px; }.setting-note { color:var(--subtle); font-size:11px; line-height:1.8; margin-top:11px; }.state-label { color:var(--muted); background:var(--surface-inset); border-radius:5px; padding:5px 8px; font-size:10px; white-space:nowrap; display:flex; align-items:center; gap:5px; }
.theme-options { display:grid; grid-template-columns:repeat(3,minmax(0,1fr)); gap:12px; }.theme-choice { display:flex; flex-direction:column; gap:12px; padding:10px; border:2px solid var(--line); background:var(--surface-raised); border-radius:10px; color:var(--muted); transition:border-color 120ms,background 120ms; }.theme-choice:hover { border-color:var(--accent); }.theme-choice.active { border-color:var(--accent); background:var(--accent-soft); color:var(--accent); }.theme-choice-label { display:flex; align-items:center; gap:6px; width:100%; font-size:11px; white-space:nowrap; }.theme-check { margin-left:auto; }.theme-preview { width:100%; height:72px; display:flex; overflow:hidden; border:1px solid #b4c8e54a; border-radius:5px; background:#f6f9fe; }.preview-sidebar { display:flex; flex-direction:column; gap:6px; width:25%; padding:11px 6px; background:#eaf1fc; border-right:1px solid #c7d6ee6b; }.preview-sidebar i { display:block; height:4px; border-radius:2px; background:#b8c9e3; }.preview-sidebar i:first-child { background:#4d8ef1; }.preview-main { flex:1; padding:11px 9px; display:flex; flex-direction:column; gap:7px; }.preview-main>i { height:4px; width:55%; background:#abbfdc; border-radius:2px; }.preview-main>i:last-child { width:85%; height:9px; background:#e0e8f6; }.preview-main>span { display:flex; gap:5px; }.preview-main>span i { height:18px; flex:1; background:#a3c6ff; border-radius:3px; }.preview-main>span i+i { background:#e0e8f6; }.theme-preview[data-preview=dark] { background:#172131; border-color:#31415a; }.theme-preview[data-preview=dark] .preview-sidebar { background:#111a27; border-color:#31415a; }.theme-preview[data-preview=dark] .preview-sidebar i { background:#445b7c; }.theme-preview[data-preview=dark] .preview-main>i { background:#607898; }.theme-preview[data-preview=dark] .preview-main>span i { background:#3565a8; }.theme-preview[data-preview=dark] .preview-main>span i+i,.theme-preview[data-preview=dark] .preview-main>i:last-child { background:#2a3a51; }.theme-preview[data-preview=system] { background:linear-gradient(115deg,#f6f9fe 50%,#172131 50%); }.theme-preview[data-preview=system] .preview-main>span i+i { background:#344e73; }
.switch { width:35px; height:20px; padding:2px; flex:0 0 35px; border-radius:20px; background:var(--switch-track); border:1px solid var(--switch-border); transition:background 150ms; }.switch span { display:block; width:14px; height:14px; border-radius:50%; background:var(--muted); transition:transform 150ms; }.switch.checked { background:var(--accent); border-color:var(--accent); }.switch.checked span { transform:translateX(15px); background:#fff; }
.settings-tip { display:flex; align-items:flex-start; gap:10px; margin-top:24px; padding:13px 15px; color:var(--accent); background:var(--accent-soft); border-radius:9px; }.settings-tip p { color:var(--muted); font-size:11px; line-height:1.8; }.settings-tip svg { margin-top:2px; }
.number-field { display:flex; align-items:center; gap:9px; font-size:11px; color:var(--subtle); flex-shrink:0; }.number-field input { width:75px; border:1px solid var(--line); padding:8px; border-radius:6px; background:var(--surface); color:var(--text); }.number-field>span { width:24px; }.data-location { display:flex; align-items:center; gap:12px; padding:15px; border:1px solid var(--line-soft); border-radius:8px; background:var(--surface-raised); color:var(--subtle); }.data-location code { overflow-wrap:anywhere; font-size:11px; line-height:1.7; }.feature-note { display:flex; gap:13px; padding:18px 0; border-bottom:1px solid var(--line-soft); }.feature-note svg { color:var(--accent); margin-top:2px; }.feature-note h3 { font-size:12px; font-weight:500; }.feature-note p { font-size:11px; color:var(--subtle); line-height:1.9; margin-top:6px; }.about-brand { text-align:center; padding:13px 10px 29px; }.about-brand img { width:84px; height:84px; }.about-brand h2 { font-size:24px; margin:10px 0 6px; letter-spacing:-.5px; }.about-brand>span { font-size:11px; color:var(--subtle); }.about-brand p { font-size:12px; color:var(--muted); line-height:1.9; margin-top:17px; }.accent-icon { color:var(--accent); }
@media(max-width:800px) { .setting-row { gap:12px; padding:15px 13px; }.theme-options { gap:9px; }.theme-choice { padding:9px; }.theme-preview { height:61px; } }
</style>
