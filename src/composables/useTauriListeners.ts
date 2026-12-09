import { onBeforeUnmount } from 'vue'
import type { UnlistenFn } from '@tauri-apps/api/event'

/**
 * Manages asynchronous Tauri event listeners with unmount-race protection.
 * If a listener resolves after the component has unmounted, it is immediately
 * unregistered so no leaked callback remains alive.
 */
export function useTauriListeners() {
  const cleanups: UnlistenFn[] = []
  let disposed = false

  async function add(registration: Promise<UnlistenFn>): Promise<boolean> {
    const unlisten = await registration
    if (disposed) {
      unlisten()
      return false
    }
    cleanups.push(unlisten)
    return true
  }

  function clear() {
    disposed = true
    while (cleanups.length > 0) {
      cleanups.pop()?.()
    }
  }

  onBeforeUnmount(clear)

  return {
    add,
    clear,
    isDisposed: () => disposed,
  }
}
