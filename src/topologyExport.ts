import { Position, getSmoothStepPath } from '@xyflow/react'
import type { ResourceKind } from './model'

export type ExportNode = {
  id: string
  x: number
  y: number
  kind: ResourceKind
  name: string
  subtitle: string
  status: string
}
type ExportEdge = { source: string; target: string }
type Palette = {
  canvas: string
  surface: string
  border: string
  text: string
  muted: string
  kinds: Record<ResourceKind, { tone: string; edge: string }>
}
export type ExportOptions = {
  padding?: number
  transparent?: boolean
}
export type PngScale = 2 | 3
export type MermaidDirection = 'TD' | 'LR'
export type MermaidNode = Pick<ExportNode, 'id' | 'kind' | 'name'>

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
  for (const { source, target } of edges) {
    const from = mermaidId.get(source), to = mermaidId.get(target)
    if (!from || !to || seen.has(`${from}->${to}`)) continue
    seen.add(`${from}->${to}`)
    lines.push(`  ${from} --> ${to}`)
  }
  lines.push('```', '')
  return lines.join('\n')
}

const nodeWidth = 195
const nodeHeight = 80
export const defaultExportPadding = 28
export const maxExportPadding = 200
export const exportPixelLimit = 16_000_000
export const exportDimensionLimit = 8192
const textEntities: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' }

function escapeXml(text: string) {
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
  const connections = edges.flatMap(({ source, target }) => {
    const from = byId.get(source), to = byId.get(target)
    if (!from || !to) return []
    const [path] = getSmoothStepPath({
      sourceX: from.x + nodeWidth, sourceY: from.y + nodeHeight / 2, sourcePosition: Position.Right,
      targetX: to.x, targetY: to.y + nodeHeight / 2, targetPosition: Position.Left,
    })
    const bounds = pathBounds(path)
    if (bounds) {
      left = Math.min(left, bounds.left)
      top = Math.min(top, bounds.top)
      right = Math.max(right, bounds.right)
      bottom = Math.max(bottom, bounds.bottom)
    }
    return [{ path, edge: palette.kinds[from.kind].edge, kind: from.kind }]
  })
  const width = Math.ceil(right - left + padding * 2)
  const height = Math.ceil(bottom - top + padding * 2)
  const originX = left - padding, originY = top - padding
  const colors = Object.entries(palette.kinds)
  const markers = colors.map(([kind, { edge }]) =>
    `<marker id="arrow-${kind}" viewBox="0 0 10 10" refX="10" refY="5" markerWidth="6" markerHeight="6" orient="auto"><path d="M 0 0 L 10 5 L 0 10 Z" fill="${escapeXml(edge)}"/></marker>`).join('')
  const connectionPaths = connections.map(({ path, edge, kind }) =>
    `<path d="${path}" fill="none" stroke="${escapeXml(edge)}" stroke-width="1.5" marker-end="url(#arrow-${kind})"/>`).join('')
  const cards = nodes.map(({ x, y, kind, name, subtitle, status }) => {
    const tone = escapeXml(palette.kinds[kind].tone)
    return `<g transform="translate(${x} ${y})"><title>${escapeXml(name)}</title>
<rect width="${nodeWidth}" height="${nodeHeight}" rx="7" fill="${escapeXml(palette.surface)}" stroke="${escapeXml(palette.border)}"/>
<rect x="1" y="6" width="2" height="68" rx="1" fill="${tone}"/>
<g clip-path="url(#node-text)">
<text x="12" y="25" font-size="14" font-weight="600" fill="${escapeXml(palette.text)}">${escapeXml(name)}</text>
<text x="12" y="46" font-size="12" fill="${escapeXml(palette.muted)}">${escapeXml(subtitle)}</text>
<text x="12" y="65" font-size="11" fill="${tone}">${escapeXml(status)}</text>
</g></g>`
  }).join('')
  const background = options.transparent ? '' : `<rect x="${originX}" y="${originY}" width="${width}" height="${height}" fill="${escapeXml(palette.canvas)}"/>`
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="${originX} ${originY} ${width} ${height}" font-family="system-ui, sans-serif">
<title>StackAtlas</title><defs><clipPath id="node-text"><rect x="10" width="173" height="80"/></clipPath>${markers}</defs>
${background}${connectionPaths}${cards}</svg>`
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
