import { annualCost, recurringCosts } from './costs'
import { demoText } from './demo'
import { resourceEndpoint } from './health'
import { displayChoice, renewalTiming, type Translator } from './i18n'
import { daysUntil, expiryStatus, getStatus, isRenewal, kindLabels, renewalEvents, resourceKinds, type Project, type Resource } from './model'

export type AdrOptions = {
  today: string
  t: Translator
  money: (amount: number) => string
  title?: string
}

/** Keep workspace text on one line so it can never break the Markdown layout. */
function inline(value: string) {
  return value.trim().replace(/\s+/g, ' ').replace(/[\\`*_\[\]<>|~&]/g, '\\$&')
}

function cell(value: string) {
  return inline(value) || '—'
}

function table(headers: string[], rows: string[][]) {
  return [
    `| ${headers.join(' | ')} |`,
    `| ${headers.map(() => '---').join(' | ')} |`,
    ...rows.map((row) => `| ${row.join(' | ')} |`),
  ]
}

function componentDetail(resource: Resource, t: Translator) {
  switch (resource.kind) {
    case 'project': return resource.stack
    case 'database': return `${displayChoice(resource.engine, t)} · ${t(resource.environment)}`
    case 'service': return `${t(resource.serviceType)} · ${t(resource.environment)}`
    case 'domain': return resource.registrar ?? ''
    case 'subscription': return resource.provider
  }
}

/**
 * Everything an architect has to review before the decision is recorded: status
 * problems, and renewals or certificates that fall inside the reminder window.
 */
export function adrRisks(resources: readonly Resource[], today: string, t: Translator) {
  const risks: string[] = []
  for (const resource of resources) {
    if (isRenewal(resource)) {
      for (const { date, type } of renewalEvents(resource)) {
        const status = expiryStatus(date, today, type)
        if (status === 'Healthy') continue
        const label = t(type === 'ssl' ? 'SSL certificate' : 'Renewal')
        risks.push(`- **${cell(resource.name)}** — ${label}: ${t(status)} (${date}, ${renewalTiming(daysUntil(date, today), t)})`)
      }
      continue
    }
    if (resource.status !== 'Paused' && resource.status !== 'Critical') continue
    const reason = resource.kind === 'project' ? demoText(resource.id, resource.pauseReason ?? '', t).trim() : ''
    risks.push(`- **${t(kindLabels[resource.kind].name)} · ${cell(resource.name)}** — ${t(resource.status)}${reason ? `: ${inline(reason)}` : ''}`)
  }
  return risks
}

/** File name a generated draft can be saved as inside `docs/adr/`. */
export function adrFileName(title: string) {
  const slug = title.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '')
  return `adr-${slug || 'stackatlas'}.md`
}

/** A single project names the record; a wider selection keeps a generic title. */
export function adrTitle(resources: readonly Resource[], t: Translator) {
  const projects = resources.filter((item) => item.kind === 'project')
  return projects.length === 1 ? projects[0].name : t('Architecture decision record')
}

/**
 * Turn the resources in scope (the whole stack, or the selected nodes) into an
 * Architecture Decision Record draft that can be dropped into `docs/adr/`.
 * Generated locally from stored data only: no network, no model, no keys.
 * Returns null for an empty selection, mirroring makeTopologyMermaid.
 */
export function formatAdr(resources: readonly Resource[], { today, t, money, title }: AdrOptions) {
  const items = [...resources]
  if (!items.length) return null

  const projects = items.filter((item): item is Project => item.kind === 'project')
  const heading = title?.trim() || adrTitle(items, t)
  const counts = resourceKinds
    .map((kind) => ({ kind, count: items.filter((item) => item.kind === kind).length }))
    .filter(({ count }) => count > 0)
  const costs = recurringCosts(items)
  const monthly = (annual: number) => money(annual / 12)
  const subscriptions = items.filter((item) => item.kind === 'subscription')
  const outward = items.flatMap((resource) => {
    const url = resourceEndpoint(resource)
    return url ? [{ resource, url }] : []
  })

  const lines = [
    `# ADR: ${inline(heading)}`,
    '',
    `- **${t('Status')}:** ${t('Proposed')}`,
    `- **${t('Date')}:** ${today}`,
    '',
    `## ${t('Context')}`,
    '',
    `${t('{count} resources in scope', { count: items.length })}: ${counts.map(({ kind, count }) => `${count} ${t(count === 1 ? kindLabels[kind].name : kindLabels[kind].plural)}`).join(' · ')}.`,
    '',
  ]

  if (projects.length) {
    lines.push(...table([t('Project'), t('Status'), t('Stack')], projects.map((project) => [
      cell(project.name), t(getStatus(project, today)), cell(project.stack),
    ])), '')
  }
  lines.push(t('Describe the problem, constraints, and forces that lead to this decision.'), '')

  const components = resourceKinds.flatMap((kind) => items.filter((item) => item.kind === kind))
  lines.push(`## ${t('Current Components')}`, '', ...table(
    [t('Component'), t('Type'), t('Details')],
    components.map((item) => [cell(item.name), t(kindLabels[item.kind].name), cell(componentDetail(item, t))]),
  ), '')

  lines.push(`## ${t('External Dependencies')}`, '')
  if (subscriptions.length) {
    lines.push(...table(
      [t('Dependency'), t('Provider'), t('Billing cycle'), t('Monthly'), t('Next billing date')],
      subscriptions.flatMap((item) => item.kind === 'subscription'
        ? [[cell(item.name), cell(item.provider), t(item.cycle), monthly(annualCost(item)), item.billsOn]]
        : []),
    ), '')
  }
  if (outward.length) {
    lines.push(...outward.map(({ resource, url }) => `- **${t(kindLabels[resource.kind].name)} · ${cell(resource.name)}** — ${inline(url)}`), '')
  }
  if (!subscriptions.length && !outward.length) lines.push(`- ${t('Not recorded')}`, '')

  lines.push(
    `## ${t('Monthly Cost Summary')}`, '',
    ...table([t('Category'), t('Monthly'), t('Annual total')], [
      [t('Domains'), monthly(costs.domains), money(costs.domains)],
      [t('Databases'), monthly(costs.databases), money(costs.databases)],
      [t('Hosting'), monthly(costs.hosting), money(costs.hosting)],
      [t('Other'), monthly(costs.other), money(costs.other)],
      [`**${t('Total')}**`, `**${monthly(costs.annual)}**`, `**${money(costs.annual)}**`],
    ]), '',
  )

  const risks = adrRisks(items, today, t)
  lines.push(`## ${t('Open Risks')}`, '', ...(risks.length ? risks : [`- ${t('Not recorded')}`]), '')

  lines.push(
    `## ${t('Decision')}`, '', t('Record the decision and the option chosen.'), '',
    `## ${t('Consequences')}`, '', t('Note the trade-offs and follow-up work.'), '',
  )

  return lines.join('\n')
}
