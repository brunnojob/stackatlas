import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { darkSchemeQuery, nextTheme, readThemePreference, resolveTheme, themeColors, themeForScheme, themePreferences, themes, type Theme } from '../src/theme'

const resourceKinds = ['domain', 'project', 'database', 'service', 'subscription'] as const

const css = readFileSync(new URL('../src/styles.css', import.meta.url), 'utf8')

function readTokens(selector: string) {
  const start = css.indexOf(selector)
  assert.ok(start >= 0, `missing selector ${selector}`)
  const body = css.slice(css.indexOf('{', start), css.indexOf('\n}', start))
  return Object.fromEntries([...body.matchAll(/--([\w-]+):\s*([^;]+);/g)].map(([, name, value]) => [name, value.trim()]))
}

const matte = readTokens(':root, [data-theme="matte"]')
const palettes: Record<Theme, Record<string, string>> = {
  matte,
  light: { ...matte, ...readTokens('[data-theme="light"] {') },
  black: { ...matte, ...readTokens('[data-theme="black"] {') },
}

const channels = (hex: string) => [1, 3, 5].map((index) => parseInt(hex.slice(index, index + 2), 16) / 255)
const luminance = (hex: string) => channels(hex)
  .map((value) => (value <= 0.03928 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4))
  .reduce((total, value, index) => total + value * [0.2126, 0.7152, 0.0722][index], 0)
const contrast = (one: string, other: string) => {
  const [high, low] = [luminance(one), luminance(other)].sort((a, b) => b - a)
  return (high + 0.05) / (low + 0.05)
}

test('the system preference follows the operating system color scheme', () => {
  assert.match(darkSchemeQuery, /prefers-color-scheme:\s*dark/)
  assert.equal(themeForScheme(true), 'matte')
  assert.equal(themeForScheme(false), 'light')
  assert.equal(resolveTheme('system', true), 'matte')
  assert.equal(resolveTheme('system', false), 'light')
  for (const theme of themes) assert.equal(resolveTheme(theme, true), theme)
})

test('stored theme preferences fall back to the default palette', () => {
  assert.deepEqual([...themePreferences], ['light', 'matte', 'black', 'system'])
  assert.equal(readThemePreference('system'), 'system')
  assert.equal(readThemePreference('light'), 'light')
  assert.equal(readThemePreference(null), 'matte')
  assert.equal(readThemePreference(undefined), 'matte')
  assert.equal(readThemePreference('neon'), 'matte')
})

test('the quick action toggles between a light and a dark palette', () => {
  assert.equal(nextTheme('light'), 'matte')
  assert.equal(nextTheme('matte'), 'light')
  assert.equal(nextTheme('black'), 'light')
})

test('every palette has a browser theme color', () => {
  for (const theme of themes) assert.match(themeColors[theme], /^#[0-9a-f]{6}$/)
})

test('canvas labels, tones, and badges stay readable in both themes', () => {
  for (const theme of ['light', 'matte'] as const) {
    for (const token of ['text', 'secondary', 'muted', 'success', 'critical', 'warning', 'progress', ...resourceKinds.map((kind) => `${kind}-tone`)]) {
      for (const surface of ['canvas', 'surface'] as const) {
        const ratio = contrast(palettes[theme][token], palettes[theme][surface])
        assert.ok(ratio >= 4.5, `${theme} --${token} on --${surface} is only ${ratio.toFixed(2)}:1`)
      }
    }
  }
})

test('canvas edges stay visible against the canvas in both themes', () => {
  for (const theme of themes) {
    for (const kind of resourceKinds) {
      const ratio = contrast(palettes[theme][`${kind}-edge`], palettes[theme].canvas)
      assert.ok(ratio >= 4.5, `${theme} --${kind}-edge on --canvas is only ${ratio.toFixed(2)}:1`)
    }
  }
})

test('the light palette overrides every token the canvas paints with', () => {
  const light = readTokens('[data-theme="light"] {')
  for (const kind of resourceKinds) {
    assert.ok(light[`${kind}-tone`] && light[`${kind}-edge`], `light --${kind} colors are missing`)
  }
  for (const token of ['canvas', 'surface', 'border', 'text', 'muted', 'accent', 'success', 'warning', 'critical', 'progress']) {
    assert.ok(light[token], `light --${token} is missing`)
  }
})
