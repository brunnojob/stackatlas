import { useEffect, useState, type FormEvent } from 'react'
import { ArrowUpRight, CalendarDays, ClipboardCopy, FolderKanban, Save, Sparkles, Trash2, Zap } from 'lucide-react'
import { exportReminder } from './files'
import { displayChoice, displayError } from './i18n'
import { hasSensitiveUrlName, inferNodeFromUrl, type InferredNode } from './inferNodeFromUrl'
import { usePreferences } from './preferences'
import { contextLimit, cycles, databaseStatuses, edgeLabel, edgeLabelLimit, edgeStyle, outgoingTargets, pruneEdgeLabels, pruneEdgeStyles, engines, environments, getStatus, isRenewal, kindLabels, makeResource, nodeStatuses, nodeStatusLabels, projectLinks, projectStatuses, resourceKinds, resourceSchema, serviceTypes, type Currency, type EdgeStyle, type NodeStatus, type Project, type Resource, type ResourceKind } from './model'
import { Badge, CloseButton, Field, KindIcon, Modal, kindIcons } from './ui'
import { demoText } from './demo'
import { LastTouched } from './ProjectContext'
import { formatArchitecture, type ArchitectureFormat } from './architecture'
import { EndpointHealth } from './EndpointHealth'
import { DomainFields } from './DomainFields'

function Choices({ options, value, onChange, 'aria-labelledby': labelledBy }: { options: readonly string[]; value: string; onChange: (value: string) => void; 'aria-labelledby'?: string }) {
  const { t } = usePreferences()
  return <select value={value} aria-labelledby={labelledBy} onChange={(event) => onChange(event.target.value)}>{options.map((option) => <option key={option} value={option}>{option === 'Synced' ? t('Live') : displayChoice(option, t)}</option>)}</select>
}

function Links({ title, options, selected, onChange }: {
  title: string
  options: Resource[]
  selected: string[]
  onChange: (ids: string[]) => void
}) {
  const { t } = usePreferences()
  return (
    <fieldset className="link-field">
      <legend>{title}</legend>
      {options.length === 0 && <p className="empty-inline">{t('Add a resource to link it here.')}</p>}
      {options.map((option) => (
        <label key={option.id} className="checkbox-row">
          <input type="checkbox" checked={selected.includes(option.id)} onChange={(event) => onChange(event.target.checked ? [...selected, option.id] : selected.filter((id) => id !== option.id))} />
          <span className="mono">{option.name}</span>
        </label>
      ))}
    </fieldset>
  )
}

export function ResourceDrawer({ resource, existing, resources, today, now, close, save, remove, focusQueue, logContext, focusCanvas }: {
  resource: Resource
  existing: boolean
  resources: Resource[]
  today: string
  now: number
  close: () => void
  save: (resource: Resource, editCurrency: Currency) => Promise<void>
  remove: (id: string) => Promise<void>
  focusQueue: (project: Project) => void
  logContext: (project: Project) => void
  focusCanvas: (resource: Resource) => void
}) {
  const { t, language, currency } = usePreferences()
  const [editCurrency] = useState(currency)
  const [draft, setDraft] = useState(resource)
  const [confirmApply, setConfirmApply] = useState(false)
  const [error, setError] = useState('')
  const [working, setWorking] = useState(false)
  const [confirmDelete, setConfirmDelete] = useState(false)
  const [copyResult, setCopyResult] = useState<'copied' | 'failed' | null>(null)

  useEffect(() => {
    if (!copyResult) return
    const timeout = window.setTimeout(() => setCopyResult(null), 5200)
    return () => window.clearTimeout(timeout)
  }, [copyResult])

  const projects = resources.filter((item) => item.kind === 'project')
  const databases = resources.filter((item) => item.kind === 'database')
  const services = resources.filter((item) => item.kind === 'service')
  const subscriptions = resources.filter((item) => item.kind === 'subscription')
  const targets = new Set(outgoingTargets(draft))
  const labeledTargets = resources.filter(({ id }) => targets.has(id))
  const linkedProjects = draft.kind === 'project' ? [] : projects.filter((project) => projectLinks(project, resources).some((linked) => (
    linked.id === draft.id || (draft.kind === 'subscription' && 'subscriptionIds' in linked && linked.subscriptionIds.includes(draft.id))
  )))
  const closeIfIdle = () => { if (!working) close() }
  const inferred = !existing ? inferNodeFromUrl(draft.name) : null

  function switchKind(nextKind: ResourceKind, current: Resource): Resource {
    if (current.kind === nextKind) return current
    const fresh = makeResource(nextKind, today)
    const base = { ...fresh, id: current.id, name: current.name, notes: current.notes, ...(current.nodeStatus ? { nodeStatus: current.nodeStatus } : {}) }
    if ('subscriptionIds' in current && 'subscriptionIds' in base) {
      base.subscriptionIds = current.subscriptionIds
    }
    if ('environment' in current && 'environment' in base) {
      base.environment = current.environment
    }
    return base
  }

  function hasEnteredKindSpecificData(current: Resource, targetKind: ResourceKind): boolean {
    if (current.kind === targetKind) return false
    const preservesSubscriptions = targetKind === 'project' || targetKind === 'database' || targetKind === 'service'
    switch (current.kind) {
      case 'project':
        return Boolean(
          current.nextSteps.trim()
          || current.pauseReason?.trim()
          || current.stack.trim()
          || current.repository.trim()
          || current.databaseIds.length
          || current.serviceIds?.length
          || (current.subscriptionIds.length && !preservesSubscriptions),
        )
      case 'domain':
        return Boolean(current.registrar?.trim() || current.nameservers?.length || current.sslExpiresOn || current.annualCost > 0 || current.projectId !== null)
      case 'database':
      case 'service':
        return Boolean(current.subscriptionIds.length && !preservesSubscriptions)
      case 'subscription':
        return Boolean(current.provider.trim() || current.amount > 0)
    }
  }

  function applyInferred(match: InferredNode, current: Resource): Resource {
    const base = switchKind(match.resourceKind, { ...current, name: match.normalizedName })
    switch (base.kind) {
      case 'database':
        return { ...base, engine: match.engine ?? base.engine, environment: match.environment ?? base.environment }
      case 'service':
        return { ...base, serviceType: match.serviceType ?? base.serviceType, environment: match.environment ?? base.environment }
      case 'domain':
        return { ...base, registrar: base.registrar?.trim() ? base.registrar : match.provider }
      case 'project':
        return { ...base, stack: base.stack.trim() ? base.stack : match.provider }
      case 'subscription':
        return { ...base, provider: base.provider.trim() ? base.provider : match.provider }
    }
  }

  function handleNameChange(nextName: string) {
    setConfirmApply(false)
    setDraft((current) => ({ ...current, name: nextName }))
  }

  function handleCategoryChange(nextKind: ResourceKind) {
    setConfirmApply(false)
    setDraft((current) => switchKind(nextKind, current))
  }

  function handleApplySuggestion(match: InferredNode) {
    if (hasEnteredKindSpecificData(draft, match.resourceKind) && !confirmApply) {
      setConfirmApply(true)
      return
    }
    setConfirmApply(false)
    setDraft((current) => applyInferred(match, current))
  }

  async function copyArchitecture(project: Project, format: ArchitectureFormat) {
    setCopyResult(null)
    try {
      await navigator.clipboard.writeText(formatArchitecture(project, resources, format, t))
      setCopyResult('copied')
    } catch {
      setCopyResult('failed')
    }
  }

  async function perform(action: () => Promise<void>) {
    setError('')
    setWorking(true)
    try {
      await action()
    } catch (cause) {
      setError(displayError(cause instanceof Error ? cause.message : '', 'The browser could not update this resource.', t))
    } finally {
      setWorking(false)
    }
  }

  function editEdgeLabel(targetId: string, label: string) {
    const edgeLabels = (draft.edgeLabels ?? []).filter((edge) => edge.targetId !== targetId)
    if (label) edgeLabels.push({ targetId, label })
    setDraft({ ...draft, edgeLabels })
  }

  function editEdgeStyle(targetId: string, update: { style?: EdgeStyle; flow?: boolean }) {
    const next = { ...edgeStyle(draft, targetId), ...update }
    const edgeStyles = (draft.edgeStyles ?? []).filter((edge) => edge.targetId !== targetId)
    if (next.style !== 'solid' || next.flow) {
      edgeStyles.push({ targetId, style: next.style, ...(next.flow ? { flow: true } : {}) })
    }
    setDraft({ ...draft, edgeStyles })
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (working) return
    if (hasSensitiveUrlName(draft.name)) {
      setError(t('Remove credentials, query parameters and fragments from the resource name before saving.'))
      return
    }
    const cleaned = pruneEdgeStyles(pruneEdgeLabels(draft))
    const result = resourceSchema.safeParse(cleaned.kind === 'domain' ? { ...cleaned, name: cleaned.name.trim().toLowerCase() } : cleaned)
    if (!result.success) {
      const issue = result.error.issues[0]
      const labels = {
        name: draft.kind === 'domain' ? 'Domain name' : 'Name',
        registrar: 'Registrar', nameservers: 'Nameservers', sslExpiresOn: 'SSL expiry date',
        expiresOn: 'Domain expiry date', annualCost: 'Annual cost ({currency})',
        projectId: 'Linked project', status: 'Status', stack: 'Stack', repository: 'Repository URL',
        nextSteps: 'Next step', pauseReason: 'Pause reason', databaseIds: 'Linked databases', serviceIds: 'Linked services', subscriptionIds: 'Linked subscriptions',
        engine: 'Engine', environment: 'Environment', provider: 'Provider', cycle: 'Billing cycle',
        amount: 'Amount ({currency})', billsOn: 'Next billing date', notes: 'Notes', serviceType: 'Service type',
        url: 'Endpoint URL', edgeLabels: 'Connection labels', edgeStyles: 'Connection styles', nodeStatus: 'Node status',
      } as const
      const field = labels[String(issue.path[0]) as keyof typeof labels] ?? 'Resource'
      setError(t('Invalid value at {field}. {detail}', {
        field: t(field, { currency: editCurrency }),
        detail: displayError(issue.message, 'Check the value and try again.', t),
      }))
      return
    }
    void perform(() => save(result.data, editCurrency))
  }

  return (
    <Modal close={closeIfIdle} labelledBy="resource-heading" drawer>
      <header className="drawer-header">
        <KindIcon kind={draft.kind} />
        <div className="min-w-0">
          <div className="drawer-kind">{t(kindLabels[draft.kind].name)}</div>
          <h2 id="resource-heading">{existing ? resource.name : t(kindLabels[draft.kind].create)}</h2>
        </div>
        <CloseButton onClick={closeIfIdle} />
      </header>
      {existing && <div className="drawer-meta"><Badge status={getStatus(resource, today)} />
        {resource.kind === 'project' ? <LastTouched project={resource} now={now} /> : <span className="mono" title={draft.id}>{draft.id}</span>}
      </div>}
      {existing && resource.kind === 'project' && <div className="inspector-actions">
        <button type="button" className="button primary" disabled={working} onClick={() => {
          if (draft !== resource) setError(t('Save your edits before opening the context log.'))
          else logContext(resource)
        }}><Zap size={15} />{t('Quick log context')}</button>
        <button type="button" className="button" disabled={working} onClick={() => {
          if (draft !== resource) setError(t('Save your edits before jumping to the queue.'))
          else focusQueue(resource)
        }}><FolderKanban size={15} />{t('View in Execution Queue')}</button>
      </div>}
      <form className="drawer-form" noValidate onSubmit={submit}>
        <div className="drawer-body">
          {error && <p role="alert" className="form-error">{error}</p>}
          {existing && <EndpointHealth resource={draft} />}
          <fieldset className="form-fields" disabled={working}>
            {draft.kind === 'project' && <>
              <Field label={t('Next step')}><textarea maxLength={contextLimit} value={demoText(draft.id, draft.nextSteps, t)} onChange={(event) => setDraft({ ...draft, nextSteps: event.target.value })} rows={3} /></Field>
              {(draft.status === 'Paused' || draft.status === 'Critical') && <div className="blocker-field inspector-blocker">
                <Field label={t('Pause reason')}><textarea maxLength={contextLimit} value={demoText(draft.id, draft.pauseReason ?? '', t)} onChange={(event) => setDraft({ ...draft, pauseReason: event.target.value })} rows={3} /></Field>
              </div>}
            </>}
            {!existing && (
              <Field label={t('Resource type')}>
                <select value={draft.kind} onChange={(event) => handleCategoryChange(event.target.value as ResourceKind)}>
                  {resourceKinds.map((kind) => (
                    <option key={kind} value={kind}>{t(kindLabels[kind].name)}</option>
                  ))}
                </select>
              </Field>
            )}
            <Field label={t(draft.kind === 'domain' ? 'Domain name' : 'Name')}><input required maxLength={120} value={draft.name} onChange={(event) => handleNameChange(event.target.value)} placeholder={draft.kind === 'domain' ? 'example.com' : 'https://db.neon.tech or localhost:5432'} /></Field>
            {inferred && (
              <div className="auto-infer-badge" data-kind={inferred.resourceKind} role="status">
                <Sparkles size={13} aria-hidden />
                {confirmApply ? (
                  <>
                    <span>{t('Applying {kind} will clear entered fields.', { kind: t(kindLabels[inferred.resourceKind].name) })}</span>
                    <div className="auto-infer-actions">
                      <button type="button" className="auto-infer-apply" onClick={() => handleApplySuggestion(inferred)}>{t('Confirm switch')}</button>
                      <button type="button" className="auto-infer-cancel" onClick={() => setConfirmApply(false)}>{t('Cancel')}</button>
                    </div>
                  </>
                ) : (
                  <>
                    <span>{t('Suggested')}: <strong className="mono">{inferred.provider}</strong> ({t(kindLabels[inferred.resourceKind].name)} · {inferred.badge})</span>
                    <button type="button" className="auto-infer-apply" onClick={() => handleApplySuggestion(inferred)}>{t('Apply')}</button>
                  </>
                )}
              </div>
            )}
            {draft.kind === 'domain' && <>
              <DomainFields domain={draft} onChange={(fields) => setDraft({ ...draft, ...fields })} />
              <div className="field-grid">
                <Field label={t('Annual cost ({currency})', { currency: editCurrency })}><input required type="number" min="0" max="999999999" step="0.01" value={Number.isNaN(draft.annualCost) ? '' : draft.annualCost} onChange={(event) => setDraft({ ...draft, annualCost: event.target.valueAsNumber })} /></Field>
                <label className="checkbox-row"><input type="checkbox" checked={draft.autoRenew} onChange={(event) => setDraft({ ...draft, autoRenew: event.target.checked })} />{t('Auto-renew')}</label>
              </div>
              <Field label={t('Linked project')}>
                <select value={draft.projectId ?? ''} onChange={(event) => setDraft({ ...draft, projectId: event.target.value || null })}>
                  <option value="">{t('Unlinked')}</option>
                  {projects.map((project) => <option key={project.id} value={project.id}>{project.name}</option>)}
                </select>
              </Field>
            </>}
            {draft.kind === 'project' && <>
              <Field label={t('Status')}><Choices options={projectStatuses} value={draft.status} onChange={(value) => setDraft({ ...draft, status: value as typeof draft.status })} /></Field>
              <Field label={t('Stack')}><input maxLength={160} value={draft.stack} onChange={(event) => setDraft({ ...draft, stack: event.target.value })} placeholder="React · TypeScript" /></Field>
              <Field label={t('Repository URL')}><input type="url" maxLength={500} value={draft.repository} onChange={(event) => setDraft({ ...draft, repository: event.target.value })} placeholder="https://github.com/owner/repo" /></Field>
              <Links title={t('Linked databases')} options={databases} selected={draft.databaseIds} onChange={(databaseIds) => setDraft({ ...draft, databaseIds })} />
              <Links title={t('Linked services')} options={services} selected={draft.serviceIds ?? []} onChange={(serviceIds) => setDraft({ ...draft, serviceIds })} />
              <Links title={t('Linked subscriptions')} options={subscriptions} selected={draft.subscriptionIds} onChange={(subscriptionIds) => setDraft({ ...draft, subscriptionIds })} />
            </>}
            {draft.kind === 'service' && <>
              <div className="field-grid">
                <Field label={t('Service type')}><Choices options={serviceTypes} value={draft.serviceType} onChange={(value) => setDraft({ ...draft, serviceType: value as typeof draft.serviceType })} /></Field>
                <Field label={t('Environment')}><Choices options={environments} value={draft.environment} onChange={(value) => setDraft({ ...draft, environment: value as typeof draft.environment })} /></Field>
              </div>
              <Field label={t('Status')}><Choices options={databaseStatuses} value={draft.status} onChange={(value) => setDraft({ ...draft, status: value as typeof draft.status })} /></Field>
              <Field label={t('Endpoint URL')}><input type="url" maxLength={500} value={draft.url ?? ''} onChange={(event) => setDraft({ ...draft, url: event.target.value })} placeholder="https://api.example.com/health" /></Field>
              <Links title={t('Linked subscriptions')} options={subscriptions} selected={draft.subscriptionIds} onChange={(subscriptionIds) => setDraft({ ...draft, subscriptionIds })} />
            </>}
            {draft.kind === 'database' && <>
              <div className="field-grid">
                <Field label={t('Engine')}><Choices options={engines} value={draft.engine} onChange={(value) => setDraft({ ...draft, engine: value as typeof draft.engine })} /></Field>
                <Field label={t('Environment')}><Choices options={environments} value={draft.environment} onChange={(value) => setDraft({ ...draft, environment: value as typeof draft.environment })} /></Field>
              </div>
              <Field label={t('Status')}><Choices options={databaseStatuses} value={draft.status} onChange={(value) => setDraft({ ...draft, status: value as typeof draft.status })} /></Field>
              <Links title={t('Linked subscriptions')} options={subscriptions} selected={draft.subscriptionIds} onChange={(subscriptionIds) => setDraft({ ...draft, subscriptionIds })} />
            </>}
            {draft.kind === 'subscription' && <>
              <Field label={t('Provider')}><input required maxLength={120} value={draft.provider} onChange={(event) => setDraft({ ...draft, provider: event.target.value })} /></Field>
              <div className="field-grid">
                <Field label={t('Billing cycle')}><Choices options={cycles} value={draft.cycle} onChange={(value) => setDraft({ ...draft, cycle: value as typeof draft.cycle })} /></Field>
                <Field label={t('Amount ({currency})', { currency: editCurrency })}><input required type="number" min="0" max="999999999" step="0.01" value={Number.isNaN(draft.amount) ? '' : draft.amount} onChange={(event) => setDraft({ ...draft, amount: event.target.valueAsNumber })} /></Field>
              </div>
              <Field label={t('Next billing date')}><input required type="date" value={draft.billsOn} onChange={(event) => setDraft({ ...draft, billsOn: event.target.value })} /></Field>
            </>}
            {labeledTargets.length > 0 && <fieldset className="link-field">
              <legend>{t('Connections')}</legend>
              {labeledTargets.map((target) => {
                const appearance = edgeStyle(draft, target.id)
                return <div key={target.id} className="connection-fields">
                  <Field label={t('Label for {name}', { name: target.name })}>
                    <input maxLength={edgeLabelLimit} value={edgeLabel(draft, target.id) ?? ''} placeholder="HTTP, gRPC, TCP, SQL" onChange={(event) => editEdgeLabel(target.id, event.target.value)} />
                  </Field>
                  <Field label={t('Style for {name}', { name: target.name })}>
                    <select value={appearance.style} onChange={(event) => editEdgeStyle(target.id, { style: event.target.value as EdgeStyle })}>
                      <option value="solid">{t('Solid (sync)')}</option>
                      <option value="dashed">{t('Dashed (async / planned)')}</option>
                    </select>
                  </Field>
                  <label className="checkbox-row"><input type="checkbox" checked={appearance.flow} onChange={(event) => editEdgeStyle(target.id, { flow: event.target.checked })} />{t('Flow indicator')}</label>
                </div>
              })}
            </fieldset>}
            <Field label={t('Node status')}>
              <select
                value={draft.nodeStatus ?? ''}
                onChange={(event) => {
                  const value = event.target.value as NodeStatus | ''
                  if (!value) {
                    const next = { ...draft }
                    delete next.nodeStatus
                    setDraft(next)
                  } else {
                    setDraft({ ...draft, nodeStatus: value })
                  }
                }}
              >
                <option value="">{t('None')}</option>
                {nodeStatuses.map((option) => (
                  <option key={option} value={option}>{t(nodeStatusLabels[option])}</option>
                ))}
              </select>
            </Field>
            <Field label={t('Notes')}><textarea maxLength={contextLimit} value={demoText(draft.id, draft.notes, t)} onChange={(event) => setDraft({ ...draft, notes: event.target.value })} rows={3} placeholder={draft.kind === 'database' || draft.kind === 'service' ? t('Organizational metadata only. Leave out credentials.') : undefined} /></Field>
          </fieldset>
          {existing && resource.kind === 'project' && <>
            <section className="dependents">
              <h3>{t('Linked stack')}</h3>
              <div className="tag-row">{projectLinks(resource, resources).map((item) => {
                const Icon = kindIcons[item.kind]
                return <button className="node-tag mono" type="button" key={item.id} disabled={draft !== resource || working} onClick={() => focusCanvas(item)}><Icon size={13} />{item.name}</button>
              })}</div>
              <div className="inspector-actions">
                <button type="button" className="button" disabled={working || draft !== resource} onClick={() => void copyArchitecture(resource, 'mermaid')}><ClipboardCopy size={15} aria-hidden />{t('Copy as Mermaid')}</button>
                <button type="button" className="button" disabled={working || draft !== resource} onClick={() => void copyArchitecture(resource, 'ascii')}><ClipboardCopy size={15} aria-hidden />{t('Copy as ASCII Tree')}</button>
              </div>
              {copyResult && <div className="toast" role={copyResult === 'failed' ? 'alert' : 'status'}>
                <span>{t(copyResult === 'copied' ? 'Architecture copied to clipboard.' : 'The browser could not copy the architecture.')}</span>
                <CloseButton onClick={() => setCopyResult(null)} />
              </div>}
            </section>
            {resource.activity?.length ? <details className="context-history">
              <summary>{t('Context history')}</summary>
              <ol>{[...resource.activity].reverse().map((entry, index) => <li key={`${entry.at}:${index}`}>
                <time dateTime={entry.at}>{new Date(entry.at).toLocaleString(language)}</time>
                {entry.completedStep && <p>{t('Completed: {step}', { step: demoText(resource.id, entry.completedStep, t) })}</p>}
                {entry.summary && <p>{demoText(resource.id, entry.summary, t)}</p>}
              </li>)}</ol>
            </details> : null}
          </>}
          {draft.kind !== 'project' && existing && (
            <section className="dependents">
              <h3>{t('Dependent projects')}</h3>
              {linkedProjects.length ? <div className="tag-row">{linkedProjects.map((project) => <button type="button" className="node-tag mono" disabled={draft !== resource || working} onClick={() => focusCanvas(project)} key={project.id}>{project.name}</button>)}</div> : <p className="empty-inline">{t('No direct dependents')}</p>}
            </section>
          )}
          {resource.kind === 'project' && resource.repository && <a className="text-link" href={resource.repository} target="_blank" rel="noreferrer">{t('Open repository')} <ArrowUpRight size={13} /></a>}
          {existing && isRenewal(resource) && <button type="button" className="button reminder-button" onClick={() => exportReminder(resource, t, language)}><CalendarDays size={15} />{t('Export .ics Reminder')}</button>}
        </div>
        <footer className="drawer-footer">
          {confirmDelete ? <>
            <span className="delete-text">{t('Delete this resource and remove its links?')}</span>
            <button type="button" className="button" disabled={working} onClick={() => setConfirmDelete(false)}>{t('Cancel')}</button>
            <button type="button" className="button danger" disabled={working} onClick={() => void perform(() => remove(draft.id))}>{t('Delete')}</button>
          </> : <>
            {existing && <button type="button" className="button button-delete" onClick={() => setConfirmDelete(true)} disabled={working}><Trash2 size={15} />{t('Delete')}</button>}
            <button type="submit" className="button primary ml-auto" disabled={working}><Save size={15} />{t(working ? 'Saving…' : 'Save resource')}</button>
          </>}
        </footer>
      </form>
    </Modal>
  )
}
