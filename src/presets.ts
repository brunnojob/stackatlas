import type { Message, Translator } from './i18n'
import { localDate, type Database, type Resource, type Service } from './model'

interface Preset {
  label: Message
  slug: string
  stack: string
  next: Message
  service: Service['serviceType']
  engine: Database['engine']
  environment: Database['environment']
  monthly: number
  annual: number
}

export const presets = [
  { label: 'Indie SaaS', slug: 'indie-saas', stack: 'React · Node.js', next: 'Deploy the API and test the first signup.', service: 'API', engine: 'PostgreSQL', environment: 'Prod', monthly: 19, annual: 14 },
  { label: 'Self-Hosted Homelab', slug: 'homelab', stack: 'Docker Compose', next: 'Restore a backup on a spare volume.', service: 'Worker', engine: 'MariaDB', environment: 'Local', monthly: 5, annual: 12 },
  { label: 'Multi-Env App', slug: 'multi-env', stack: 'TypeScript · CI/CD', next: 'Run the migration in staging before deploying to production.', service: 'API', engine: 'PostgreSQL', environment: 'Staging', monthly: 35, annual: 18 },
] as const satisfies readonly Preset[]

export function makePreset(preset: Preset, t: Translator, now = new Date()): Resource[] {
  const id = crypto.randomUUID()
  const at = now.toISOString()
  const domainDate = new Date(now)
  domainDate.setDate(domainDate.getDate() + 90)
  const billDate = new Date(now)
  billDate.setDate(billDate.getDate() + 30)
  const notes = t('Example only. Replace with your own details.')
  const projectId = id + '-project'
  const domainId = id + '-domain'
  const databaseId = id + '-db'
  const serviceId = id + '-service'
  const subscriptionId = id + '-subscription'
  const subscriptionIds = [subscriptionId]
  const multiEnv = preset.slug === 'multi-env'
  const prodDatabaseId = id + '-prod-db'
  const prodServiceId = id + '-prod-api'
  return [
    { kind: 'project', id: projectId, name: t(preset.label), notes, status: 'In progress', stack: preset.stack, repository: '', nextSteps: t(preset.next), updatedAt: at, databaseIds: multiEnv ? [databaseId, prodDatabaseId] : [databaseId], serviceIds: multiEnv ? [serviceId, prodServiceId] : [serviceId], subscriptionIds: [] },
    { kind: 'domain', id: domainId, name: preset.slug + '.example', notes, registrar: t('Example registrar'), expiresOn: localDate(domainDate), autoRenew: false, annualCost: preset.annual, projectId },
    { kind: 'database', id: databaseId, name: preset.slug + (multiEnv ? '-staging-db' : '-db'), notes, engine: preset.engine, environment: preset.environment, status: 'Healthy', subscriptionIds },
    { kind: 'service', id: serviceId, name: preset.slug + (multiEnv ? '-staging-' : '-') + preset.service.toLowerCase(), notes, serviceType: preset.service, environment: preset.environment, status: 'Healthy', subscriptionIds },
    { kind: 'subscription', id: subscriptionId, name: t('Example hosting'), notes, provider: t('Example hosting'), cycle: 'Monthly', amount: preset.monthly, billsOn: localDate(billDate) },
    ...(multiEnv ? [
      { kind: 'database', id: prodDatabaseId, name: preset.slug + '-prod-db', notes, engine: preset.engine, environment: 'Prod', status: 'Healthy', subscriptionIds },
      { kind: 'service', id: prodServiceId, name: preset.slug + '-prod-api', notes, serviceType: preset.service, environment: 'Prod', status: 'Healthy', subscriptionIds },
    ] satisfies Resource[] : []),
  ]
}
