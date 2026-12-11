import { demoText } from './demo'
import type { Language, Translator } from './i18n'
import { getStatus, projectLinks, type Project, type Resource } from './model'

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

export function formatProjectMarkdown(project: Project, resources: Resource[], today: string, language: Language, t: Translator, options?: { showCost?: boolean; showDomains?: boolean; showPaused?: boolean }) {
  const field = (label: string, value: string) => `- **${label}:** ${inline(value)}`
  const timestamp = project.updatedAt && new Intl.DateTimeFormat(language === 'pt-BR' ? 'pt-BR' : 'en-US', {
    dateStyle: 'medium', timeStyle: 'short', timeZone: 'UTC',
  }).format(new Date(project.updatedAt))
  const next = demoText(project.id, project.nextSteps, t).trim()
  const blocker = demoText(project.id, project.pauseReason ?? '', t).trim()
  const status = t(getStatus(project, today))
  const links = projectLinks(project, resources)
  const domains = links.filter((r) => r.kind === 'domain')
  const services = links.filter((r) => r.kind === 'service')
  const databases = links.filter((r) => r.kind === 'database')

  const showCost = options?.showCost ?? true
  const showDomains = options?.showDomains ?? true
  const showPaused = options?.showPaused ?? true

  const lines: string[] = []
  lines.push(`## ${inline(project.name)}`, '')
  lines.push(field(t('Status'), status))
  const updated = timestamp ? `${timestamp} (UTC)` : t('Not recorded')
  lines.push(field(t('Last updated'), updated))
  lines.push(field(t('Next step'), next || t('Not recorded')))

  if (project.status === 'Paused' || project.status === 'Critical') {
    const blockerText = blocker || t('Not recorded')
    lines.push(field(t('Blocker'), blockerText))
  }

  lines.push('', `### ${t('Stack')}`, '')
  lines.push(`\`${project.stack || t('Not recorded')}\``)

  lines.push('', `### ${t('Hosting')}`, '')
  const hosting = project.repository || t('Not specified')
  lines.push(inline(hosting))

  lines.push('', `### ${t('Database')}`, '')
  if (databases.length > 0) {
    const dbItems = databases.map((d) => {
      const engine = d.engine
      const environment = d.environment
      return `- ${engine} (${environment})`
    })
    lines.push(...dbItems, '')
  } else {
    lines.push(t('No database'), '')
  }

  lines.push('', `### ${t('Linked stack')}`, '')
  const visibleLinks = showDomains ? domains : []
  if (!showDomains) {
    const svcLinks = services.filter((s) => showPaused || s.status !== 'Paused' && s.status !== 'Critical')
    visibleLinks.push(...svcLinks)
  }
  visibleLinks.flatMap((resource) => {
    if (resource.kind === 'domain') return [field(t('Domain'), resource.name)]
    if (resource.kind === 'service') return [field(t(resource.serviceType), resource.name)]
    if (resource.kind === 'database') return [field(t('Database'), resource.name)]
    return []
  })
  lines.push(...(visibleLinks.length ? visibleLinks : [t('No linked resources')]), '')

  if (showCost) {
    const costDomains = domains.filter((d) => d.annualCost > 0)
    if (costDomains.length > 0) {
      lines.push('', '### Cost Estimates', '')
      costDomains.forEach((d) => {
        lines.push(`- ${d.name}: $${d.annualCost} / year`)
      })
    }
  }

  return lines.join('\n')
}