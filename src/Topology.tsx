import { memo, useEffect, useMemo, useRef, useState, type Dispatch, type SetStateAction } from 'react'
import { Background, BackgroundVariant, Handle, MarkerType, MiniMap, Position, ReactFlow, ReactFlowProvider, useReactFlow, useStore, type Edge, type Node, type NodeChange, type NodeProps } from '@xyflow/react'
import { ArrowDown, ArrowRight, ArrowUpRight, ChevronDown, Copy, Crosshair, Download, GitFork, Layers3, List, Magnet, Map as MapIcon, Maximize, Minus, Network, Plus, Redo2, Undo2 } from 'lucide-react'
import { getStatus, kindLabels, resourceKinds, type Project, type Resource, type ResourceKind, type Status } from './model'
import { Badge, EmptyState, KindIcon, kindIcons } from './ui'
import { EndpointHealth } from './EndpointHealth'
import { displayChoice, type Message, type Translator } from './i18n'
import { usePreferences } from './preferences'
import { demoText } from './demo'
import { downloadBlob } from './files'
import { canExportPng, defaultExportPadding, makeTopologyMermaid, makeTopologyPng, makeTopologySvg, maxExportPadding, type MermaidDirection, type PngScale } from './topologyExport'
import { SNAP_GRID_SIZE, autoLayout, mergePositions, positionsEqual, snapPosition, withPositions, type LayoutDirection, type Position as LayoutPosition, type PositionMap } from './layout'
import { HISTORY_LIMIT, canRedo, canUndo, commitHistory, pushHistory, redoHistory, replaceHistoryPresent, undoHistory, type HistoryState } from './history'

export type GraphMode = 'graph' | 'list'

type DuplicateAction = { run: (project: Project) => void; disabled: boolean }
type ResourceNode = Node<{
  resource: Resource
  status: Status
  incoming: boolean
  outgoing: boolean
  duplicate?: DuplicateAction
}, 'resource'>
function resourceSubtitle(resource: Resource, t: Translator, money: (amount: number) => string) {
  switch (resource.kind) {
    case 'domain': return resource.registrar
    case 'project': return resource.stack || t('Project')
    case 'database': return `${displayChoice(resource.engine, t)} · ${t(resource.environment)}`
    case 'service': return `${t(resource.serviceType)} · ${t(resource.environment)}`
    case 'subscription': return `${resource.provider} · ${money(resource.amount)} / ${t(resource.cycle === 'Monthly' ? 'mo' : 'yr')}`
  }
}

const GraphNode = memo(function GraphNode({ data }: NodeProps<ResourceNode>) {
  const { t, money } = usePreferences()
  const { resource, status, incoming, outgoing, duplicate } = data
  const subtitle = resourceSubtitle(resource, t, money)
  const nextStep = resource.kind === 'project' && demoText(resource.id, resource.nextSteps, t)
  return (
    <div className="graph-node" data-kind={resource.kind}>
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
      <Badge status={status} />
      <EndpointHealth resource={resource} />
      {nextStep && <div className="node-next-step" title={nextStep}>{nextStep}</div>}
      {outgoing && <Handle type="source" position={Position.Right} />}
    </div>
  )
})

const nodeTypes = { resource: GraphNode }

function buildTopology(resources: Resource[], today: string, t: Translator) {
  const edges: Edge[] = []
  const incoming = new Set<string>()
  const outgoing = new Set<string>()

  function connect(resource: Resource, target: string) {
    const color = `var(--${resource.kind}-edge)`
    incoming.add(target)
    outgoing.add(resource.id)
    edges.push({
      id: `${resource.id}:${target}`, source: resource.id, target, type: 'smoothstep',
      style: { stroke: color, strokeWidth: 1.5 },
      markerEnd: { type: MarkerType.ArrowClosed, color, width: 12, height: 12 },
    })
  }

  for (const resource of resources) {
    if (resource.kind === 'domain' && resource.projectId) connect(resource, resource.projectId)
    if (resource.kind === 'project') {
      for (const id of [...resource.databaseIds, ...resource.serviceIds ?? []]) connect(resource, id)
    }
    if ('subscriptionIds' in resource) {
      resource.subscriptionIds.forEach((id) => connect(resource, id))
    }
  }

  const nodes: ResourceNode[] = resourceKinds.flatMap((kind, column) => (
    resources.filter((resource) => resource.kind === kind).map((resource, row) => ({
      id: resource.id,
      type: 'resource',
      position: { x: column * 240, y: row * 132 },
      connectable: false,
      ariaLabel: t('Inspect {kind} {name}', { kind: t(kindLabels[kind].name).toLowerCase(), name: resource.name }),
      data: { resource, status: getStatus(resource, today), incoming: incoming.has(resource.id), outgoing: outgoing.has(resource.id) },
    }))
  ))
  return { nodes, edges }
}

function GraphMinimap() {
  const { t } = usePreferences()
  const { setCenter, getZoom } = useReactFlow()
  const compact = useStore((state) => state.width < 480)

  return (
    <MiniMap<ResourceNode>
      position="top-right" pannable
      ariaLabel={t('Minimap. Click or drag to pan.')}
      style={compact ? { width: 116, height: 76 } : { width: 160, height: 100 }}
      bgColor="var(--surface)" maskColor="color-mix(in srgb, var(--canvas) 55%, transparent)"
      maskStrokeColor="var(--accent)" maskStrokeWidth={1.5}
      nodeColor={(node) => `var(--${node.data.resource.kind}-tone)`}
      onClick={(_, { x, y }) => {
        const duration = window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 0 : 200
        void setCenter(x, y, { zoom: getZoom(), duration, interpolate: 'linear' })
      }}
    />
  )
}

function GraphControls({ focus, showMinimap, toggleMinimap }: {
  focus: { id: string } | null
  showMinimap: boolean
  toggleMinimap: () => void
}) {
  const { t } = usePreferences()
  const { zoomIn, zoomOut, fitView, setCenter, getInternalNode, viewportInitialized } = useReactFlow<ResourceNode>()
  const measured = useStore((state) => {
    if (!state.width || !state.height || !state.nodeLookup.size) return false
    if (focus) return Boolean(state.nodeLookup.get(focus.id)?.measured.width)
    return Array.from(state.nodeLookup.values()).every((node) => Boolean(node.measured.width))
  })
  const fitted = useRef(false)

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
      void fitView({ padding: 0.115, maxZoom: 1.06 })
    }
  }, [fitView, focus, getInternalNode, measured, setCenter, viewportInitialized])

  return (
    <div className="graph-controls" aria-label={t('Graph controls')}>
      <button type="button" title={t('Zoom in')} aria-label={t('Zoom in')} onClick={() => void zoomIn({ duration: 160 })}><Plus size={17} /></button>
      <button type="button" title={t('Zoom out')} aria-label={t('Zoom out')} onClick={() => void zoomOut({ duration: 160 })}><Minus size={17} /></button>
      <button type="button" title={t('Fit view')} aria-label={t('Fit view')} onClick={() => void fitView({ padding: 0.12, duration: 200 })}><Maximize size={15} /></button>
      <button type="button" title={t('Minimap')} aria-label={t('Minimap')} aria-pressed={showMinimap} onClick={toggleMinimap}><MapIcon size={15} /></button>
    </div>
  )
}

export function Topology({ resources, today, mode, setMode, inspect, create, duplicateProject, duplicateDisabled, focus, selectedId, layoutHistory, setLayoutHistory, loadStarterTemplate }: {
  resources: Resource[]
  today: string
  mode: GraphMode
  setMode: (mode: GraphMode) => void
  inspect: (resource: Resource) => void
  create: (kind: ResourceKind) => void
  duplicateProject: (project: Project) => void
  duplicateDisabled: boolean
  focus: { id: string } | null
  selectedId?: string
  layoutHistory: HistoryState<PositionMap>
  setLayoutHistory: Dispatch<SetStateAction<HistoryState<PositionMap>>>
  loadStarterTemplate?: () => void
}) {
  const { t, theme, money } = usePreferences()
  const [exporting, setExporting] = useState(false)
  const [exportError, setExportError] = useState<Message | null>(null)
  const [showMinimap, setShowMinimap] = useState(false)
  const [measurements, setMeasurements] = useState(() => new Map<ResourceNode['data'], ResourceNode['measured']>())
  const [snapToGridEnabled, setSnapToGridEnabled] = useState(false)
  const dragStartPositions = useRef<PositionMap | null>(null)
  const [exportPadding, setExportPadding] = useState(defaultExportPadding)
  const [transparent, setTransparent] = useState(false)
  const [pngScale, setPngScale] = useState<PngScale>(2)
  const [mermaidDirection, setMermaidDirection] = useState<MermaidDirection>('LR')
  const [exportNotice, setExportNotice] = useState<Message | null>(null)
  const exportMenu = useRef<HTMLDetailsElement>(null)
  const { nodes, edges } = useMemo(() => buildTopology(resources, today, t), [resources, today, t])
  const positions = layoutHistory.present
  useEffect(() => {
    function closeOutside(event: PointerEvent) {
      if (exportMenu.current?.open && event.target instanceof Node && !exportMenu.current.contains(event.target)) exportMenu.current.open = false
    }
    document.addEventListener('pointerdown', closeOutside)
    return () => document.removeEventListener('pointerdown', closeOutside)
  }, [])
  const selectedNodes = useMemo(() => {
    const duplicate = { run: duplicateProject, disabled: duplicateDisabled }
    return withPositions(nodes, positions).map((node) => ({
      ...node,
      measured: measurements.get(node.data),
      selected: node.id === selectedId,
      data: node.data.resource.kind === 'project' ? { ...node.data, duplicate } : node.data,
    }))
  }, [nodes, positions, measurements, selectedId, duplicateProject, duplicateDisabled])

  function applyAutoLayout(direction: LayoutDirection) {
    const next = autoLayout(nodes, edges, { direction })
    setLayoutHistory((history) => pushHistory(history, next, HISTORY_LIMIT, positionsEqual))
  }

  function handleNodesChange(changes: NodeChange<ResourceNode>[]) {
    // React Flow's minimap reads dimensions from controlled nodes, not the DOM.
    // Key by node data so changes to connection handles trigger fresh measurements.
    const sizes = new Map(changes.filter((change) => change.type === 'dimensions').map(({ id, dimensions }) => [id, dimensions]))
    if (sizes.size) {
      setMeasurements((previous) => new Map(nodes.map(({ id, data }) => [data, sizes.get(id) ?? previous.get(data)])))
    }

    const next = new Map<string, LayoutPosition>()
    for (const change of changes) {
      if (change.type !== 'position' || !change.position) continue
      next.set(change.id, snapToGridEnabled ? snapPosition(change.position) : change.position)
    }
    if (next.size === 0) return
    setLayoutHistory((history) => replaceHistoryPresent(history, mergePositions(history.present, next)))
  }

  useEffect(() => {
    if (mode !== 'graph') return
    function onKeyDown(event: KeyboardEvent) {
      if (!(event.ctrlKey || event.metaKey) || event.altKey) return
      const key = event.key.toLowerCase()
      const undo = key === 'z' && !event.shiftKey
      const redo = (key === 'z' && event.shiftKey) || key === 'y'
      if (!undo && !redo) return
      const target = event.target as HTMLElement | null
      if (target?.closest('input, textarea, select, [contenteditable]:not([contenteditable="false"])')) return
      event.preventDefault()
      setLayoutHistory((history) => (undo ? undoHistory(history) : redoHistory(history)))
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [mode])
  async function copyMermaid() {
    setExportError(null)
    setExportNotice(null)
    const diagram = makeTopologyMermaid(nodes.map(({ id, data: { resource } }) => ({ id, kind: resource.kind, name: resource.name })), edges, mermaidDirection)
    if (!diagram) return
    try {
      await navigator.clipboard.writeText(diagram)
      if (exportMenu.current) exportMenu.current.open = false
      setExportNotice('Topology diagram copied to clipboard.')
    } catch {
      setExportError('The browser could not copy the topology diagram.')
    }
  }
  async function exportImage(format: 'svg' | 'png') {
    setExportError(null)
    setExportNotice(null)
    setExporting(true)
    try {
      const css = getComputedStyle(document.documentElement)
      const readColor = (name: string) => css.getPropertyValue(`--${name}`).trim()
      const kinds = Object.fromEntries(resourceKinds.map((kind) => [kind, { tone: readColor(`${kind}-tone`), edge: readColor(`${kind}-edge`) }])) as Parameters<typeof makeTopologySvg>[2]['kinds']
      const graph = makeTopologySvg(selectedNodes.map(({ id, position, data: { resource, status } }) => ({
        id, ...position, kind: resource.kind, name: resource.name, subtitle: resourceSubtitle(resource, t, money), status: t(status),
      })), edges, {
        canvas: readColor('canvas'), surface: readColor('surface'), border: readColor('strong-border'),
        text: readColor('text'), muted: readColor('muted'), kinds,
      }, { padding: exportPadding, transparent })
      if (!graph) return
      if (exportMenu.current) exportMenu.current.open = false
      const svg = new Blob([graph.svg], { type: 'image/svg+xml;charset=utf-8' })
      if (format === 'png' && !canExportPng(graph.width, graph.height, pngScale)) {
        setExportError('This graph is too large for PNG. Export SVG instead.')
        return
      }
      const image = format === 'svg' ? svg : await makeTopologyPng(svg, graph.width, graph.height, pngScale)
      downloadBlob(image, `stackatlas-topology.${format}`)
    } catch {
      setExportError('The topology image could not be exported.')
    } finally {
      setExporting(false)
    }
  }

  return (
    <section className="panel topology-panel" aria-labelledby="dependency-heading">
      <header className="panel-header topology-header">
        <div className="panel-heading"><Network size={17} aria-hidden /><h2 id="dependency-heading">{t('Dependency graph')}</h2><span className="panel-count mono">{t('{count} nodes', { count: nodes.length })} <span>·</span> {t('{count} links', { count: edges.length })}</span></div>
        <div className="topology-actions">
          {nodes.length > 0 && mode === 'graph' && <>
            <div className="segmented" aria-label={t('Auto-layout')}>
              <button type="button" title={t('Auto-layout (top-to-bottom)')} aria-label={t('Auto-layout (top-to-bottom)')} onClick={() => applyAutoLayout('TB')}><ArrowDown size={14} />TB</button>
              <button type="button" title={t('Auto-layout (left-to-right)')} aria-label={t('Auto-layout (left-to-right)')} onClick={() => applyAutoLayout('LR')}><ArrowRight size={14} />LR</button>
            </div>
            <button type="button" className="button" aria-pressed={snapToGridEnabled} title={t('Snap to Grid')} onClick={() => setSnapToGridEnabled((enabled) => !enabled)}><Magnet size={14} />{t('Snap to Grid')}</button>
            <button type="button" className="button" disabled={!canUndo(layoutHistory)} title={t('Undo')} aria-label={t('Undo layout')} onClick={() => setLayoutHistory((history) => undoHistory(history))}><Undo2 size={14} /></button>
            <button type="button" className="button" disabled={!canRedo(layoutHistory)} title={t('Redo')} aria-label={t('Redo layout')} onClick={() => setLayoutHistory((history) => redoHistory(history))}><Redo2 size={14} /></button>
          </>}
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
              <label className="export-field"><span>{t('PNG scale')}</span><select value={pngScale} onChange={(event) => setPngScale(Number(event.target.value) as PngScale)}><option value={2}>2×</option><option value={3}>3×</option></select></label>
              <div className="export-buttons">
                <button type="button" className="button" disabled={exporting} onClick={() => void exportImage('svg')}>{t('Export SVG')}</button>
                <button type="button" className="button" disabled={exporting} onClick={() => void exportImage('png')}>{t('Export PNG ({scale}×)', { scale: pngScale })}</button>
              </div>
              <label className="export-field"><span>{t('Mermaid direction')}</span><select value={mermaidDirection} onChange={(event) => setMermaidDirection(event.target.value as MermaidDirection)}><option value="LR">flowchart LR</option><option value="TD">graph TD</option></select></label>
              <div className="export-buttons">
                <button type="button" className="button export-wide" onClick={() => void copyMermaid()}>{t('Copy Mermaid')}</button>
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
      <div className="graph-legend" data-view={mode}>
        {resourceKinds.map((kind) => {
          const Icon = kindIcons[kind]
          return <div key={kind} data-kind={kind}><Icon size={15} aria-hidden /><span>{t(kindLabels[kind].graph)}</span><span className="legend-count mono">{resources.filter((item) => item.kind === kind).length}</span></div>
        })}
      </div>
      {nodes.length === 0 && (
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
      {nodes.length > 0 && mode === 'graph' && (
        <div className="graph-viewport">
          <ReactFlowProvider key={nodes.map((node) => node.id).join(':')}>
            <ReactFlow<ResourceNode> nodes={selectedNodes} edges={edges} nodeTypes={nodeTypes}
              onNodesChange={handleNodesChange}
              onNodeDragStart={() => { dragStartPositions.current = positions }}
              onNodeDragStop={() => {
                const start = dragStartPositions.current
                dragStartPositions.current = null
                if (start) setLayoutHistory((history) => commitHistory(history, start, HISTORY_LIMIT, positionsEqual))
              }}
              onNodeClick={(_, node) => inspect(node.data.resource)}
              onKeyDown={(event) => {
                if (event.key !== 'Enter' && event.key !== ' ') return
                const element = event.target as HTMLElement
                const selected = nodes.find((node) => node.id === element.closest<HTMLElement>('.react-flow__node')?.dataset.id)
                if (selected) { event.preventDefault(); inspect(selected.data.resource) }
              }}
              minZoom={0.1} maxZoom={2}
              nodesDraggable nodesConnectable={false} edgesFocusable={false}
              snapToGrid={snapToGridEnabled} snapGrid={[SNAP_GRID_SIZE, SNAP_GRID_SIZE]}
              panOnDrag zoomOnDoubleClick={false} colorMode={theme === 'light' ? 'light' : 'dark'}
              ariaLabelConfig={{
                'node.a11yDescription.default': t('Press Enter or Space to inspect a resource.'),
                'node.a11yDescription.keyboardDisabled': t('Press Enter or Space to inspect a resource.'),
                'edge.a11yDescription.default': t('Press Enter or Space to select a connection. Press Escape to clear the selection.'),
              }} proOptions={{ hideAttribution: true }}>
              <Background variant={BackgroundVariant.Dots} color="var(--grid-dot)" gap={19} size={1} />
              <GraphControls focus={focus} showMinimap={showMinimap} toggleMinimap={() => setShowMinimap((shown) => !shown)} />
              {showMinimap && <GraphMinimap />}
            </ReactFlow>
          </ReactFlowProvider>
          <div className="canvas-hint mono"><Crosshair size={12} /> {t('Drag to pan · Scroll to zoom')}</div>
        </div>
      )}
      {nodes.length > 0 && mode === 'list' && (
        <div className="topology-list">
          {resourceKinds.map((kind) => <TopologyListColumn key={kind} kind={kind} resources={resources} today={today} inspect={inspect} />)}
        </div>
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
