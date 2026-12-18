import { z } from 'zod'

const dayMs = 86_400_000
const idSchema = z.string().trim().regex(/^[a-zA-Z0-9_-]{1,100}$/)
export const resourceNameLimit = 120
const nameSchema = z.string().trim().min(1).max(resourceNameLimit)
export const shortTextLimit = 160
const shortText = z.string().trim().max(shortTextLimit)
export const contextLimit = 3000
const notesSchema = z.string().trim().max(contextLimit)
const moneySchema = z.number().min(0).max(999_999_999)
const dateSchema = z.iso.date()

export const projectStatuses = ['Synced', 'In progress', 'Paused', 'Critical'] as const
export const databaseStatuses = ['Healthy', 'Paused', 'Critical'] as const
export const engines = ['PostgreSQL', 'Supabase', 'SQLite', 'MongoDB', 'MySQL', 'Redis', 'MariaDB', 'Other'] as const
export const environments = ['Prod', 'Staging', 'Local'] as const
export const cycles = ['Monthly', 'Annual'] as const
export const serviceTypes = ['Cache', 'Worker', 'API'] as const
export const currencies = ['USD', 'BRL', 'EUR', 'GBP'] as const
export const currencySchema = z.enum(currencies)
export type Currency = z.infer<typeof currencySchema>
export const defaultCurrency: Currency = 'USD'

const commonFields = { id: idSchema, name: nameSchema, notes: notesSchema }
const linkIds = z.array(idSchema)
const repositorySchema = z.string().trim().max(500).refine((value) => {
  if (!value) return true
  try {
    const url = new URL(value)
    return ['https:', 'http:'].includes(url.protocol) && !url.username && !url.password && !url.search && !url.hash
  } catch {
    return false
  }
}, 'Use an HTTP or HTTPS repository URL without credentials, query parameters, or a fragment.')

/** Accept only credential-free HTTPS endpoints: no user info, query, or fragment. */
export function endpointUrl(value: string | undefined | null) {
  if (!value) return null
  try {
    const url = new URL(value)
    return url.protocol === 'https:' && !url.username && !url.password && !url.search && !url.hash ? url : null
  } catch {
    return null
  }
}

const endpointSchema = z.string().trim().max(500).refine((value) => !value || endpointUrl(value) !== null, 'Use an HTTPS URL without credentials, query parameters, or a fragment.')

const domainSchema = z.strictObject({
  ...commonFields,
  kind: z.literal('domain'),
  name: nameSchema.regex(/^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i, 'Enter a domain such as example.com.'),
  registrar: nameSchema,
  expiresOn: dateSchema,
  autoRenew: z.boolean(),
  annualCost: moneySchema,
  projectId: idSchema.nullable(),
})

const projectSchema = z.strictObject({
  ...commonFields,
  kind: z.literal('project'),
  status: z.enum(projectStatuses),
  stack: shortText,
  repository: repositorySchema,
  nextSteps: notesSchema,
  databaseIds: linkIds,
  subscriptionIds: linkIds,
  serviceIds: linkIds.optional(),
  updatedAt: z.iso.datetime().optional(),
  pauseReason: notesSchema.optional(),
  activity: z.array(z.strictObject({
    at: z.iso.datetime(),
    summary: notesSchema,
    completedStep: notesSchema.optional(),
  })).optional(),
})

const databaseSchema = z.strictObject({
  ...commonFields,
  kind: z.literal('database'),
  engine: z.enum(engines),
  environment: z.enum(environments),
  status: z.enum(databaseStatuses),
  subscriptionIds: linkIds,
})

const subscriptionSchema = z.strictObject({
  ...commonFields,
  kind: z.literal('subscription'),
  provider: nameSchema,
  cycle: z.enum(cycles),
  amount: moneySchema,
  billsOn: dateSchema,
})

const serviceSchema = z.strictObject({
  ...commonFields,
  kind: z.literal('service'),
  serviceType: z.enum(serviceTypes),
  environment: z.enum(environments),
  status: z.enum(databaseStatuses),
  subscriptionIds: linkIds,
  url: endpointSchema.optional(),
}).transform((service) => {
  // Omit an unused endpoint so saved/exported records stay importable by
  // readers that do not know the `url` field (pre-endpoint backups).
  if (service.url) return service
  const rest = { ...service }
  delete rest.url
  return rest
})

export const resourceSchema = z.discriminatedUnion('kind', [domainSchema, projectSchema, databaseSchema, serviceSchema, subscriptionSchema])
export type Resource = z.infer<typeof resourceSchema>
export type Domain = z.infer<typeof domainSchema>
export type Project = z.infer<typeof projectSchema>
export type Database = z.infer<typeof databaseSchema>
export type Subscription = z.infer<typeof subscriptionSchema>
export type Service = z.infer<typeof serviceSchema>
export type Renewal = Domain | Subscription
export type ResourceKind = Resource['kind']
export type Status = Project['status'] | Database['status'] | 'Expiring soon' | 'Live'

export const resourceKinds = ['domain', 'project', 'database', 'service', 'subscription'] as const

export const kindLabels = {
  domain: { name: 'Domain', plural: 'Domains', graph: 'Domains', add: 'Add domain', create: 'New domain' },
  project: { name: 'Project', plural: 'Projects', graph: 'Projects', add: 'Add project', create: 'New project' },
  database: { name: 'Database', plural: 'Databases', graph: 'Databases', add: 'Add database', create: 'New database' },
  service: { name: 'Service', plural: 'Services', graph: 'Services', add: 'Add service', create: 'New service' },
  subscription: { name: 'Subscription', plural: 'Subscriptions', graph: 'Infra / Subscriptions', add: 'Add subscription', create: 'New subscription' },
} as const satisfies Record<ResourceKind, { name: string; plural: string; graph: string; add: string; create: string }>

export const exportSchema = z.strictObject({
  // The producer name can change independently of the backup structure.
  format: z.string().regex(/^[a-z0-9-]{1,64}$/),
  version: z.literal(1),
  exportedAt: z.iso.datetime(),
  currency: currencySchema.default(defaultCurrency),
  resources: z.array(resourceSchema),
}).superRefine(({ resources }, context) => {
  const byId = new Map(resources.map((resource) => [resource.id, resource]))
  if (byId.size !== resources.length) {
    context.addIssue({ code: 'custom', path: ['resources'], message: 'Resource IDs must be unique.' })
  }

  resources.forEach((resource, index) => {
    const checkLinks = (ids: string[], kind: ResourceKind, field: string) => {
      if (new Set(ids).size !== ids.length || ids.some((id) => byId.get(id)?.kind !== kind)) {
        context.addIssue({ code: 'custom', path: ['resources', index, field], message: 'Links must reference distinct resources of the expected kind.' })
      }
    }

    if (resource.kind === 'domain' && resource.projectId) checkLinks([resource.projectId], 'project', 'projectId')
    if (resource.kind === 'project') {
      checkLinks(resource.databaseIds, 'database', 'databaseIds')
      checkLinks(resource.serviceIds ?? [], 'service', 'serviceIds')
    }
    if ('subscriptionIds' in resource) {
      checkLinks(resource.subscriptionIds, 'subscription', 'subscriptionIds')
    }
  })
})

export function localDate(date = new Date()) {
  const year = String(date.getFullYear())
  const month = String(date.getMonth() + 1).padStart(2, '0')
  const day = String(date.getDate()).padStart(2, '0')
  return `${year}-${month}-${day}`
}

export function daysUntil(date: string, today = localDate()) {
  return Math.round((Date.parse(date) - Date.parse(today)) / dayMs)
}

export function renewalDate(resource: Renewal) {
  return resource.kind === 'domain' ? resource.expiresOn : resource.billsOn
}

export function isRenewal(resource: Resource): resource is Renewal {
  return resource.kind === 'domain' || resource.kind === 'subscription'
}

export function getStatus(resource: Resource, today: string): Status {
  if (resource.kind === 'project' && resource.status === 'Synced') return 'Live'
  if (!isRenewal(resource)) return resource.status
  const days = daysUntil(renewalDate(resource), today)
  if (days <= 3) return 'Critical'
  if (days <= 14) return 'Expiring soon'
  return 'Healthy'
}

export function makeResource(kind: ResourceKind, today: string): Resource {
  const common = { id: crypto.randomUUID(), name: '', notes: '' }
  switch (kind) {
    case 'domain': return { ...common, kind, registrar: '', expiresOn: today, autoRenew: false, annualCost: 0, projectId: null }
    case 'project': return { ...common, kind, status: 'In progress', stack: '', repository: '', nextSteps: '', databaseIds: [], subscriptionIds: [] }
    case 'database': return { ...common, kind, engine: 'PostgreSQL', environment: 'Prod', status: 'Healthy', subscriptionIds: [] }
    case 'service': return { ...common, kind, serviceType: 'Worker', environment: 'Staging', status: 'Healthy', subscriptionIds: [] }
    case 'subscription': return { ...common, kind, provider: '', cycle: 'Monthly', amount: 0, billsOn: today }
  }
}

/** Omit an empty endpoint field so exported records stay compatible with readers that do not know `url`. */
export function stripEmptyEndpoint(resource: Resource): Resource {
  if (resource.kind !== 'service' || resource.url) return resource
  const rest = { ...resource }
  delete rest.url
  return rest
}

export function projectLinks(project: Project, resources: Resource[]) {
  const ids = new Set([...project.databaseIds, ...project.serviceIds ?? [], ...project.subscriptionIds])
  return resources.filter((item) => ids.has(item.id) || (item.kind === 'domain' && item.projectId === project.id))
}

export function byRecentActivity(a: Project, b: Project) {
  return (b.updatedAt ?? '').localeCompare(a.updatedAt ?? '') || a.name.localeCompare(b.name)
}
