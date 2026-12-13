import test from 'node:test'
import assert from 'node:assert/strict'
import { canExportPng, defaultExportPadding, exportPadding, makeTopologyMermaid, makeTopologySvg, maxExportPadding, type ExportNode, type MermaidNode } from '../src/topologyExport'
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

test('image export keeps valid coordinates for IDs like constructor and __proto__', () => {
  const ids = ['constructor', '__proto__', 'a']
  const edges = [{ source: 'constructor', target: '__proto__' }, { source: '__proto__', target: 'a' }]
  const positions = autoLayout(ids.map((id) => ({ id })), edges, { direction: 'TB' })
  const positioned = withPositions(ids.map((id) => ({ id, position: { x: 0, y: 0 } })), positions)
  const result = makeTopologySvg(positioned.map((entry) => node(entry.id, entry.position.x, entry.position.y)), edges, palette, { padding: 0 })
  assert.ok(result)
  assert.ok(!result.svg.includes('NaN'))
  assert.match(result.svg, /translate\(0 264\)/)
  assert.equal((result.svg.match(/marker-end=/g) ?? []).length, 2)
  assert.match(result.svg, /<title>Project constructor<\/title>/)
  assert.match(result.svg, /<title>Project __proto__<\/title>/)
})

test('PNG export limits account for the chosen 2x or 3x scale', () => {
  assert.equal(canExportPng(2000, 2000, 2), true)
  assert.equal(canExportPng(2000, 2000, 3), false)
  assert.equal(canExportPng(4000, 1000, 2), true)
  assert.equal(canExportPng(4000, 1000, 3), false)
})

const mermaidNode = (id: string, kind: MermaidNode['kind'], name: string): MermaidNode => ({ id, kind, name })

test('Mermaid export groups nodes by kind and links them left to right by default', () => {
  const result = makeTopologyMermaid([
    mermaidNode('site', 'domain', 'example.com'),
    mermaidNode('app', 'project', 'Web App'),
    mermaidNode('db', 'database', 'Main DB'),
  ], [
    { source: 'site', target: 'app' },
    { source: 'app', target: 'db' },
  ])
  assert.equal(result, [
    '```mermaid',
    'flowchart LR',
    '  subgraph domain["Domains"]',
    '    n0["example.com"]',
    '  end',
    '  subgraph project["Projects"]',
    '    n1["Web App"]',
    '  end',
    '  subgraph database["Databases"]',
    '    n2["Main DB"]',
    '  end',
    '  n0 --> n1',
    '  n1 --> n2',
    '```',
    '',
  ].join('\n'))
})

test('Mermaid export supports top-down graph TD direction', () => {
  const result = makeTopologyMermaid([mermaidNode('app', 'project', 'Web App')], [], 'TD')
  assert.ok(result)
  assert.match(result, /^```mermaid\ngraph TD\n/)
})

test('Mermaid export escapes labels and never emits raw resource ids', () => {
  const result = makeTopologyMermaid([
    mermaidNode('end', 'project', 'A "quoted" [app]; <b> & more'),
    mermaidNode('graph', 'service', 'Worker\nAPI'),
  ], [{ source: 'end', target: 'graph' }])
  assert.ok(result)
  assert.match(result, /n0\["A #34;quoted#34; #91;app#93;#59; #60;b#62; #38; more"\]/)
  assert.match(result, /n1\["Worker API"\]/)
  assert.match(result, /n0 --> n1/)
  assert.ok(!result.includes('end[') && !result.includes('graph['))
})

test('Mermaid export drops unknown and duplicate edges and duplicate nodes', () => {
  const result = makeTopologyMermaid([
    mermaidNode('app', 'project', 'Web App'),
    mermaidNode('app', 'project', 'Duplicate'),
    mermaidNode('db', 'database', 'Main DB'),
  ], [
    { source: 'app', target: 'db' },
    { source: 'app', target: 'db' },
    { source: 'app', target: 'missing' },
    { source: 'missing', target: 'db' },
  ])
  assert.ok(result)
  assert.equal((result.match(/-->/g) ?? []).length, 1)
  assert.ok(!result.includes('Duplicate'))
})

test('Mermaid export returns null for an empty graph', () => {
  assert.equal(makeTopologyMermaid([], []), null)
})
