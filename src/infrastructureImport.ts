import { edgeLabelLimit, resourceNameLimit, shortTextLimit, type Database, type Project, type Resource, type Service } from './model'

export const infrastructureFileLimit = 1024 * 1024
export const infrastructureNodeLimit = 100
const portLimit = 20
// Table names are saved in the notes, so they have to fit in contextLimit.
const tableTextLimit = 2000

export type NodeKind = 'service' | 'database'
export type NodeLink = { kind: NodeKind; name: string; label?: string }
export type NodeSpec = {
  name: string
  ports?: string[]
  tables?: string[]
  runtimeTags?: string[]
  images?: string[]
  links?: NodeLink[]
} & (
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

/** Format a port as `published:target`, without host addresses. Ports set through variables are left out. */
function portLabel(target: string, published = '', protocol = ''): string | undefined {
  const valid = (value: string) => {
    if (!/^\d{1,5}(?:-\d{1,5})?$/.test(value)) return false
    const [first, last = first] = value.split('-').map(Number)
    return first > 0 && first <= last && last <= 65535
  }
  if (!valid(target) || !/^(?:tcp|udp|sctp)?$/i.test(protocol)) return undefined
  return (valid(published) ? `${published}:` : '') + target + (/^(?:udp|sctp)$/i.test(protocol) ? `/${protocol.toLowerCase()}` : '')
}

/** Read `[[host:]published:]target[/protocol]`. */
function shortPort(value: string): string | undefined {
  const [ports, protocol] = value.split('/')
  const [target, published] = ports.split(':').reverse()
  return portLabel(target, published, protocol)
}

function withPorts(node: NodeSpec, labels: (string | undefined)[]): NodeSpec {
  const ports = [...new Set(labels.filter((label) => label !== undefined))].slice(0, portLimit)
  return ports.length ? { ...node, ports } : node
}

/** Inspect only direct YAML mappings. Aliases, environment, commands, and external includes are never resolved. */
export async function parseCompose(text: string): Promise<NodeSpec[]> {
  if (new TextEncoder().encode(text).byteLength > infrastructureFileLimit) throw new InfrastructureImportError('file-size')
  const { isMap, isScalar, isSeq, parseDocument } = await import('yaml')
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
    const data = typeof image === 'string' ? dataImages.get(officialImage(image)) : undefined
    const list = value.get('ports', true)
    const ports = isSeq(list) ? list.items.map((item) => {
      if (isScalar(item)) return shortPort(String(item.value))
      if (!isMap(item)) return undefined
      const [target, published, protocol] = ['target', 'published', 'protocol'].map((key) => String(item.get(key) ?? ''))
      return portLabel(target, published, protocol)
    }) : []
    nodes.push(withPorts(data ? { ...data, name: label } : { kind: 'service', name: label, serviceType: 'API' }, ports))
    if (nodes.length > infrastructureNodeLimit) throw new InfrastructureImportError('node-limit')
  }
  if (!nodes.length) throw new InfrastructureImportError('empty')
  return nodes
}

/** Name of a Docker official image without its tag, or the full repository path of any other image. */
function officialImage(image: string): string {
  return image.replace(/@.*$/, '').replace(/:[^/]*$/, '').replace(/^docker\.io\//, '').replace(/^library\//, '')
}

const dataImages = new Map<string, NodeSpec>([
  ['postgres', { kind: 'database', name: 'PostgreSQL', engine: 'PostgreSQL' }],
  ['postgresql', { kind: 'database', name: 'PostgreSQL', engine: 'PostgreSQL' }],
  ['mysql', { kind: 'database', name: 'MySQL', engine: 'MySQL' }],
  ['mariadb', { kind: 'database', name: 'MariaDB', engine: 'MariaDB' }],
  ['mongo', { kind: 'database', name: 'MongoDB', engine: 'MongoDB' }],
  ['mongodb', { kind: 'database', name: 'MongoDB', engine: 'MongoDB' }],
  ['redis', { kind: 'service', name: 'Redis', serviceType: 'Cache' }],
])

const stackImages = new Map<string, string>([
  ['node', 'Node.js'], ['oven/bun', 'Bun'], ['denoland/deno', 'Deno'], ['python', 'Python'], ['golang', 'Go'],
  ['rust', 'Rust'], ['ruby', 'Ruby'], ['php', 'PHP'], ['composer', 'PHP'], ['eclipse-temurin', 'Java'],
  ['openjdk', 'Java'], ['maven', 'Java'], ['gradle', 'Java'], ['elixir', 'Elixir'],
  ['mcr.microsoft.com/dotnet/sdk', '.NET'], ['mcr.microsoft.com/dotnet/aspnet', '.NET'],
  ['mcr.microsoft.com/dotnet/runtime', '.NET'], ['nginx', 'Nginx'], ['httpd', 'Apache'], ['caddy', 'Caddy'],
])

type Detected = { stack: string; nodes: NodeSpec[]; projectName?: string }

/**
 * Frameworks and ORMs become the project's stack label; database technologies
 * and service SDKs become linked resources. Maps (not plain objects) so a
 * dependency named e.g. `constructor` cannot resolve to a property inherited
 * from Object.prototype; unknown dependencies are simply ignored.
 */
const stackPackages = new Map<string, string>([
  ['next', 'Next.js'], ['react', 'React'], ['vue', 'Vue'], ['nuxt', 'Nuxt'], ['@angular/core', 'Angular'],
  ['svelte', 'Svelte'], ['@sveltejs/kit', 'SvelteKit'], ['express', 'Express'], ['fastify', 'Fastify'],
  ['@nestjs/core', 'NestJS'], ['hono', 'Hono'], ['astro', 'Astro'], ['remix', 'Remix'], ['@remix-run/node', 'Remix'],
  ['react-native', 'React Native'], ['electron', 'Electron'], ['vite', 'Vite'], ['typescript', 'TypeScript'],
  // ORMs describe how the project talks to a database, not a database itself.
  ['prisma', 'Prisma'], ['@prisma/client', 'Prisma'], ['drizzle-orm', 'Drizzle ORM'],
])

const packageNodes = new Map<string, NodeSpec>([
  ['pg', { kind: 'database', name: 'PostgreSQL', engine: 'PostgreSQL' }],
  ['mysql2', { kind: 'database', name: 'MySQL', engine: 'MySQL' }],
  ['mariadb', { kind: 'database', name: 'MariaDB', engine: 'MariaDB' }],
  ['mongoose', { kind: 'database', name: 'MongoDB', engine: 'MongoDB' }],
  ['mongodb', { kind: 'database', name: 'MongoDB', engine: 'MongoDB' }],
  ['better-sqlite3', { kind: 'database', name: 'SQLite', engine: 'SQLite' }],
  ['sqlite3', { kind: 'database', name: 'SQLite', engine: 'SQLite' }],
  ['@supabase/supabase-js', { kind: 'database', name: 'Supabase', engine: 'Supabase' }],
  ['redis', { kind: 'service', name: 'Redis', serviceType: 'Cache' }],
  ['ioredis', { kind: 'service', name: 'Redis', serviceType: 'Cache' }],
  ['@upstash/redis', { kind: 'service', name: 'Upstash Redis', serviceType: 'Cache' }],
  ['bullmq', { kind: 'service', name: 'BullMQ', serviceType: 'Worker' }],
  ['stripe', { kind: 'service', name: 'Stripe', serviceType: 'API' }],
  ['@clerk/nextjs', { kind: 'service', name: 'Clerk', serviceType: 'API' }],
  ['@clerk/clerk-react', { kind: 'service', name: 'Clerk', serviceType: 'API' }],
  ['resend', { kind: 'service', name: 'Resend', serviceType: 'API' }],
  ['@sendgrid/mail', { kind: 'service', name: 'SendGrid', serviceType: 'API' }],
  ['twilio', { kind: 'service', name: 'Twilio', serviceType: 'API' }],
  ['openai', { kind: 'service', name: 'OpenAI', serviceType: 'API' }],
  ['@anthropic-ai/sdk', { kind: 'service', name: 'Anthropic', serviceType: 'API' }],
  ['@sentry/node', { kind: 'service', name: 'Sentry', serviceType: 'API' }],
  ['firebase', { kind: 'service', name: 'Firebase', serviceType: 'API' }],
  ['firebase-admin', { kind: 'service', name: 'Firebase', serviceType: 'API' }],
])

/** Key-name prefixes only; values from an env file are never read or stored. */
const envPrefixes: [RegExp, NodeSpec][] = [
  [/^(DATABASE_URL|POSTGRES_|PGHOST|PGDATABASE)/, { kind: 'database', name: 'PostgreSQL', engine: 'PostgreSQL' }],
  [/^MYSQL_/, { kind: 'database', name: 'MySQL', engine: 'MySQL' }],
  [/^(MONGODB_|MONGO_)/, { kind: 'database', name: 'MongoDB', engine: 'MongoDB' }],
  [/^SUPABASE_/, { kind: 'database', name: 'Supabase', engine: 'Supabase' }],
  [/^(REDIS_|UPSTASH_REDIS_)/, { kind: 'service', name: 'Redis', serviceType: 'Cache' }],
  [/^STRIPE_/, { kind: 'service', name: 'Stripe', serviceType: 'API' }],
  [/^(CLERK_|NEXT_PUBLIC_CLERK_)/, { kind: 'service', name: 'Clerk', serviceType: 'API' }],
  [/^RESEND_/, { kind: 'service', name: 'Resend', serviceType: 'API' }],
  [/^SENDGRID_/, { kind: 'service', name: 'SendGrid', serviceType: 'API' }],
  [/^TWILIO_/, { kind: 'service', name: 'Twilio', serviceType: 'API' }],
  [/^OPENAI_/, { kind: 'service', name: 'OpenAI', serviceType: 'API' }],
  [/^ANTHROPIC_/, { kind: 'service', name: 'Anthropic', serviceType: 'API' }],
  [/^AWS_/, { kind: 'service', name: 'AWS', serviceType: 'API' }],
  [/^S3_/, { kind: 'service', name: 'S3', serviceType: 'API' }],
  [/^VERCEL(?:_|$)/, { kind: 'service', name: 'Vercel', serviceType: 'API' }],
  [/^SENTRY_/, { kind: 'service', name: 'Sentry', serviceType: 'API' }],
  [/^FIREBASE_/, { kind: 'service', name: 'Firebase', serviceType: 'API' }],
]

function dedupe(nodes: NodeSpec[]): NodeSpec[] {
  const seen = new Set<string>()
  return nodes.filter((node) => {
    const key = `${node.kind}:${node.name}`
    if (seen.has(key)) return false
    seen.add(key)
    return true
  })
}

function checkSize(text: string) {
  if (new TextEncoder().encode(text).byteLength > infrastructureFileLimit) throw new InfrastructureImportError('file-size')
}

/**
 * Join stack labels within the project schema's short-text limit, so the
 * preview only ever shows a stack value that saving will accept. Labels that
 * do not fit are summarized as "+ more" instead of failing the save.
 */
function stackLabel(labels: string[]): string {
  const unique = [...new Set(labels)]
  const joined = unique.join(' + ')
  if (joined.length <= shortTextLimit) return joined
  const suffix = ' + more'
  const kept: string[] = []
  for (const label of unique) {
    const candidate = [...kept, label].join(' + ')
    if (candidate.length + suffix.length > shortTextLimit) break
    kept.push(label)
  }
  return kept.length ? `${kept.join(' + ')}${suffix}` : 'Node.js'
}

function runtimeService(runtime: string, runtimeTags: string[]): NodeSpec {
  return { kind: 'service', name: `${runtime} service`, serviceType: 'API', runtimeTags }
}

function runtimeScriptTags(hasEntry: (entry: string) => boolean, includeDev: boolean): string[] {
  return ['start', 'serve', 'worker', ...(includeDev ? ['dev'] : [])]
    .filter(hasEntry).map((entry) => `script:${entry}`)
}

/** Only known dependency and entry names reach the preview. */
export function parsePackageJson(text: string, includeDev = false): Detected {
  checkSize(text)
  let parsed: unknown
  try { parsed = JSON.parse(text) } catch { throw new InfrastructureImportError('syntax') }
  const pkg = object(parsed)
  if (!pkg) throw new InfrastructureImportError('format')
  const deps = new Set<string>()
  let hasGroup = false
  for (const field of ['dependencies', 'optionalDependencies', 'peerDependencies', 'devDependencies']) {
    const group = object(pkg[field])
    if (!group) continue
    hasGroup = true
    if (field === 'devDependencies' && !includeDev) continue
    for (const dep of Object.keys(group)) deps.add(dep)
  }
  const scripts = object(pkg.scripts)
  const entries = runtimeScriptTags((key) => typeof scripts?.[key] === 'string', includeDev)
  if (!hasGroup && !scripts && typeof pkg.name !== 'string') throw new InfrastructureImportError('format')
  const stack = [...deps].map((dep) => stackPackages.get(dep)).filter((label) => label !== undefined)
  const nodes = dedupe([...deps].map((dep) => packageNodes.get(dep)).filter((node) => node !== undefined))
  if (!stack.length && !nodes.length && !entries.length) throw new InfrastructureImportError('empty')
  const rawName = typeof pkg.name === 'string' ? pkg.name.replace(/^@[a-zA-Z0-9][a-zA-Z0-9._-]*\//, '') : ''
  const projectName = name(rawName, /^[a-zA-Z0-9][a-zA-Z0-9._-]*$/)
  const tags = [...deps].filter((dep) => stackPackages.has(dep) || packageNodes.has(dep))
  nodes.unshift(runtimeService('Node.js', [...tags, ...entries]))
  return { stack: stack.length ? stackLabel(stack) : 'Node.js', nodes, projectName }
}

const pythonPackages = new Set(['fastapi', 'flask', 'django', 'uvicorn', 'sqlalchemy', 'sqlmodel', 'psycopg', 'psycopg-binary', 'psycopg2', 'psycopg2-binary', 'djangorestframework', 'asyncpg', 'redis', 'celery'])
const pythonTools = new Set(['pytest', 'ruff', 'mypy'])

/** PEP 621 literal string arrays only. Mask strings before looking for tables or keys. */
export function parsePyprojectToml(text: string, includeDev = false): Detected {
  checkSize(text)
  if (text.includes('\0')) throw new InfrastructureImportError('syntax')
  const strings: string[] = []
  const masked = text.replace(/#[^\n]*|"""|'''|"(?:\\[^\r\n]|[^"\\\r\n])*"|'[^'\r\n]*'|["']/g, (token) => {
    if (token.startsWith('#')) return ''
    if (token.length === 1 || token === '"""' || token === "'''") throw new InfrastructureImportError('format')
    strings.push(token.slice(1, -1))
    return `\0${strings.length - 1}\0`
  })
  let project = false
  let projectName: string | undefined
  const dependencies = new Set<string>()
  const scriptTags = new Set<string>()
  const sections = masked.split(/^[ \t]*(?=\[)/m)
  for (const section of sections) {
    const header = /^\[([^\]\n]+)\][ \t]*\r?$/m.exec(section)
    if (!header || header.index !== 0) continue
    const runtime = header[1] === 'project'
    const body = section.slice(header[0].length)
    if (header[1] === 'project.scripts') {
      project = true
      const entries = runtimeScriptTags((key) => new RegExp(`^[ \\t]*${key}[ \\t]*=[ \\t]*\\x00\\d+\\x00[ \\t]*\\r?$`, 'm').test(body), includeDev)
      for (const entry of entries) scriptTags.add(entry)
      continue
    }
    if (!runtime && !(includeDev && header[1] === 'project.optional-dependencies')) continue
    if (runtime) {
      project = true
      const label = /^[ \t]*name[ \t]*=[ \t]*\0(\d+)\0[ \t]*\r?$/m.exec(body)
      if (label) projectName = name(strings[Number(label[1])], /^[a-zA-Z0-9][a-zA-Z0-9._-]*$/)
    }
    const key = runtime ? 'dependencies' : 'dev'
    const assignment = new RegExp(`^[ \\t]*${key}[ \\t]*=[ \\t]*`, 'm').exec(body)
    if (!assignment) continue
    const array = /^\[\s*(?:\0\d+\0\s*(?:,\s*\0\d+\0\s*)*,?\s*)?\][ \t]*\r?$/m.exec(body.slice(assignment.index + assignment[0].length))
    if (!array || array.index !== 0) throw new InfrastructureImportError('format')
    for (const [, index] of array[0].matchAll(/\0(\d+)\0/g)) {
      const dep = /^\s*([a-z\d][a-z\d._-]*)\s*(?=$|[\[<>=!~;@ (])/i.exec(strings[Number(index)])?.[1].toLowerCase()
      if (dep && (pythonPackages.has(dep) || (includeDev && pythonTools.has(dep)))) dependencies.add(dep)
    }
  }
  if (!project) throw new InfrastructureImportError('format')
  const tags = [...dependencies, ...scriptTags]
  if (!tags.length) throw new InfrastructureImportError('empty')
  return { stack: 'Python', projectName, nodes: [runtimeService('Python', tags)] }
}

/** Read key names only: each line is cut at the first `=` and the value is discarded unread. */
export function parseEnvExample(text: string): Detected {
  checkSize(text)
  const nodes: NodeSpec[] = []
  for (const line of text.split(/\r?\n/)) {
    const match = /^\s*(?:export\s+)?([A-Z][A-Z0-9_]*)\s*=/.exec(line)
    if (!match) continue
    const spec = envPrefixes.find(([pattern]) => pattern.test(match[1]))?.[1]
    if (spec) nodes.push(spec)
  }
  const unique = dedupe(nodes)
  if (!unique.length) throw new InfrastructureImportError('empty')
  return { stack: 'Node.js', nodes: unique }
}

/** Join continued lines and drop comments and heredoc bodies, which may contain text that looks like an instruction. */
function dockerInstructions(text: string): string[] {
  const escape = /^\s*#\s*escape\s*=\s*`/im.test(text.split(/\r?\n/, 3).join('\n')) ? '`' : '\\'
  const instructions: string[] = []
  let current = ''
  let heredocs: string[] = []
  for (const line of text.split(/\r?\n/)) {
    if (heredocs.length) {
      if (line.replace(/^\t+/, '') === heredocs[0]) heredocs.shift()
      continue
    }
    if (/^\s*(?:#|$)/.test(line)) continue
    const trimmed = line.trim()
    if (trimmed.endsWith(escape)) {
      current += trimmed.slice(0, -1) + ' '
      continue
    }
    current += trimmed
    instructions.push(current)
    if (/^(?:RUN|COPY|ADD)\s/i.test(current)) {
      heredocs = [...current.matchAll(/(?<!<)<<-?(["']?)([A-Za-z_]\w*)\1/g)].map((match) => match[2])
    }
    current = ''
  }
  if (current) instructions.push(current)
  return instructions
}

/** Read FROM and EXPOSE only; build arguments, environment, labels and commands are never copied. */
export function parseDockerfile(text: string): Detected {
  checkSize(text)
  type Stage = { image: string; ports: (string | undefined)[] }
  const stages = new Map<string, Stage>()
  const labels: string[] = []
  let last: Stage | undefined
  for (const instruction of dockerInstructions(text)) {
    const [keyword, ...words] = instruction.split(/\s+/)
    if (/^FROM$/i.test(keyword)) {
      const [image, as, alias] = words.filter((word) => !word.startsWith('--'))
      if (!image) throw new InfrastructureImportError('syntax')
      // A stage built on an earlier one keeps its base image and exposed ports.
      const parent = stages.get(image.toLowerCase())
      last = parent ? { image: parent.image, ports: [...parent.ports] } : { image: officialImage(image), ports: [] }
      if (/^as$/i.test(as ?? '') && alias) stages.set(alias.toLowerCase(), last)
      const label = stackImages.get(last.image)
      if (label) labels.push(label)
    } else if (/^EXPOSE$/i.test(keyword)) {
      if (!last) continue
      for (const word of words) {
        if (last.ports.length >= portLimit) break
        const port = shortPort(word)
        if (port && !last.ports.includes(port)) last.ports.push(port)
      }
    }
  }
  if (!last) throw new InfrastructureImportError('format')
  const node = dataImages.get(last.image) ?? { kind: 'service', name: 'Docker container', serviceType: 'API' }
  return { stack: labels.length ? stackLabel(labels) : 'Docker', nodes: [withPorts(node, last.ports)] }
}

/** Blank out comments, so commented-out models are not read. Strings are kept, since a URL may contain `//`. */
function withoutComments(text: string, pattern: RegExp): string {
  return text.replace(pattern, (_match, quoted: string | undefined) => quoted ?? ' ')
}

function withTables(node: NodeSpec, names: string[]): NodeSpec {
  const tables: string[] = []
  let length = 0
  for (const table of new Set(names.filter((value) => name(value, /^[\p{L}\p{N}_$.-]+$/u)))) {
    length += table.length + 2
    if (length > tableTextLimit) {
      tables.push('+ more')
      break
    }
    tables.push(table)
  }
  return tables.length ? { ...node, tables } : node
}

const schemaEngines = new Map<string, NodeSpec>([
  ['postgresql', { kind: 'database', name: 'PostgreSQL', engine: 'PostgreSQL' }],
  ['postgres', { kind: 'database', name: 'PostgreSQL', engine: 'PostgreSQL' }],
  ['mysql', { kind: 'database', name: 'MySQL', engine: 'MySQL' }],
  ['mariadb', { kind: 'database', name: 'MariaDB', engine: 'MariaDB' }],
  ['sqlite', { kind: 'database', name: 'SQLite', engine: 'SQLite' }],
  ['mongodb', { kind: 'database', name: 'MongoDB', engine: 'MongoDB' }],
])

function schemaDatabase(engine = ''): NodeSpec {
  return schemaEngines.get(engine) ?? { kind: 'database', name: 'Database', engine: 'Other' }
}

/** Read the datasource provider and model names only; the connection URL and fields are never copied. */
export function parsePrismaSchema(text: string): Detected {
  checkSize(text)
  const schema = withoutComments(text, /("(?:\\.|[^"\\\n])*")|\/\/.*/g)
  const datasource = /^[ \t]*datasource\s+\w+\s*\{((?:"(?:\\.|[^"\\\n])*"|[^}"])*)/m.exec(schema)?.[1]
  const provider = datasource && /^[ \t]*provider\s*=\s*"(\w+)"/m.exec(datasource)?.[1]
  const models = [...schema.matchAll(/^[ \t]*model\s+(\w+)\s*\{/gm)].map((match) => match[1])
  if (datasource === undefined && !models.length) throw new InfrastructureImportError('empty')
  return { stack: 'Prisma', nodes: [withTables(schemaDatabase(provider), models)] }
}

/** Read the imported dialect and the first argument of table calls only. */
export function parseDrizzleSchema(text: string): Detected {
  checkSize(text)
  const schema = withoutComments(text, /("(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])*'|`(?:\\[^]|[^`\\])*`)|\/\/.*|\/\*[^]*?\*\//g)
  const dialect = /["']drizzle-orm\/(\w+)-core["']/.exec(schema)?.[1]
  if (!dialect) throw new InfrastructureImportError('format')
  // Tables may also come from `const createTable = pgTableCreator(...)` or `const auth = pgSchema('auth')`.
  const creators = new Set([...schema.matchAll(/\b(\w+)\s*=\s*[\w.]+(TableCreator|Schema)\s*\(/g)]
    .map(([, variable, kind]) => kind === 'Schema' ? `${variable}\\.table` : variable))
  const tableNames = new Set([`${dialect}Table`, ...[...schema.matchAll(/\b(\w+)\s+as\s+(\w+)/g)]
    .filter(([, imported]) => imported === `${dialect}Table`).map(([, , alias]) => alias)])
  const call = new RegExp(`(?<![\\w.])(?:(?:\\w+\\.)?(?:${[...tableNames].join('|')})(?:\\.withRLS)?|${[...creators, '(?!)'].join('|')})\\s*\\(\\s*(["'\`])(.+?)\\1`, 'g')
  const tables = [...schema.matchAll(call)].map((match) => match[2])
  if (!tables.length) throw new InfrastructureImportError('empty')
  return { stack: 'Drizzle ORM', nodes: [withTables(schemaDatabase(dialect === 'pg' ? 'postgresql' : dialect), tables)] }
}

/** Read table and model names and the dialect only; the rest of a connection URL is never copied. */
export function parseSqlAlchemyModels(text: string): Detected {
  checkSize(text)
  const models = withoutComments(text, /(?:"""[^]*?"""|'''[^]*?''')|("(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])*')|#.*/g)
  const sqlModel = /^[ \t]*from\s+sqlmodel\s+import\s+[^\n#]*\bSQLModel\b/m.test(models)
  if (!sqlModel && !/^[ \t]*(?:from|import)\s+(?:\w+_)?sqlalchemy\b/m.test(models)) throw new InfrastructureImportError('format')
  const dialects = [...models.matchAll(/\bsqlalchemy\.dialects\.(\w+)|\bsqlalchemy\.dialects\s+import\s+(\w+)|["'](\w+)(?:\+\w+)?:\/\//g)].map((match) => match[1] ?? match[2] ?? match[3])
  const flaskBases = new Set(['db.Model'])
  const tables = models.split(/^(?=class\s)/m).flatMap((block) => {
    const names = [...block.matchAll(/\b__tablename__\s*(?::[^=\n]{1,200})?=\s*(["'])(.+?)\1|\bTable\s*\(\s*(["'])(.+?)\3/g)].map((match) => match[2] ?? match[4])
    const [, model, parents = ''] = /^class\s+(\w+)\s*\(([^)]*)\)/.exec(block) ?? []
    if (!model || /\b__tablename__\b/.test(block)) return names
    const bases = parents.split(',').map((parent) => parent.trim())
    if (sqlModel && bases.includes('SQLModel') && bases.some((part) => /^table\s*=\s*True$/.test(part))) {
      return [model.toLowerCase(), ...names]
    }
    if (!bases.some((parent) => flaskBases.has(parent))) return names
    if (/^\s+__abstract__\s*=\s*True\b/m.test(block)) {
      flaskBases.add(model)
      return names
    }
    // Flask-SQLAlchemy derives a missing `__tablename__` from the class: BlogPost becomes blog_post.
    return [model.replace(/(?<=[a-z0-9])[A-Z]|(?<!^)[A-Z](?=[a-z])/g, '_$&').toLowerCase(), ...names]
  })
  if (!tables.length) throw new InfrastructureImportError('empty')
  return { stack: 'SQLAlchemy', nodes: [withTables(schemaDatabase(dialects.find((dialect) => schemaEngines.has(dialect))), tables)] }
}

// Mask literal values and comments before looking for DDL or engine hints.
function sqlStructure(text: string): string {
  const tokens = /--[^\r\n]*|#[^\r\n]*|\/\*|'|"(?:[^"]|"")*(?:"|$)|`(?:[^`]|``)*(?:`|$)|\bARRAY\s*\[|\[(?:[^\]]|\]\])*(?:\]|$)|\$(?:[a-z_]\w*)?\$/gi
  const parts: string[] = []
  let end = 0
  for (let token; (token = tokens.exec(text));) {
    parts.push(text.slice(end, token.index))
    const value = token[0]
    if (value === "'") {
      let i = tokens.lastIndex
      while (i < text.length) {
        if (text[i] === '\\' && text[i + 1] === "'") throw new InfrastructureImportError('format')
        if (text[i++] !== "'") continue
        if (text[i] !== "'") break
        i++
      }
      tokens.lastIndex = i
    } else if (value === '/*') {
      let depth = 1
      let i = tokens.lastIndex
      while (i < text.length && depth) {
        const pair = text.slice(i, i + 2)
        if (pair === '/*') { depth++; i += 2 }
        else if (pair === '*/') { depth--; i += 2 }
        else i++
      }
      tokens.lastIndex = i
    } else if (value.startsWith('$')) {
      const close = text.indexOf(value, tokens.lastIndex)
      tokens.lastIndex = close < 0 ? text.length : close + value.length
    } else if (/^array/i.test(value)) {
      // The opening bracket starts an expression. Scan its strings normally.
      parts.push('ARRAY[')
    } else if (value.startsWith('[') && /['"`$]/.test(value)) {
      // Ambiguous between a quoted identifier and an array subscript.
      throw new InfrastructureImportError('format')
    } else if (/^["`\[]/.test(value)) {
      if (value[0] === '"' && value.includes('\\"')) throw new InfrastructureImportError('format')
      parts.push(/^[\p{L}_][\p{L}\p{N}_$]*$/u.test(value.slice(1, -1)) ? value : '"!"')
    }
    if (!/^["`\[]/.test(value)) parts.push(' ')
    end = tokens.lastIndex
  }
  parts.push(text.slice(end))
  return parts.join('')
}

function sqlIdentifier(raw: string): string {
  const part = raw.split('.').at(-1) ?? raw
  return part.replace(/^[`"\[]|[`"\]]$/g, '')
}

function detectSqlDialect(sql: string): string | undefined {
  if (/\b(?:BIGSERIAL|SMALLSERIAL|SERIAL|TIMESTAMPTZ|JSONB|BYTEA|CREATE\s+EXTENSION)\b/i.test(sql) || /::\s*[a-z_]/i.test(sql)) {
    return 'postgresql'
  }
  if (/\b(?:AUTO_INCREMENT|UNSIGNED)\b/i.test(sql) || /\bENGINE\s*=\s*(?:InnoDB|MyISAM|MEMORY)\b/i.test(sql) || /`[^`\r\n]+`/.test(sql)) {
    return 'mysql'
  }
  if (/\b(?:AUTOINCREMENT|WITHOUT\s+ROWID)\b/i.test(sql) || /^\s*PRAGMA\s+/im.test(sql)) {
    return 'sqlite'
  }
  return undefined
}

/** Read CREATE TABLE and REFERENCES table names and dialect hints only; default values and seed data are ignored. */
export function parseSqlSchema(text: string): Detected {
  checkSize(text)
  const sql = sqlStructure(text)
  if (sql.split(';').some(statement => /\bCOPY\b/i.test(statement) && /\bFROM\s+STDIN\b/i.test(statement))) throw new InfrastructureImportError('format')
  const ident = '(?:[`"\\[]?[\\p{L}_][\\p{L}\\p{N}_$]*[`"\\]]?)'
  const tableNamePattern = `(${ident}(?:\\.${ident})?)`
  const createPattern = new RegExp(
    `\\bCREATE\\s+(?:(?:GLOBAL|LOCAL)\\s+)?(?:(?:TEMPORARY|TEMP|UNLOGGED)\\s+)?TABLE\\s+(?:IF\\s+NOT\\s+EXISTS\\s+)?${tableNamePattern}`,
    'giu',
  )
  const refPattern = new RegExp(`\\bREFERENCES\\s+${tableNamePattern}`, 'giu')

  const created = [...sql.matchAll(createPattern)].map((match) => sqlIdentifier(match[1]))
  if (!created.length) throw new InfrastructureImportError('empty')
  const referenced = [...sql.matchAll(refPattern)].map((match) => sqlIdentifier(match[1]))
  const dialect = detectSqlDialect(sql)
  return { stack: 'SQL', nodes: [withTables(schemaDatabase(dialect), [...created, ...referenced])] }
}

const imageHintLimit = 10
const kubernetesKinds = new Set(['Deployment', 'StatefulSet', 'Service', 'Ingress', 'PersistentVolumeClaim'])
const helmComponentKeys = ['image', 'service', 'ingress', 'persistence', 'containerPort', 'containerPorts']
const helmBlockKeys = new Set(['image', 'service', 'ingress', 'persistence', 'replicaCount', 'fullnameOverride', 'nameOverride'])

type YamlModule = typeof import('yaml')

/** Convert YAML nodes to plain values without resolving aliases or custom tags. */
function plainYaml(node: unknown, yaml: YamlModule, depth = 0): unknown {
  if (depth > 64) throw new InfrastructureImportError('format')
  if (yaml.isScalar(node)) return node.value
  if (yaml.isSeq(node)) return node.items.map((item) => plainYaml(item, yaml, depth + 1))
  if (yaml.isMap(node)) {
    const result: Record<string, unknown> = {}
    for (const pair of node.items) {
      const key = plainYaml(pair.key, yaml, depth + 1)
      if (typeof key !== 'string') continue
      const value = plainYaml(pair.value, yaml, depth + 1)
      Object.defineProperty(result, key, { value, enumerable: true, configurable: true, writable: true })
    }
    return result
  }
  return undefined
}

async function parsePlainYamlDocuments(text: string): Promise<unknown[]> {
  checkSize(text)
  const yaml = await import('yaml')
  let documents: ReturnType<typeof yaml.parseAllDocuments>
  try { documents = yaml.parseAllDocuments(text, { version: '1.2', schema: 'core', stringKeys: true }) }
  catch { throw new InfrastructureImportError('syntax') }
  if (documents.some((document) => document.errors.length)) throw new InfrastructureImportError('syntax')
  return documents
    .flatMap((document) => document.contents == null ? [] : [plainYaml(document.contents, yaml)])
    .filter((document) => document !== undefined && document !== null)
}

function ownValue(record: Record<string, unknown>, key: string): unknown {
  return Object.hasOwn(record, key) ? record[key] : undefined
}

function stringValue(value: unknown): string | undefined {
  if (typeof value === 'string') return value
  return typeof value === 'number' || typeof value === 'boolean' ? String(value) : undefined
}

function numberValue(value: unknown): number | undefined {
  if (typeof value === 'number' && Number.isInteger(value)) return value
  if (typeof value === 'string' && /^\d{1,5}$/.test(value.trim())) return Number(value.trim())
  return undefined
}

function stringMap(value: unknown): Record<string, string> {
  const record = object(value)
  if (!record) return {}
  const result: Record<string, string> = {}
  for (const [key, item] of Object.entries(record)) {
    const text = stringValue(item)
    if (text !== undefined) Object.defineProperty(result, key, { value: text, enumerable: true, configurable: true, writable: true })
  }
  return result
}

function arrayValue(value: unknown): unknown[] {
  return Array.isArray(value) ? value : []
}

function imageDetails(image: string): { hint?: string; data?: NodeSpec } {
  const trimmed = image.trim()
  if (!trimmed || trimmed.includes('${') || trimmed.includes('{{')) return {}
  const cleaned = officialImage(trimmed.toLowerCase())
  const segment = cleaned.split('/').at(-1)
  const hint = segment && /^[a-z0-9][a-z0-9._-]{0,63}$/.test(segment) ? segment : undefined
  const data = dataImages.get(cleaned) ?? (hint ? dataImages.get(hint) : undefined)
  return { ...(hint ? { hint } : {}), ...(data ? { data } : {}) }
}

const k8sNamePattern = /^[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?$/
const helmNamePattern = /^[a-zA-Z0-9][a-zA-Z0-9._-]*$/

function k8sResourceName(value: unknown): string | undefined {
  return name(value, k8sNamePattern)
}

type DraftNode = {
  kind: NodeKind
  name: string
  serviceType?: Service['serviceType']
  engine?: Database['engine']
  ports: string[]
  images: string[]
  runtimeTags: string[]
  links: Map<string, string>
}

function addUnique(target: string[], values: readonly string[], limit: number) {
  for (const value of values) {
    if (target.length >= limit) break
    if (!target.includes(value)) target.push(value)
  }
}

function draftStore() {
  const nodes = new Map<string, DraftNode>()
  const order: string[] = []
  function ensure(kind: NodeKind, nodeName: string, init?: { serviceType?: Service['serviceType']; engine?: Database['engine'] }) {
    const key = `${kind}:${nodeName}`
    let node = nodes.get(key)
    if (!node) {
      if (nodes.size >= infrastructureNodeLimit) throw new InfrastructureImportError('node-limit')
      node = {
        kind, name: nodeName,
        ...(kind === 'service' ? { serviceType: init?.serviceType ?? 'API' } : { engine: init?.engine ?? 'Other' }),
        ports: [], images: [], runtimeTags: [], links: new Map(),
      }
      nodes.set(key, node)
      order.push(key)
    } else if (kind === 'service') {
      if (init?.serviceType && init.serviceType !== 'API' && node.serviceType === 'API') node.serviceType = init.serviceType
    } else if (init?.engine && init.engine !== 'Other' && node.engine === 'Other') {
      node.engine = init.engine
    }
    return { key, node }
  }
  function link(fromKey: string, toKey: string, label: string) {
    if (fromKey === toKey) return
    const node = nodes.get(fromKey)
    if (node && nodes.has(toKey) && !node.links.has(toKey)) node.links.set(toKey, label)
  }
  function finish(): NodeSpec[] {
    if (!nodes.size) throw new InfrastructureImportError('empty')
    return order.map((key) => {
      const node = nodes.get(key)!
      const spec: NodeSpec = node.kind === 'database'
        ? { kind: 'database', name: node.name, engine: node.engine ?? 'Other' }
        : { kind: 'service', name: node.name, serviceType: node.serviceType ?? 'API' }
      if (node.ports.length) spec.ports = node.ports
      if (node.images.length) spec.images = node.images
      if (node.runtimeTags.length) spec.runtimeTags = node.runtimeTags
      const links = [...node.links].flatMap(([targetKey, label]) => {
        const target = nodes.get(targetKey)
        return target ? [{ kind: target.kind, name: target.name, label }] : []
      })
      if (links.length) spec.links = links
      return spec
    })
  }
  return { nodes, ensure, link, finish }
}

function uniqueNodeName(base: string, suffix: string, used: Set<string>): string {
  if (!used.has(base)) {
    used.add(base)
    return base
  }
  return suffixedNodeName(base, suffix, used)
}

function suffixedNodeName(base: string, suffix: string, used: Set<string>): string {
  for (let index = 1; ; index++) {
    const tail = index === 1 ? `-${suffix}` : `-${suffix}-${index}`
    const candidate = base.slice(0, resourceNameLimit - tail.length).replace(/[\uD800-\uDBFF]$/, '') + tail
    if (!used.has(candidate)) {
      used.add(candidate)
      return candidate
    }
  }
}

function containerHighlights(spec: Record<string, unknown>) {
  const images: string[] = []
  const ports: string[] = []
  let data: NodeSpec | undefined
  for (const raw of arrayValue(ownValue(spec, 'containers'))) {
    const container = object(raw)
    if (!container) continue
    const image = stringValue(ownValue(container, 'image'))
    if (image) {
      const details = imageDetails(image)
      if (details.hint) addUnique(images, [details.hint], imageHintLimit)
      if (!data && details.data) data = details.data
    }
    for (const rawPort of arrayValue(ownValue(container, 'ports'))) {
      const port = object(rawPort)
      if (!port) continue
      const target = numberValue(ownValue(port, 'containerPort'))
      if (target === undefined) continue
      const label = portLabel(String(target), '', stringValue(ownValue(port, 'protocol')) ?? '')
      if (label) addUnique(ports, [label], portLimit)
    }
  }
  return { images, ports, data }
}

function kubernetesServicePorts(spec: Record<string, unknown>): string[] {
  const ports: string[] = []
  for (const raw of arrayValue(ownValue(spec, 'ports'))) {
    const item = object(raw)
    if (!item) continue
    const port = numberValue(ownValue(item, 'port'))
    if (port === undefined) continue
    const target = numberValue(ownValue(item, 'targetPort'))
    const protocol = stringValue(ownValue(item, 'protocol')) ?? ''
    const label = target !== undefined && target !== port
      ? portLabel(String(target), String(port), protocol)
      : portLabel(String(port), '', protocol)
    if (label) addUnique(ports, [label], portLimit)
  }
  return ports
}

function kubernetesIngressBackends(spec: Record<string, unknown>): { backends: string[]; ports: string[] } {
  const backends: string[] = []
  const ports: string[] = []
  function addBackend(raw: unknown) {
    const backend = object(raw)
    if (!backend) return
    const service = object(ownValue(backend, 'service'))
    const serviceName = service ? stringValue(ownValue(service, 'name')) : stringValue(ownValue(backend, 'serviceName'))
    const target = k8sResourceName(serviceName)
    if (target) addUnique(backends, [target], infrastructureNodeLimit)
    const portBlock = service ? object(ownValue(service, 'port')) : undefined
    const portNumber = portBlock ? numberValue(ownValue(portBlock, 'number')) : numberValue(ownValue(backend, 'servicePort'))
    if (portNumber !== undefined) {
      const label = portLabel(String(portNumber), '', '')
      if (label) addUnique(ports, [label], portLimit)
    }
  }
  addBackend(ownValue(spec, 'defaultBackend'))
  addBackend(ownValue(spec, 'backend'))
  for (const rawRule of arrayValue(ownValue(spec, 'rules'))) {
    const rule = object(rawRule)
    const http = rule ? object(ownValue(rule, 'http')) : undefined
    for (const rawPath of arrayValue(http ? ownValue(http, 'paths') : undefined)) {
      const path = object(rawPath)
      if (path) addBackend(ownValue(path, 'backend'))
    }
  }
  return { backends, ports }
}

function isKubernetesDocument(value: unknown): boolean {
  const record = object(value)
  if (!record) return false
  const kind = stringValue(ownValue(record, 'kind'))
  if (!kind) return false
  const apiVersion = stringValue(ownValue(record, 'apiVersion'))
  return Boolean(apiVersion) || kubernetesKinds.has(kind) || (kind.endsWith('List') && Array.isArray(ownValue(record, 'items')))
}

function helmComponent(value: unknown): Record<string, unknown> | undefined {
  const block = object(value)
  return block && helmComponentKeys.some((key) => Object.hasOwn(block, key)) ? block : undefined
}

function isHelmValuesShape(value: unknown): boolean {
  const root = object(value)
  if (!root || object(ownValue(root, 'services'))) return false
  if (['image', 'service', 'ingress', 'persistence', 'replicaCount', 'containerPort', 'containerPorts', 'fullnameOverride', 'nameOverride']
    .some((key) => Object.hasOwn(root, key))) return true
  return Object.entries(root).some(([key, item]) => !helmBlockKeys.has(key) && Boolean(helmComponent(item)))
}

/** Read workload, service, ingress and PVC declarations only; environment, annotations and secrets are never copied. */
export async function parseKubernetesManifest(text: string): Promise<NodeSpec[]> {
  const documents = await parsePlainYamlDocuments(text)
  if (!documents.length) throw new InfrastructureImportError('empty')
  if (!documents.some((document) => object(document))) throw new InfrastructureImportError('format')
  const records: Record<string, unknown>[] = []
  const collect = (value: unknown) => {
    const record = object(value)
    if (!record) return
    const kind = stringValue(ownValue(record, 'kind'))
    if (kind === 'List' || (kind?.endsWith('List') && Array.isArray(ownValue(record, 'items')))) {
      for (const item of arrayValue(ownValue(record, 'items'))) collect(item)
      return
    }
    records.push(record)
  }
  for (const document of documents) collect(document)

  type Workload = {
    type: 'workload'
    name: string
    role: string
    nodeKind: NodeKind
    serviceType: Service['serviceType']
    engine: Database['engine']
    labels: Record<string, string>
    ports: string[]
    images: string[]
    claims: string[]
  }
  type ServiceObject = { type: 'service'; name: string; ports: string[]; selector: Record<string, string> }
  type IngressObject = { type: 'ingress'; name: string; backends: string[]; ports: string[] }
  type PvcObject = { type: 'pvc'; name: string }
  const entries: (Workload | ServiceObject | IngressObject | PvcObject)[] = []

  for (const record of records) {
    const kind = stringValue(ownValue(record, 'kind'))
    if (!kind || !kubernetesKinds.has(kind)) continue
    const metadata = object(ownValue(record, 'metadata'))
    const resourceName = metadata ? k8sResourceName(ownValue(metadata, 'name')) : undefined
    if (!resourceName) continue
    const spec = object(ownValue(record, 'spec')) ?? {}
    if (kind === 'Deployment' || kind === 'StatefulSet') {
      const template = object(ownValue(spec, 'template'))
      const templateMetadata = template ? object(ownValue(template, 'metadata')) : undefined
      const podSpec = (template ? object(ownValue(template, 'spec')) : undefined) ?? {}
      const templateLabels = stringMap(templateMetadata ? ownValue(templateMetadata, 'labels') : undefined)
      const labels = Object.keys(templateLabels).length ? templateLabels : stringMap(metadata ? ownValue(metadata, 'labels') : undefined)
      const highlights = containerHighlights(podSpec)
      const claims: string[] = []
      for (const rawVolume of arrayValue(ownValue(podSpec, 'volumes'))) {
        const volume = object(rawVolume)
        const claimBlock = volume ? object(ownValue(volume, 'persistentVolumeClaim')) : undefined
        const claim = k8sResourceName(claimBlock ? ownValue(claimBlock, 'claimName') : undefined)
        if (claim) addUnique(claims, [claim], infrastructureNodeLimit)
      }
      const data = highlights.data
      entries.push({
        type: 'workload', name: resourceName, role: kind,
        nodeKind: data?.kind === 'database' ? 'database' : 'service',
        serviceType: data?.kind === 'service' ? data.serviceType : 'API',
        engine: data?.kind === 'database' ? data.engine : 'Other',
        labels, ports: highlights.ports, images: highlights.images, claims,
      })
    } else if (kind === 'Service') {
      entries.push({
        type: 'service', name: resourceName,
        ports: kubernetesServicePorts(spec),
        selector: stringMap(ownValue(spec, 'selector')),
      })
    } else if (kind === 'Ingress') {
      const { backends, ports } = kubernetesIngressBackends(spec)
      entries.push({ type: 'ingress', name: resourceName, backends, ports })
    } else if (kind === 'PersistentVolumeClaim') {
      entries.push({ type: 'pvc', name: resourceName })
    }
  }

  const serviceNames = new Set<string>()
  const databaseNames = new Set<string>()
  const workloadsByName = new Map<string, Workload>()
  for (const entry of entries) {
    if (entry.type === 'workload') {
      (entry.nodeKind === 'database' ? databaseNames : serviceNames).add(entry.name)
      if (!workloadsByName.has(entry.name)) workloadsByName.set(entry.name, entry)
    }
    if (entry.type === 'service') serviceNames.add(entry.name)
  }
  const store = draftStore()
  const workloadKeys: { entry: Workload; key: string }[] = []
  const serviceKeys: { entry: ServiceObject; key: string }[] = []
  const ingressKeys: { entry: IngressObject; key: string }[] = []
  const pvcKeys = new Map<string, string>()

  for (const entry of entries) {
    if (entry.type === 'workload') {
      const { key, node } = store.ensure(entry.nodeKind, entry.name, { serviceType: entry.serviceType, engine: entry.engine })
      addUnique(node.ports, entry.ports, portLimit)
      addUnique(node.images, entry.images, imageHintLimit)
      addUnique(node.runtimeTags, [entry.role], imageHintLimit)
      workloadKeys.push({ entry, key })
    } else if (entry.type === 'service') {
      const workload = workloadsByName.get(entry.name)
      const { key, node } = workload
        ? store.ensure(workload.nodeKind, entry.name, { serviceType: workload.serviceType, engine: workload.engine })
        : store.ensure('service', entry.name, { serviceType: 'API' })
      addUnique(node.ports, entry.ports, portLimit)
      addUnique(node.runtimeTags, ['Service'], imageHintLimit)
      serviceKeys.push({ entry, key })
    } else if (entry.type === 'ingress') {
      const nodeName = uniqueNodeName(entry.name, 'ingress', serviceNames)
      const { key, node } = store.ensure('service', nodeName, { serviceType: 'API' })
      addUnique(node.ports, entry.ports, portLimit)
      addUnique(node.runtimeTags, ['Ingress'], imageHintLimit)
      ingressKeys.push({ entry, key })
    } else {
      const existing = pvcKeys.get(entry.name)
      if (existing) continue
      const nodeName = uniqueNodeName(entry.name, 'pvc', databaseNames)
      const { key, node } = store.ensure('database', nodeName, { engine: 'Other' })
      addUnique(node.runtimeTags, ['PersistentVolumeClaim'], imageHintLimit)
      pvcKeys.set(entry.name, key)
    }
  }

  for (const { entry, key } of serviceKeys) {
    const selector = Object.entries(entry.selector)
    if (!selector.length) continue
    for (const workload of workloadKeys) {
      if (selector.every(([label, value]) => Object.hasOwn(workload.entry.labels, label) && workload.entry.labels[label] === value)) {
        store.link(key, workload.key, 'selector')
      }
    }
  }
  for (const { entry, key } of ingressKeys) {
    for (const backend of entry.backends) {
      const workload = workloadsByName.get(backend)
      const target = workload
        ? `${workload.nodeKind}:${backend}`
        : store.nodes.has(`service:${backend}`) ? `service:${backend}` : undefined
      if (target && store.nodes.has(target)) store.link(key, target, 'routes')
    }
  }
  for (const { entry, key } of workloadKeys) {
    for (const claim of entry.claims) {
      const target = pvcKeys.get(claim)
      if (target) store.link(key, target, 'mounts')
    }
  }
  return store.finish()
}

function helmEnabled(value: unknown): boolean {
  return value != null && value !== false && value !== 'false'
}

function helmBlockEnabled(block: Record<string, unknown>): boolean {
  return !Object.hasOwn(block, 'enabled') || helmEnabled(ownValue(block, 'enabled'))
}

function helmNested(block: Record<string, unknown>, key: string): Record<string, unknown> | undefined {
  const direct = object(ownValue(block, key))
  if (direct) return direct
  for (const parent of ['primary', 'master', 'server', 'worker', 'default']) {
    const nested = object(ownValue(block, parent))
    if (!nested) continue
    const value = object(ownValue(nested, key))
    if (value) return value
  }
  return undefined
}

function helmImage(block: Record<string, unknown>): string | undefined {
  const raw = ownValue(block, 'image')
  if (typeof raw === 'string') return raw
  const map = object(raw)
  return map ? stringValue(ownValue(map, 'repository')) ?? stringValue(ownValue(map, 'name')) : undefined
}

function helmPort(port: number, target: number | undefined, protocol: string): string | undefined {
  return target !== undefined && target !== port
    ? portLabel(String(target), String(port), protocol)
    : portLabel(String(port), '', protocol)
}

function helmServicePorts(block: Record<string, unknown>): string[] {
  const ports: string[] = []
  const protocol = stringValue(ownValue(block, 'protocol')) ?? ''
  const add = (portRaw: unknown, targetRaw: unknown, protocolRaw: string) => {
    const port = numberValue(portRaw)
    if (port === undefined) return
    const label = helmPort(port, numberValue(targetRaw), protocolRaw)
    if (label) addUnique(ports, [label], portLimit)
  }
  add(ownValue(block, 'port'), ownValue(block, 'targetPort'), protocol)
  const rawPorts = ownValue(block, 'ports')
  if (Array.isArray(rawPorts)) {
    for (const item of rawPorts) {
      const map = object(item)
      if (map) add(ownValue(map, 'port') ?? ownValue(map, 'containerPort'), ownValue(map, 'targetPort'), stringValue(ownValue(map, 'protocol')) ?? protocol)
      else add(item, undefined, protocol)
    }
  } else {
    const map = object(rawPorts)
    if (map) {
      for (const item of Object.values(map)) {
        const nested = object(item)
        if (nested) add(ownValue(nested, 'port') ?? ownValue(nested, 'containerPort'), ownValue(nested, 'targetPort'), stringValue(ownValue(nested, 'protocol')) ?? protocol)
        else add(item, undefined, protocol)
      }
    }
  }
  return ports
}

function helmContainerPorts(block: Record<string, unknown>): string[] {
  const ports: string[] = []
  const add = (portRaw: unknown, protocol: string) => {
    const port = numberValue(portRaw)
    if (port === undefined) return
    const label = portLabel(String(port), '', protocol)
    if (label) addUnique(ports, [label], portLimit)
  }
  const parse = (value: unknown, protocol: string) => {
    if (Array.isArray(value)) {
      for (const item of value) parse(item, protocol)
      return
    }
    const map = object(value)
    if (map) {
      add(ownValue(map, 'containerPort') ?? ownValue(map, 'port'), stringValue(ownValue(map, 'protocol')) ?? protocol)
    } else add(value, protocol)
  }
  for (const key of ['containerPort', 'containerPorts', 'ports']) {
    const value = ownValue(block, key)
    if (value !== undefined) parse(value, '')
  }
  return ports
}

function helmIngressClue(block: Record<string, unknown>): boolean {
  const hosts = ownValue(block, 'hosts')
  const hostname = stringValue(ownValue(block, 'hostname'))
  return ownValue(block, 'enabled') === true || (Array.isArray(hosts) && hosts.length > 0) || Boolean(hostname)
}

/** Read common Helm values blocks into linked workload, service, ingress and PVC nodes without copying values. */
export async function parseHelmValues(text: string): Promise<NodeSpec[]> {
  const documents = await parsePlainYamlDocuments(text)
  if (!documents.length) throw new InfrastructureImportError('empty')
  if (documents.length !== 1) throw new InfrastructureImportError('format')
  const root = object(documents[0])
  if (!root) throw new InfrastructureImportError('format')

  const components: { base: string; block: Record<string, unknown> }[] = []
  const rootBlock = helmComponent(root)
  if (rootBlock) {
    const image = helmImage(rootBlock)
    const hint = image ? imageDetails(image).hint : undefined
    const override = name(stringValue(ownValue(rootBlock, 'fullnameOverride')), helmNamePattern)
      ?? name(stringValue(ownValue(rootBlock, 'nameOverride')), helmNamePattern)
    const base = override ?? hint ?? 'app'
    components.push({ base, block: rootBlock })
  }
  const nestedParents = new Set(['primary', 'master', 'server', 'worker', 'default'])
  for (const [key, value] of Object.entries(root)) {
    if (helmBlockKeys.has(key) || (rootBlock && nestedParents.has(key))) continue
    const block = helmComponent(value)
    const base = name(key, helmNamePattern)
    if (block && base) components.push({ base, block })
  }
  if (!components.length) throw new InfrastructureImportError('empty')

  const usedServiceNames = new Set<string>()
  const usedDatabaseNames = new Set<string>()
  const kinds = components.map(({ block }) => {
    const image = helmImage(block)
    const data = image ? imageDetails(image).data : undefined
    return data?.kind === 'database'
      ? { kind: 'database' as const, engine: data.engine }
      : { kind: 'service' as const, serviceType: data?.kind === 'service' ? data.serviceType : 'API' as const }
  })
  components.forEach(({ base }, index) => (kinds[index].kind === 'database' ? usedDatabaseNames : usedServiceNames).add(base))

  const store = draftStore()
  for (const [index, { base, block }] of components.entries()) {
    const kind = kinds[index]
    const image = helmImage(block)
    const details = image ? imageDetails(image) : {}
    const containerPorts = helmContainerPorts(block)
    const serviceBlock = helmNested(block, 'service')
    const serviceEnabled = Boolean(serviceBlock && helmBlockEnabled(serviceBlock))
    const servicePorts = serviceBlock && serviceEnabled ? helmServicePorts(serviceBlock) : []
    const hasBase = Boolean(image || containerPorts.length || serviceEnabled)
    const baseKey = `${kind.kind}:${base}`
    if (hasBase) {
      const { node } = store.ensure(kind.kind, base, kind.kind === 'database' ? { engine: kind.engine } : { serviceType: kind.serviceType })
      addUnique(node.ports, [...containerPorts, ...servicePorts], portLimit)
      if (details.hint) addUnique(node.images, [details.hint], imageHintLimit)
      if (image || containerPorts.length) addUnique(node.runtimeTags, ['Workload'], imageHintLimit)
      if (serviceEnabled) addUnique(node.runtimeTags, ['Service'], imageHintLimit)
    }

    const ingress = helmNested(block, 'ingress')
    if (ingress && helmBlockEnabled(ingress) && helmIngressClue(ingress)) {
      const ingressName = suffixedNodeName(base, 'ingress', usedServiceNames)
      const { key, node } = store.ensure('service', ingressName, { serviceType: 'API' })
      addUnique(node.runtimeTags, ['Ingress'], imageHintLimit)
      if (store.nodes.has(baseKey)) store.link(key, baseKey, 'routes')
    }

    const persistence = helmNested(block, 'persistence')
    if (persistence && helmBlockEnabled(persistence)) {
      const existingClaim = name(stringValue(ownValue(persistence, 'existingClaim')), helmNamePattern)
      const pvcName = existingClaim ?? suffixedNodeName(base, 'pvc', usedDatabaseNames)
      const { key, node } = store.ensure('database', pvcName, { engine: 'Other' })
      addUnique(node.runtimeTags, ['PersistentVolumeClaim'], imageHintLimit)
      if (store.nodes.has(baseKey)) store.link(baseKey, key, 'mounts')
    }
  }
  return store.finish()
}

async function detectYamlKind(text: string): Promise<'kubernetes' | 'helm' | 'compose'> {
  try {
    const documents = await parsePlainYamlDocuments(text)
    if (documents.some(isKubernetesDocument)) return 'kubernetes'
    if (documents.length === 1 && isHelmValuesShape(documents[0])) return 'helm'
  } catch {}
  return 'compose'
}

/** Route by the first declaration, so Compose environment entries stay inside YAML. */
export async function parsePastedInfrastructure(text: string, includeDev = false): Promise<Detected> {
  checkSize(text)
  const first = text.split(/\r?\n/).find((line) => /^\s*[^#\s]/.test(line))?.trimStart()
  if (!first) throw new InfrastructureImportError('empty')
  if (/^(?:CREATE\s+(?:(?:GLOBAL|LOCAL)\s+)?(?:(?:TEMPORARY|TEMP|UNLOGGED)\s+)?TABLE|PRAGMA|--|\/\*)/i.test(first) && /\bCREATE\s+(?:(?:GLOBAL|LOCAL)\s+)?(?:(?:TEMPORARY|TEMP|UNLOGGED)\s+)?TABLE\b/i.test(text)) {
    return parseSqlSchema(text)
  }
  if (first.startsWith('{')) return parsePackageJson(text, includeDev)
  if (/^\[+[\w.-]+\]+\s*(?:#|$)/.test(first)) return parsePyprojectToml(text, includeDev)
  if (/^(?:export\s+)?[\w]+\s*=/.test(first)) return parseEnvExample(text)
  if (/^(?:FROM|ARG)\s+[^:\s]/i.test(first)) return parseDockerfile(text)
  const yamlKind = await detectYamlKind(text)
  if (yamlKind === 'kubernetes') return { stack: 'Kubernetes', nodes: await parseKubernetesManifest(text) }
  if (yamlKind === 'helm') return { stack: 'Helm', nodes: await parseHelmValues(text) }
  return { stack: 'Docker Compose', nodes: await parseCompose(text) }
}

export async function readInfrastructureFile(file: File, includeDev = false) {
  if (file.size > infrastructureFileLimit) throw new InfrastructureImportError('file-size')
  const filename = file.name.toLowerCase()
  if (filename.endsWith('.tfstate')) {
    return { stack: 'Terraform', nodes: parseTerraformState(await file.text()), projectName: undefined } as const
  }
  if (/^(?:dockerfile|containerfile)(?:\..+)?$|\.dockerfile$/.test(filename)) return { ...parseDockerfile(await file.text()), projectName: undefined }
  if (/\.ya?ml$/.test(filename)) {
    if (/^values(?:[-.].*)?\.ya?ml$/.test(filename)) {
      return { stack: 'Helm', nodes: await parseHelmValues(await file.text()), projectName: undefined } as const
    }
    const text = await file.text()
    const yamlKind = await detectYamlKind(text)
    if (yamlKind === 'kubernetes') return { stack: 'Kubernetes', nodes: await parseKubernetesManifest(text), projectName: undefined } as const
    if (yamlKind === 'helm') return { stack: 'Helm', nodes: await parseHelmValues(text), projectName: undefined } as const
    return { stack: 'Docker Compose', nodes: await parseCompose(text), projectName: undefined } as const
  }
  if (filename.endsWith('.prisma')) return { ...parsePrismaSchema(await file.text()), projectName: undefined }
  if (/\.[cm]?[jt]s$/.test(filename)) return { ...parseDrizzleSchema(await file.text()), projectName: undefined }
  if (filename.endsWith('.py')) return { ...parseSqlAlchemyModels(await file.text()), projectName: undefined }
  if (filename.endsWith('.sql')) return { ...parseSqlSchema(await file.text()), projectName: undefined }
  if (filename === 'package.json') return parsePackageJson(await file.text(), includeDev)
  if (filename === 'pyproject.toml') return parsePyprojectToml(await file.text(), includeDev)
  if (filename === '.env.example' || filename === '.env.sample' || filename === 'env.example') {
    return parseEnvExample(await file.text())
  }
  throw new InfrastructureImportError('format')
}

export function makeInfrastructureMembers(
  nodes: readonly NodeSpec[], environment: Service['environment'], portsNote = (ports: string) => `Ports: ${ports}`,
  tablesNote = (tables: string) => `Tables: ${tables}`,
  runtimeNote = (tags: string) => `Runtime tags: ${tags}`,
  imagesNote = (images: string) => `Images: ${images}`,
): (Database | Service)[] {
  const members = nodes.map(({ ports, tables, runtimeTags, images, links: _links, ...node }) => {
    const notes = [
      ports?.length ? portsNote(ports.join(', ')) : '',
      images?.length ? imagesNote(images.join(', ')) : '',
      tables?.length ? tablesNote(tables.join(', ')) : '',
      runtimeTags?.length ? runtimeNote(runtimeTags.join(', ')) : '',
    ].filter(Boolean).join('; ')
    return {
      ...node, id: crypto.randomUUID(), notes, environment, status: 'Paused' as const, subscriptionIds: [],
    }
  })
  const ids = new Map<string, string>()
  for (const member of members) {
    const key = `${member.kind}:${member.name}`
    if (!ids.has(key)) ids.set(key, member.id)
  }
  return members.map((member, index) => {
    const links = nodes[index].links ?? []
    const seen = new Set<string>()
    const linkedIds: string[] = []
    const edgeLabels: { targetId: string; label: string }[] = []
    for (const link of links) {
      const targetId = ids.get(`${link.kind}:${link.name}`)
      if (!targetId || targetId === member.id || seen.has(targetId)) continue
      seen.add(targetId)
      linkedIds.push(targetId)
      const label = link.label?.trim()
      if (label && label.length <= edgeLabelLimit && !/[\u0000-\u001f\u007f]/.test(label)) edgeLabels.push({ targetId, label })
    }
    return {
      ...member,
      ...(linkedIds.length ? { linkedIds } : {}),
      ...(edgeLabels.length ? { edgeLabels } : {}),
    }
  })
}

export function makeInfrastructureResources(
  nodes: readonly NodeSpec[], projectName: string, stack: string, environment: Service['environment'],
  portsNote?: (ports: string) => string, tablesNote?: (tables: string) => string, runtimeNote?: (tags: string) => string,
  imagesNote?: (images: string) => string,
): Resource[] {
  const members = makeInfrastructureMembers(nodes, environment, portsNote, tablesNote, runtimeNote, imagesNote)
  const project: Project = {
    kind: 'project', id: crypto.randomUUID(), name: projectName, notes: '', repository: '',
    stack, status: 'Paused', nextSteps: '', subscriptionIds: [],
    databaseIds: members.filter((member) => member.kind === 'database').map(({ id }) => id),
    serviceIds: members.filter((member) => member.kind === 'service').map(({ id }) => id),
  }
  return [project, ...members]
}
