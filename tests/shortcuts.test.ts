import assert from 'node:assert/strict'
import test from 'node:test'
import { shortcutGuide, workspaceShortcut } from '../src/shortcuts'

function keyEvent(key: string, overrides: Partial<KeyboardEvent> = {}) {
  return { key, target: null, defaultPrevented: false, isComposing: false, repeat: false, ctrlKey: false, metaKey: false, altKey: false, shiftKey: false, ...overrides } as unknown as KeyboardEvent
}

test('the shortcut guide lists L for locking the canvas', () => {
  assert.ok(shortcutGuide.some((entry) => entry.key === 'L' && entry.label === 'Lock canvas'))
})

test('lowercase l toggles the canvas lock shortcut but Shift+L does not', () => {
  assert.equal(workspaceShortcut(keyEvent('l'), false, true), 'L')
  assert.equal(workspaceShortcut(keyEvent('L', { shiftKey: true }), false, true), null)
  assert.equal(workspaceShortcut(keyEvent('l', { ctrlKey: true }), false, true), null)
  assert.equal(workspaceShortcut(keyEvent('l'), false, false), null)
})
