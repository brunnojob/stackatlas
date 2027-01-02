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
export const budgetCapSchema = moneySchema.min(0.01).multipleOf(0.01).optional()
const dateSchema = z.iso.date()

export const projectStatuses = ['Synced', 'In progress', 'Paused', 'Critical'] as const
export const databaseStatuses = ['Healthy', 'Paused', 'Critical'] as const
export const nodeStatuses = ['active', 'planned', 'deprecated', 'warning'] as const
export type NodeStatus = (typeof nodeStatuses)[number]
export const nodeStatusLabels = {
  active: 'Active',
  planned: 'Planned',
  deprecated: 'Deprecated',
  warning: 'Warning',
} as const satisfies Record<NodeStatus, string>
export const engines = ['PostgreSQL', 'Supabase', 'SQLite', 'MongoDB', 'MySQL', 'Redis', 'MariaDB', 'Other'] as const
export const environments = ['Prod', 'Staging', 'Local'] as const
export const cycles = ['Monthly', 'Annual'] as const
export const serviceTypes = ['Cache', 'Worker', 'API'] as const
export const currencies = ['USD', 'BRL', 'EUR', 'GBP'] as const
export const currencySchema = z.enum(currencies)
export type Currency = z.infer<typeof currencySchema>
export const defaultCurrency: Currency = 'USD'

export const edgeLabelLimit = 40
const edgeLabelsSchema = z.array(z.strictObject({
  targetId: idSchema,
  label: z.string().trim().min(1).max(edgeLabelLimit).regex(/^[^\u0000-\u001f\u007f]+$/),
})).optional()
export const costTagLimit = 24
export const costTagCountLimit = 8
const costTagsSchema = z.array(z.string().trim().min(1).max(costTagLimit).regex(/^[^\u0000-\u001f\u007f]+$/)).max(costTagCountLimit).optional()
export const edgeStyles = ['solid', 'dashed'] as const
export type EdgeStyle = (typeof edgeStyles)[number]
const edgeStylesSchema = z.array(z.strictObject({
  targetId: idSchema,
  style: z.enum(edgeStyles),
  flow: z.boolean().optional(),
})).optional()
const nodeStatusSchema = z.enum(nodeStatuses).optional()
const eolDateSchema = dateSchema.optional()
const commonFields = { id: idSchema, name: nameSchema, notes: notesSchema, edgeLabels: edgeLabelsSchema, edgeStyles: edgeStylesSchema, nodeStatus: nodeStatusSchema, costTags: costTagsSchema, eolDate: eolDateSchema }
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

const hostname = /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i
const nameserverSchema = z.string().trim().max(253).regex(hostname, 'Enter a nameserver such as ns1.example.com.')

export function parseNameservers(value: string) {
  const hosts = value.toLowerCase().split(/[\s,]+/).filter(Boolean).map((host) => host.replace(/\.$/, ''))
  return [...new Set(hosts)]
}

const domainSchema = z.strictObject({
  ...commonFields,
  kind: z.literal('domain'),
  name: nameSchema.regex(hostname, 'Enter a domain such as example.com.'),
  registrar: z.string().trim().max(resourceNameLimit).optional(),
  nameservers: z.array(nameserverSchema).optional(),
  sslExpiresOn: dateSchema.optional(),
  expiresOn: dateSchema,
  autoRenew: z.boolean(),
  annualCost: moneySchema,
  projectId: idSchema.nullable(),
}).transform((domain) => {
  // Leave unused fields out of stored records and version 1 backups.
  if (!domain.registrar) delete domain.registrar
  if (!domain.nameservers?.length) delete domain.nameservers
  if (!domain.sslExpiresOn) delete domain.sslExpiresOn
  return domain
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
  linkedIds: linkIds.optional(),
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
  linkedIds: linkIds.optional(),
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

export function outgoingTargets(resource: Resource): string[] {
  if (resource.kind === 'domain') return resource.projectId ? [resource.projectId] : []
  if (resource.kind === 'project') return [...resource.databaseIds, ...resource.serviceIds ?? [], ...resource.subscriptionIds]
  if (resource.kind === 'database' || resource.kind === 'service') {
    return [...resource.linkedIds ?? [], ...resource.subscriptionIds]
  }
  return []
}

export function edgeLabel(resource: Resource, targetId: string) {
  return resource.edgeLabels?.find((edge) => edge.targetId === targetId)?.label
}

export function pruneEdgeLabels(resource: Resource): Resource {
  if (!resource.edgeLabels) return resource
  const targets = new Set(outgoingTargets(resource))
  const edgeLabels = resource.edgeLabels.filter(({ targetId, label }) => targets.has(targetId) && label.trim())
  const result: Resource = { ...resource, edgeLabels }
  if (!edgeLabels.length) delete result.edgeLabels
  return result
}

/** Freeform cost tags typed as a comma separated list: trimmed, lowercased, without duplicates. */
export function parseCostTags(value: string) {
  const tags = value.split(',').map((tag) => tag.trim().toLowerCase()).filter(Boolean)
  return [...new Set(tags)]
}

/** Drop an empty tag list so saved and exported records stay minimal. */
export function pruneCostTags(resource: Resource): Resource {
  if (resource.costTags?.length) return resource
  const rest: Resource = { ...resource }
  delete rest.costTags
  return rest
}

export function edgeStyle(resource: Resource, targetId: string): { style: EdgeStyle; flow: boolean } {
  const edge = resource.edgeStyles?.find((item) => item.targetId === targetId)
  return { style: edge?.style ?? 'solid', flow: edge?.flow ?? false }
}

export function pruneEdgeStyles(resource: Resource): Resource {
  if (!resource.edgeStyles) return resource
  const targets = new Set(outgoingTargets(resource))
  const edgeStyles = resource.edgeStyles.flatMap(({ targetId, style, flow }) => {
    if (!targets.has(targetId) || (style === 'solid' && !flow)) return []
    return [flow ? { targetId, style, flow: true } : { targetId, style }]
  })
  const result: Resource = { ...resource, edgeStyles }
  if (!edgeStyles.length) delete result.edgeStyles
  return result
}

// Notes sit beside resources, so costs, checks and diagram exports never count them.
export const canvasNoteSchema = z.strictObject({ id: idSchema, text: notesSchema, x: z.number(), y: z.number() })
export type CanvasNote = z.infer<typeof canvasNoteSchema>

export const exportSchema = z.strictObject({
  // The producer name can change independently of the backup structure.
  format: z.string().regex(/^[a-z0-9-]{1,64}$/),
  version: z.literal(1),
  exportedAt: z.iso.datetime(),
  currency: currencySchema.default(defaultCurrency),
  resources: z.array(resourceSchema),
  canvasNotes: z.array(canvasNoteSchema).optional(),
}).superRefine(({ resources, canvasNotes }, context) => {
  const byId = new Map(resources.map((resource) => [resource.id, resource]))
  if (byId.size !== resources.length) {
    context.addIssue({ code: 'custom', path: ['resources'], message: 'Resource IDs must be unique.' })
  }
  const noteIds = canvasNotes?.map(({ id }) => id) ?? []
  if (new Set(noteIds).size !== noteIds.length || noteIds.some((id) => byId.has(id))) {
    context.addIssue({ code: 'custom', path: ['canvasNotes'], message: 'Note IDs must be unique.' })
  }

  resources.forEach((resource, index) => {
    const targets = new Set(outgoingTargets(resource))
    const labeled = resource.edgeLabels?.map(({ targetId }) => targetId) ?? []
    if (new Set(labeled).size !== labeled.length || labeled.some((id) => !targets.has(id))) {
      context.addIssue({ code: 'custom', path: ['resources', index, 'edgeLabels'], message: 'Edge labels must reference distinct outgoing links.' })
    }
    const styled = resource.edgeStyles?.map(({ targetId }) => targetId) ?? []
    if (new Set(styled).size !== styled.length || styled.some((id) => !targets.has(id))) {
      context.addIssue({ code: 'custom', path: ['resources', index, 'edgeStyles'], message: 'Edge styles must reference distinct outgoing links.' })
    }
    const checkLinks = (ids: string[], kinds: ResourceKind | readonly ResourceKind[], field: string) => {
      const expected: readonly ResourceKind[] = typeof kinds === 'string' ? [kinds] : kinds
      if (new Set(ids).size !== ids.length || ids.some((id) => id === resource.id || !byId.get(id) || !expected.includes(byId.get(id)!.kind as ResourceKind))) {
        context.addIssue({ code: 'custom', path: ['resources', index, field], message: 'Links must reference distinct resources of the expected kind.' })
      }
    }

    if (resource.kind === 'domain' && resource.projectId) checkLinks([resource.projectId], 'project', 'projectId')
    if (resource.kind === 'project') {
      checkLinks(resource.databaseIds, 'database', 'databaseIds')
      checkLinks(resource.serviceIds ?? [], 'service', 'serviceIds')
    }
    if (resource.kind === 'database' || resource.kind === 'service') {
      if (resource.linkedIds) checkLinks(resource.linkedIds, ['database', 'service'], 'linkedIds')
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

export type RenewalEvent = { resource: Renewal; type: 'renewal' | 'ssl'; date: string }
export const reminderDays = { renewal: 7, ssl: 30 } as const

/** Certificate expiry is a separate reminder, never a second bill. */
export function renewalEvents(resource: Renewal) {
  const events: RenewalEvent[] = [{ resource, type: 'renewal', date: renewalDate(resource) }]
  if (resource.kind === 'domain' && resource.sslExpiresOn) {
    events.push({ resource, type: 'ssl', date: resource.sslExpiresOn })
  }
  return events
}

export function expiryStatus(date: string, today: string, type: RenewalEvent['type']) {
  const days = daysUntil(date, today)
  if (days <= 3) return 'Critical'
  if (days <= (type === 'ssl' ? reminderDays.ssl : 14)) return 'Expiring soon'
  return 'Healthy'
}

/** Days before an end-of-life date that the node starts warning. */
export const eolWarningDays = 90
export type EolState = 'soon' | 'expired'

/** Pure client-side date comparison: it reads no clock and makes no request. */
export function eolState(eolDate: string | undefined, today: string): EolState | null {
  if (!eolDate) return null
  const days = daysUntil(eolDate, today)
  if (days < 0) return 'expired'
  return days <= eolWarningDays ? 'soon' : null
}

export function getStatus(resource: Resource, today: string): Status {
  if (resource.kind === 'project' && resource.status === 'Synced') return 'Live'
  if (!isRenewal(resource)) return resource.status
  const statuses = renewalEvents(resource).map(({ date, type }) => expiryStatus(date, today, type))
  return statuses.includes('Critical') ? 'Critical' : statuses.includes('Expiring soon') ? 'Expiring soon' : 'Healthy'
}

export function makeResource(kind: ResourceKind, today: string): Resource {
  const common = { id: crypto.randomUUID(), name: '', notes: '' }
  switch (kind) {
    case 'domain': return { ...common, kind, expiresOn: today, autoRenew: false, annualCost: 0, projectId: null }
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
