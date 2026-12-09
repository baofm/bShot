import { ref, type Ref } from 'vue'
import { beforeChange } from './annotation-history.ts'
import type { Annotation, Tool } from './canvas'
import type { ToolbarCommand } from './toolbar'
import {
  defaultWatermark,
  loadWatermarkPreferences,
  normalizeWatermark,
  resolveWatermark,
  saveWatermarkPreferences,
  type WatermarkStyle,
} from './watermark.ts'

export interface UseWatermarkOptions {
  objects: Ref<Annotation[]>
  tool: Ref<Tool | null>
  revision: Ref<number>
  isRecording: () => boolean
  commit: (before: Annotation[], merge?: boolean) => void
  draw: () => void
}

export function useWatermark(options: UseWatermarkOptions) {
  const { objects, tool, revision, isRecording, commit, draw } = options
  const watermark = ref(loadWatermarkPreferences().style)
  const watermarkEditing = ref(false)
  let watermarkEdit: { before: Annotation[]; style: WatermarkStyle } | undefined
  let watermarkSlider: { field: string; revision: number } | undefined

  const watermarkItem = () => objects.value.find(item => item.kind === 'watermark')

  function rememberWatermark() {
    saveWatermarkPreferences({ style: { ...watermark.value } })
  }

  function syncWatermark() {
    watermark.value = { ...(watermarkItem()?.watermark ?? { ...watermark.value, content: '' }) }
  }

  function putWatermark() {
    const item = watermarkItem()
    const style = { ...watermark.value }
    if (!style.content.trim()) {
      objects.value = objects.value.filter(value => value !== item)
      return
    }
    if (item) {
      item.watermark = style
      item.text = resolveWatermark(style.content)
      item.color = style.color
    } else if (objects.value.length < 1000) {
      objects.value.push({
        id: crypto.randomUUID(),
        kind: 'watermark',
        x: 0,
        y: 0,
        w: 0,
        h: 0,
        width: 1,
        points: [],
        color: style.color,
        text: resolveWatermark(style.content),
        watermark: style,
      })
    }
  }

  function activateWatermark() {
    if (watermarkItem()?.watermark) {
      syncWatermark()
      return
    }
    watermark.value = loadWatermarkPreferences().style
    const before = beforeChange(objects.value)
    putWatermark()
    commit(before)
  }

  function finishWatermark(apply = false) {
    const edit = watermarkEdit
    if (!edit) return
    watermarkEdit = undefined
    watermarkEditing.value = false
    if (apply) {
      commit(edit.before)
      rememberWatermark()
    } else {
      objects.value = edit.before
      watermark.value = edit.style
      draw()
    }
  }

  function watermarkCommand(action: string, value: ToolbarCommand['value']) {
    if (tool.value !== 'watermark' || isRecording()) return
    if (action === 'begin') {
      if (!watermarkEdit) {
        watermarkEdit = {
          before: beforeChange(objects.value, watermarkItem()?.id),
          style: { ...watermark.value },
        }
        watermarkEditing.value = true
      }
    } else if (action === 'preview' && watermarkEdit && typeof value === 'string') {
      watermark.value = normalizeWatermark({ ...watermark.value, content: value })
      putWatermark()
      draw()
    } else if (action === 'cancel' || action === 'apply') {
      finishWatermark(action === 'apply')
    } else if (!watermarkEdit) {
      const before = beforeChange(objects.value, watermarkItem()?.id)
      const preview = action.startsWith('stylePreview.')
      const field = action.slice(preview ? 13 : 6)
      const merge = preview && watermarkSlider?.field === field && watermarkSlider.revision === revision.value
      watermarkSlider = undefined
      if (action === 'clear') {
        watermark.value = { ...watermark.value, content: '' }
      } else if (
        (preview || action.startsWith('style.'))
        && field !== 'content'
        && Object.hasOwn(defaultWatermark, field)
        && typeof value === typeof defaultWatermark[field as keyof WatermarkStyle]
      ) {
        const next = normalizeWatermark({ ...watermark.value, [field]: value })
        if (JSON.stringify(next) === JSON.stringify(watermark.value)) return
        watermark.value = next
      } else {
        return
      }
      putWatermark()
      commit(before, merge)
      rememberWatermark()
      if (preview) watermarkSlider = { field, revision: revision.value }
    }
  }

  return {
    watermark,
    watermarkEditing,
    watermarkItem,
    syncWatermark,
    activateWatermark,
    finishWatermark,
    watermarkCommand,
  }
}
