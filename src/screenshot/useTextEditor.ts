import { computed, nextTick, ref, type Ref } from 'vue'
import type { Annotation } from './canvas'
import type { Point } from './shapeTransform'
import { caretAt, sizeText, textFont, textInset, textStyleOf, type TextStyle } from './text'

interface TextEditorOptions {
  canvas: Ref<HTMLCanvasElement | undefined>
  objects: Ref<Annotation[]>
  selected: Ref<string | undefined>
  color: Ref<string>
  textStyle: Ref<TextStyle>
  cropWidth: () => number
  scale: () => number
  commit: (before: Annotation[]) => void
  draw: () => void
  schedule: () => void
}

export function useTextEditor(options: TextEditorOptions) {
  const { canvas, objects, selected, color, textStyle, cropWidth, scale, commit, draw, schedule } = options
  const textField = ref<HTMLTextAreaElement>()
  const textEdit = ref<{ item: Annotation; before: Annotation[] }>()

  function finishText() {
    const edit = textEdit.value
    if (!edit) return
    if (!edit.item.text.trim()) {
      objects.value = objects.value.filter(item => item.id !== edit.item.id)
      selected.value = undefined
    }
    textEdit.value = undefined
    commit(edit.before)
    draw()
  }

  function layoutText(item: Annotation) {
    sizeText(canvas.value!.getContext('2d')!, item, cropWidth() - item.x)
  }

  function inputText(event: Event) {
    const item = textEdit.value?.item
    if (!item) return
    item.text = (event.target as HTMLTextAreaElement).value
    item.textStyle ??= { ...textStyleOf(item) }
    layoutText(item)
    schedule()
  }

  async function startText(item: Annotation, before: Annotation[], at?: Point) {
    textStyle.value = { ...textStyleOf(item) }
    if (!item.w) layoutText(item)
    textEdit.value = { item, before }
    selected.value = item.id
    color.value = item.color
    draw()
    await nextTick()
    // Editing may have ended while Vue mounted the textarea.
    if (textEdit.value?.item.id !== item.id) return
    const field = textField.value
    field?.focus({ preventScroll: true })
    if (field && at) {
      const offset = caretAt(canvas.value!.getContext('2d')!, item, at)
      field.setSelectionRange(offset, offset)
    }
  }

  const fieldStyle = computed(() => {
    const item = textEdit.value?.item
    if (!item) return
    const style = textStyleOf(item)
    return {
      left: (item.x + item.w / 2) * scale() + 'px',
      top: (item.y + item.h / 2) * scale() + 'px',
      width: item.w + 'px', height: item.h + 'px',
      font: textFont(style), lineHeight: style.size * 1.3 + 'px',
      caretColor: item.color, padding: textInset(style) + 'px', transformOrigin: '0 0',
      transform: `scale(${scale()}) rotate(${item.rotation ?? 0}deg) translate(-50%, -50%)`,
    }
  })

  return { textField, textEdit, finishText, layoutText, inputText, startText, fieldStyle }
}
