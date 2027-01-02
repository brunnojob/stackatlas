import { useState } from 'react'
import { ArrowRight, Bell, CalendarDays, CircleDollarSign, Clock3, Database, Download, Layers3, LockKeyhole, Plus } from 'lucide-react'
import { byRecentActivity, currencies, daysUntil, expiryStatus, getStatus, isRenewal, kindLabels, renewalDate, renewalEvents, type Currency, type Renewal, type RenewalEvent, type Resource, type ResourceKind } from './model'
import { exportAllRenewals, exportReminder, exportRenewalsCsv } from './files'
import { costsByTag, recurringCosts } from './costs'
import { RenewalOutlook } from './RenewalOutlook'
import { CostWhatIf } from './CostWhatIf'
import { demoText } from './demo'
import { displayChoice, renewalTiming } from './i18n'
import { usePreferences } from './preferences'
import { Badge, EmptyState, KindIcon, kindIcons } from './ui'

type ScreenProps = { resources: Resource[]; today: string; inspect: (resource: Resource) => void }

export function TopologyStats({ resources, today }: Pick<ScreenProps, 'resources' | 'today'>) {
  const { t, money } = usePreferences()
  const domains = resources.filter((resource) => resource.kind === 'domain')
  const projects = resources.filter((resource) => resource.kind === 'project')
  const databases = resources.filter((resource) => resource.kind === 'database')
  const subscriptions = resources.filter((resource) => resource.kind === 'subscription')
  const services = resources.filter((resource) => resource.kind === 'service')
  const approaching = domains.filter((domain) => getStatus(domain, today) !== 'Healthy').length
  const active = projects.filter((project) => project.status === 'Synced' || project.status === 'In progress').length
  const connected = new Set(projects.flatMap((project) => project.databaseIds)).size
  const monthly = subscriptions.reduce((sum, subscription) => sum + subscription.amount / (subscription.cycle === 'Annual' ? 12 : 1), 0)
  const details = {
    domain: { count: domains.length, caption: approaching ? t('{count} need attention', { count: approaching }) : t('No upcoming expirations'), warning: approaching > 0 },
    project: { count: projects.length, caption: t('{count} active', { count: active }), warning: false },
    database: { count: databases.length, caption: t('{count} connected to projects', { count: connected }), warning: false },
    service: { count: services.length, caption: t('{count} connected to projects', { count: new Set(projects.flatMap((project) => project.serviceIds ?? [])).size }), warning: false },
    subscription: { count: subscriptions.length, caption: t('{amount} / month', { amount: money(monthly) }), warning: false },
  }

  return (
    <div className="stats-grid">
      {(['project', 'domain', 'database', 'service', 'subscription'] as const).map((kind) => {
        const { count, caption, warning } = details[kind]
        return <div className="panel stat" key={kind}>
          <div className="stat-label"><KindIcon kind={kind} />{t(kindLabels[kind].plural)}</div>
          <div className="stat-value mono">{count}</div>
          <div className={warning ? 'stat-caption warning-text' : 'stat-caption'}>{warning && <span className="small-dot" />}{caption}</div>
        </div>
      })}
    </div>
  )
}

function upcoming(resources: Resource[], today: string) {
  return resources.filter(isRenewal).flatMap(renewalEvents)
    .map((event) => ({ ...event, status: expiryStatus(event.date, today, event.type) }))
    .filter(({ type, status }) => type === 'renewal' || status !== 'Healthy')
    .sort((a, b) => a.date.localeCompare(b.date))
}

export function WorkspaceOverview({ resources, today, inspect }: ScreenProps) {
  const { t, date } = usePreferences()
  const renewals = upcoming(resources, today).slice(0, 3)
  const projects = resources.filter((item) => item.kind === 'project').sort(byRecentActivity).slice(0, 3)

  return (
    <div className="overview-grid">
      <section className="panel overview-card">
        <header className="panel-header"><div className="panel-heading"><Layers3 size={17} /><h2>{t('Execution Queue')}</h2></div><a href="#projects" className="text-link">{t('View projects')} <ArrowRight size={14} /></a></header>
        {projects.length === 0 && <p className="empty-inline">{t('No projects in the queue.')}</p>}
        {projects.map((project) => <button key={project.id} type="button" className="overview-row" onClick={() => inspect(project)}>
          <KindIcon kind={project.kind} />
          <span className="overview-identity"><span className="mono">{project.name}</span><span>{demoText(project.id, project.nextSteps, t) || t('Add a concrete next step')}</span></span>
          <Badge status={getStatus(project, today)} />
        </button>)}
      </section>
      <section className="panel overview-card">
        <header className="panel-header"><div className="panel-heading"><CalendarDays size={17} /><h2>{t('Upcoming renewals')}</h2></div><a href="#renewals" className="text-link">{t('View renewals')} <ArrowRight size={14} /></a></header>
        {renewals.length === 0 && <p className="empty-inline">{t('No renewals scheduled.')}</p>}
        {renewals.map(({ resource, type, date: due, status }) => <button key={`${resource.id}:${type}`} type="button" className="overview-row" onClick={() => inspect(resource)}>
          <KindIcon kind={resource.kind} />
          <span className="overview-identity"><span className="mono">{resource.name}</span><span>{type === 'ssl' && `${t('SSL expiry')} · `}{date(due)}</span></span>
          <span className="overview-value mono" data-tone={status}>{renewalTiming(daysUntil(due, today), t)}</span>
        </button>)}
      </section>
    </div>
  )
}

export function Renewals({ resources, today, inspect, create, notifications, enableNotifications, remindersEnabled, toggleReminders, changeCurrency, monthlyCap, changeMonthlyCap, currencyDisabled, filterExpiring, clearExpiringFilter }: ScreenProps & {
  create: (kind: ResourceKind) => void
  notifications: NotificationPermission | 'unsupported'
  enableNotifications: () => void
  remindersEnabled: boolean
  toggleReminders: () => void
  changeCurrency: (currency: Currency) => void
  monthlyCap?: number
  changeMonthlyCap: (cap?: number) => void
  currencyDisabled: boolean
  filterExpiring: boolean
  clearExpiringFilter: () => void
}) {
  const { t, currency, money, language } = usePreferences()
  const allEntries = resources.filter(isRenewal)
  const canExport = allEntries.some((resource) => renewalEvents(resource).some(({ date }) => date >= today))
  const events = upcoming(resources, today)
  const due = events.filter(({ status }) => status !== 'Healthy')
  const sslDue = due.filter(({ type }) => type === 'ssl').length
  // A domain may have two deadlines, but only one inventory row and one cost.
  const entries = [...new Set((filterExpiring ? due : events).map(({ resource }) => resource))]
  const costs = recurringCosts(resources)
  const [showWhatIf, setShowWhatIf] = useState(false)
  const notes = {
    granted: 'On · checks while StackAtlas is open',
    denied: 'Blocked in browser settings',
    unsupported: 'Unavailable in this browser',
    default: 'Get daily reminders while the app is open, starting 7 days before renewals and 30 days before SSL expiry.',
  } as const

  return (
    <>
      <div className="panel currency-row">
        <label className="field">
          <span>{t('Workspace currency')}</span>
          <select value={currency} disabled={currencyDisabled} aria-describedby="workspace-currency-help" onChange={(event) => changeCurrency(event.target.value as Currency)}>
            {currencies.map((code) => <option key={code} value={code}>{code}</option>)}
          </select>
        </label>
        <p id="workspace-currency-help">{t('All recurring costs use this currency. Changing it keeps the saved amounts.')}</p>
        <button type="button" className="button" disabled={!canExport} onClick={() => exportAllRenewals(allEntries, t, language, today)}>
          <CalendarDays size={16} aria-hidden />{t('Export all renewals (.ics)')}
        </button>
        <button type="button" className="button" disabled={!allEntries.length} onClick={() => exportRenewalsCsv(resources, currency)}>
          <Download size={16} aria-hidden />{t('Export CSV')}
        </button>
      </div>
      <div className="renewal-stats">
        <div className="panel compact-stat"><span className="stat-symbol"><CircleDollarSign size={20} /></span><div><span>{t('Monthly equivalent')}</span><strong className="mono">{money(costs.annual / 12)}</strong></div></div>
        <div className="panel compact-stat"><span className="stat-symbol"><CalendarDays size={19} /></span><div><span>{t('Annual total')}</span><strong className="mono">{money(costs.annual)}</strong></div></div>
        <div className="panel compact-stat"><span className="stat-symbol amber"><Clock3 size={19} /></span><div><span>{t('Renewals due within 14 days or overdue')}</span><strong className="mono">{due.length - sslDue}</strong></div></div>
        {allEntries.some((item) => item.kind === 'domain' && item.sslExpiresOn) && <div className="panel compact-stat">
          <span className="stat-symbol amber"><LockKeyhole size={19} /></span><div><span>{t('SSL expiring within 30 days or overdue')}</span><strong className="mono">{sslDue}</strong></div>
        </div>}
      </div>
      <RenewalOutlook entries={allEntries} today={today} inspect={inspect} annual={costs.annual}
        cap={monthlyCap} save={changeMonthlyCap} disabled={currencyDisabled} />
      {costs.annual > 0 && <>
        <CostByTag resources={resources} />
        <CostBreakdown costs={costs} />
        <button type="button" className="button what-if-toggle" aria-expanded={showWhatIf} aria-controls={showWhatIf ? 'cost-what-if' : undefined} onClick={() => setShowWhatIf(!showWhatIf)}>
          <CircleDollarSign size={15} aria-hidden />{t('Cost breakdown & what-if')}
        </button>
        {showWhatIf && <CostWhatIf resources={resources} today={today} />}
      </>}
      {filterExpiring && <div className="panel renewal-filter" role="status">
        <p><Clock3 size={16} aria-hidden />{t('Showing renewals due within 14 days and SSL certificates expiring within 30 days.')}</p>
        <button type="button" className="button" onClick={clearExpiringFilter}>{t('Show all renewals')}</button>
      </div>}
      <div className="panel notifications-row">
        <span className="stat-symbol"><Bell size={18} /></span><div><h2>{t('Browser reminders')}</h2><p>{t(notifications === 'granted' && !remindersEnabled ? 'Paused on this browser' : notes[notifications])}</p></div>
        {notifications === 'granted' && <button type="button" className="button" onClick={toggleReminders}><Bell size={15} />{t(remindersEnabled ? 'Pause reminders' : 'Resume reminders')}</button>}
        {notifications === 'default' && <button type="button" className="button" onClick={enableNotifications}><Bell size={15} />{t('Enable notifications')}</button>}
      </div>
      {(['domain', 'subscription'] as const).map((kind) => <RenewalTable key={kind} kind={kind} entries={entries.filter((item) => item.kind === kind)} today={today} inspect={inspect} create={create} />)}
    </>
  )
}

/** Compact cost-by-tag bar. Tags are freeform strings, so they are never translated as-is. */
function CostByTag({ resources }: { resources: Resource[] }) {
  const { t, money } = usePreferences()
  const tags = costsByTag(resources)
  if (!tags.length) return null
  const total = tags.reduce((sum, item) => sum + item.annual, 0)
  const label = (tag: string | null) => tag === null ? t('Untagged') : displayChoice(tag, t)
  return (
    <div className="panel cost-tags">
      <h2>{t('Recurring costs by tag')}</h2>
      <div className="cost-tag-bar" role="img" aria-label={t('Recurring costs by tag')}>
        {tags.map(({ tag, annual }) => (
          <span key={tag ?? 'untagged'} className="cost-tag-segment" data-tag={tag ?? undefined} title={`${label(tag)} · ${money(annual)}`}
            style={{ width: `${total > 0 ? annual / total * 100 : 0}%` }} />
        ))}
      </div>
      <ul className="cost-tag-list">{tags.map(({ tag, annual }) => (
        <li key={tag ?? 'untagged'} data-tag={tag ?? undefined}>
          <span className="cost-tag-name">{label(tag)}</span>
          <strong className="mono">{money(annual)}</strong>
        </li>
      ))}</ul>
      <p>{t('Add cost tags to a domain or subscription to split its cost by environment or client. Bills with several tags split their cost evenly.')}</p>
    </div>
  )
}

function CostBreakdown({ costs }: { costs: ReturnType<typeof recurringCosts> }) {
  const { t, money } = usePreferences()
  const rows = [
    { label: t('Domains'), kind: 'domain', amount: costs.domains },
    { label: t('Databases'), kind: 'database', amount: costs.databases },
    { label: t('Hosting'), kind: 'service', amount: costs.hosting },
    { label: t('SaaS & other'), kind: 'subscription', amount: costs.other },
  ]
  return (
    <div className="panel cost-breakdown">
      <table aria-label={t('Recurring costs by category')}>
        <thead><tr>
          <th scope="col">{t('Recurring costs by category')}</th>
          <th scope="col">{t('Monthly')}</th>
          <th scope="col">{t('Annual')}</th>
        </tr></thead>
        <tbody>{rows.map(({ label, kind, amount }) => (
          <tr key={kind}>
            <th scope="row">
              <div className="cost-category" data-kind={kind}>
                {label}
                <span className="cost-track" aria-hidden><span style={{ width: `${amount / costs.annual * 100}%` }} /></span>
              </div>
            </th>
            <td className="mono">{money(amount / 12)}</td>
            <td className="mono">{money(amount)}</td>
          </tr>
        ))}</tbody>
      </table>
      <p>{t('Hosting is inferred from names and providers. Other subscriptions linked to a database count as Databases.')}</p>
    </div>
  )
}

function RenewalTable({ kind, entries, today, inspect, create }: {
  kind: Renewal['kind']
  entries: Renewal[]
  today: string
  inspect: (resource: Resource) => void
  create: (kind: ResourceKind) => void
}) {
  const { t, date, money, language } = usePreferences()
  const Icon = kindIcons[kind]
  const showSsl = entries.some((item) => item.kind === 'domain' && item.sslExpiresOn)
  const deadline = (value: string, type: RenewalEvent['type']) => <>
    <time dateTime={value} data-tone={expiryStatus(value, today, type)}>{date(value)}</time>
    <span className="table-secondary">{renewalTiming(daysUntil(value, today), t)}</span>
  </>
  return (
    <section className="panel inventory-panel">
      <header className="panel-header">
        <div className="panel-heading"><Icon size={17} /><h2>{t(kindLabels[kind].plural)}</h2><span className="panel-count mono">{entries.length}</span></div>
        <button type="button" className="button" onClick={() => create(kind)}><Plus size={15} />{t(kindLabels[kind].add)}</button>
      </header>
      {entries.length === 0 ? <EmptyState icon={<Icon size={23} />} title={t(kind === 'domain' ? 'No domains yet' : 'No subscriptions yet')} /> : (
        <div className="table-scroll">
          <table>
            <thead><tr>
              <th scope="col">{t('Name')}</th>
              {showSsl && <th scope="col">{t('SSL expiry')}</th>}
              <th scope="col">{t(kind === 'domain' ? 'Registrar' : 'Provider')}</th>
              <th scope="col">{t('Next renewal')}</th>
              <th scope="col">{t('Status')}</th>
              <th scope="col">{t('Cost')}</th>
              <th scope="col"><span className="sr-only">{t('Reminder')}</span></th>
            </tr></thead>
            <tbody>{entries.map((item) => (
              <tr key={item.id}>
                <th scope="row"><button type="button" className="resource-link mono" onClick={() => inspect(item)}>{item.name}</button></th>
                {showSsl && <td className="mono">{item.kind === 'domain' && item.sslExpiresOn ? deadline(item.sslExpiresOn, 'ssl') : '—'}</td>}
                <td>{item.kind === 'domain' ? item.registrar || '—' : item.provider}<span className="table-secondary">{item.kind === 'domain' ? t(item.autoRenew ? 'Auto-renew on' : 'Auto-renew off') : t(item.cycle)}</span></td>
                <td className="mono">{deadline(renewalDate(item), 'renewal')}</td>
                <td><Badge status={getStatus(item, today)} /></td>
                <td className="mono">{money(item.kind === 'domain' ? item.annualCost : item.amount)} <span className="table-secondary inline">/ {t(item.kind === 'domain' || item.cycle === 'Annual' ? 'yr' : 'mo')}</span></td>
                <td><button type="button" className="icon-button" title={t('Export .ics Reminder')} aria-label={t('Export .ics Reminder for {name}', { name: item.name })} onClick={() => exportReminder(item, t, language)}><CalendarDays size={17} /></button></td>
              </tr>
            ))}</tbody>
          </table>
        </div>
      )}
    </section>
  )
}

export function DatabaseMap({ resources, today, inspect, create }: ScreenProps & { create: (kind: ResourceKind) => void }) {
  const { t } = usePreferences()
  const databases = resources.filter((resource) => resource.kind === 'database')
  const projects = resources.filter((resource) => resource.kind === 'project')

  if (databases.length === 0) return <section className="panel"><EmptyState icon={<Database size={25} />} title={t('No databases yet')}><p>{t('Add an instance to see which projects depend on it.')}</p><button type="button" className="button primary" onClick={() => create('database')}><Plus size={15} />{t('Add database')}</button></EmptyState></section>

  return (
    <div className="database-grid">
      {databases.map((database) => {
        const dependents = projects.filter((project) => project.databaseIds.includes(database.id))
        return <article key={database.id} className="panel inventory-card database-card">
          <div className="inventory-card-title">
            <KindIcon kind="database" /><div className="min-w-0"><button type="button" className="resource-link mono" onClick={() => inspect(database)}>{database.name}</button><p>{displayChoice(database.engine, t)}</p></div><Badge status={getStatus(database, today)} />
          </div>
          <div className="tag-row"><span className="node-tag mono">{t(database.environment)}</span></div>
          <div className="next-steps"><strong>{t('Dependent projects')}</strong>
            {dependents.length === 0 ? <p>{t('No dependent projects')}</p> : <div className="tag-row">{dependents.map((project) => <button type="button" key={project.id} className="node-tag mono" onClick={() => inspect(project)}>{project.name}</button>)}</div>}
          </div>
        </article>
      })}
    </div>
  )
}
