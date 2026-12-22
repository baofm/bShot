<script setup lang="ts">
import { computed, nextTick, onMounted, onBeforeUnmount, ref, watch } from 'vue'
import { invoke } from './api/invoke'
import { listen } from '@tauri-apps/api/event'
import { useTauriListeners } from './composables/useTauriListeners'
import CollageDialog from './screenshot/CollageDialog.vue'
const collageIds=ref<string[]>()
interface Entry { id: string; width: number; height: number; updatedAt: number; bytes: number; error: string | null; favorite: boolean; note: string; indexed: boolean }
const entries = ref<Entry[]>([]), urls = ref<Record<string, string>>({}), error = ref(''), confirmClear = ref(false)
const operations = ref(0), busy = computed(() => operations.value > 0)
const viewport = ref<HTMLElement>()
const query=ref(''),dateFrom=ref(''),dateTo=ref(''),favoritesOnly=ref(false),notes=ref<Record<string,string>>({})
const indexing=ref(false),searching=ref(false),searchIds=ref<Set<string>>(),indexProgress=ref(''),indexErrors=ref(0)
const locked = computed(() => busy.value || indexing.value)
let searchTimer=0,searchGeneration=0,indexGeneration=0
const filtered=computed(()=>entries.value.filter(entry=>{
  if(query.value.trim()&&!searchIds.value?.has(entry.id))return false
  if(favoritesOnly.value&&!entry.favorite)return false
  const date=entry.updatedAt?new Date(entry.updatedAt):undefined
  const day=date?`${date.getFullYear()}-${String(date.getMonth()+1).padStart(2,'0')}-${String(date.getDate()).padStart(2,'0')}`:''
  return (!dateFrom.value||(!!day&&day>=dateFrom.value))&&(!dateTo.value||(!!day&&day<=dateTo.value))
}))
const favoriteCount=computed(()=>entries.value.filter(entry=>entry.favorite).length)
const indexedCount=computed(()=>entries.value.filter(entry=>entry.indexed).length)
const selected=ref(new Set<string>()),confirmDelete=ref(false),batchStatus=ref(''),batchErrors=ref<{id:string;message:string}[]>([])
const listeners = useTauriListeners()
function select(id:string,value:boolean){const next=new Set(selected.value);if(value)next.add(id);else next.delete(id);selected.value=next}
async function batch(action:'export'|'delete'){
  if(busy.value||!selected.value.size||(action==='delete'&&indexing.value))return
  operations.value++;error.value='';batchErrors.value=[];batchStatus.value=''
  try{
    const result=await invoke<{cancelled:boolean;completed:number;errors:{id:string;message:string}[]}>('screenshot_history_batch',{action,ids:[...selected.value]})
    if(!result.cancelled){batchErrors.value=result.errors;batchStatus.value=`${action==='export'?'导出':'删除'}完成：${result.completed} 条成功，${result.errors.length} 条失败`;if(action==='delete'){selected.value=new Set(result.errors.map(e=>e.id));confirmDelete.value=false;await refresh()}}
  }catch(cause){error.value=String(cause)}finally{operations.value--}
}
let disposed = false, generation = 0, refreshGeneration = 0
let observer: IntersectionObserver | undefined, active = 0
let records = new Map<string, Entry>()
const wanted = new Set<string>(), queued = new Set<string>()
const pending = new Set<string>()
function release() { for (const url of Object.values(urls.value)) URL.revokeObjectURL(url); urls.value = {} }
function pump() {
  while (!disposed && active < 4 && queued.size) {
    const id = queued.values().next().value!
    queued.delete(id)
    const entry = records.get(id), current = generation, key = `${current}:${id}`
    if (!wanted.has(id) || !entry || entry.error || urls.value[id] || pending.has(key)) continue
    active++; pending.add(key)
    void invoke<ArrayBuffer>('read_screenshot_thumbnail', { id }).then(bytes => {
      if (!disposed && current === generation && wanted.has(id)) urls.value[id] = URL.createObjectURL(new Blob([bytes], { type: 'image/png' }))
    }).catch(cause => {
      if (!disposed && current === generation) entry.error = String(cause)
    }).finally(() => {
      active--; pending.delete(key)
      if (!disposed && current === generation && wanted.has(id) && !urls.value[id] && !entry.error) queued.add(id)
      pump()
    })
  }
}
function observe(current: number) {
  observer = new IntersectionObserver(changes => {
    if (disposed || current !== generation) return
    for (const change of changes) {
      const id = (change.target as HTMLElement).dataset.historyId!
      if (change.isIntersecting) { wanted.add(id); queued.add(id) }
      else {
        wanted.delete(id); queued.delete(id)
        if (urls.value[id]) { URL.revokeObjectURL(urls.value[id]); delete urls.value[id] }
      }
    }
    pump()
  }, { root: viewport.value, rootMargin: '300px' })
  viewport.value?.querySelectorAll<HTMLElement>('[data-history-id]').forEach(element => observer!.observe(element))
}
async function refresh() {
  if (disposed) return
  const current = ++refreshGeneration
  operations.value++; error.value = ''
  try {
    const result = await invoke<Entry[]>('screenshot_history')
    if (disposed || current !== refreshGeneration) return
    entries.value = result
    notes.value=Object.fromEntries(result.map(entry=>[entry.id,Object.hasOwn(notes.value,entry.id)&&notes.value[entry.id]!==records.get(entry.id)?.note?notes.value[entry.id]!:entry.note]))
    records = new Map(entries.value.map(entry => [entry.id, entry]))
    selected.value=new Set([...selected.value].filter(id=>records.has(id)))
    if(query.value.trim())await search()
  } catch (cause) { if (current === refreshGeneration) error.value = String(cause) }
  finally { operations.value-- }
}
// Search can finish while an unrelated action is busy. Observe the rendered
// cards independently of refresh requests, including during an export.
watch(filtered,()=>{
  if(disposed)return
  observer?.disconnect();wanted.clear();queued.clear();release()
  observe(++generation)
},{flush:'post'})
async function search(){
  clearTimeout(searchTimer)
  const generation=++searchGeneration,text=query.value.trim()
  if(!text){searchIds.value=undefined;searching.value=false;return}
  searching.value=true
  try{
    const found=await invoke<Entry[]>('screenshot_history',{query:text})
    if(!disposed&&generation===searchGeneration)searchIds.value=new Set(found.map(entry=>entry.id))
  }catch(cause){if(generation===searchGeneration)error.value=String(cause)}
  finally{if(generation===searchGeneration)searching.value=false}
}
watch(query,()=>{clearTimeout(searchTimer);searchGeneration++;searchIds.value=undefined;if(!query.value.trim()){searching.value=false;return}searching.value=true;searchTimer=window.setTimeout(()=>void search(),200)})
async function buildIndex(){
  if(indexing.value||busy.value)return
  const current=++indexGeneration,pending=entries.value.filter(entry=>!entry.indexed&&!entry.error)
  indexing.value=true;indexErrors.value=0;error.value=''
  let completed=0
  try{
    for(const entry of pending){
      if(disposed||current!==indexGeneration)break
      indexProgress.value=`正在识别 ${completed+1} / ${pending.length}`
      try{await invoke('screenshot_history_action',{action:'index',id:entry.id});entry.indexed=true}
      catch{if(current===indexGeneration)indexErrors.value++}
      completed++
    }
    if(!disposed){
      indexProgress.value=current===indexGeneration?`索引完成：${completed-indexErrors.value} 条成功，${indexErrors.value} 条失败`:'已取消，已完成的索引保留'
      await refresh()
    }
  }finally{indexing.value=false}
}
async function cancelIndex(){indexGeneration++;await invoke('screenshot_history_action',{action:'cancel-index'}).catch(cause=>error.value=String(cause))}
async function metadata(entry:Entry,change:{favorite?:boolean;note?:string}){
  if(locked.value)return
  operations.value++;error.value=''
  try{
    await invoke('screenshot_history_action',{action:'metadata',id:entry.id,...change})
    if(change.note!==undefined){entry.note=change.note.trim();notes.value[entry.id]=entry.note}
    await refresh()
  }catch(cause){error.value=String(cause)}finally{operations.value--}
}
async function action(action: string, id: string | null = null) {
  const destructive = action === 'delete' || action === 'clear'
  if (busy.value || (destructive && indexing.value)) return
  operations.value++; error.value = ''
  try {
    await invoke('screenshot_history_action', { action, id })
    confirmClear.value = false
    if (destructive) await refresh()
  } catch (cause) { error.value = String(cause) }
  finally { operations.value-- }
}
onMounted(async () => {
  if (!await listeners.add(listen<{done:number;total:number}>('history-batch-progress',event=>batchStatus.value=`正在处理 ${event.payload.done} / ${event.payload.total}`))) return
  await refresh()
  await nextTick()
  if (disposed) return
  // Let the themed list (or load error) paint before exposing the native window.
  // Hidden WebView2 windows can throttle animation frames, so bound the wait.
  await new Promise<void>(resolve => {
    const timer = window.setTimeout(resolve, 40)
    requestAnimationFrame(() => requestAnimationFrame(() => { clearTimeout(timer); resolve() }))
  })
  if (!disposed) {
    try { await invoke('screenshot_history_action', { action: 'ready' }) }
    catch (cause) { error.value = String(cause) }
  }
})
onBeforeUnmount(() => { disposed = true; generation++;indexGeneration++;searchGeneration++;clearTimeout(searchTimer); observer?.disconnect(); wanted.clear(); queued.clear(); release() })
</script>

<template>
  <main ref="viewport" class="shot-history">
    <header><div><h1>截图历史</h1><p>可编辑历史包含原图。删除记录后，已打开的图片仍可继续使用。</p></div><button :disabled="locked" @click="refresh">刷新</button><button :disabled="locked || !entries.length" @click="confirmClear = true">清空历史</button></header>
    <div class="history-filters"><input v-model="query" type="search" aria-label="搜索截图文字或备注" placeholder="搜索图片文字或备注" maxlength="500" :disabled="busy"/><label>从<input v-model="dateFrom" type="date" aria-label="开始日期" :max="dateTo||undefined" :disabled="busy"/></label><label>至<input v-model="dateTo" type="date" aria-label="结束日期" :min="dateFrom||undefined" :disabled="busy"/></label><label><input v-model="favoritesOnly" type="checkbox" :disabled="busy"/>仅收藏</label><button @click="query='';dateFrom='';dateTo='';favoritesOnly=false" :disabled="busy">重置筛选</button></div>
    <div class="history-index"><span>本地文字索引 {{indexedCount}} / {{entries.length}}</span><button v-if="!indexing" :disabled="busy||!entries.some(entry=>!entry.indexed&&!entry.error)" @click="buildIndex">建立文字索引</button><button v-else @click="cancelIndex">取消识别</button><span role="status">{{searching?'正在搜索…':indexProgress}}</span></div>
    <p class="history-summary">显示 {{filtered.length}} / {{entries.length}} 条，收藏 {{favoriteCount}} 条。收藏不计入自动清理上限，需手动删除。</p>
    <div class="history-batch"><button :disabled="busy||!filtered.length" @click="selected=new Set(filtered.slice(0,1000).map(entry=>entry.id))">选择当前结果</button><button :disabled="busy||!selected.size" @click="selected=new Set()">取消选择</button><span>已选 {{selected.size}} 条</span><button :disabled="busy||!selected.size" @click="batch('export')">导出所选</button><button :disabled="locked||!selected.size" @click="confirmDelete=true">删除所选</button><small>导出 PNG，同名自动编号</small></div>
    <button :disabled="busy||selected.size<2||selected.size>20" @click="collageIds=[...selected]">拼接所选（2–20 张）</button>
    <CollageDialog v-if="collageIds" :ids="collageIds" @close="collageIds=undefined"/>
    <p v-if="batchStatus" role="status">{{batchStatus}}</p><details v-if="batchErrors.length"><summary>查看失败记录</summary><p v-for="item in batchErrors" :key="item.id">{{item.id}}：{{item.message}}</p></details>
    <div v-if="confirmDelete" class="history-confirm"><span>删除所选 {{selected.size}} 条记录（可能包含收藏）？此操作无法撤销。</span><button :disabled="locked" @click="confirmDelete=false">取消</button><button :disabled="locked" @click="batch('delete')">确认删除所选</button></div>
    <div v-if="confirmClear" class="history-confirm"><span>删除全部截图历史（包含收藏）？此操作无法撤销。</span><button :disabled="locked" @click="confirmClear = false">取消</button><button :disabled="locked" @click="action('clear')">确认清空</button></div>
    <p v-if="error" class="history-error" role="alert">{{ error }}</p>
    <p v-if="!entries.length" class="history-empty">{{ busy ? '正在读取历史…' : '尚无截图历史。复制、保存或贴图后会保存记录。' }}</p>
    <p v-if="entries.length&&!filtered.length" class="history-empty">{{searching?'正在搜索…':'没有符合筛选条件的截图。未建立索引的图片只搜索备注。'}}</p>
    <section class="history-grid" :aria-busy="busy"><article v-for="entry in filtered" :key="entry.id" :data-history-id="entry.id">
      <label class="history-select"><input type="checkbox" :aria-label="`选择截图 ${entry.id}`" :checked="selected.has(entry.id)" :disabled="busy||(!selected.has(entry.id)&&selected.size>=1000)" @change="select(entry.id,($event.target as HTMLInputElement).checked)"/>选择</label>
      <div class="history-thumbnail"><img v-if="urls[entry.id]" :src="urls[entry.id]" alt="截图缩略图" loading="lazy" /><span v-else>{{ entry.error ? '记录无法读取' : '加载中…' }}</span></div>
      <strong>{{ entry.width }} × {{ entry.height }}</strong><span>{{ entry.updatedAt ? new Date(entry.updatedAt).toLocaleString('zh-CN', { hour12: false }) : '损坏的记录' }}</span><small>{{ (entry.bytes / 1024 / 1024).toFixed(2) }} MiB</small><p v-if="entry.error" class="history-error">{{ entry.error }}</p>
      <div class="history-note"><input v-model="notes[entry.id]" :aria-label="`截图备注 ${entry.id}`" placeholder="添加备注，方便查找" maxlength="500" :disabled="locked||!!entry.error" @keydown.enter="metadata(entry,{note:notes[entry.id]})"/><button :disabled="locked||!!entry.error||notes[entry.id]===entry.note" @click="metadata(entry,{note:notes[entry.id]})">保存备注</button></div>
      <button class="favorite" :aria-pressed="entry.favorite" :disabled="locked||!!entry.error" @click="metadata(entry,{favorite:!entry.favorite})">{{entry.favorite?'★ 已收藏':'☆ 收藏'}}</button>
      <div class="history-actions"><button :disabled="busy || !!entry.error" @click="action('edit', entry.id)">编辑</button><button :disabled="busy || !!entry.error" @click="action('pin', entry.id)">贴图</button><button :disabled="locked" @click="action('delete', entry.id)">删除</button></div>
    </article></section>
  </main>
</template>

<style scoped>
.history-batch{display:flex;gap:8px;align-items:center;flex-wrap:wrap;margin:10px 0;font-size:12px}.history-batch small{color:var(--muted)}.history-select{display:flex;gap:6px;align-items:center;font-size:11px}
.history-index{display:flex;align-items:center;gap:10px;flex-wrap:wrap;font-size:11px;color:var(--muted);margin-bottom:10px}
.history-filters{display:flex;align-items:center;gap:10px;flex-wrap:wrap;margin-bottom:10px}.history-filters label{display:flex;align-items:center;gap:6px;font-size:12px}.history-filters input,.history-note input{border:1px solid var(--line);border-radius:5px;background:var(--surface-raised);color:var(--text);padding:7px;min-width:0}.history-filters input[type=search]{flex:1;min-width:140px}.history-note{display:flex;gap:5px}.history-note input{flex:1;width:100%;font-size:11px}.history-note button{font-size:10px;white-space:nowrap}.history-grid .favorite[aria-pressed=true]{color:var(--accent);border-color:var(--accent)}.history-summary{margin-bottom:14px;line-height:1.6}
.shot-history { height: 100%; overflow: auto; padding: 24px; background: var(--surface); color: var(--text); }.shot-history header { display: flex; align-items: center; gap: 10px; margin-bottom: 20px; }.shot-history header>div { flex: 1; }.shot-history h1 { font-size: 22px; margin: 0 0 6px; }.shot-history p { font-size: 12px; color: var(--muted); }.shot-history button { border: 1px solid var(--line); background: var(--surface-raised); color: inherit; border-radius: 6px; padding: 7px 10px; }.shot-history button:disabled { opacity: .4; }.history-grid { display: grid; grid-template-columns: repeat(auto-fill,minmax(220px,1fr)); gap: 14px; }.history-grid article { border: 1px solid var(--line); border-radius: 10px; overflow: hidden; padding: 10px; display: flex; flex-direction: column; gap: 6px; }.history-thumbnail { height: 150px; display: grid; place-items: center; background: #222936; border-radius: 5px; color: #aaa; }.history-thumbnail img { max-width: 100%; max-height: 145px; object-fit: contain; }.history-grid strong { font-size: 13px; }.history-grid span,.history-grid small { font-size: 11px; color: var(--muted); }.history-actions { display: flex; gap: 6px; }.history-error { color: var(--danger) !important; overflow-wrap: anywhere; }.history-confirm { padding: 12px; display: flex; gap: 12px; align-items: center; border: 1px solid var(--line); margin-bottom: 16px; }.history-empty { text-align: center; padding: 60px 0; }
</style>
