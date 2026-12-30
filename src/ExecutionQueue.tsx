import { useEffect, useRef, useState, type DragEvent } from 'react'
import { ArrowDown, ArrowUp, ArrowUpRight, ClipboardCopy, Copy, Crosshair, FolderKanban, GitBranch, GripVertical, Layers3, Plus, Zap } from 'lucide-react'
import { demoText } from './demo'
import type { ProjectMarkdownOptions } from './handoff'
import { getStatus, projectLinks, type Project, type Resource } from './model'
import { usePreferences } from './preferences'
import { InlineContext, LastTouched } from './ProjectContext'
import { Badge, EmptyState, KindIcon, kindIcons } from './ui'

import { activityFilterMatches, activityFilters, daysUntouched, needsStaleBadge, orderedQueueProjects, queueFilterMatches, queueFilters, queueLane, queueLanes, type ActivityFilter, type QueueFilter } from './queueOrder'

type QueueActions = {
  focusCanvas: (resource: Resource) => void
  logContext: (project: Project) => void
  copyHandoff: (project: Project) => void
  copyMarkdown: (project: Project, options?: ProjectMarkdownOptions) => void
  duplicateProject: (project: Project) => void
  duplicateDisabled: boolean
}

type CardOrderActions = {
  up?: () => void
  down?: () => void
  start: (event: DragEvent<HTMLElement>) => void
  over: (event: DragEvent<HTMLElement>) => void
  drop: (event: DragEvent<HTMLElement>) => void
  leave: (event: DragEvent<HTMLElement>) => void
  end: () => void
  dragging: boolean
  target: boolean
  busy: boolean
}

function ProjectCard({ project, resources, now, today, focus, actions, order }: {
  project: Project
  resources: Resource[]
  today: string
  now: number
  focus: { id: string } | null
  actions: QueueActions
  order: CardOrderActions
}) {
  const { t } = usePreferences()
  const [showCost, setShowCost] = useState(true)
  const [showDomains, setShowDomains] = useState(true)
  const [showPaused, setShowPaused] = useState(true)
  const card = useRef<HTMLElement>(null)
  const links = projectLinks(project, resources)
  const latest = project.activity?.at(-1)
  useEffect(() => {
    if (!focus) return
    card.current?.focus({ preventScroll: true })
    card.current?.scrollIntoView({
      behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth',
      block: 'nearest',
    })
  }, [focus])

  return <article ref={card} tabIndex={-1} data-focused={Boolean(focus)} className="inventory-card project-card" aria-label={project.name}
    data-queue-dragging={order.dragging} data-queue-drop-target={order.target}
    onDragOver={order.over} onDrop={order.drop} onDragLeave={order.leave}>
    <div className="project-status"><Badge status={getStatus(project, today)} />
      {needsStaleBadge(project, now) && <span className="badge" data-tone="warning">{t('Untouched for {days} days', { days: daysUntouched(project, now)! })}</span>}
      <LastTouched project={project} now={now} /></div>
    <div className="queue-order-controls">
      <span className="queue-drag-handle" draggable={!order.busy} aria-hidden="true" title={t('Drag to reorder')} onDragStart={order.start} onDragEnd={order.end}><GripVertical size={16} /></span>
      <button type="button" className="icon-button queue-move-button" aria-label={t('Move {name} up', { name: project.name })} aria-disabled={order.busy || !order.up} onClick={() => { if (!order.busy) order.up?.() }}><ArrowUp size={15} aria-hidden /></button>
      <button type="button" className="icon-button queue-move-button" aria-label={t('Move {name} down', { name: project.name })} aria-disabled={order.busy || !order.down} onClick={() => { if (!order.busy) order.down?.() }}><ArrowDown size={15} aria-hidden /></button>
    </div>
    <div className="inventory-card-title"><KindIcon kind="project" /><div className="min-w-0"><h3 className="mono">{project.name}</h3>{project.stack && <p>{project.stack}</p>}</div></div>
    {project.repository && <a className="text-link" href={project.repository} target="_blank" rel="noreferrer"><GitBranch size={14} />{t('Repository')} <ArrowUpRight size={12} /></a>}
    <InlineContext project={project} field="nextSteps" />
    {(project.status === 'Paused' || project.status === 'Critical') && <InlineContext project={project} field="pauseReason" />}
    {latest && <div className="latest-context"><strong>{t(latest.summary ? 'Last log' : 'Last completed step')}</strong><p>{demoText(project.id, latest.summary || latest.completedStep || '', t)}</p></div>}
    <div className="linked-stack">
      <strong>{t('Linked stack')}</strong>
      {links.length ? <div className="tag-row">{links.map((resource) => {
        const Icon = kindIcons[resource.kind]
        const kind = resource.kind === 'service' ? resource.serviceType : resource.kind === 'database' && resource.engine === 'Redis' ? 'Cache' : ({
          domain: 'Domain', project: 'Project', database: 'Database', subscription: 'Subscription',
        } as const)[resource.kind]
        return <button className="node-tag mono" type="button" key={resource.id} title={t(kind)} onClick={() => actions.focusCanvas(resource)}>
          <Icon size={13} aria-hidden /><span>{resource.name}</span>
        </button>
      })}</div> : <p>{t('No linked resources')}</p>}
    </div>
    <div className="markdown-options">
      <label className="checkbox-row" htmlFor={`markdown-cost-${project.id}`}><input id={`markdown-cost-${project.id}`} type="checkbox" checked={showCost} onChange={(event) => setShowCost(event.target.checked)} />{t('Show cost estimates')}</label>
      <label className="checkbox-row" htmlFor={`markdown-domains-${project.id}`}><input id={`markdown-domains-${project.id}`} type="checkbox" checked={showDomains} onChange={(event) => setShowDomains(event.target.checked)} />{t('Show domains')}</label>
      <label className="checkbox-row" htmlFor={`markdown-paused-${project.id}`}><input id={`markdown-paused-${project.id}`} type="checkbox" checked={showPaused} onChange={(event) => setShowPaused(event.target.checked)} />{t('Show paused services')}</label>
    </div>
    <div className="project-actions">
      <button className="button primary" type="button" onClick={() => actions.logContext(project)}><Zap size={15} />{t('Quick log context')}</button>
      <button className="button" type="button" onClick={() => actions.focusCanvas(project)}><Crosshair size={15} />{t('Focus on canvas')}</button>
      <button className="button" type="button" onClick={() => actions.copyHandoff(project)}><ClipboardCopy size={15} />{t('Copy handoff note')}</button>
      <button className="button" type="button" onClick={() => actions.copyMarkdown(project, { showCost, showDomains, showPaused })}><ClipboardCopy size={15} />{t('Copy as Markdown')}</button>
      <button className="button" type="button" disabled={actions.duplicateDisabled} onClick={() => actions.duplicateProject(project)}><Copy size={15} />{t('Duplicate')}</button>
    </div>
  </article>
}

export function ExecutionQueue({ resources, queueOrder, reorderProject, today, now, focus, create, loadStarterTemplate, ...actions }: QueueActions & {
  resources: Resource[]
  queueOrder?: string[]
  reorderProject: (sourceId: string, targetId: string) => Promise<boolean>
  today: string
  now: number
  focus: { id: string } | null
  create: () => void
  loadStarterTemplate?: () => void
}) {
  const { t } = usePreferences()
  const [filter, setFilter] = useState<QueueFilter>('All')
  const [activity, setActivity] = useState<ActivityFilter>('All')
  const [draggedId, setDraggedId] = useState<string | null>(null)
  const [dropTarget, setDropTarget] = useState<string | null>(null)
  const [working, setWorking] = useState(false)
  const [message, setMessage] = useState('')
  const projects = orderedQueueProjects(resources, queueOrder)
  useEffect(() => {
    if (!focus) return
    setFilter('All')
    setActivity('All')
  }, [focus])

  const visible = projects.filter((project) => queueFilterMatches(project, filter) && activityFilterMatches(project, activity, now))
  function clearDrag() {
    setDraggedId(null)
    setDropTarget(null)
  }
  function canDrop(target: Project) {
    const source = visible.find((project) => project.id === draggedId)
    return !working && source && source.id !== target.id && queueLane(source.status) === queueLane(target.status)
  }
  async function move(sourceId: string, targetId: string) {
    if (working) return
    clearDrag()
    setWorking(true)
    setMessage('')
    try {
      if (!await reorderProject(sourceId, targetId)) setMessage(t('Unable to reorder this project. Try again.'))
    } catch {
      setMessage(t('Unable to reorder this project. Try again.'))
    } finally {
      setWorking(false)
    }
  }
  if (!projects.length) return <section className="panel"><EmptyState icon={<FolderKanban size={25} />} title={t('No projects in the queue.')}>
    <p>{t('Add a project and record its next step to get started.')}</p>
    <div className="empty-actions">
      <button type="button" className="button primary" onClick={create}><Plus size={15} />{t('Add project')}</button>
      {loadStarterTemplate && <button type="button" className="button" onClick={loadStarterTemplate}><Layers3 size={15} />{t('Load Starter Template')}</button>}
    </div>
  </EmptyState></section>
  return <>
    <div className="queue-filter-row" role="group" aria-label={t('Filter projects')}>
      {queueFilters.map((choice) => <button className="button" type="button" key={choice} aria-pressed={filter === choice}
        onClick={() => { clearDrag(); setFilter(choice) }}>{t(choice)} <span className="mono">{projects.filter((project) => queueFilterMatches(project, choice) && activityFilterMatches(project, activity, now)).length}</span></button>)}
    </div>
    <div className="queue-filter-row" role="group" aria-label={t('Filter by last activity')}>
      {activityFilters.map((choice) => <button className="button" type="button" key={choice} aria-pressed={activity === choice}
        onClick={() => { clearDrag(); setActivity(choice) }}>{t(choice)} <span className="mono">{projects.filter((project) => queueFilterMatches(project, filter) && activityFilterMatches(project, choice, now)).length}</span></button>)}
    </div>
    {message && <p role="alert" className="empty-inline">{message}</p>}
    <div className="kanban" data-queue-filter={filter}>
    {queueLanes.map(({ title, statuses }) => {
      const items = visible.filter((project) => statuses.some((status) => status === project.status))
      if ((filter !== 'All' || activity !== 'All') && !items.length) return null
      return <section className="panel kanban-column" key={title}>
        <header className="panel-header"><h2>{t(title)}</h2><span className="panel-count mono">{items.length}</span></header>
        <div className="kanban-cards">
          {items.length ? items.map((project, index) => <ProjectCard key={project.id} project={project} resources={resources} today={today} now={now}
            focus={focus?.id === project.id ? focus : null} actions={actions} order={{
              up: index > 0 ? () => void move(project.id, items[index - 1].id) : undefined,
              down: index + 1 < items.length ? () => void move(project.id, items[index + 1].id) : undefined,
              dragging: project.id === draggedId,
              target: project.id === dropTarget,
              busy: working,
              start: (event) => {
                if (working) { event.preventDefault(); return }
                event.dataTransfer.effectAllowed = 'move'
                event.dataTransfer.setData('text/plain', project.id)
                setDraggedId(project.id)
              },
              over: (event) => {
                if (!canDrop(project)) return
                event.preventDefault()
                event.dataTransfer.dropEffect = 'move'
                setDropTarget(project.id)
              },
              drop: (event) => {
                if (!canDrop(project) || event.dataTransfer.getData('text/plain') !== draggedId) return
                event.preventDefault()
                event.stopPropagation()
                void move(draggedId!, project.id)
              },
              leave: (event) => {
                if (!(event.relatedTarget instanceof Node) || !event.currentTarget.contains(event.relatedTarget)) {
                  setDropTarget((current) => current === project.id ? null : current)
                }
              },
              end: clearDrag,
            }} />) : <p className="empty-inline">{t('No projects')}</p>}
        </div>
      </section>
    })}
    {!visible.length && <p role="status" className="empty-inline">{activity === 'All' ? t('No projects match this filter.') : t('No projects match these filters.')}</p>}
  </div>
  </>
}
