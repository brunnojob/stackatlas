import type { Message, Translator } from './i18n'
import { localDate, type Database, type Resource, type Service } from './model'

interface Preset {
  label: Message
  slug: string
  stack: string
  next: Message
  service: Service['serviceType']
  serviceName: string
  engine: Database['engine']
  environment: Database['environment']
  monthly: number
  annual: number
  hosting: Message
}

export const presets = [
  { label: 'Indie SaaS', slug: 'indie-saas', stack: 'Next.js · Postgres · Vercel', next: 'Deploy the app and test the first signup.', service: 'API', serviceName: 'vercel-app', engine: 'PostgreSQL', environment: 'Prod', monthly: 20, annual: 14, hosting: 'Vercel + managed Postgres' },
  { label: 'Self-Hosted Homelab', slug: 'homelab', stack: 'Docker Compose', next: 'Restore a backup on a spare volume.', service: 'Worker', serviceName: 'worker', engine: 'MariaDB', environment: 'Local', monthly: 5, annual: 12, hosting: 'Self-hosted infrastructure' },
  { label: 'Multi-Env App', slug: 'multi-env', stack: 'TypeScript · CI/CD', next: 'Run the migration in staging before deploying to production.', service: 'API', serviceName: 'api', engine: 'PostgreSQL', environment: 'Staging', monthly: 35, annual: 18, hosting: 'Cloud hosting' },
  { label: 'Self-Hosted Docker Stack', slug: 'docker-stack', stack: 'Docker Compose · Caddy', next: 'Start the stack locally and confirm health checks.', service: 'Worker', serviceName: 'compose-worker', engine: 'PostgreSQL', environment: 'Local', monthly: 5, annual: 12, hosting: 'Self-hosted infrastructure' },
  { label: 'IoT / Embedded Pipeline', slug: 'iot-edge', stack: 'MQTT · Timeseries', next: 'Connect a device and verify telemetry ingestion.', service: 'Worker', serviceName: 'telemetry-ingest', engine: 'SQLite', environment: 'Prod', monthly: 9, annual: 10, hosting: 'Edge hosting' },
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
    { kind: 'service', id: serviceId, name: preset.slug + (multiEnv ? '-staging-' : '-') + preset.serviceName, notes, serviceType: preset.service, environment: preset.environment, status: 'Healthy', subscriptionIds },
    { kind: 'subscription', id: subscriptionId, name: t(preset.hosting), notes, provider: t(preset.hosting), cycle: 'Monthly', amount: preset.monthly, billsOn: localDate(billDate) },
    ...(multiEnv ? [
      { kind: 'database', id: prodDatabaseId, name: preset.slug + '-prod-db', notes, engine: preset.engine, environment: 'Prod', status: 'Healthy', subscriptionIds },
      { kind: 'service', id: prodServiceId, name: preset.slug + '-prod-api', notes, serviceType: preset.service, environment: 'Prod', status: 'Healthy', subscriptionIds },
    ] satisfies Resource[] : []),
  ]
}
