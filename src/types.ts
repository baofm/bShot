export interface PinWindowState { locked: boolean; clickThrough: boolean; collapsed: boolean }
export interface ImagePreviewInfo { width: number; height: number; shadow?: import('./screenshot/pin-shadow').PinShadow; windowState?: PinWindowState; pinAutoOcr?: boolean }

export type Theme = 'light' | 'dark' | 'system'
export interface Settings {
  theme: Theme
  startAtLogin: boolean
  startHidden: boolean
  restorePins: boolean
  pinAutoOcr: boolean
  confirmPinClose: boolean
  save: { directory: string; template: string }
  builtinShortcuts: import('./builtin-shortcuts').BuiltinOverrides
  builtinNumpadMixed: boolean
  screenshot: { enabled: boolean; windowSnapping: boolean; borderWidth: number; historyEnabled: boolean; historyLimit: number; historyMaxMb: number }
  pinShadow: import('./screenshot/pin-shadow').PinShadow
  captureShortcut: string
  screenRecordShortcut: string
  pinShortcut: string
  clipboardShortcut: string
  restorePinShortcut: string
  closeAllPinsShortcut: string
  togglePinsShortcut: string
  restorePinInputShortcut: string
  colorShortcut: string
  historyShortcut: string
  openFileShortcut: string
  editClipboardShortcut: string
  showMainShortcut: string
}
export interface AppInfo { permissions: { screen: boolean; accessibility: boolean; inputMonitoring: boolean; microphone: 'notDetermined' | 'authorized' | 'restricted' | 'denied' | 'unknown' } | null; loginStatus: string; settings: Settings; shortcutErrors: string[]; dataDir: string; version: string; capabilities: { platform: string; recording: boolean; longScreenshot: boolean } }
