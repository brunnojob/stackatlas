export interface HistoryState<T> {
  past: T[]
  present: T
  future: T[]
}

export const HISTORY_LIMIT = 50

export type Equals<T> = (a: T, b: T) => boolean

export function createHistory<T>(present: T): HistoryState<T> {
  return { past: [], present, future: [] }
}

export function canUndo<T>(state: HistoryState<T>): boolean {
  return state.past.length > 0
}

export function canRedo<T>(state: HistoryState<T>): boolean {
  return state.future.length > 0
}

function trimPast<T>(past: T[], limit: number): T[] {
  if (limit <= 0) return []
  return past.length > limit ? past.slice(past.length - limit) : past
}

/** Move to `next`, remembering the current present. No-op when equal. */
export function pushHistory<T>(
  state: HistoryState<T>,
  next: T,
  limit: number = HISTORY_LIMIT,
  equals: Equals<T> = Object.is,
): HistoryState<T> {
  if (equals(state.present, next)) return state
  return { past: trimPast([...state.past, state.present], limit), present: next, future: [] }
}

/**
 * Remember `previous` (the present before an in-place edit) without
 * changing the current present. Used to commit a finished drag: live
 * updates go through {@link replaceHistoryPresent}, and the pre-drag
 * snapshot is pushed here once dragging stops. No-op when equal.
 */
export function commitHistory<T>(
  state: HistoryState<T>,
  previous: T,
  limit: number = HISTORY_LIMIT,
  equals: Equals<T> = Object.is,
): HistoryState<T> {
  if (equals(state.present, previous)) return state
  return { past: trimPast([...state.past, previous], limit), present: state.present, future: [] }
}

/** Update the present in place (e.g. while dragging) without recording history. */
export function replaceHistoryPresent<T>(state: HistoryState<T>, present: T): HistoryState<T> {
  return { ...state, present }
}

export function undoHistory<T>(state: HistoryState<T>): HistoryState<T> {
  if (state.past.length === 0) return state
  return {
    past: state.past.slice(0, -1),
    present: state.past[state.past.length - 1],
    future: [state.present, ...state.future],
  }
}

export function redoHistory<T>(state: HistoryState<T>): HistoryState<T> {
  if (state.future.length === 0) return state
  return {
    past: [...state.past, state.present],
    present: state.future[0],
    future: state.future.slice(1),
  }
}
