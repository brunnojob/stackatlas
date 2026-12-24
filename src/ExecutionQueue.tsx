import { useEffect, useRef, useState } from 'react'
import { ArrowUpRight, ClipboardCopy, Copy, Crosshair, FolderKanban, GitBranch, Layers3, Plus, Zap } from 'lucide-react'
import { demoText } from './demo'
import type { ProjectMarkdownOptions } from './handoff'
import { byRecentActivity, getStatus, projectLinks, type Project, type Resource } from './model'
import { usePreferences } from './preferences'
import { InlineContext, LastTouched } from './ProjectContext'
import { Badge, EmptyState, KindIcon, kindIcons } from './ui'

const lanes = [
  { title: 'Active / In progress', statuses: ['In progress'] },
  { title: 'Paused / Blocked', statuses: ['Paused', 'Critical'] },
  { title: 'Ready / Maintenance', statuses: ['Synced'] },
] as const

type QueueActions = {
  focusCanvas: (resource: Resource) => void
  logContext: (project: Project) => void
  copyHandoff: (project: Project) => void
  copyMarkdown: (project: Project, options?: ProjectMarkdownOptions) => void
  duplicateProject: (project: Project) => void
  duplicateDisabled: boolean
}

function ProjectCard({ project, resources, now, today, focus, actions }: {
  project: Project
  resources: Resource[]
  today: string
  now: number
  focus: { id: string } | null
  actions: QueueActions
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

  return <article ref={card} tabIndex={-1} data-focused={Boolean(focus)} className="inventory-card project-card" aria-label={project.name}>
    <div className="project-status"><Badge status={getStatus(project, today)} /><LastTouched project={project} now={now} /></div>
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

export function ExecutionQueue({ resources, today, now, focus, create, loadStarterTemplate, ...actions }: QueueActions & {
  resources: Resource[]
  today: string
  now: number
  focus: { id: string } | null
  create: () => void
  loadStarterTemplate?: () => void
}) {
  const { t } = usePreferences()
  const projects = resources.filter((resource) => resource.kind === 'project').sort(byRecentActivity)
  if (!projects.length) return <section className="panel"><EmptyState icon={<FolderKanban size={25} />} title={t('No projects in the queue.')}>
    <p>{t('Add a project and record its next step to get started.')}</p>
    <div className="empty-actions">
      <button type="button" className="button primary" onClick={create}><Plus size={15} />{t('Add project')}</button>
      {loadStarterTemplate && <button type="button" className="button" onClick={loadStarterTemplate}><Layers3 size={15} />{t('Load Starter Template')}</button>}
    </div>
  </EmptyState></section>
  return <div className="kanban">
    {lanes.map(({ title, statuses }) => {
      const items = projects.filter((project) => statuses.some((status) => status === project.status))
      return <section className="panel kanban-column" key={title}>
        <header className="panel-header"><h2>{t(title)}</h2><span className="panel-count mono">{items.length}</span></header>
        <div className="kanban-cards">
          {items.length ? items.map((project) => <ProjectCard key={project.id} project={project} resources={resources} today={today} now={now}
            focus={focus?.id === project.id ? focus : null} actions={actions} />) : <p className="empty-inline">{t('No projects')}</p>}
        </div>
      </section>
    })}
  </div>
}
