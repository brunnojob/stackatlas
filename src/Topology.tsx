import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Background, BackgroundVariant, BaseEdge, EdgeLabelRenderer, getSmoothStepPath, Handle, MarkerType, MiniMap, Position, ReactFlow, ReactFlowProvider, useReactFlow, useStore, type Edge, type EdgeProps, type EdgeTypes, type Node, type NodeChange, type NodeProps, type ReactFlowInstance } from '@xyflow/react'
import { ArrowDown, ArrowRight, ArrowUpRight, ChevronDown, Copy, Crosshair, Download, GitFork, Layers3, List, Lock, LockOpen, Magnet, Map as MapIcon, Maximize, Minus, Network, Plus, Redo2, Search, StickyNote, Undo2, X } from 'lucide-react'
import { edgeLabel, edgeStyle, eolState, getStatus, kindLabels, nodeStatusLabels, outgoingTargets, resourceKinds, type EdgeStyle, type EolState, type CanvasNote, type Project, type Resource, type ResourceKind, type Status } from './model'
import { Badge, EmptyState, KindIcon, kindIcons } from './ui'
import { EndpointHealth } from './EndpointHealth'
import { displayChoice, type Message, type Translator } from './i18n'
import { usePreferences } from './preferences'
import { demoText } from './demo'
import { downloadBlob } from './files'
import { makeTopologyHtml } from './topologyHtml'
import { formatReadmeSnippet } from './handoff'
import { adrFileName, adrTitle, formatAdr } from './adr'
import { canExportPng, defaultExportPadding, makeTopologyDot, makeTopologyDrawio, makeTopologyMermaid, makeTopologyPlantUml, makeTopologyPng, makeTopologySvg, maxExportPadding, placeEdgeBadge, topologyConnectionPath, type DiagramRect, type MermaidDirection, type PngScale } from './topologyExport'
import { SNAP_GRID_SIZE, autoLayout, mergePositions, snapPosition, withPositions, type LayoutDirection, type Position as LayoutPosition, type PositionMap } from './layout'
import { dependencyFocus } from './dependencyFocus'
import { computeTopologyFilter, toggleHiddenKind } from './topologyFilter'
import { addNote, noteSize, removeNote, updateNote } from './canvasNotes'
import { NoteCard, type NoteActions, type NoteNode } from './NoteCard'

export type GraphMode = 'graph' | 'list'
type ExportTheme = 'light' | 'matte'

type DuplicateAction = { run: (project: Project) => void; disabled: boolean }
type ResourceNode = Node<{
  resource: Resource
  status: Status
  eol: EolState | null
  incoming: boolean
  outgoing: boolean
  duplicate?: DuplicateAction
}, 'resource'>
type CanvasNode = ResourceNode | NoteNode
function resourceSubtitle(resource: Resource, t: Translator, money: (amount: number) => string) {
  switch (resource.kind) {
    case 'domain': return resource.registrar || t('Domain')
    case 'project': return resource.stack || t('Project')
    case 'database': return `${displayChoice(resource.engine, t)} · ${t(resource.environment)}`
    case 'service': return `${t(resource.serviceType)} · ${t(resource.environment)}`
    case 'subscription': return `${resource.provider} · ${money(resource.amount)} / ${t(resource.cycle === 'Monthly' ? 'mo' : 'yr')}`
  }
}

/** Read the diagram colors of a theme, or of the current one, without switching the page. */
function readPalette(theme?: ExportTheme): Parameters<typeof makeTopologySvg>[2] {
  const probe = document.createElement('div')
  probe.hidden = true
  if (theme) probe.dataset.theme = theme
  document.body.append(probe)
  const css = getComputedStyle(probe)
  const readColor = (name: string) => css.getPropertyValue(`--${name}`).trim()
  const palette = {
    canvas: readColor('canvas'), surface: readColor('surface'), border: readColor('strong-border'),
    text: readColor('text'), muted: readColor('muted'),
    kinds: Object.fromEntries(resourceKinds.map((kind) => [kind, { tone: readColor(`${kind}-tone`), edge: readColor(`${kind}-edge`) }])) as Parameters<typeof makeTopologySvg>[2]['kinds'],
    nodeStatuses: {
      active: readColor('success'),
      planned: readColor('progress'),
      warning: readColor('warning'),
      deprecated: readColor('muted'),
    },
  }
  probe.remove()
  return palette
}

const GraphNode = memo(function GraphNode({ data }: NodeProps<ResourceNode>) {
  const { t, money } = usePreferences()
  const { resource, status, eol, incoming, outgoing, duplicate } = data
  const subtitle = resourceSubtitle(resource, t, money)
  const nextStep = resource.kind === 'project' && demoText(resource.id, resource.nextSteps, t)
  return (
    <div className="graph-node" data-kind={resource.kind} data-node-status={resource.nodeStatus}>
      {incoming && <Handle type="target" position={Position.Left} />}
      <div className="node-title">
        <KindIcon kind={resource.kind} />
        <div className="min-w-0">
          <div className="node-name mono" title={resource.name}>{resource.name}</div>
          <div className="node-subtitle" title={subtitle}>{subtitle}</div>
        </div>
        {resource.kind === 'project' && duplicate && (
          <button
            type="button"
            className="icon-button nodrag nopan"
            title={t('Duplicate')}
            aria-label={t('Duplicate {name}', { name: resource.name })}
            disabled={duplicate.disabled}
            onKeyDown={(event) => {
              if (event.key === 'Enter' || event.key === ' ') event.stopPropagation()
            }}
            onClick={(event) => {
              event.stopPropagation()
              duplicate.run(resource)
            }}
          >
            <Copy size={13} aria-hidden />
          </button>
        )}
      </div>
      <div className="node-badges">
        <Badge status={status} />
        {resource.nodeStatus && (
          <span className="node-status-badge" data-node-status={resource.nodeStatus} title={t(nodeStatusLabels[resource.nodeStatus])}>
            <span className="node-status-dot" aria-hidden />
            {t(nodeStatusLabels[resource.nodeStatus])}
          </span>
        )}
        {eol && resource.eolDate && (
          <span className="eol-badge" data-eol={eol} title={t('End of life: {date}', { date: resource.eolDate })}>
            <span className="node-status-dot" aria-hidden />
            {t('EOL {date}', { date: resource.eolDate })}
          </span>
        )}
      </div>
      <EndpointHealth resource={resource} />
      {nextStep && <div className="node-next-step" title={nextStep}>{nextStep}</div>}
      {outgoing && <Handle type="source" position={Position.Right} />}
    </div>
  )
})

const nodeTypes = { resource: GraphNode, note: NoteCard }

function ConnectionLabelEdge({ id, label, data, sourceX, sourceY, sourcePosition, targetX, targetY, targetPosition, markerStart, markerEnd, style, interactionWidth }: EdgeProps) {
  const [path, labelX, labelY] = getSmoothStepPath({ sourceX, sourceY, sourcePosition, targetX, targetY, targetPosition })
  const badge = data?.badge as DiagramRect | undefined
  const centerX = badge ? badge.x + badge.width / 2 : labelX
  const centerY = badge ? badge.y + badge.height / 2 : labelY
  return <>
    <BaseEdge id={id} path={path} markerStart={markerStart} markerEnd={markerEnd} style={style} interactionWidth={interactionWidth} />
    {badge && <>
      {(Math.abs(labelX - centerX) > 1 || Math.abs(labelY - centerY) > 1) &&
        <line className="edge-badge-leader" x1={labelX} y1={labelY} x2={centerX} y2={centerY} stroke={style?.stroke} strokeWidth={1} strokeDasharray="2 2" opacity={style?.opacity} pointerEvents="none" />}
      <EdgeLabelRenderer>
        <svg className="edge-badge" width={badge.width} height={badge.height} style={{ position: 'absolute', left: badge.x, top: badge.y, pointerEvents: 'none', opacity: style?.opacity }}>
          <rect width={badge.width} height={badge.height} rx={4} fill="var(--surface)" />
          <text x={badge.width / 2} y={badge.height / 2} fontSize={11} fontFamily="monospace" textLength={badge.width - 10} lengthAdjust="spacingAndGlyphs" dominantBaseline="central" textAnchor="middle" fill="var(--text)">{label}</text>
        </svg>
      </EdgeLabelRenderer>
    </>}
  </>
}

const edgeTypes: EdgeTypes = { connectionLabel: ConnectionLabelEdge }

type DiagramEdge = Edge & { label?: string; edgeStyle?: EdgeStyle; flow?: boolean }

function buildTopology(resources: Resource[], today: string, t: Translator) {
  const edges: DiagramEdge[] = []
  const incoming = new Set<string>()
  const outgoing = new Set<string>()

  function connect(resource: Resource, target: string) {
    const color = `var(--${resource.kind}-edge)`
    const appearance = edgeStyle(resource, target)
    const dash = appearance.style === 'dashed' ? '6 4' : appearance.flow ? '2 7' : undefined
    incoming.add(target)
    outgoing.add(resource.id)
    edges.push({
      label: edgeLabel(resource, target),
      id: `${resource.id}:${target}`, source: resource.id, target, type: 'smoothstep',
      ...(appearance.flow ? { className: 'edge-flow' } : {}),
      edgeStyle: appearance.style,
      flow: appearance.flow,
      style: { stroke: color, strokeWidth: 1.5, ...(dash ? { strokeDasharray: dash } : {}) },
      markerEnd: { type: MarkerType.ArrowClosed, color, width: 12, height: 12 },
    })
  }

  for (const resource of resources) {
    for (const target of outgoingTargets(resource)) connect(resource, target)
  }

  const nodes: ResourceNode[] = resourceKinds.flatMap((kind, column) => (
    resources.filter((resource) => resource.kind === kind).map((resource, row) => ({
      id: resource.id,
      type: 'resource',
      position: { x: column * 240, y: row * 132 },
      connectable: false,
      ariaLabel: t('Inspect {kind} {name}', { kind: t(kindLabels[kind].name).toLowerCase(), name: resource.name }),
      data: { resource, status: getStatus(resource, today), eol: eolState(resource.eolDate, today), incoming: incoming.has(resource.id), outgoing: outgoing.has(resource.id) },
    }))
  ))
  return { nodes, edges }
}

function GraphMinimap() {
  const { t } = usePreferences()
  const { setCenter, getZoom } = useReactFlow()
  const compact = useStore((state) => state.width < 480)

  return (
    <MiniMap<CanvasNode>
      position="top-right" pannable
      ariaLabel={t('Minimap. Click or drag to pan.')}
      style={compact ? { width: 116, height: 76 } : { width: 160, height: 100 }}
      bgColor="var(--surface)" maskColor="color-mix(in srgb, var(--canvas) 55%, transparent)"
      maskStrokeColor="var(--accent)" maskStrokeWidth={1.5}
      nodeColor={(node) => node.type === 'note' ? 'var(--warning)' : `var(--${node.data.resource.kind}-tone)`}
      onClick={(_, { x, y }) => {
        const duration = window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 0 : 200
        void setCenter(x, y, { zoom: getZoom(), duration, interpolate: 'linear' })
      }}
    />
  )
}

function GraphControls({ focus, selectedId, locked, toggleLock, showMinimap, toggleMinimap, badges }: {
  focus: { id: string } | null
  selectedId?: string
  locked: boolean
  toggleLock: () => void
  showMinimap: boolean
  toggleMinimap: () => void
  badges: DiagramRect[]
}) {
  const { t } = usePreferences()
  const { zoomIn, zoomOut, fitView, fitBounds, getNodes, getNodesBounds, setCenter, getInternalNode, viewportInitialized } = useReactFlow<CanvasNode>()
  const measured = useStore((state) => {
    if (!state.width || !state.height || !state.nodeLookup.size) return false
    if (focus) return Boolean(state.nodeLookup.get(focus.id)?.measured.width)
    return Array.from(state.nodeLookup.values()).every((node) => Boolean(node.measured.width))
  })
  const fitted = useRef(false)
  const centerSelected = useCallback(() => {
    if (!selectedId) return
    const node = getInternalNode(selectedId)
    if (!node?.measured.width || !node.measured.height) return
    const { x, y } = node.internals.positionAbsolute
    const duration = window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 0 : 280
    void setCenter(x + node.measured.width / 2, y + node.measured.height / 2, { zoom: 1.15, duration })
  }, [getInternalNode, selectedId, setCenter])
  const fitGraph = useCallback((initial: boolean) => {
    const padding = initial ? 0.115 : 0.12
    const duration = initial ? 0 : 200
    if (!badges.length) return fitView({ padding, duration, maxZoom: initial ? 1.06 : undefined })
    const bounds = getNodesBounds(getNodes())
    const left = Math.min(bounds.x, ...badges.map((badge) => badge.x))
    const top = Math.min(bounds.y, ...badges.map((badge) => badge.y))
    const right = Math.max(bounds.x + bounds.width, ...badges.map((badge) => badge.x + badge.width))
    const bottom = Math.max(bounds.y + bounds.height, ...badges.map((badge) => badge.y + badge.height))
    return fitBounds({ x: left, y: top, width: right - left, height: bottom - top }, { padding, duration })
  }, [badges, fitBounds, fitView, getNodes, getNodesBounds])

  useEffect(() => {
    if (!measured || !viewportInitialized) return
    if (focus) {
      const node = getInternalNode(focus.id)
      if (!node?.measured.width || !node.measured.height) return
      const { x, y } = node.internals.positionAbsolute
      const duration = window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 0 : 280
      fitted.current = true
      void setCenter(x + node.measured.width / 2, y + node.measured.height / 2, { zoom: 1.15, duration })
    } else if (!fitted.current) {
      fitted.current = true
      void fitGraph(true)
    }
  }, [fitGraph, focus, getInternalNode, measured, setCenter, viewportInitialized])

  return (
    <div className="graph-controls" aria-label={t('Graph controls')}>
      <button type="button" title={t('Zoom in')} aria-label={t('Zoom in')} onClick={() => void zoomIn({ duration: 160 })}><Plus size={17} /></button>
      <button type="button" title={t('Zoom out')} aria-label={t('Zoom out')} onClick={() => void zoomOut({ duration: 160 })}><Minus size={17} /></button>
      <button type="button" title={t('Fit to screen')} aria-label={t('Fit to screen')} onClick={() => void fitGraph(false)}><Maximize size={15} /></button>
      <button type="button" title={selectedId ? t('Center selected') : t('Select a node to center')} aria-label={t('Center selected')} disabled={!selectedId} onClick={centerSelected}><Crosshair size={15} /></button>
      <button type="button" title={`${t(locked ? 'Unlock canvas' : 'Lock canvas')} (L)`} aria-label={t(locked ? 'Unlock canvas' : 'Lock canvas')} aria-pressed={locked} aria-keyshortcuts="L" onClick={toggleLock}>{locked ? <Lock size={15} /> : <LockOpen size={15} />}</button>
      <button type="button" title={t('Minimap')} aria-label={t('Minimap')} aria-pressed={showMinimap} onClick={toggleMinimap}><MapIcon size={15} /></button>
    </div>
  )
}

export function Topology({ resources, canvasNotes, changeNotes, today, mode, setMode, inspect, create, duplicateProject, duplicateResource, duplicateDisabled, focus, selectedId, locked, toggleLock, positions, updatePositions, dragging, beginDrag, finishDrag, canUndo, canRedo, undo, redo, loadStarterTemplate }: {
  resources: Resource[]
  canvasNotes: CanvasNote[]
  changeNotes: (change: (notes: CanvasNote[]) => CanvasNote[]) => void
  today: string
  mode: GraphMode
  setMode: (mode: GraphMode) => void
  inspect: (resource: Resource) => void
  create: (kind: ResourceKind) => void
  duplicateProject: (project: Project) => void
  duplicateResource?: (resource: Resource, offsetPosition: LayoutPosition) => void
  duplicateDisabled: boolean
  focus: { id: string } | null
  selectedId?: string
  locked: boolean
  toggleLock: () => void
  positions: PositionMap
  updatePositions: (update: (previous: PositionMap) => PositionMap, remember?: boolean) => void
  dragging: boolean
  beginDrag: () => void
  finishDrag: () => void
  canUndo: boolean
  canRedo: boolean
  undo: () => void
  redo: () => void
  loadStarterTemplate?: () => void
}) {
  const { t, theme, money, language } = usePreferences()
  const [exporting, setExporting] = useState(false)
  const [exportError, setExportError] = useState<Message | null>(null)
  const [showMinimap, setShowMinimap] = useState(false)
  const [measurements, setMeasurements] = useState(() => new Map<ResourceNode['data'], ResourceNode['measured']>())
  const [snapToGridEnabled, setSnapToGridEnabled] = useState(false)
  const [dependencyMode, setDependencyMode] = useState(false)
  const [dependencyAnchor, setDependencyAnchor] = useState<string | null>(null)
  const [filterQuery, setFilterQuery] = useState('')
  const [hiddenKinds, setHiddenKinds] = useState<ReadonlySet<ResourceKind>>(() => new Set())
  const [exportPadding, setExportPadding] = useState(defaultExportPadding)
  const [transparent, setTransparent] = useState(false)
  const [exportTheme, setExportTheme] = useState<ExportTheme | 'current'>('current')
  const [pngScale, setPngScale] = useState<PngScale>(2)
  const [mermaidDirection, setMermaidDirection] = useState<MermaidDirection>('LR')
  const [exportNotice, setExportNotice] = useState<Message | null>(null)
  const exportMenu = useRef<HTMLDetailsElement>(null)
  const { nodes, edges: graphEdges } = useMemo(() => buildTopology(resources, today, t), [resources, today, t])
  const graphKey = nodes.map((node) => node.id).join(':')
  const showCanvas = mode === 'graph' && (nodes.length > 0 || canvasNotes.length > 0)
  const flow = useRef<ReactFlowInstance<CanvasNode> | null>(null)
  const viewport = useRef<HTMLDivElement>(null)
  const addNoteButton = useRef<HTMLButtonElement>(null)
  const [focusNoteId, setFocusNoteId] = useState<string | null>(null)
  // A dragged note is saved once, when the drag ends, so that it undoes in one step.
  const [noteDrag, setNoteDrag] = useState<{ id: string; position: LayoutPosition } | null>(null)
  const pendingNoteMove = useRef<typeof noteDrag>(null)
  useEffect(() => { if (!pendingNoteMove.current) setNoteDrag(null) }, [canvasNotes])
  const endDrag = useCallback(() => {
    const move = pendingNoteMove.current
    pendingNoteMove.current = null
    if (move) changeNotes((notes) => updateNote(notes, move.id, () => move.position))
    finishDrag()
  }, [changeNotes, finishDrag])
  const noteActions = useMemo<NoteActions>(() => ({
    write: (id, text) => changeNotes((notes) => updateNote(notes, id, () => ({ text }))),
    nudge: (id, dx, dy) => changeNotes((notes) => updateNote(notes, id, ({ x, y }) => ({ x: x + dx, y: y + dy }))),
    remove: (id) => {
      changeNotes((notes) => removeNote(notes, id))
      addNoteButton.current?.focus()
    },
    focused: () => setFocusNoteId(null),
  }), [changeNotes])
  const noteNodes = useMemo<NoteNode[]>(() => canvasNotes.map((note) => ({
    id: note.id,
    type: 'note',
    position: noteDrag?.id === note.id ? noteDrag.position : { x: note.x, y: note.y },
    ...noteSize,
    measured: noteSize,
    connectable: false,
    selectable: false,
    // Its own buttons and text field take keyboard focus instead of the wrapper.
    focusable: false,
    data: { locked, note, autoFocus: note.id === focusNoteId, actions: noteActions },
  })), [canvasNotes, noteDrag, focusNoteId, noteActions, locked])

  function createNote() {
    const id = crypto.randomUUID()
    const bounds = viewport.current?.getBoundingClientRect()
    const center = bounds && flow.current?.screenToFlowPosition({ x: bounds.x + bounds.width / 2, y: bounds.y + bounds.height / 2 })
    const offset = (canvasNotes.length % 5) * 24
    const x = Math.round((center ? center.x - noteSize.width / 2 : 0) + offset)
    const y = Math.round((center ? center.y - noteSize.height / 2 : 0) + offset)
    setFocusNoteId(id)
    changeNotes((notes) => addNote(notes, { id, text: '', x, y }))
  }
  useEffect(() => {
    if (mode !== 'graph') return
    // A cancelled pointer, lost window or replaced graph must close the gesture.
    // Preserve its last visible position as one undoable move.
    window.addEventListener('pointercancel', endDrag, true)
    window.addEventListener('touchcancel', endDrag, true)
    window.addEventListener('blur', endDrag)
    return () => {
      window.removeEventListener('pointercancel', endDrag, true)
      window.removeEventListener('touchcancel', endDrag, true)
      window.removeEventListener('blur', endDrag)
      endDrag()
    }
  }, [mode, graphKey, endDrag])
  useEffect(() => {
    if (selectedId) setDependencyAnchor(selectedId)
  }, [selectedId])
  const anchor = dependencyAnchor
  const activeFocus = useMemo(() => mode === 'graph' && dependencyMode && anchor
    ? dependencyFocus(nodes.map((node) => node.id), graphEdges, anchor)
    : null, [mode, dependencyMode, anchor, nodes, graphEdges])
  const activeFilter = useMemo(
    () => computeTopologyFilter(resources, graphEdges, filterQuery, hiddenKinds),
    [resources, graphEdges, filterQuery, hiddenKinds],
  )
  const edges = useMemo(() => (!activeFocus && !activeFilter) ? graphEdges : graphEdges.map((edge) => {
    const focusMatch = !activeFocus || activeFocus.edges.has(edge.id)
    const filterMatch = !activeFilter || activeFilter.matchedEdgeIds.has(edge.id)
    return (focusMatch && filterMatch)
      ? edge
      : { ...edge, className: 'dependency-dimmed', style: { ...edge.style, opacity: .2 } }
  }), [activeFocus, activeFilter, graphEdges])
  useEffect(() => {
    if (mode !== 'graph' || (dependencyAnchor && !nodes.some((node) => node.id === dependencyAnchor))) {
      setDependencyMode(false)
      setDependencyAnchor(null)
    }
  }, [mode, nodes, dependencyAnchor])
  useEffect(() => {
    function closeOutside(event: PointerEvent) {
      if (exportMenu.current?.open && event.target instanceof Node && !exportMenu.current.contains(event.target)) exportMenu.current.open = false
    }
    document.addEventListener('pointerdown', closeOutside)
    return () => document.removeEventListener('pointerdown', closeOutside)
  }, [])
  const selectedNodes = useMemo(() => {
    const duplicate = { run: duplicateProject, disabled: duplicateDisabled || locked }
    return withPositions(nodes, positions).map((node) => {
      const dimmedByFocus = Boolean(activeFocus && !activeFocus.nodes.has(node.id))
      const dimmedByFilter = Boolean(activeFilter && !activeFilter.matchedIds.has(node.id))
      return {
        ...node,
        measured: measurements.get(node.data),
        selected: node.id === anchor,
        className: dimmedByFocus || dimmedByFilter ? 'dependency-dimmed' : undefined,
        ariaLabel: dependencyMode ? t('Focus dependencies for {name}', { name: node.data.resource.name }) : node.ariaLabel,
        data: node.data.resource.kind === 'project' ? { ...node.data, duplicate } : node.data,
      }
    })
  }, [nodes, positions, measurements, duplicateProject, duplicateDisabled, locked, activeFocus, activeFilter, anchor, dependencyMode, t])

  function clearFilters() {
    setFilterQuery('')
    setHiddenKinds(new Set())
  }

  function selectNode(resource: Resource) {
    setDependencyAnchor(resource.id)
    if (!dependencyMode && !locked) inspect(resource)
  }

  function clearDependencyFocus() {
    setDependencyMode(false)
    setDependencyAnchor(null)
  }

  const positionedEdges = useMemo<DiagramEdge[]>(() => {
    const cards = new Map<string, DiagramRect>(selectedNodes.map(({ id, position, measured }) => [id, {
      ...position, width: Math.max(195, measured?.width ?? 0), height: Math.max(80, measured?.height ?? 0),
    }]))
    const obstacles = [...cards.values()]
    const preferredY = {
      top: Math.min(...obstacles.map((card) => card.y)),
      bottom: Math.max(...obstacles.map((card) => card.y + card.height)),
    }
    return edges.map((edge) => {
      const from = cards.get(edge.source), to = cards.get(edge.target)
      if (!edge.label || !from || !to) return edge
      const [, x, y] = topologyConnectionPath(from, to)
      const badge = placeEdgeBadge(edge.label, x, y, obstacles, preferredY)
      obstacles.push(badge)
      return { ...edge, type: 'connectionLabel', data: { badge } }
    })
  }, [selectedNodes, edges])
  const badges = useMemo(() => positionedEdges.flatMap((edge) => edge.data?.badge ? [edge.data.badge as DiagramRect] : []), [positionedEdges])

  function applyAutoLayout(direction: LayoutDirection) {
    const next = autoLayout(nodes, edges, { direction })
    updatePositions(() => next, true)
  }

  function handleNodesChange(changes: NodeChange<CanvasNode>[]) {
    // React Flow's minimap reads dimensions from controlled nodes, not the DOM.
    // Key by node data so changes to connection handles trigger fresh measurements.
    const sizes = new Map(changes.filter((change) => change.type === 'dimensions').map(({ id, dimensions }) => [id, dimensions]))
    if (sizes.size) {
      setMeasurements((previous) => new Map(nodes.map(({ id, data }) => [data, sizes.get(id) ?? previous.get(data)])))
    }

    if (locked) return
    const next = new Map<string, LayoutPosition>()
    for (const change of changes) {
      if (change.type !== 'position' || !change.position) continue
      const position = snapToGridEnabled ? snapPosition(change.position) : change.position
      if (canvasNotes.some((note) => note.id === change.id)) {
        pendingNoteMove.current = { id: change.id, position }
        setNoteDrag(pendingNoteMove.current)
      } else next.set(change.id, position)
    }
    if (next.size === 0) return
    // Keyboard moves are discrete edits; only pointer drags are grouped until drag stop.
    updatePositions((previous) => mergePositions(previous, next), true)
  }

  useEffect(() => {
    if (mode !== 'graph') return
    function onKeyDown(event: KeyboardEvent) {
      if (event.defaultPrevented || event.isComposing || document.querySelector('dialog[open]')) return
      if (event.key === 'Escape' && dependencyMode) {
        clearDependencyFocus()
        return
      }
      if ((event.ctrlKey || event.metaKey) && !event.altKey && !event.shiftKey && !event.repeat && event.key.toLowerCase() === 'd') {
        if (event.target instanceof Element && event.target.closest('input, textarea, select, [contenteditable]:not([contenteditable="false"]), [role="textbox"]')) return
        if (dragging || duplicateDisabled || locked || !duplicateResource || !anchor) return
        const targetNode = selectedNodes.find((node) => node.id === anchor)
        if (!targetNode) return
        event.preventDefault()
        duplicateResource(targetNode.data.resource, {
          x: targetNode.position.x + 40,
          y: targetNode.position.y + 40,
        })
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [mode, dependencyMode, dragging, duplicateDisabled, locked, duplicateResource, anchor, selectedNodes])
  function dotDiagram() {
    return makeTopologyDot(nodes.map(({ id, data: { resource } }) => ({ id, kind: resource.kind, name: resource.name })), exportEdges())
  }
  function exportEdges() {
    return edges.map(({ source, target, label, edgeStyle, flow }) => ({
      source, target, label, ...(edgeStyle ? { style: edgeStyle } : {}), ...(flow ? { flow: true } : {}),
    }))
  }

  async function copyDiagram(format: 'mermaid' | 'readme' | 'dot' | 'plantuml') {
    setExportError(null)
    setExportNotice(null)
    const diagram = format === 'dot'
      ? dotDiagram()
      : format === 'plantuml'
      ? makeTopologyPlantUml(nodes.map(({ id, data: { resource } }) => ({ id, kind: resource.kind, name: resource.name })), exportEdges())
      : makeTopologyMermaid(nodes.map(({ id, data: { resource } }) => ({ id, kind: resource.kind, name: resource.name })), format === 'readme' ? edges.map(({ source, target }) => ({ source, target })) : exportEdges(), mermaidDirection)
    if (!diagram) return
    try {
      await navigator.clipboard.writeText(format === 'readme' ? formatReadmeSnippet(nodes.map(({ data }) => data.resource), diagram, t) : diagram)
      if (exportMenu.current) exportMenu.current.open = false
      setExportNotice(format === 'readme' ? 'README snippet copied to clipboard.' : 'Topology diagram copied to clipboard.')
    } catch {
      setExportError('The browser could not copy the topology diagram.')
    }
  }
  async function copyAdr() {
    setExportError(null)
    setExportNotice(null)
    const adr = formatAdr(selectedNodes.map(({ data }) => data.resource), { today, t, money })
    if (!adr) return
    try {
      await navigator.clipboard.writeText(adr)
      if (exportMenu.current) exportMenu.current.open = false
      setExportNotice('ADR draft copied to clipboard.')
    } catch {
      setExportError('The browser could not copy the ADR draft.')
    }
  }
  function downloadAdr() {
    setExportError(null)
    setExportNotice(null)
    const scope = selectedNodes.map(({ data }) => data.resource)
    const adr = formatAdr(scope, { today, t, money })
    if (!adr) return
    if (exportMenu.current) exportMenu.current.open = false
    downloadBlob(new Blob([adr], { type: 'text/markdown;charset=utf-8' }), adrFileName(adrTitle(scope, t)))
  }
  function downloadDotDiagram() {
    setExportError(null)
    setExportNotice(null)
    const diagram = dotDiagram()
    if (!diagram) return
    if (exportMenu.current) exportMenu.current.open = false
    downloadBlob(new Blob([diagram], { type: 'text/vnd.graphviz;charset=utf-8' }), 'stackatlas-topology.dot')
    setExportNotice('Topology diagram downloaded.')
  }
  function downloadDrawioDiagram() {
    setExportError(null)
    setExportNotice(null)
    const xml = makeTopologyDrawio(
      selectedNodes.map(({ id, position, data: { resource } }) => ({
        id, x: position.x, y: position.y, kind: resource.kind, name: resource.name,
      })),
      exportEdges(),
    )
    if (!xml) return
    if (exportMenu.current) exportMenu.current.open = false
    downloadBlob(new Blob([xml], { type: 'application/xml;charset=utf-8' }), 'stackatlas-topology.drawio')
    setExportNotice('Topology diagram downloaded.')
  }
  async function exportDiagram(format: 'svg' | 'png' | 'html') {
    setExportError(null)
    setExportNotice(null)
    setExporting(true)
    try {
      const palette = readPalette(exportTheme === 'current' ? undefined : exportTheme)
      const graph = makeTopologySvg(selectedNodes.map(({ id, position, data: { resource, status } }) => ({
        id, ...position, kind: resource.kind, name: resource.name, subtitle: resourceSubtitle(resource, t, money), status: t(status),
        ...(resource.nodeStatus ? { nodeStatus: resource.nodeStatus } : {}),
      })), exportEdges(), palette, { padding: exportPadding, transparent: format !== 'html' && transparent })
      if (!graph) return
      if (exportMenu.current) exportMenu.current.open = false
      if (format === 'html') {
        const html = makeTopologyHtml(graph, resources, { t, money, language, today })
        downloadBlob(new Blob([html], { type: 'text/html;charset=utf-8' }), 'stackatlas-topology.html')
        return
      }
      const svg = new Blob([graph.svg], { type: 'image/svg+xml;charset=utf-8' })
      if (format === 'png' && !canExportPng(graph.width, graph.height, pngScale)) {
        setExportError('This graph is too large for PNG. Export SVG instead.')
        return
      }
      const image = format === 'svg' ? svg : await makeTopologyPng(svg, graph.width, graph.height, pngScale)
      downloadBlob(image, `stackatlas-topology.${format}`)
    } catch {
      setExportError(format === 'html' ? 'The HTML snapshot could not be exported.' : 'The topology image could not be exported.')
    } finally {
      setExporting(false)
    }
  }

  return (
    <section className="panel topology-panel" aria-labelledby="dependency-heading">
      <header className="panel-header topology-header">
        <div className="panel-heading"><Network size={17} aria-hidden /><h2 id="dependency-heading">{t('Dependency graph')}</h2><span className="panel-count mono">{t('{count} nodes', { count: nodes.length })} <span>·</span> {t('{count} links', { count: edges.length })}</span></div>
        <div className="topology-actions">
          {mode === 'graph' && <button ref={addNoteButton} type="button" className="button" disabled={duplicateDisabled || locked} onClick={createNote}><StickyNote size={14} aria-hidden />{t('Add note')}</button>}
          {nodes.length > 0 && mode === 'graph' && <>
            <div className="segmented" aria-label={t('Auto-layout')}>
              <button type="button" title={t('Auto-layout (top-to-bottom)')} aria-label={t('Auto-layout (top-to-bottom)')} disabled={duplicateDisabled || dragging || locked} onClick={() => applyAutoLayout('TB')}><ArrowDown size={14} />TB</button>
              <button type="button" title={t('Auto-layout (left-to-right)')} aria-label={t('Auto-layout (left-to-right)')} disabled={duplicateDisabled || dragging || locked} onClick={() => applyAutoLayout('LR')}><ArrowRight size={14} />LR</button>
            </div>
            <button type="button" className="button" aria-pressed={dependencyMode} onClick={() => setDependencyMode((enabled) => !enabled)}><Crosshair size={14} />{t('Focus dependencies')}</button>
            <button type="button" className="button" aria-pressed={snapToGridEnabled} title={t('Snap to Grid')} onClick={() => setSnapToGridEnabled((enabled) => !enabled)}><Magnet size={14} />{t('Snap to Grid')}</button>
          </>}
          <button type="button" className="button" disabled={!canUndo} title={t('Undo')} aria-label={t('Undo workspace change')} onClick={undo}><Undo2 size={14} /></button>
          <button type="button" className="button" disabled={!canRedo} title={t('Redo')} aria-label={t('Redo workspace change')} onClick={redo}><Redo2 size={14} /></button>
          {nodes.length > 0 && <details className="export-menu" ref={exportMenu} onKeyDown={(event) => {
            if (event.key === 'Escape' && exportMenu.current?.open) {
              exportMenu.current.open = false
              exportMenu.current.querySelector('summary')?.focus()
            }
          }}>
            <summary className="button" aria-label={t('Export diagram')}><Download size={15} aria-hidden />{t('Export')}<ChevronDown size={13} aria-hidden /></summary>
            <div className="export-options" role="group" aria-label={t('Diagram export options')}>
              <label className="export-field"><span>{t('Padding')}</span><input type="number" min={0} max={maxExportPadding} step={4} value={exportPadding} onChange={(event) => setExportPadding(Math.min(maxExportPadding, Math.max(0, Math.round(Number(event.target.value) || 0))))} /></label>
              <label className="checkbox-row"><input type="checkbox" checked={transparent} onChange={(event) => setTransparent(event.target.checked)} />{t('Transparent background')}</label>
              <label className="export-field"><span>{t('Image theme')}</span><select value={exportTheme} onChange={(event) => setExportTheme(event.target.value as typeof exportTheme)}><option value="current">{t('Current theme')}</option><option value="light">{t('Light')}</option><option value="matte">{t('Dark')}</option></select></label>
              <label className="export-field"><span>{t('PNG scale')}</span><select value={pngScale} onChange={(event) => setPngScale(Number(event.target.value) as PngScale)}><option value={2}>2×</option><option value={3}>3×</option></select></label>
              <div className="export-buttons">
                <button type="button" className="button" disabled={exporting} onClick={() => void exportDiagram('svg')}>{t('Export SVG')}</button>
                <button type="button" className="button" disabled={exporting} onClick={() => void exportDiagram('png')}>{t('Export PNG ({scale}×)', { scale: pngScale })}</button>
              </div>
              <button type="button" className="button" aria-describedby="html-export-hint" disabled={exporting} onClick={() => void exportDiagram('html')}>{t('Export HTML snapshot')}</button>
              <small id="html-export-hint">{t('Includes costs, names and labels. Review before sharing.')}</small>
              <label className="export-field"><span>{t('Mermaid direction')}</span><select value={mermaidDirection} onChange={(event) => setMermaidDirection(event.target.value as MermaidDirection)}><option value="LR">flowchart LR</option><option value="TD">graph TD</option></select></label>
              <div className="export-buttons">
                <button type="button" className="button export-wide" onClick={() => void copyDiagram('mermaid')}>{t('Copy Mermaid')}</button>
                <button type="button" className="button export-wide" onClick={() => void copyDiagram('plantuml')}>{t('Copy PlantUML')}</button>
                <button type="button" className="button export-wide" onClick={() => void copyDiagram('readme')}>{t('Copy README snippet')}</button>
              </div>
              <div className="export-buttons">
                <button type="button" className="button export-wide" onClick={() => void copyAdr()}>{t('Copy ADR draft')}</button>
                <button type="button" className="button export-wide" onClick={downloadAdr}>{t('Download ADR (.md)')}</button>
              </div>
              <small>{t('Architecture decision record for the nodes in scope, ready for docs/adr/.')}</small>
              <div className="export-buttons">
                <button type="button" className="button" onClick={() => void copyDiagram('dot')}>{t('Copy DOT')}</button>
                <button type="button" className="button" onClick={downloadDotDiagram}>{t('Download DOT')}</button>
                <button type="button" className="button export-wide" onClick={downloadDrawioDiagram}>{t('Download Draw.io (.drawio)')}</button>
              </div>
            </div>
          </details>}
          <div className="segmented" aria-label={t('Topology view')}>
            <button type="button" aria-pressed={mode === 'graph'} onClick={() => setMode('graph')}><GitFork size={14} />{t('Graph')}</button>
            <button type="button" aria-pressed={mode === 'list'} onClick={() => setMode('list')}><List size={15} />{t('List')}</button>
          </div>
        </div>
      </header>
      {exportError && <p className="topology-export-error" role="status">{t(exportError)}</p>}
      {exportNotice && <p className="topology-export-notice" role="status">{t(exportNotice)}</p>}
      {nodes.length > 0 && (
        <div className="topology-filter-bar" role="search" aria-label={t('Filter topology nodes')}>
          <div className="topology-search">
            <Search size={14} aria-hidden />
            <input
              type="search"
              value={filterQuery}
              onChange={(event) => setFilterQuery(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === 'Escape' && filterQuery) {
                  event.stopPropagation()
                  setFilterQuery('')
                }
              }}
              placeholder={t('Filter nodes by name, stack, or notes…')}
              aria-label={t('Filter topology nodes')}
            />
            {filterQuery && (
              <button
                type="button"
                className="topology-search-clear"
                title={t('Clear filter')}
                aria-label={t('Clear filter')}
                onClick={() => setFilterQuery('')}
              >
                <X size={13} aria-hidden />
              </button>
            )}
          </div>
          {activeFilter && (
            <div className="topology-filter-meta">
              <span className="mono" role="status">{t('{matched} of {total} shown', { matched: activeFilter.matchedIds.size, total: resources.length })}</span>
              <button type="button" className="button" onClick={clearFilters}>{t('Clear filters')}</button>
            </div>
          )}
        </div>
      )}
      <div className="graph-legend" data-view={mode}>
        {resourceKinds.map((kind) => {
          const Icon = kindIcons[kind]
          const isHidden = hiddenKinds.has(kind)
          const layerLabel = t(kindLabels[kind].graph)
          return (
            <button
              key={kind}
              type="button"
              data-kind={kind}
              data-hidden={isHidden || undefined}
              aria-pressed={!isHidden}
              aria-label={t('Toggle {layer} layer', { layer: layerLabel })}
              onClick={() => setHiddenKinds((previous) => toggleHiddenKind(previous, kind))}
            >
              <Icon size={15} aria-hidden />
              <span>{layerLabel}</span>
              <span className="legend-count mono">{resources.filter((item) => item.kind === kind).length}</span>
            </button>
          )
        })}
      </div>
      {nodes.length === 0 && !showCanvas && (
        <div className="graph-empty">
          <EmptyState icon={<Network size={25} />} title={t('Your topology starts here')}>
            <p>{t('Add a resource to begin mapping your infrastructure.')}</p>
            <div className="empty-actions">
              <button type="button" className="button primary" onClick={() => create('domain')}><Plus size={15} />{t('Add a domain')}</button>
              {loadStarterTemplate && <button type="button" className="button" onClick={loadStarterTemplate}><Layers3 size={15} />{t('Load Starter Template')}</button>}
            </div>
          </EmptyState>
        </div>
      )}
      {showCanvas && (
        <div className="graph-viewport" ref={viewport}>
          <ReactFlowProvider key={graphKey}>
            <ReactFlow<CanvasNode> nodes={[...selectedNodes, ...noteNodes]} edges={positionedEdges} nodeTypes={nodeTypes} edgeTypes={edgeTypes}
              onNodesChange={handleNodesChange}
              onNodeDragStart={locked ? undefined : beginDrag}
              onNodeDragStop={locked ? undefined : endDrag}
              onNodeClick={(_, node) => { if (node.type !== 'note') selectNode(node.data.resource) }}
              onInit={(instance) => { flow.current = instance }}
              onPaneClick={clearDependencyFocus}
              onKeyDown={(event) => {
                if (event.key !== 'Enter' && event.key !== ' ') return
                const element = event.target as HTMLElement
                const selected = nodes.find((node) => node.id === element.closest<HTMLElement>('.react-flow__node')?.dataset.id)
                if (selected) { event.preventDefault(); selectNode(selected.data.resource) }
              }}
              minZoom={0.1} maxZoom={2}
              nodesDraggable={!duplicateDisabled && !locked} nodesConnectable={false} edgesFocusable={false}
              snapToGrid={snapToGridEnabled} snapGrid={[SNAP_GRID_SIZE, SNAP_GRID_SIZE]}
              panOnDrag zoomOnDoubleClick={false} colorMode={theme === 'light' ? 'light' : 'dark'}
              ariaLabelConfig={{
                'node.a11yDescription.default': t(dependencyMode ? 'Press Enter or Space to focus dependencies.' : 'Press Enter or Space to inspect a resource.'),
                'node.a11yDescription.keyboardDisabled': t(dependencyMode ? 'Press Enter or Space to focus dependencies.' : 'Press Enter or Space to inspect a resource.'),
                'edge.a11yDescription.default': t('Press Enter or Space to select a connection. Press Escape to clear the selection.'),
              }} proOptions={{ hideAttribution: true }}>
              <Background variant={BackgroundVariant.Dots} color="var(--grid-dot)" gap={19} size={1} />
              <GraphControls focus={focus} selectedId={anchor ?? selectedId} locked={locked} toggleLock={toggleLock} badges={badges} showMinimap={showMinimap} toggleMinimap={() => setShowMinimap((shown) => !shown)} />
              {showMinimap && <GraphMinimap />}
            </ReactFlow>
          </ReactFlowProvider>
          <div className="canvas-hint mono" role="status">{locked ? <><Lock size={12} /> {t('Canvas locked · Press L to unlock')}</> : <><Crosshair size={12} /> {t(dependencyMode ? activeFocus ? 'Dependencies focused · Esc to clear' : 'Select a resource to focus dependencies' : 'Drag to pan · Scroll to zoom')}</>}</div>
        </div>
      )}
      {nodes.length > 0 && mode === 'list' && (
        activeFilter && activeFilter.matchedIds.size === 0 ? (
          <div className="graph-empty">
            <EmptyState icon={<Search size={22} />} title={t('No resources match the current filter.')}>
              <div className="empty-actions">
                <button type="button" className="button" onClick={clearFilters}>{t('Clear filters')}</button>
              </div>
            </EmptyState>
          </div>
        ) : (
          <div className="topology-list">
            {resourceKinds
              .filter((kind) => !hiddenKinds.has(kind))
              .map((kind) => (
                <TopologyListColumn
                  key={kind}
                  kind={kind}
                  resources={activeFilter ? resources.filter((item) => activeFilter.matchedIds.has(item.id)) : resources}
                  today={today}
                  inspect={inspect}
                />
              ))}
          </div>
        )
      )}
    </section>
  )
}

function TopologyListColumn({ kind, resources, today, inspect }: {
  kind: ResourceKind
  resources: Resource[]
  today: string
  inspect: (resource: Resource) => void
}) {
  const { t } = usePreferences()
  const items = resources.filter((resource) => resource.kind === kind)
  return (
    <div className="topology-list-column" aria-label={t(kindLabels[kind].graph)}>
      <div className="mobile-category" data-kind={kind}>{t(kindLabels[kind].graph)}</div>
      {items.length === 0 && <p className="empty-inline">{t('No resources')}</p>}
      {items.map((resource) => (
        <button key={resource.id} className="topology-list-item" type="button" onClick={() => inspect(resource)}>
          <span className="mono">{resource.name}</span><ArrowUpRight size={14} /><Badge status={getStatus(resource, today)} />
        </button>
      ))}
    </div>
  )
}
