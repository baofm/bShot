import type { Annotation } from './canvas'

const clone = (item: Annotation): Annotation => JSON.parse(JSON.stringify(item))
type Version = { index: number; item: Annotation }
type Change = { id: string; before?: Version; after?: Version }

// Only the object being edited needs a defensive copy. Other entries are used
// temporarily for identity/order comparison and never retained in undo history.
export function beforeChange(objects: Annotation[], id?: string): Annotation[] {
  return objects.map(item => item.id === id ? clone(item) : item)
}

export class AnnotationHistory {
  undo: Change[][] = []
  redo: Change[][] = []
  private readonly limit: number
  constructor(limit = 80) { this.limit = limit }

  commit(before: Annotation[], after: Annotation[], merge = false): boolean {
    const previous = new Map(before.map((item, index) => [item.id, { item, index }]))
    const next = new Map(after.map((item, index) => [item.id, { item, index }]))
    const changes: Change[] = []
    for (const id of new Set([...previous.keys(), ...next.keys()])) {
      const a = previous.get(id), b = next.get(id)
      if (a && b && a.index === b.index && (a.item === b.item || JSON.stringify(a.item) === JSON.stringify(b.item))) continue
      // Index shifts caused by insertion/deletion are reconstructed by splicing;
      // unchanged objects do not need a copy just because their index shifted.
      if (a && b && a.item === b.item) continue
      changes.push({ id, before: a && { index: a.index, item: clone(a.item) }, after: b && { index: b.index, item: clone(b.item) } })
    }
    if (!changes.length) return false
    if (merge && this.undo.length && !this.redo.length) {
      const combined = new Map(this.undo.at(-1)!.map(change => [change.id, change]))
      for (const change of changes) {
        const old = combined.get(change.id)
        combined.set(change.id, old ? { ...change, before: old.before } : change)
      }
      this.undo = [...this.undo.slice(0, -1), [...combined.values()]]
    } else this.undo = [...this.undo, changes].slice(-this.limit)
    this.redo = []
    return true
  }

  private apply(objects: Annotation[], changes: Change[], direction: 'before' | 'after'): Annotation[] {
    const affected = new Set(changes.map(change => change.id))
    const result = objects.filter(item => !affected.has(item.id))
    const versions = changes.flatMap(change => change[direction] ? [change[direction]!] : []).sort((a, b) => a.index - b.index)
    for (const { index, item } of versions) result.splice(index, 0, clone(item))
    return result
  }

  step(objects: Annotation[], redo = false): Annotation[] | undefined {
    const stack = redo ? this.redo : this.undo, changes = stack.at(-1)
    if (!changes) return
    if (redo) { this.redo = stack.slice(0, -1); this.undo = [...this.undo, changes] }
    else { this.undo = stack.slice(0, -1); this.redo = [...this.redo, changes] }
    return this.apply(objects, changes, redo ? 'after' : 'before')
  }

  translate(dx: number, dy: number) {
    for (const stack of [this.undo, this.redo]) for (const changes of stack) for (const change of changes) {
      for (const version of [change.before, change.after]) if (version) { version.item.x += dx; version.item.y += dy }
    }
  }
}
