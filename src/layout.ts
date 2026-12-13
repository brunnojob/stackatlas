export type LayoutDirection = 'TB' | 'LR'

export interface Position {
  x: number
  y: number
}

export type PositionMap = Map<string, Position>

export interface LayoutNodeInput {
  id: string
  width?: number
  height?: number
}

export interface LayoutEdgeInput {
  source: string
  target: string
}

export interface AutoLayoutOptions {
  direction?: LayoutDirection
  nodeWidth?: number
  nodeHeight?: number
  gapX?: number
  gapY?: number
  originX?: number
  originY?: number
}

/** Grid spacing (px) used by the Snap to Grid toggle. */
export const SNAP_GRID_SIZE = 20

const DEFAULT_NODE_WIDTH = 195
const DEFAULT_NODE_HEIGHT = 80
const DEFAULT_GAP_X = 45
const DEFAULT_GAP_Y = 52

export function snapToGridValue(value: number, gridSize: number = SNAP_GRID_SIZE): number {
  if (!Number.isFinite(value) || !Number.isFinite(gridSize) || gridSize <= 0) return value
  return Math.round(value / gridSize) * gridSize
}

export function snapPosition(position: Position, gridSize: number = SNAP_GRID_SIZE): Position {
  return { x: snapToGridValue(position.x, gridSize), y: snapToGridValue(position.y, gridSize) }
}

export function snapPositions(positions: PositionMap, gridSize: number = SNAP_GRID_SIZE): PositionMap {
  const result = new Map()
  for (const [id, position] of positions) {
    result.set(id, snapPosition(position, gridSize))
  }
  return result
}

export function positionsEqual(a: PositionMap, b: PositionMap): boolean {
  if (a.size !== b.size) return false
  for (const [id, pos] of a) {
    const other = b.get(id)
    if (!other || other.x !== pos.x || other.y !== pos.y) return false
  }
  return true
}

/**
 * Merge updated positions into a copy of `base`. Keeps Map semantics so
 * ids such as `constructor` or `__proto__` are stored as ordinary keys
 * instead of hitting inherited object properties.
 */
export function mergePositions(base: PositionMap, updates: PositionMap): PositionMap {
  const result = new Map(base)
  for (const [id, position] of updates) result.set(id, position)
  return result
}

/**
 * Overlay saved canvas positions on nodes, keeping each node's own
 * position when no saved position exists. Unknown ids in the map are
 * ignored, so a remounted canvas (after a view switch) reproduces the
 * positions that were current when it unmounted — the same positioned
 * nodes feed both the canvas and the SVG/PNG export.
 */
export function withPositions<T extends { id: string; position: Position }>(
  nodes: readonly T[],
  positions: PositionMap,
): T[] {
  return nodes.map((node) => {
    const position = positions.get(node.id)
    return position ? { ...node, position } : node
  })
}

/**
 * Hierarchical (longest-path layering) auto-layout.
 *
 * Each node is placed on the layer given by the longest path from a root.
 * `TB` stacks layers top-to-bottom (nodes spread along X within a layer);
 * `LR` stacks them left-to-right (nodes spread along Y within a layer).
 * Layers narrower than the widest layer are centered against it.
 * Nodes left over after Kahn's algorithm (cycles, including self-loops)
 * form one extra trailing layer in input order, so every input node is
 * placed exactly once and the function always terminates.
 */
export function autoLayout(
  nodes: readonly LayoutNodeInput[],
  edges: readonly LayoutEdgeInput[],
  options: AutoLayoutOptions = {},
): PositionMap {
  const direction = options.direction ?? 'TB'
  const originX = options.originX ?? 0
  const originY = options.originY ?? 0

  const width = Math.max(
    options.nodeWidth ?? DEFAULT_NODE_WIDTH,
    ...nodes.map((node) => node.width ?? 0),
  )
  const height = Math.max(
    options.nodeHeight ?? DEFAULT_NODE_HEIGHT,
    ...nodes.map((node) => node.height ?? 0),
  )
  const stepX = width + (options.gapX ?? DEFAULT_GAP_X)
  const stepY = height + (options.gapY ?? DEFAULT_GAP_Y)

  const ids = nodes.map((node) => node.id)
  const known = new Set(ids)
  const adjacency = new Map<string, string[]>(ids.map((id) => [id, []]))
  const indegree = new Map<string, number>(ids.map((id) => [id, 0]))
  for (const edge of edges) {
    if (!known.has(edge.source) || !known.has(edge.target) || edge.source === edge.target) continue
    adjacency.get(edge.source)!.push(edge.target)
    indegree.set(edge.target, indegree.get(edge.target)! + 1)
  }

  const depth = new Map<string, number>(ids.map((id) => [id, 0]))
  const queue = ids.filter((id) => indegree.get(id) === 0)
  const placed = new Set<string>()
  for (let head = 0; head < queue.length; head += 1) {
    const id = queue[head]
    placed.add(id)
    for (const target of adjacency.get(id)!) {
      depth.set(target, Math.max(depth.get(target)!, depth.get(id)! + 1))
      const remaining = indegree.get(target)! - 1
      indegree.set(target, remaining)
      if (remaining === 0) queue.push(target)
    }
  }

  const layers = new Map<number, string[]>()
  const pushLayer = (layer: number, id: string) => {
    const layerIds = layers.get(layer) ?? []
    layerIds.push(id)
    layers.set(layer, layerIds)
  }
  for (const id of ids) {
    if (placed.has(id)) pushLayer(depth.get(id)!, id)
  }
  const cyclic = ids.filter((id) => !placed.has(id))
  if (cyclic.length > 0) {
    const trailing = layers.size === 0 ? 0 : Math.max(...layers.keys()) + 1
    for (const id of cyclic) pushLayer(trailing, id)
  }

  const orderedLayers = [...layers.entries()].sort(([a], [b]) => a - b)
  const widest = Math.max(0, ...orderedLayers.map(([, layerIds]) => layerIds.length))
  const positions = new Map<string, Position>()
  for (const [layer, layerIds] of orderedLayers) {
    const offset = ((widest - layerIds.length) * (direction === 'TB' ? stepX : stepY)) / 2
    layerIds.forEach((id, index) => {
      positions.set(id, direction === 'TB'
        ? { x: originX + offset + index * stepX, y: originY + layer * stepY }
        : { x: originX + layer * stepX, y: originY + offset + index * stepY })
    })
  }
  return positions
}
