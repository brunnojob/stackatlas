import { HISTORY_LIMIT } from './history'
import { positionsEqual, type PositionMap } from './layout'
import type { CanvasNote, Currency, Resource } from './model'

export interface ResourceSnapshot {
  resources: Resource[]
  currency: Currency
  canvasNotes?: CanvasNote[]
}

export interface ResourceChange {
  kind: 'resources'
  before: ResourceSnapshot
  after: ResourceSnapshot
}

export type CanvasChange = ResourceChange | {
  kind: 'layout'
  before: PositionMap
  after: PositionMap
}
export type HistoryDirection = 'undo' | 'redo'

export interface CanvasJournal {
  past: CanvasChange[]
  future: CanvasChange[]
}

export function emptyCanvasJournal(): CanvasJournal {
  return { past: [], future: [] }
}

export function equalResourceSnapshots(a: ResourceSnapshot, b: ResourceSnapshot): boolean {
  return a.currency === b.currency && JSON.stringify(a.resources) === JSON.stringify(b.resources)
    && JSON.stringify(a.canvasNotes ?? []) === JSON.stringify(b.canvasNotes ?? [])
}

export function recordCanvasChange(journal: CanvasJournal, change: CanvasChange): CanvasJournal {
  const unchanged = change.kind === 'layout'
    ? positionsEqual(change.before, change.after)
    : equalResourceSnapshots(change.before, change.after)
  if (unchanged) return journal
  return { past: [...journal.past, change].slice(-HISTORY_LIMIT), future: [] }
}

export function nextCanvasChange(journal: CanvasJournal, direction: HistoryDirection): CanvasChange | undefined {
  return direction === 'undo' ? journal.past.at(-1) : journal.future[0]
}

// Advance only after the corresponding layout or storage operation succeeds.
export function advanceCanvasJournal(journal: CanvasJournal, direction: HistoryDirection): CanvasJournal {
  const change = nextCanvasChange(journal, direction)
  if (!change) return journal
  return direction === 'undo'
    ? { past: journal.past.slice(0, -1), future: [change, ...journal.future] }
    : { past: [...journal.past, change], future: journal.future.slice(1) }
}

export function canvasHistoryShortcut(event: Pick<KeyboardEvent, 'key' | 'ctrlKey' | 'metaKey' | 'shiftKey' | 'altKey' | 'repeat' | 'isComposing' | 'defaultPrevented'>): HistoryDirection | undefined {
  if (event.defaultPrevented || event.isComposing || event.repeat || event.altKey || !(event.ctrlKey || event.metaKey)) return
  const key = event.key.toLowerCase()
  if (key === 'z') return event.shiftKey ? 'redo' : 'undo'
  if (key === 'y' && !event.shiftKey) return 'redo'
}
