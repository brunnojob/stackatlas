import { demoText } from './demo'
import { displayChoice, makeTranslator, type Language, type Translator } from './i18n'
import { currencies, defaultCurrency, getStatus, projectLinks, type Currency, type Project, type Resource } from './model'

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

const HOSTING_PROVIDER_PATTERN = new RegExp(
  '(?:^|[^a-z0-9])('
  + [
    'vercel', 'netlify', 'fly\\.io', 'flyio', 'railway', 'render', 'heroku',
    'koyeb', 'coolify', 'dokku', 'caprover', 'hetzner', 'digitalocean',
    'digital ocean', 'linode', 'vultr', 'ovh', 'ovhcloud', 'scaleway',
    'ec2', 'ecs', 'eks', 'lightsail', 'amplify',
    'cloud run', 'app engine', 'compute engine', 'azure app service', 'azure functions',
    'azure virtual machines', 'azure container apps',
    'cloudflare pages', 'cloudflare workers', 'deno deploy', 'pythonanywhere',
    'contabo', 'upcloud', 'hostinger', 'siteground',
    'bluehost', 'dreamhost', 'zeabur', 'northflank', 'replit', 'glitch',
    'cpanel', 'plesk',
  ].join('|')
  + ')(?:$|[^a-z0-9])',
  'i',
)

const HOSTING_DESCRIPTOR_PATTERN = /(?:^|[^a-z0-9])(hosting|hospedagem|self[- ]hosted|auto[- ]?hospedad[oa]|vps|compute|homelab|home server|dedicated server)(?:$|[^a-z0-9])/i

export function isHostingSubscription(subscription: { provider?: string; name?: string }): boolean {
  const combined = `${subscription.provider ?? ''} ${subscription.name ?? ''}`.trim()
  if (!combined) return false
  return HOSTING_PROVIDER_PATTERN.test(combined) || HOSTING_DESCRIPTOR_PATTERN.test(combined)
}

export type ProjectMarkdownOptions = {
  showCost?: boolean
  showDomains?: boolean
  showPaused?: boolean
  showPausedServices?: boolean
  includeCost?: boolean
  includeDomains?: boolean
  includePaused?: boolean
  includePausedServices?: boolean
  cost?: boolean
  domains?: boolean
  paused?: boolean
  pausedServices?: boolean
  currency?: Currency | string
  money?: ((amount: number) => string) | Currency | string
  formatMoney?: (amount: number) => string
  moneyFormatter?: (amount: number) => string
}

type MoneyFormatter = (amount: number) => string
type MarkdownTrailingArg = ProjectMarkdownOptions | Currency | string | MoneyFormatter

export function formatProjectMarkdown(
  project: Project,
  resources: Resource[],
  today: string,
  language: Language,
  t: Translator,
  options?: MarkdownTrailingArg,
  currencyOrOptions?: MarkdownTrailingArg,
) {
  // Accept the currency/money formatter either inside the options object or
  // as a trailing argument (in either trailing position), and tolerate
  // callers that omit the language or translator, so the workspace currency
  // is never silently replaced with a hard-coded symbol.
  let lang: Language = 'en'
  let tr: Translator | undefined
  const trailing: unknown[] = []
  if (typeof language === 'function') tr = language as Translator
  else if (typeof language === 'string') lang = language === 'pt-BR' ? 'pt-BR' : 'en'
  else if (language && typeof language === 'object') trailing.push(language)
  if (typeof t === 'function') tr ??= t
  else if (t != null) trailing.push(t)
  trailing.push(options, currencyOrOptions)
  tr ??= makeTranslator(lang)

  const normalized: ProjectMarkdownOptions = {}
  let currency: Currency | undefined
  let moneyFn: MoneyFormatter | undefined
  const validCurrency = (value: unknown): Currency | undefined => {
    if (typeof value !== 'string') return undefined
    const code = value.trim().toUpperCase()
    return (currencies as readonly string[]).includes(code) ? code as Currency : undefined
  }
  for (const arg of trailing) {
    if (typeof arg === 'string') currency = validCurrency(arg) ?? currency
    else if (typeof arg === 'function') moneyFn = arg as MoneyFormatter
    else if (arg && typeof arg === 'object') {
      const opts = arg as ProjectMarkdownOptions
      Object.assign(normalized, opts)
      currency = validCurrency(opts.currency) ?? currency
      if (typeof opts.money === 'function') moneyFn = opts.money
      else currency = validCurrency(opts.money) ?? currency
      if (typeof opts.formatMoney === 'function') moneyFn = opts.formatMoney
      if (typeof opts.moneyFormatter === 'function') moneyFn = opts.moneyFormatter
    }
  }
  const locale = lang === 'pt-BR' ? 'pt-BR' : 'en-US'
  const money: MoneyFormatter = moneyFn
    ?? ((amount: number) => new Intl.NumberFormat(locale, { style: 'currency', currency: currency ?? defaultCurrency }).format(amount ?? 0))
  const pickBool = (...values: (boolean | undefined)[]) => values.find((value) => typeof value === 'boolean') ?? true
  const showCost = pickBool(normalized.showCost, normalized.includeCost, normalized.cost)
  const showDomains = pickBool(normalized.showDomains, normalized.includeDomains, normalized.domains)
  const showPaused = pickBool(normalized.showPaused, normalized.showPausedServices, normalized.includePaused, normalized.includePausedServices, normalized.paused, normalized.pausedServices)

  const field = (label: string, value: string) => `- **${label}:** ${inline(value)}`
  const timestamp = project.updatedAt && new Intl.DateTimeFormat(locale, {
    dateStyle: 'medium', timeStyle: 'short', timeZone: 'UTC',
  }).format(new Date(project.updatedAt))
  const next = demoText(project.id, project.nextSteps ?? '', tr).trim()
  const blocker = demoText(project.id, project.pauseReason ?? '', tr).trim()
  const status = displayChoice(getStatus(project, today) ?? '', tr)
  const links = projectLinks(project, resources)
  const domains = links.filter((r) => r.kind === 'domain')
  const services = links.filter((r) => r.kind === 'service')
  const databases = links.filter((r) => r.kind === 'database')
  const subscriptions = links.filter((r) => r.kind === 'subscription')

  // Each toggle filters only its own slice, independently of the others:
  // domains, paused services, and the cost section. The paused toggle hides
  // only services marked Paused; Critical (and Healthy) services stay. The
  // database summary is not a service, so the paused toggle leaves it alone.
  const visibleDomains = showDomains ? domains : []
  // Compare case-insensitively (and accept the pt-BR label) so a service is
  // hidden only when it is actually marked Paused, never when it is Critical.
  const isPausedStatus = (status: unknown) => typeof status === 'string'
    && ['paused', 'pausado'].includes(status.trim().toLowerCase())
  const visibleServices = services.filter((s) => showPaused || !isPausedStatus(s.status))
  const visibleDatabases = databases

  // Confirmed hosting information comes from explicit hosting fields or from
  // linked subscriptions whose provider/name identifies an actual hosting or
  // compute provider (not unrelated SaaS such as transactional email).
  // The repository URL is reported separately below and is never hosting.
  const hostingValues: string[] = []
  const pushHosting = (value: string | undefined) => {
    const text = value?.trim()
    if (text && !hostingValues.includes(text)) hostingValues.push(text)
  }
  const pushHostingValue = (value: unknown): void => {
    if (typeof value === 'string') pushHosting(displayChoice(value, tr))
    else if (Array.isArray(value)) value.forEach(pushHostingValue)
    else if (value && typeof value === 'object') {
      const entry = value as { provider?: unknown; name?: unknown; hosting?: unknown }
      const provider = typeof entry.provider === 'string' ? displayChoice(entry.provider, tr).trim() : ''
      const name = typeof entry.name === 'string' ? displayChoice(entry.name, tr).trim() : ''
      if (provider || name) pushHosting(provider && name && provider !== name ? `${provider} (${name})` : provider || name)
      else pushHostingValue(entry.hosting)
    }
  }
  const pushHostingSubscription = (found: Resource | undefined) => {
    if (!found || found.kind !== 'subscription') return
    const rawProvider = (found.provider ?? '').trim()
    const rawName = (found.name ?? '').trim()
    const provider = displayChoice(rawProvider, tr).trim()
    const name = displayChoice(rawName, tr).trim()
    if (!isHostingSubscription({ provider: rawProvider, name: rawName })
      && !isHostingSubscription({ provider, name })) return
    pushHosting(provider && name && provider !== name ? `${provider} (${name})` : provider || name)
  }
  const projectRecord = project as Project & { hosting?: unknown; hostingProvider?: unknown }
  pushHostingValue(projectRecord.hosting)
  pushHostingValue(projectRecord.hostingProvider)
  const hostingSubscriptionIds = new Set<string>(subscriptions.map((s) => s.id))
  for (const resource of [...databases, ...services]) {
    for (const id of resource.subscriptionIds ?? []) hostingSubscriptionIds.add(id)
  }
  for (const id of hostingSubscriptionIds) {
    pushHostingSubscription(resources.find((r) => r.id === id))
  }
  // Any other explicit hosting information carried on a linked resource, or
  // a confirmed hosting subscription linked from a linked domain.
  for (const resource of links) pushHostingValue((resource as { hosting?: unknown }).hosting)
  for (const domain of domains) {
    for (const id of (domain as { subscriptionIds?: string[] }).subscriptionIds ?? []) {
      pushHostingSubscription(resources.find((r) => r.id === id))
    }
  }
  const hosting = hostingValues.join(', ')

  const databaseValue = visibleDatabases.length
    ? visibleDatabases.map((d) => {
      const detail = [d.engine, d.environment ? displayChoice(d.environment, tr) : ''].filter(Boolean).join(', ')
      return detail ? `${d.name} (${detail})` : d.name
    }).join(', ')
    : tr('No database')

  const rows: [string, string][] = [
    [tr('Status'), status],
    [tr('Stack'), project.stack || tr('Not recorded')],
    // Show hosting only when there is hosting information to report.
    ...(hosting ? [[tr('Hosting'), hosting] as [string, string]] : []),
    [tr('Repository'), project.repository || tr('Not specified')],
    [tr('Database'), databaseValue],
    [tr('Last updated'), timestamp ? `${timestamp} (UTC)` : tr('Not recorded')],
    [tr('Next step'), next || tr('Not recorded')],
  ]
  if (project.status === 'Paused' || project.status === 'Critical') {
    rows.push([tr('Blocker'), blocker || tr('Not recorded')])
  }

  const lines: string[] = []
  lines.push(`## ${inline(project.name)}`, '')
  lines.push(`| ${tr('Field')} | ${tr('Value')} |`)
  lines.push('| --- | --- |')
  for (const [label, value] of rows) lines.push(`| ${inline(label)} | ${inline(value)} |`)

  lines.push('', `### ${tr('Linked stack')}`, '')
  const linkedLines = [
    ...visibleDomains.map((resource) => field(tr('Domain'), resource.name)),
    ...visibleServices.map((resource) => field(displayChoice(resource.serviceType, tr), resource.name)),
    ...visibleDatabases.map((resource) => field(tr('Database'), resource.name)),
  ]
  lines.push(...(linkedLines.length ? linkedLines : [tr('No linked resources')]), '')

  if (showCost) {
    const entries: string[] = []
    const costDomains = domains.filter((d) => (d.annualCost ?? 0) > 0)
    if (costDomains.length) {
      if (showDomains) {
        for (const d of costDomains) entries.push(`- ${inline(d.name)}: ${money(d.annualCost ?? 0)} / ${tr('per year')}`)
      } else {
        // Keep the cost estimate when domains are hidden, without naming them,
        // so toggling domains does not change the cost section's amounts.
        const total = costDomains.reduce((sum, d) => sum + (d.annualCost ?? 0), 0)
        entries.push(`- ${tr('Domains')}: ${money(total)} / ${tr('per year')}`)
      }
    }
    // Include subscriptions linked directly or via linked databases/services.
    const subscriptionIds = new Set<string>(subscriptions.map((s) => s.id))
    for (const resource of [...databases, ...services]) {
      for (const id of resource.subscriptionIds ?? []) subscriptionIds.add(id)
    }
    for (const id of subscriptionIds) {
      const found = resources.find((r) => r.id === id)
      if (!found || found.kind !== 'subscription' || !(found.amount ?? 0) || (found.amount ?? 0) <= 0) continue
      const subscription = found
      const amount = subscription.amount ?? 0
      const period = subscription.cycle === 'Annual' ? tr('per year') : tr('per month')
      const label = subscription.name || subscription.provider
      entries.push(label ? `- ${inline(label)}: ${money(amount)} / ${period}` : `- ${money(amount)} / ${period}`)
    }
    if (entries.length) lines.push('', `### ${tr('Cost Estimates')}`, '', ...entries, '')
  }

  return lines.join('\n')
}
