import type { CanvasNote } from './model'

export const noteSize = { width: 200, height: 130 }

export function addNote(notes: readonly CanvasNote[], note: CanvasNote): CanvasNote[] {
  return [...notes, note]
}

/** A function patch reads the saved note, so queued keyboard moves add up. */
export function updateNote(notes: readonly CanvasNote[], id: string, patch: (note: CanvasNote) => Partial<Omit<CanvasNote, 'id'>>): CanvasNote[] {
  return notes.map((note) => note.id === id ? { ...note, ...patch(note) } : note)
}

export function removeNote(notes: readonly CanvasNote[], id: string): CanvasNote[] {
  return notes.filter((note) => note.id !== id)
}

/** Matching IDs take the incoming note; local-only notes stay. */
export function mergeNotes(current: readonly CanvasNote[] = [], incoming: readonly CanvasNote[] = []): CanvasNote[] {
  return [...new Map([...current, ...incoming].map((note) => [note.id, note])).values()]
}

export function noteDiff(before: readonly CanvasNote[] = [], after: readonly CanvasNote[] = []) {
  const remaining = new Map(before.map((note) => [note.id, note]))
  let added = 0
  let updated = 0
  for (const note of after) {
    const original = remaining.get(note.id)
    if (!original) added++
    else if (original.text !== note.text || original.x !== note.x || original.y !== note.y) updated++
    remaining.delete(note.id)
  }
  return { added, updated, removed: remaining.size }
}
