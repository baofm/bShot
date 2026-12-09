export interface TranslationPlugin {
  id: string; name: string; version: string; offline: boolean; ready: boolean
  hasSettings: boolean; builtin: boolean; error: string | null
}
export interface TranslationSettings {
  defaultEngine: string | null
  directory: string
  plugins: TranslationPlugin[]
}
