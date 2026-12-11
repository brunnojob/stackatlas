import { resourceNameLimit, type Database, type Project, type Resource, type Service } from './model'

export const infrastructureFileLimit = 1024 * 1024
export const infrastructureNodeLimit = 100

export type NodeSpec = { name: string } & (
  | { kind: 'service'; serviceType: Service['serviceType'] }
  | { kind: 'database'; engine: Database['engine'] }
)
export type InfrastructureErrorCode = 'file-size' | 'syntax' | 'format' | 'empty' | 'node-limit'

export class InfrastructureImportError extends Error {
  constructor(readonly code: InfrastructureErrorCode) { super(code) }
}

function object(value: unknown): Record<string, unknown> | undefined {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? value as Record<string, unknown> : undefined
}

function name(value: unknown, pattern: RegExp): string | undefined {
  return typeof value === 'string' && value.length <= resourceNameLimit && pattern.test(value) ? value : undefined
}

function terraformResource(type: unknown, label: string): NodeSpec | undefined {
  switch (type) {
    case 'aws_db_instance':
    case 'aws_rds_cluster':
      return { kind: 'database', name: label, engine: 'Other' }
    case 'aws_dynamodb_table':
    case 'google_sql_database_instance':
    case 'azurerm_mssql_database':
      return { kind: 'database', name: label, engine: 'Other' }
    case 'aws_elasticache_cluster':
    case 'aws_elasticache_replication_group':
    case 'google_redis_instance':
    case 'azurerm_redis_cache':
      return { kind: 'service', name: label, serviceType: 'Cache' }
    case 'aws_lambda_function':
    case 'google_cloudfunctions2_function':
    case 'azurerm_linux_function_app':
    case 'azurerm_windows_function_app':
      return { kind: 'service', name: label, serviceType: 'Worker' }
    case 'aws_ecs_service':
    case 'google_cloud_run_v2_service':
    case 'azurerm_container_app':
      return { kind: 'service', name: label, serviceType: 'API' }
    default:
      return undefined
  }
}

/** Read configuration labels only; never copy values from state instances, outputs or provider fields. */
export function parseTerraformState(text: string): NodeSpec[] {
  if (new TextEncoder().encode(text).byteLength > infrastructureFileLimit) throw new InfrastructureImportError('file-size')
  let parsed: unknown
  try { parsed = JSON.parse(text) } catch { throw new InfrastructureImportError('syntax') }
  const state = object(parsed)
  if (state?.version !== 4 || !Array.isArray(state.resources)) throw new InfrastructureImportError('format')

  const nodes: NodeSpec[] = []
  const seen = new Set<string>()
  for (const raw of state.resources) {
    const resource = object(raw)
    if (resource?.mode !== 'managed' || typeof resource.type !== 'string') continue
    const label = name(resource.name, /^[a-zA-Z0-9][a-zA-Z0-9_-]*$/)
    if (!label) continue
    const spec = terraformResource(resource.type, label)
    if (!spec) continue
    // A module address distinguishes declarations during parsing only. Do not
    // include it (or instance keys) in the preview or saved resource records.
    const moduleAddress = typeof resource.module === 'string' ? resource.module : ''
    const key = JSON.stringify([moduleAddress, resource.type, label])
    if (seen.has(key)) continue
    seen.add(key)
    nodes.push(spec)
    if (nodes.length > infrastructureNodeLimit) throw new InfrastructureImportError('node-limit')
  }
  if (!nodes.length) throw new InfrastructureImportError('empty')
  return nodes
}

/** Inspect only direct YAML mappings. Aliases, environment, commands, and external includes are never resolved. */
export async function parseCompose(text: string): Promise<NodeSpec[]> {
  if (new TextEncoder().encode(text).byteLength > infrastructureFileLimit) throw new InfrastructureImportError('file-size')
  const { isMap, isScalar, parseDocument } = await import('yaml')
  let document: ReturnType<typeof parseDocument>
  try { document = parseDocument(text, { version: '1.2', schema: 'core', stringKeys: true }) }
  catch { throw new InfrastructureImportError('syntax') }
  if (document.errors.length) throw new InfrastructureImportError('syntax')
  const root = document.contents
  if (!isMap(root)) throw new InfrastructureImportError('format')
  const services = root.get('services', true)
  if (!isMap(services)) throw new InfrastructureImportError('format')
  const nodes: NodeSpec[] = []
  for (const { key, value } of services.items) {
    const label = isScalar(key) ? name(key.value, /^[a-zA-Z0-9._-]+$/) : undefined
    if (!label || !isMap(value)) continue
    const image = value.get('image')
    const match = typeof image === 'string' && /^(?:docker\.io\/(?:library\/)?)?(postgres|mysql|mariadb|mongo|redis)(?=[:@]|$)/.exec(image)
    const engines = { postgres: 'PostgreSQL', mysql: 'MySQL', mariadb: 'MariaDB', mongo: 'MongoDB' } as const
    if (match && match[1] !== 'redis') {
      nodes.push({ kind: 'database', name: label, engine: engines[match[1] as keyof typeof engines] })
    } else {
      nodes.push({ kind: 'service', name: label, serviceType: match ? 'Cache' : 'API' })
    }
    if (nodes.length > infrastructureNodeLimit) throw new InfrastructureImportError('node-limit')
  }
  if (!nodes.length) throw new InfrastructureImportError('empty')
  return nodes
}

export async function readInfrastructureFile(file: File) {
  if (file.size > infrastructureFileLimit) throw new InfrastructureImportError('file-size')
  const filename = file.name.toLowerCase()
  if (filename.endsWith('.tfstate')) {
    return { stack: 'Terraform', nodes: parseTerraformState(await file.text()) } as const
  }
  if (/\.ya?ml$/.test(filename)) {
    return { stack: 'Docker Compose', nodes: await parseCompose(await file.text()) } as const
  }
  throw new InfrastructureImportError('format')
}

export function makeInfrastructureResources(
  nodes: readonly NodeSpec[], projectName: string, stack: string, environment: Service['environment'],
): Resource[] {
  const members: (Database | Service)[] = nodes.map((node) => ({
    ...node, id: crypto.randomUUID(), notes: '', environment, status: 'Paused', subscriptionIds: [],
  }))
  const project: Project = {
    kind: 'project', id: crypto.randomUUID(), name: projectName, notes: '', repository: '',
    stack, status: 'Paused', nextSteps: '', subscriptionIds: [],
    databaseIds: members.filter((member) => member.kind === 'database').map(({ id }) => id),
    serviceIds: members.filter((member) => member.kind === 'service').map(({ id }) => id),
  }
  return [project, ...members]
}
