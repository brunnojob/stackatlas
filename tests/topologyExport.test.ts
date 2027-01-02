import test from 'node:test'
import assert from 'node:assert/strict'
import { canExportPng, defaultExportPadding, exportPadding, makeTopologyDot, makeTopologyDrawio, makeTopologyMermaid, makeTopologyPlantUml, makeTopologySvg, placeEdgeBadge, maxExportPadding, type ExportNode, type MermaidNode } from '../src/topologyExport'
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

test('Mermaid includes optional edge labels without breaking the pipe delimiter', () => {
  const nodes = [mermaidNode('app', 'project', 'App'), mermaidNode('db', 'database', 'Database')]
  const result = makeTopologyMermaid(nodes, [{ source: 'app', target: 'db', label: 'SQL (TLS) | "quoted" <tag>' }])
  assert.match(result!, /n0 -->\|"SQL \(TLS\) #124; #34;quoted#34; #60;tag#62;"\| n1/)
  assert.match(makeTopologyMermaid(nodes, [{ source: 'app', target: 'db' }])!, /n0 --> n1/)
})

test('PlantUML export groups components by kind and labels the arrows', () => {
  const result = makeTopologyPlantUml([
    mermaidNode('site', 'domain', 'example.com'),
    mermaidNode('app', 'project', 'Web App'),
    mermaidNode('db', 'database', 'Main DB'),
  ], [
    { source: 'site', target: 'app' },
    { source: 'app', target: 'db', label: 'SQL (TLS)' },
  ])
  assert.equal(result, [
    '@startuml',
    'package "Domains" {',
    '  component "example.com" as c0',
    '}',
    'package "Projects" {',
    '  component "Web App" as c1',
    '}',
    'package "Databases" {',
    '  component "Main DB" as c2',
    '}',
    '  c0 --> c1',
    '  c1 --> c2 : SQL (TLS)',
    '@enduml',
    '',
  ].join('\n'))
})

test('PlantUML export quotes labels safely and never emits raw resource ids', () => {
  const result = makeTopologyPlantUml([
    mermaidNode('end', 'project', 'A "quoted" [app]; <b> & more'),
    mermaidNode('@enduml', 'service', 'Worker\nAPI'),
  ], [{ source: 'end', target: '@enduml', label: 'HTTP\r\n"raw"' }])
  assert.ok(result)
  assert.match(result, /^@startuml\n/)
  assert.match(result, /component "A 'quoted' \[app\]; <b> & more" as c0/)
  assert.match(result, /component "Worker API" as c1/)
  assert.match(result, /c0 --> c1 : HTTP 'raw'/)
  assert.equal((result.match(/@enduml/g) ?? []).length, 1)
  assert.ok(!result.includes('as end') && !result.includes('as @enduml'))
})

test('PlantUML export drops unknown and duplicate edges and duplicate nodes', () => {
  const result = makeTopologyPlantUml([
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
  assert.equal(makeTopologyPlantUml([], []), null)
})

test('DOT export writes a digraph with node labels and directed edges', () => {
  const result = makeTopologyDot([
    mermaidNode('site', 'domain', 'example.com'),
    mermaidNode('app', 'project', 'Web App'),
    mermaidNode('db', 'database', 'Main DB'),
  ], [
    { source: 'site', target: 'app' },
    { source: 'app', target: 'db', label: 'SQL' },
  ])
  assert.equal(result, [
    'digraph StackAtlas {',
    '  n0 [label="example.com"];',
    '  n1 [label="Web App"];',
    '  n2 [label="Main DB"];',
    '  n0 -> n1;',
    '  n1 -> n2 [label="SQL"];',
    '}',
    '',
  ].join('\n'))
})

test('DOT export escapes quotes, backslashes and control characters', () => {
  const result = makeTopologyDot([
    mermaidNode('end', 'project', 'A "quoted" \\ app\nAPI'),
    mermaidNode('graph', 'service', 'Worker\tPool'),
  ], [{ source: 'end', target: 'graph', label: 'gRPC "TLS" \\ v2' }])
  assert.ok(result)
  assert.match(result, /n0 \[label="A \\"quoted\\" \\\\ app API"\];/)
  assert.match(result, /n1 \[label="Worker Pool"\];/)
  assert.match(result, /n0 -> n1 \[label="gRPC \\"TLS\\" \\\\ v2"\];/)
  assert.ok(!result.includes('end[') && !result.includes('graph['))
})

test('DOT export drops unknown and duplicate edges and duplicate nodes', () => {
  const result = makeTopologyDot([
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
  assert.equal((result.match(/->/g) ?? []).length, 1)
  assert.ok(!result.includes('Duplicate'))
  assert.ok(!result.includes('missing'))
})

test('DOT export returns null for an empty graph', () => {
  assert.equal(makeTopologyDot([], []), null)
})

test('Draw.io export writes valid mxfile XML preserving labels, positions and edges', () => {
  const xml = makeTopologyDrawio([
    { id: 'site', x: 12.4, y: 24.6, kind: 'domain', name: 'example.com' },
    { id: 'app', x: 260, y: 25, kind: 'project', name: 'Web App' },
    { id: 'db', x: 520, y: 140, kind: 'database', name: 'Main DB' },
  ], [
    { source: 'site', target: 'app' },
    { source: 'app', target: 'db', label: 'SQL', style: 'dashed' },
  ])
  assert.ok(xml)
  assert.match(xml, /^<\?xml version="1\.0" encoding="UTF-8"\?>\n<mxfile host="StackAtlas">/)
  assert.match(xml, /<diagram id="stackatlas-topology" name="Topology">/)
  assert.match(xml, /<mxCell id="0" \/>/)
  assert.match(xml, /<mxCell id="1" parent="0" \/>/)
  assert.match(xml, /<mxCell id="n0" value="example\.com" style="rounded=1;whiteSpace=wrap;html=0;" vertex="1" parent="1">\n\s+<mxGeometry x="12" y="25" width="195" height="80" as="geometry" \/>/)
  assert.match(xml, /<mxCell id="n1" value="Web App"[^>]*vertex="1" parent="1">\n\s+<mxGeometry x="260" y="25" width="195" height="80" as="geometry" \/>/)
  assert.match(xml, /<mxCell id="n2" value="Main DB"[^>]*vertex="1" parent="1">\n\s+<mxGeometry x="520" y="140" width="195" height="80" as="geometry" \/>/)
  assert.match(xml, /<mxCell id="e0" value="" style="[^"]*html=0;" edge="1" parent="1" source="n0" target="n1">/)
  assert.match(xml, /<mxCell id="e1" value="SQL" style="[^"]*dashed=1;" edge="1" parent="1" source="n1" target="n2">/)
  assert.match(xml, /<\/mxfile>\n$/)
})

test('Draw.io export escapes XML characters, strips invalid control chars and avoids raw ids', () => {
  const xml = makeTopologyDrawio([
    { id: '0', x: 0, y: 0, kind: 'project', name: 'A & <B> "quoted" \'single\'\u0000' },
    { id: '__proto__', x: Number.NaN, y: 80, kind: 'service', name: 'Worker' },
  ], [{ source: '0', target: '__proto__', label: 'a < b & "c"' }])
  assert.ok(xml)
  assert.match(xml, /id="n0" value="A &amp; &lt;B&gt; &quot;quoted&quot; &apos;single&apos;"/)
  assert.match(xml, /id="n1" value="Worker"[^>]*>\n\s+<mxGeometry x="0" y="80"/)
  assert.match(xml, /id="e0" value="a &lt; b &amp; &quot;c&quot;"[^>]*source="n0" target="n1"/)
  assert.ok(!xml.includes('__proto__'))
  assert.ok(!xml.includes('\u0000'))
})

test('Draw.io export drops unknown and duplicate edges and duplicate nodes and handles empty input', () => {
  const xml = makeTopologyDrawio([
    { id: 'app', x: 0, y: 0, kind: 'project', name: 'Web App' },
    { id: 'app', x: 50, y: 50, kind: 'project', name: 'Duplicate' },
    { id: 'db', x: 240, y: 0, kind: 'database', name: 'Main DB' },
  ], [
    { source: 'app', target: 'db' },
    { source: 'app', target: 'db' },
    { source: 'app', target: 'missing' },
    { source: 'missing', target: 'db' },
  ])
  assert.ok(xml)
  assert.equal((xml.match(/edge="1"/g) ?? []).length, 1)
  assert.equal((xml.match(/vertex="1"/g) ?? []).length, 2)
  assert.ok(!xml.includes('Duplicate'))
  assert.equal(makeTopologyDrawio([], []), null)
})

test('SVG export marks dashed and flowing edges while default edges stay solid', () => {
  const nodes = [node('a', 0, 0), node('b', 240, 0)]
  const result = makeTopologySvg(nodes, [
    { source: 'a', target: 'b', style: 'dashed' },
    { source: 'a', target: 'b', style: 'solid', flow: true },
  ], palette)
  assert.ok(result)
  assert.equal((result.svg.match(/stroke-dasharray="6 4"/g) ?? []).length, 1)
  assert.match(result.svg, /class="edge-flow"[^>]*stroke-dasharray="2 7"/)
  assert.match(result.svg, /prefers-reduced-motion:reduce/)
  const plain = makeTopologySvg(nodes, [{ source: 'a', target: 'b' }], palette)
  assert.ok(plain)
  assert.ok(!plain.svg.includes('edge-flow'))
  assert.ok(!plain.svg.includes('stroke-dasharray'))
})

test('SVG export shows a safe edge label so PNG snapshots inherit it', () => {
  const result = makeTopologySvg([node('a', 0, 0), node('b', 240, 0)], [
    { source: 'a', target: 'b', label: 'HTTP & <tag>' },
  ], palette)
  assert.ok(result)
  assert.match(result.svg, /HTTP &amp; &lt;tag&gt;/)
  assert.doesNotMatch(result.svg, /HTTP & <tag>/)
})

test('edge badges avoid all cards in default, vertical and overlapping layouts', () => {
  const cases = [
    [node('a', 0, 0), node('b', 240, 0)],
    [node('a', 0, 0), node('b', 0, 132)],
    [node('a', 0, 0), node('b', 80, 30), node('c', -50, -70)],
  ]
  for (const nodes of cases) {
    for (const label of ['Postgres', 'x'.repeat(40), '😀'.repeat(20)]) {
      const result = makeTopologySvg(nodes, [{ source: 'a', target: 'b', label }], palette, { padding: 0 })
      assert.ok(result)
      const match = result.svg.match(/<g class="edge-badge"><rect x="([^"]+)" y="([^"]+)" width="([^"]+)" height="([^"]+)"/)
      assert.ok(match, 'expected a label badge')
      const [x, y, width, height] = match.slice(1).map(Number)
      for (const card of nodes) {
        assert.ok(x + width <= card.x || x >= card.x + 195 || y + height <= card.y || y >= card.y + 80,
          'badge must not cover a card')
      }
      const viewBox = result.svg.match(/viewBox="([^"]+)"/)![1].split(' ').map(Number)
      assert.ok(x >= viewBox[0] && y >= viewBox[1])
      assert.ok(x + width <= viewBox[0] + viewBox[2] && y + height <= viewBox[1] + viewBox[3])
    }
  }
})

test('overlapping edge badges reserve distinct locations and displaced badges keep a leader', () => {
  const result = makeTopologySvg([node('a', 0, 0), node('b', 240, 0)], [
    { source: 'a', target: 'b', label: 'Postgres' },
    { source: 'a', target: 'b', label: 'REST' },
  ], palette)
  assert.ok(result)
  const badges = [...result.svg.matchAll(/<g class="edge-badge"><rect x="([^"]+)" y="([^"]+)" width="([^"]+)" height="([^"]+)"/g)]
    .map((match) => match.slice(1).map(Number))
  assert.equal(badges.length, 2)
  const [[ax, ay, aw, ah], [bx, by, bw, bh]] = badges
  assert.ok(ax + aw <= bx || bx + bw <= ax || ay + ah <= by || by + bh <= ay)
  assert.match(result.svg, /class="edge-badge-leader"/)
})

test('live edge badges prefer a clear gap inside the card layout', () => {
  const obstacles = [
    { x: 0, y: 0, width: 195, height: 80 },
    { x: 240, y: 0, width: 195, height: 80 },
    { x: 600, y: 132, width: 195, height: 80 },
  ]
  const text = 'x'.repeat(40)
  const nearest = placeEdgeBadge(text, 217.5, 40, obstacles)
  assert.ok(nearest.y + nearest.height <= 0)
  const bounded = placeEdgeBadge(text, 217.5, 40, obstacles, { top: 0, bottom: 212 })
  assert.ok(bounded.y >= 80)
  assert.ok(bounded.y + bounded.height <= 212)
  assert.deepEqual(placeEdgeBadge(text, 217.5, 40, obstacles.slice(0, 2), { top: 0, bottom: 80 }), nearest)
})
