import { readFile } from 'node:fs/promises'
import { runInNewContext } from 'node:vm'
import ts from 'typescript'
import * as vue from 'vue'
import { compileScript, parse } from 'vue/compiler-sfc'

// Run a real SFC setup with controlled IPC and lifecycle timing, without a WebView.
export async function setupView(name, { invoke, listen, globals = {} }) {
  const scope = vue.effectScope(), cleanups = [], mounted = []
  const modules = {
    vue: { ...vue, onMounted: fn => mounted.push(fn), onBeforeUnmount: fn => cleanups.push(fn) },
    '@tauri-apps/api/event': { listen },
    '@tauri-apps/api/core': { convertFileSrc: path => path },
  }
  const read = path => readFile(new URL('../src/' + path, import.meta.url), 'utf8')
  function load(source) {
    const { outputText } = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } })
    const exports = {}
    const require = id => id.endsWith('/api/invoke') ? { invoke } : modules[id] ?? {}
    runInNewContext(outputText, { exports, require, clearTimeout, clearInterval, setTimeout, window: { removeEventListener() {} }, ...globals })
    return exports
  }
  const listeners = load(await read('composables/useTauriListeners.ts'))
  modules['./composables/useTauriListeners'] = modules['../composables/useTauriListeners'] = listeners
  const { descriptor } = parse(await read(name + '.vue'))
  const component = load(compileScript(descriptor, { id: name }).content).default
  const view = scope.run(() => component.setup({}, { expose() {} }))
  return {
    view,
    mount: () => Promise.all(mounted.map(fn => fn())),
    unmount() { cleanups.forEach(fn => fn()); scope.stop() },
  }
}
