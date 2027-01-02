import { Position, getSmoothStepPath } from '@xyflow/react'
import type { EdgeStyle, NodeStatus, ResourceKind } from './model'

export type ExportNode = {
  id: string
  x: number
  y: number
  kind: ResourceKind
  name: string
  subtitle: string
  status: string
  nodeStatus?: NodeStatus
}
type ExportEdge = { source: string; target: string; label?: string; style?: EdgeStyle; flow?: boolean }
type Palette = {
  canvas: string
  surface: string
  border: string
  text: string
  muted: string
  kinds: Record<ResourceKind, { tone: string; edge: string }>
  nodeStatuses?: Record<NodeStatus, string>
}

const defaultNodeStatusColors: Record<NodeStatus, string> = {
  active: '#8ce4b3',
  planned: '#a5c0ff',
  warning: '#f3c985',
  deprecated: '#a4afc3',
}
export type ExportOptions = {
  padding?: number
  transparent?: boolean
}
export type PngScale = 2 | 3
export type MermaidDirection = 'TD' | 'LR'
export type MermaidNode = Pick<ExportNode, 'id' | 'kind' | 'name'>
export type DrawioNode = Pick<ExportNode, 'id' | 'x' | 'y' | 'kind' | 'name'>

const mermaidGroups: { kind: ResourceKind; label: string }[] = [
  { kind: 'domain', label: 'Domains' },
  { kind: 'project', label: 'Projects' },
  { kind: 'database', label: 'Databases' },
  { kind: 'service', label: 'Services' },
  { kind: 'subscription', label: 'Infra / Subscriptions' },
]

function mermaidLabel(value: string) {
  return value.replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim()
    .replace(/["#&<>%;\\`\[\]]/g, (character) => `#${character.charCodeAt(0)};`)
}

/**
 * Serialize the topology graph as a fenced Mermaid diagram, ready to paste
 * into a README. Node ids are replaced with positional ids so arbitrary
 * resource ids (including Mermaid keywords) cannot break the syntax, and
 * edges pointing at unknown nodes or repeating an earlier edge are dropped.
 * Returns null for an empty graph, mirroring makeTopologySvg.
 */
export function makeTopologyMermaid(nodes: MermaidNode[], edges: ExportEdge[], direction: MermaidDirection = 'LR') {
  const unique = nodes.filter((node, index) => nodes.findIndex((item) => item.id === node.id) === index)
  if (!unique.length) return null
  const mermaidId = new Map(unique.map((node, index) => [node.id, `n${index}`]))
  const lines = ['```mermaid', direction === 'TD' ? 'graph TD' : 'flowchart LR']
  for (const { kind, label } of mermaidGroups) {
    const members = unique.filter((node) => node.kind === kind)
    if (!members.length) continue
    lines.push(`  subgraph ${kind}["${mermaidLabel(label)}"]`)
    for (const node of members) lines.push(`    ${mermaidId.get(node.id)}["${mermaidLabel(node.name)}"]`)
    lines.push('  end')
  }
  const seen = new Set<string>()
  for (const { source, target, label } of edges) {
    const from = mermaidId.get(source), to = mermaidId.get(target)
    if (!from || !to || seen.has(`${from}->${to}`)) continue
    seen.add(`${from}->${to}`)
    const text = mermaidLabel(label ?? '').replace(/\|/g, '#124;')
    lines.push(`  ${from} -->${text ? `|"${text}"|` : ''} ${to}`)
  }
  lines.push('```', '')
  return lines.join('\n')
}

function plantUmlLabel(value: string) {
  return value.replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim()
    .replace(/"/g, "'")
}

/**
 * Serialize the topology graph as a PlantUML component diagram, ready to paste
 * into an RFC, ADR or Confluence page. Component ids are positional so arbitrary
 * resource ids (including PlantUML keywords) cannot break the syntax, and edges
 * pointing at unknown nodes or repeating an earlier edge are dropped.
 * Returns null for an empty graph, mirroring makeTopologyMermaid.
 */
export function makeTopologyPlantUml(nodes: MermaidNode[], edges: ExportEdge[]) {
  const unique = nodes.filter((node, index) => nodes.findIndex((item) => item.id === node.id) === index)
  if (!unique.length) return null
  const componentId = new Map(unique.map((node, index) => [node.id, `c${index}`]))
  const lines = ['@startuml']
  for (const { kind, label } of mermaidGroups) {
    const members = unique.filter((node) => node.kind === kind)
    if (!members.length) continue
    lines.push(`package "${label}" {`)
    for (const node of members) lines.push(`  component "${plantUmlLabel(node.name)}" as ${componentId.get(node.id)}`)
    lines.push('}')
  }
  const seen = new Set<string>()
  for (const { source, target, label } of edges) {
    const from = componentId.get(source), to = componentId.get(target)
    if (!from || !to || seen.has(`${from}->${to}`)) continue
    seen.add(`${from}->${to}`)
    const text = plantUmlLabel(label ?? '')
    lines.push(`  ${from} --> ${to}${text ? ` : ${text}` : ''}`)
  }
  lines.push('@enduml', '')
  return lines.join('\n')
}

function dotLabel(value: string) {
  return value.replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim()
    .replace(/[\\"]/g, (character) => `\\${character}`)
}

/**
 * Serialize the topology graph as a Graphviz DOT digraph. Node ids are replaced
 * with positional ids so arbitrary resource ids (including DOT keywords) cannot
 * break the syntax, labels escape quotes, backslashes and control characters,
 * and edges pointing at unknown nodes or repeating an earlier edge are dropped.
 * Returns null for an empty graph, mirroring makeTopologyMermaid.
 */
export function makeTopologyDot(nodes: MermaidNode[], edges: ExportEdge[]) {
  const unique = nodes.filter((node, index) => nodes.findIndex((item) => item.id === node.id) === index)
  if (!unique.length) return null
  const dotId = new Map(unique.map((node, index) => [node.id, `n${index}`]))
  const lines = ['digraph StackAtlas {']
  for (const node of unique) lines.push(`  ${dotId.get(node.id)} [label="${dotLabel(node.name)}"];`)
  const seen = new Set<string>()
  for (const { source, target, label } of edges) {
    const from = dotId.get(source), to = dotId.get(target)
    if (!from || !to || seen.has(`${from}->${to}`)) continue
    seen.add(`${from}->${to}`)
    const text = dotLabel(label ?? '')
    lines.push(`  ${from} -> ${to}${text ? ` [label="${text}"]` : ''};`)
  }
  lines.push('}', '')
  return lines.join('\n')
}

function drawioCoord(value: number) {
  return Number.isFinite(value) ? Math.round(value) : 0
}

/**
 * Serialize the topology graph as a Draw.io / diagrams.net compatible mxfile XML
 * document preserving node labels, positions and directed edge connections.
 * Node ids are mapped to positional mxCell ids so arbitrary resource ids cannot
 * collide with Draw.io's reserved root cells (0 and 1) or break XML attributes.
 * Returns null for an empty graph, mirroring makeTopologyMermaid and makeTopologyDot.
 */
export function makeTopologyDrawio(nodes: DrawioNode[], edges: ExportEdge[]) {
  const unique = nodes.filter((node, index) => nodes.findIndex((item) => item.id === node.id) === index)
  if (!unique.length) return null
  const cellId = new Map(unique.map((node, index) => [node.id, `n${index}`]))
  const lines = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<mxfile host="StackAtlas">',
    '  <diagram id="stackatlas-topology" name="Topology">',
    '    <mxGraphModel dx="1000" dy="600" grid="1" gridSize="10" guides="1" tooltips="1" connect="1" arrows="1" fold="1" page="1" pageScale="1" pageWidth="1169" pageHeight="827">',
    '      <root>',
    '        <mxCell id="0" />',
    '        <mxCell id="1" parent="0" />',
  ]
  for (const node of unique) {
    const id = cellId.get(node.id)!
    const value = escapeXml(node.name)
    lines.push(
      `        <mxCell id="${id}" value="${value}" style="rounded=1;whiteSpace=wrap;html=0;" vertex="1" parent="1">`,
      `          <mxGeometry x="${drawioCoord(node.x)}" y="${drawioCoord(node.y)}" width="${nodeWidth}" height="${nodeHeight}" as="geometry" />`,
      '        </mxCell>',
    )
  }
  const seen = new Set<string>()
  let edgeIndex = 0
  for (const { source, target, label, style } of edges) {
    const from = cellId.get(source), to = cellId.get(target)
    if (!from || !to || seen.has(`${from}->${to}`)) continue
    seen.add(`${from}->${to}`)
    const edgeStyle = `edgeStyle=orthogonalEdgeStyle;rounded=1;orthogonalLoop=1;jettySize=auto;html=0;${style === 'dashed' ? 'dashed=1;' : ''}`
    const value = escapeXml((label ?? '').trim())
    lines.push(
      `        <mxCell id="e${edgeIndex++}" value="${value}" style="${edgeStyle}" edge="1" parent="1" source="${from}" target="${to}">`,
      '          <mxGeometry relative="1" as="geometry" />',
      '        </mxCell>',
    )
  }
  lines.push(
    '      </root>',
    '    </mxGraphModel>',
    '  </diagram>',
    '</mxfile>',
    '',
  )
  return lines.join('\n')
}

const nodeWidth = 195
const nodeHeight = 80
export type DiagramRect = { x: number; y: number; width: number; height: number }

export function topologyConnectionPath(from: DiagramRect, to: DiagramRect) {
  return getSmoothStepPath({
    sourceX: from.x + from.width, sourceY: from.y + from.height / 2, sourcePosition: Position.Right,
    targetX: to.x, targetY: to.y + to.height / 2, targetPosition: Position.Left,
  })
}

/** Keep badges near their edge midpoint without obscuring cards or earlier badges. */
export function placeEdgeBadge(text: string, centerX: number, centerY: number, obstacles: DiagramRect[], preferredY?: { top: number; bottom: number }): DiagramRect {
  const width = Array.from(text).reduce((size, char) => size + (char.codePointAt(0)! > 255 ? 12 : 8), 10)
  const height = 20, gap = 4
  const x = centerX - width / 2
  // A badge at this x cannot intersect rectangles within these y intervals.
  const forbidden = obstacles
    .filter((rect) => x < rect.x + rect.width + gap && x + width > rect.x - gap)
    .map((rect) => ({ top: rect.y - height / 2 - gap, bottom: rect.y + rect.height + height / 2 + gap }))
    .sort((a, b) => a.top - b.top)
  const merged: typeof forbidden = []
  for (const interval of forbidden) {
    const last = merged.at(-1)
    if (last && interval.top <= last.bottom) last.bottom = Math.max(last.bottom, interval.bottom)
    else merged.push(interval)
  }
  const conflict = merged.find(({ top, bottom }) => centerY > top && centerY < bottom)
  if (conflict) {
    const topInside = preferredY && conflict.top - height / 2 >= preferredY.top
    const bottomInside = preferredY && conflict.bottom + height / 2 <= preferredY.bottom
    centerY = topInside !== bottomInside
      ? (topInside ? conflict.top : conflict.bottom)
      : (centerY - conflict.top <= conflict.bottom - centerY ? conflict.top : conflict.bottom)
  }
  return { x, y: centerY - height / 2, width, height }
}
export const defaultExportPadding = 28
export const maxExportPadding = 200
export const exportPixelLimit = 16_000_000
export const exportDimensionLimit = 8192
const textEntities: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' }

export function escapeXml(text: string) {
  return text.replace(/[^\u0009\u000A\u000D\u0020-\uD7FF\uE000-\uFFFD\u{10000}-\u{10FFFF}]/gu, '')
    .replace(/[&<>"']/g, (char) => textEntities[char])
}

export function exportPadding(value: number | undefined) {
  if (value === undefined || !Number.isFinite(value)) return defaultExportPadding
  return Math.min(maxExportPadding, Math.max(0, Math.round(value)))
}

function pathBounds(path: string) {
  const values = path.match(/-?(?:\d+\.?\d*|\.\d+)(?:e[-+]?\d+)?/gi)
  if (!values) return null
  let left = Infinity, top = Infinity, right = -Infinity, bottom = -Infinity
  for (let index = 0; index + 1 < values.length; index += 2) {
    const x = Number(values[index]), y = Number(values[index + 1])
    left = Math.min(left, x)
    top = Math.min(top, y)
    right = Math.max(right, x)
    bottom = Math.max(bottom, y)
  }
  return { left, top, right, bottom }
}

export function makeTopologySvg(nodes: ExportNode[], edges: ExportEdge[], palette: Palette, options: ExportOptions = {}) {
  if (!nodes.length) return null
  const padding = exportPadding(options.padding)
  let left = Infinity, top = Infinity, right = -Infinity, bottom = -Infinity
  const byId = new Map<string, ExportNode>()
  for (const node of nodes) {
    left = Math.min(left, node.x)
    top = Math.min(top, node.y)
    right = Math.max(right, node.x + nodeWidth)
    bottom = Math.max(bottom, node.y + nodeHeight)
    byId.set(node.id, node)
  }
  const obstacles: DiagramRect[] = nodes.map(({ x, y }) => ({ x, y, width: nodeWidth, height: nodeHeight }))
  const connections = edges.flatMap(({ source, target, label, style, flow }) => {
    const from = byId.get(source), to = byId.get(target)
    if (!from || !to) return []
    const [path, labelX, labelY] = topologyConnectionPath(
      { ...from, width: nodeWidth, height: nodeHeight }, { ...to, width: nodeWidth, height: nodeHeight },
    )
    const bounds = pathBounds(path)
    if (bounds) {
      left = Math.min(left, bounds.left)
      top = Math.min(top, bounds.top)
      right = Math.max(right, bounds.right)
      bottom = Math.max(bottom, bounds.bottom)
    }
    const text = label?.trim()
    const badge = text ? placeEdgeBadge(text, labelX, labelY, obstacles) : undefined
    if (badge) {
      obstacles.push(badge)
      left = Math.min(left, badge.x)
      right = Math.max(right, badge.x + badge.width)
      top = Math.min(top, badge.y)
      bottom = Math.max(bottom, badge.y + badge.height)
    }
    return [{ path, edge: palette.kinds[from.kind].edge, kind: from.kind, text, labelX, labelY, badge, style, flow }]
  })
  const width = Math.ceil(right - left + padding * 2)
  const height = Math.ceil(bottom - top + padding * 2)
  const originX = left - padding, originY = top - padding
  const colors = Object.entries(palette.kinds)
  const markers = colors.map(([kind, { edge }]) =>
    `<marker id="arrow-${kind}" viewBox="0 0 10 10" refX="10" refY="5" markerWidth="6" markerHeight="6" orient="auto"><path d="M 0 0 L 10 5 L 0 10 Z" fill="${escapeXml(edge)}"/></marker>`).join('')
  const flowStyle = connections.some(({ flow }) => flow)
    ? '<style>.edge-flow{animation:edge-flow 1.2s linear infinite}@keyframes edge-flow{to{stroke-dashoffset:-20}}@media (prefers-reduced-motion:reduce){.edge-flow{animation:none}}</style>'
    : ''
  const connectionPaths = connections.map(({ path, edge, kind, style, flow }) => {
    const dashed = style === 'dashed' || flow ? ` stroke-dasharray="${style === 'dashed' ? '6 4' : '2 7'}"` : ''
    return `<path${flow ? ' class="edge-flow"' : ''} d="${path}" fill="none" stroke="${escapeXml(edge)}" stroke-width="1.5"${dashed} marker-end="url(#arrow-${kind})"/>`
  }).join('')
  const leaders = connections.map(({ badge, labelX, labelY, edge }) => badge && badge.y + badge.height / 2 !== labelY
    ? `<line class="edge-badge-leader" x1="${labelX}" y1="${labelY}" x2="${labelX}" y2="${badge.y + badge.height / 2}" stroke="${escapeXml(edge)}" stroke-width="1" stroke-dasharray="2 2"/>`
    : '').join('')
  const edgeLabels = connections.map(({ text, badge }) => text && badge
    ? `<g class="edge-badge"><rect x="${badge.x}" y="${badge.y}" width="${badge.width}" height="${badge.height}" rx="4" fill="${escapeXml(palette.surface)}"/><text x="${badge.x + badge.width / 2}" y="${badge.y + badge.height / 2}" font-size="11" font-family="monospace" textLength="${badge.width - 10}" lengthAdjust="spacingAndGlyphs" dominant-baseline="central" text-anchor="middle" fill="${escapeXml(palette.text)}">${escapeXml(text)}</text></g>`
    : '').join('')
  const cards = nodes.map(({ x, y, kind, name, subtitle, status, nodeStatus }) => {
    const tone = escapeXml(palette.kinds[kind].tone)
    const dashed = nodeStatus === 'planned' || nodeStatus === 'deprecated' ? ' stroke-dasharray="4 3"' : ''
    const dotColor = nodeStatus ? escapeXml(palette.nodeStatuses?.[nodeStatus] || defaultNodeStatusColors[nodeStatus]) : ''
    const dot = nodeStatus ? `\n<circle class="node-status-dot" data-node-status="${escapeXml(nodeStatus)}" cx="${nodeWidth - 10}" cy="13" r="3.5" fill="${dotColor}"/>` : ''
    return `<g transform="translate(${x} ${y})"><title>${escapeXml(name)}</title>
<rect width="${nodeWidth}" height="${nodeHeight}" rx="7" fill="${escapeXml(palette.surface)}" stroke="${escapeXml(palette.border)}"${dashed}/>
<rect x="1" y="6" width="2" height="68" rx="1" fill="${tone}"/>${dot}
<g clip-path="url(#node-text)">
<text x="12" y="25" font-size="14" font-weight="600" fill="${escapeXml(palette.text)}">${escapeXml(name)}</text>
<text x="12" y="46" font-size="12" fill="${escapeXml(palette.muted)}">${escapeXml(subtitle)}</text>
<text x="12" y="65" font-size="11" fill="${tone}">${escapeXml(status)}</text>
</g></g>`
  }).join('')
  const background = options.transparent ? '' : `<rect x="${originX}" y="${originY}" width="${width}" height="${height}" fill="${escapeXml(palette.canvas)}"/>`
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="${originX} ${originY} ${width} ${height}" font-family="system-ui, sans-serif">
<title>StackAtlas</title><defs><clipPath id="node-text"><rect x="10" width="173" height="80"/></clipPath>${markers}${flowStyle}</defs>
${background}${connectionPaths}${leaders}${cards}${edgeLabels}</svg>`
  return { svg, width, height }
}

export function canExportPng(width: number, height: number, scale: PngScale = 2) {
  return width * scale <= exportDimensionLimit && height * scale <= exportDimensionLimit
    && width * height * scale * scale <= exportPixelLimit
}

export async function makeTopologyPng(svg: Blob, width: number, height: number, scale: PngScale = 2) {
  const url = URL.createObjectURL(svg)
  try {
    const image = new Image()
    image.src = url
    await image.decode()
    const canvas = document.createElement('canvas')
    canvas.width = width * scale
    canvas.height = height * scale
    const context = canvas.getContext('2d')
    if (!context) throw new Error('Canvas unavailable')
    context.drawImage(image, 0, 0, canvas.width, canvas.height)
    return await new Promise<Blob>((resolve, reject) => {
      canvas.toBlob((blob) => blob ? resolve(blob) : reject(new Error('PNG encoding failed')), 'image/png')
    })
  } finally {
    URL.revokeObjectURL(url)
  }
}
