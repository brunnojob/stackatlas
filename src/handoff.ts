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
