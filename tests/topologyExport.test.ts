import test from 'node:test'
import assert from 'node:assert/strict'
import { canExportPng, defaultExportPadding, exportPadding, makeTopologySvg, maxExportPadding, type ExportNode } from '../src/topologyExport'
import { autoLayout, withPositions } from '../src/layout'

const palette = {
  canvas: '#abcdef', surface: '#111111', border: '#222222', text: '#333333', muted: '#444444',
  kinds: {
    domain: { tone: '#aaa111', edge: '#bbb222' },
    project: { tone: '#ccc333', edge: '#ddd444' },
    database: { tone: '#eee555', edge: '#fff666' },
    service: { tone: '#123777', edge: '#456888' },
    subscription: { tone: '#789999', edge: '#012aaa' },
  },
}

const node = (id: string, x: number, y: number): ExportNode => ({
  id, x, y, kind: 'project', name: `Project ${id}`, subtitle: 'TypeScript', status: 'In progress',
})

test('SVG export fits every node with the configured padding', () => {
  const result = makeTopologySvg([node('a', 100, 50), node('b', 360, 220)], [], palette, { padding: 40 })
  assert.ok(result)
  assert.equal(result.width, 195 + 260 + 80)
  assert.equal(result.height, 80 + 170 + 80)
  assert.match(result.svg, /viewBox="60 10 535 330"/)
  assert.match(result.svg, /Project a/)
  assert.match(result.svg, /Project b/)
  assert.match(result.svg, /fill="#abcdef"/)
})

test('padding is clamped to safe bounds and defaults when invalid', () => {
  assert.equal(exportPadding(undefined), defaultExportPadding)
  assert.equal(exportPadding(Number.NaN), defaultExportPadding)
  assert.equal(exportPadding(-10), 0)
  assert.equal(exportPadding(50.6), 51)
  assert.equal(exportPadding(10_000), maxExportPadding)
})

test('transparent export omits the canvas background but keeps themed cards', () => {
  const opaque = makeTopologySvg([node('a', 0, 0)], [], palette)
  const transparent = makeTopologySvg([node('a', 0, 0)], [], palette, { transparent: true })
  assert.ok(opaque && transparent)
  assert.match(opaque.svg, /fill="#abcdef"/)
  assert.ok(!transparent.svg.includes('fill="#abcdef"'))
  assert.match(transparent.svg, /fill="#111111"/)
})

test('edges stay inside the fitted bounds and unknown edges are ignored', () => {
  const result = makeTopologySvg([node('a', 0, 0), node('b', 240, 0)], [
    { source: 'a', target: 'b' },
    { source: 'a', target: 'missing' },
  ], palette, { padding: 10 })
  assert.ok(result)
  assert.equal((result.svg.match(/marker-end=/g) ?? []).length, 1)
  assert.equal(result.width, 195 + 240 + 20)
})

test('backward edges expand the fitted bounds instead of clipping the route', () => {
  const result = makeTopologySvg([node('a', 240, 0), node('b', 0, 0)], [{ source: 'a', target: 'b' }], palette, { padding: 10 })
  assert.ok(result)
  assert.equal(result.width, 495)
  assert.equal(result.height, 100)
})

test('export built from current canvas positions uses the auto-layout coordinates, not defaults', () => {
  const canvasNodes = [
    { id: 'a', position: { x: 0, y: 0 } },
    { id: 'b', position: { x: 240, y: 0 } },
    { id: 'c', position: { x: 480, y: 0 } },
  ]
  const edges = [{ source: 'a', target: 'b' }, { source: 'b', target: 'c' }]
  const current = autoLayout(canvasNodes, edges, { direction: 'TB' })
  // Mirrors Topology.tsx: exportImage maps the positioned (selected) nodes.
  const positioned = withPositions(canvasNodes, current)
  const result = makeTopologySvg(positioned.map((entry) => node(entry.id, entry.position.x, entry.position.y)), edges, palette, { padding: 0 })
  assert.ok(result)
  // Tall TB stack fits height 264+80; the default row would be 80 tall.
  assert.equal(result.height, 264 + 80)
  assert.match(result.svg, /translate\(0 264\)/)
})

test('PNG export limits account for the chosen 2x or 3x scale', () => {
  assert.equal(canExportPng(2000, 2000, 2), true)
  assert.equal(canExportPng(2000, 2000, 3), false)
  assert.equal(canExportPng(4000, 1000, 2), true)
  assert.equal(canExportPng(4000, 1000, 3), false)
})
