import { demoText } from './demo'
import type { Language, Translator } from './i18n'
import { defaultCurrency, getStatus, projectLinks, type Currency, type Project, type Resource } from './model'

function inline(value: string) {
  // Keep workspace text on one line and prevent it changing Markdown structure.
  return value.trim().replace(/\s+/g, ' ').replace(/[\\`*_\[\]<>|~&]/g, '\\$&')
}

export function formatHandoff(project: Project, resources: Resource[], today: string, language: Language, t: Translator) {
  const field = (label: string, value: string) => `- **${label}:** ${inline(value)}`
  const timestamp = project.updatedAt && new Intl.DateTimeFormat(language === 'pt-BR' ? 'pt-BR' : 'en-US', {
    dateStyle: 'medium', timeStyle: 'short', timeZone: 'UTC',
  }).format(new Date(project.updatedAt))
  const next = demoText(project.id, project.nextSteps, t).trim()
  const blocker = demoText(project.id, project.pauseReason ?? '', t).trim()
  const lines = [
    `## ${inline(project.name)}`,
    '',
    field(t('Status'), t(getStatus(project, today))),
    field(t('Last updated'), timestamp ? `${timestamp} (UTC)` : t('Not recorded')),
    field(t('Next step'), next || t('Not recorded')),
  ]
  if (project.status === 'Paused' || project.status === 'Critical') {
    lines.push(field(t('Blocker'), blocker || t('Not recorded')))
  }
  lines.push('', `### ${t('Linked stack')}`, '')
  const links = projectLinks(project, resources).flatMap((resource) => {
    if (resource.kind === 'domain') return [field(t('Domain'), resource.name)]
    if (resource.kind === 'service') return [field(t(resource.serviceType), resource.name)]
    if (resource.kind === 'database') return [field(t('Database'), resource.name)]
    return []
  })
  lines.push(...(links.length ? links : [t('No linked resources')]), '')
  return lines.join('\n')
}

export type ProjectMarkdownOptions = {
  showCost?: boolean
  showDomains?: boolean
  showPaused?: boolean
  currency?: Currency
  money?: (amount: number) => string
}

export function formatProjectMarkdown(
  project: Project,
  resources: Resource[],
  today: string,
  language: Language,
  t: Translator,
  options?: ProjectMarkdownOptions | Currency,
  currencyOrOptions?: Currency | ProjectMarkdownOptions,
) {
  // Accept the currency either inside the options object, as a trailing
  // argument, or (for older callers) in place of the options object, so the
  // workspace currency is never silently replaced with a hard-coded symbol.
  const normalized: ProjectMarkdownOptions = {}
  let currency: Currency | undefined
  for (const arg of [options, currencyOrOptions]) {
    if (typeof arg === 'string') currency = arg as Currency
    else if (arg) {
      Object.assign(normalized, arg)
      if (arg.currency) currency = arg.currency
    }
  }
  const locale = language === 'pt-BR' ? 'pt-BR' : 'en-US'
  const money = normalized.money
    ?? ((amount: number) => new Intl.NumberFormat(locale, { style: 'currency', currency: currency ?? defaultCurrency }).format(amount))

  const showCost = normalized.showCost ?? true
  const showDomains = normalized.showDomains ?? true
  const showPaused = normalized.showPaused ?? true

  const field = (label: string, value: string) => `- **${label}:** ${inline(value)}`
  const timestamp = project.updatedAt && new Intl.DateTimeFormat(locale, {
    dateStyle: 'medium', timeStyle: 'short', timeZone: 'UTC',
  }).format(new Date(project.updatedAt))
  const next = demoText(project.id, project.nextSteps, t).trim()
  const blocker = demoText(project.id, project.pauseReason ?? '', t).trim()
  const status = t(getStatus(project, today))
  const links = projectLinks(project, resources)
  const domains = links.filter((r) => r.kind === 'domain')
  const services = links.filter((r) => r.kind === 'service')
  const databases = links.filter((r) => r.kind === 'database')
  const subscriptions = links.filter((r) => r.kind === 'subscription')

  // Each toggle filters only its own slice, independently of the others:
  // domains, paused (non-Healthy) services/databases, and the cost section.
  const visibleDomains = showDomains ? domains : []
  const visibleServices = services.filter((s) => showPaused || s.status === 'Healthy')
  const visibleDatabases = databases.filter((d) => showPaused || d.status === 'Healthy')

  const databaseValue = visibleDatabases.length
    ? visibleDatabases.map((d) => `${d.name} (${d.engine}, ${t(d.environment)})`).join(', ')
    : t('No database')

  const rows: [string, string][] = [
    [t('Status'), status],
    [t('Stack'), project.stack || t('Not recorded')],
    [t('Hosting'), project.repository || t('Not specified')],
    [t('Database'), databaseValue],
    [t('Last updated'), timestamp ? `${timestamp} (UTC)` : t('Not recorded')],
    [t('Next step'), next || t('Not recorded')],
  ]
  if (project.status === 'Paused' || project.status === 'Critical') {
    rows.push([t('Blocker'), blocker || t('Not recorded')])
  }

  const lines: string[] = []
  lines.push(`## ${inline(project.name)}`, '')
  lines.push(`| ${t('Field')} | ${t('Value')} |`)
  lines.push('| --- | --- |')
  for (const [label, value] of rows) lines.push(`| ${inline(label)} | ${inline(value)} |`)

  lines.push('', `### ${t('Linked stack')}`, '')
  const linkedLines = [
    ...visibleDomains.map((resource) => field(t('Domain'), resource.name)),
    ...visibleServices.map((resource) => field(t(resource.serviceType), resource.name)),
    ...visibleDatabases.map((resource) => field(t('Database'), resource.name)),
  ]
  lines.push(...(linkedLines.length ? linkedLines : [t('No linked resources')]), '')

  if (showCost) {
    const entries: string[] = []
    const costDomains = domains.filter((d) => d.annualCost > 0)
    if (costDomains.length) {
      if (showDomains) {
        for (const d of costDomains) entries.push(`- ${inline(d.name)}: ${money(d.annualCost)} / ${t('per year')}`)
      } else {
        // Keep the estimate when domains are hidden, without naming them.
        const total = costDomains.reduce((sum, d) => sum + d.annualCost, 0)
        entries.push(`- ${t('Domains')}: ${money(total)} / ${t('per year')}`)
      }
    }
    // Include subscriptions linked directly or via linked databases/services.
    const subscriptionIds = new Set<string>(subscriptions.map((s) => s.id))
    for (const resource of [...databases, ...services]) {
      for (const id of resource.subscriptionIds) subscriptionIds.add(id)
    }
    for (const id of subscriptionIds) {
      const found = resources.find((r) => r.id === id)
      if (!found || found.kind !== 'subscription' || found.amount <= 0) continue
      const subscription = found
      const period = subscription.cycle === 'Annual' ? t('per year') : t('per month')
      const label = subscription.name || subscription.provider
      entries.push(label ? `- ${inline(label)}: ${money(subscription.amount)} / ${period}` : `- ${money(subscription.amount)} / ${period}`)
    }
    if (entries.length) lines.push('', `### ${t('Cost Estimates')}`, '', ...entries, '')
  }

  return lines.join('\n')
}