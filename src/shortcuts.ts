import type { Message } from './i18n'

export const viewShortcuts = { '1': 'projects', '2': 'topology', '3': 'databases', '4': 'renewals' } as const

export const shortcutGuide = [
  { key: 'N', label: 'Add project' },
  { key: '/', label: 'Quick search' },
  { key: '1', label: 'Execution Queue' },
  { key: '2', label: 'Topology Canvas' },
  { key: '3', label: 'Database Map' },
  { key: '4', label: 'Domains & Subscriptions' },
  { key: 'L', label: 'Lock canvas' },
  { key: '?', label: 'Keyboard shortcuts' },
] as const satisfies readonly { key: string; label: Message }[]

export type Shortcut = (typeof shortcutGuide)[number]['key']

export function workspaceShortcut(event: KeyboardEvent, modalOpen: boolean, enabled: boolean): Shortcut | null {
  if (!enabled || modalOpen || event.defaultPrevented || event.isComposing || event.repeat || event.ctrlKey || event.metaKey || event.altKey) return null
  if (typeof Element !== 'undefined' && event.target instanceof Element && event.target.closest('input, textarea, select, [contenteditable]:not([contenteditable="false"]), [role="textbox"]')) return null
  if (event.shiftKey && event.key !== '?' && event.key !== 'N') return null
  const key = event.key === 'n' ? 'N' : event.key === 'l' ? 'L' : event.key
  return shortcutGuide.find((entry) => entry.key === key)?.key ?? null
}
