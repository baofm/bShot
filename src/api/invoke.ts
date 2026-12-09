import { invoke as tauriInvoke, type InvokeArgs, type InvokeOptions } from '@tauri-apps/api/core'
import { commandError } from './error'

/** Keep machine-readable command errors while existing UI string rendering stays readable. */
export async function invoke<T>(command: string, args?: InvokeArgs, options?: InvokeOptions): Promise<T> {
  try {
    return await tauriInvoke<T>(command, args, options)
  } catch (reason) {
    throw commandError(reason)
  }
}
