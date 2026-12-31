import { resourceNameLimit, shortTextLimit, type Database, type Project, type Resource, type Service } from './model'

export const infrastructureFileLimit = 1024 * 1024
export const infrastructureNodeLimit = 100
const portLimit = 20
// Table names are saved in the notes, so they have to fit in contextLimit.
const tableTextLimit = 2000

export type NodeSpec = { name: string; ports?: string[]; tables?: string[] } & (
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
  ['mysql', { kind: 'database', name: 'MySQL', engine: 'MySQL' }],
  ['mariadb', { kind: 'database', name: 'MariaDB', engine: 'MariaDB' }],
  ['mongo', { kind: 'database', name: 'MongoDB', engine: 'MongoDB' }],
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
export type DependencyImportOptions = { includeDev?: boolean }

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

/** PEP 503-normalized Python framework and ORM names mapped to allowlisted stack labels. */
const pythonStackPackages = new Map<string, string>([
  ['fastapi', 'FastAPI'], ['django', 'Django'], ['djangorestframework', 'Django REST Framework'],
  ['flask', 'Flask'], ['starlette', 'Starlette'], ['litestar', 'Litestar'], ['sanic', 'Sanic'],
  ['aiohttp', 'aiohttp'], ['tornado', 'Tornado'], ['streamlit', 'Streamlit'], ['gradio', 'Gradio'],
  ['sqlalchemy', 'SQLAlchemy'], ['sqlmodel', 'SQLModel'], ['flask-sqlalchemy', 'SQLAlchemy'],
  ['tortoise-orm', 'Tortoise ORM'], ['peewee', 'Peewee'], ['prisma', 'Prisma'],
])

/** PEP 503-normalized Python database driver and service SDK names mapped to allowlisted nodes. */
const pythonPackageNodes = new Map<string, NodeSpec>([
  ['psycopg', { kind: 'database', name: 'PostgreSQL', engine: 'PostgreSQL' }],
  ['psycopg-binary', { kind: 'database', name: 'PostgreSQL', engine: 'PostgreSQL' }],
  ['psycopg2', { kind: 'database', name: 'PostgreSQL', engine: 'PostgreSQL' }],
  ['psycopg2-binary', { kind: 'database', name: 'PostgreSQL', engine: 'PostgreSQL' }],
  ['asyncpg', { kind: 'database', name: 'PostgreSQL', engine: 'PostgreSQL' }],
  ['pg8000', { kind: 'database', name: 'PostgreSQL', engine: 'PostgreSQL' }],
  ['pymysql', { kind: 'database', name: 'MySQL', engine: 'MySQL' }],
  ['mysqlclient', { kind: 'database', name: 'MySQL', engine: 'MySQL' }],
  ['mysql-connector-python', { kind: 'database', name: 'MySQL', engine: 'MySQL' }],
  ['aiomysql', { kind: 'database', name: 'MySQL', engine: 'MySQL' }],
  ['mariadb', { kind: 'database', name: 'MariaDB', engine: 'MariaDB' }],
  ['pymongo', { kind: 'database', name: 'MongoDB', engine: 'MongoDB' }],
  ['motor', { kind: 'database', name: 'MongoDB', engine: 'MongoDB' }],
  ['mongoengine', { kind: 'database', name: 'MongoDB', engine: 'MongoDB' }],
  ['aiosqlite', { kind: 'database', name: 'SQLite', engine: 'SQLite' }],
  ['supabase', { kind: 'database', name: 'Supabase', engine: 'Supabase' }],
  ['redis', { kind: 'service', name: 'Redis', serviceType: 'Cache' }],
  ['aioredis', { kind: 'service', name: 'Redis', serviceType: 'Cache' }],
  ['django-redis', { kind: 'service', name: 'Redis', serviceType: 'Cache' }],
  ['upstash-redis', { kind: 'service', name: 'Upstash Redis', serviceType: 'Cache' }],
  ['celery', { kind: 'service', name: 'Celery', serviceType: 'Worker' }],
  ['dramatiq', { kind: 'service', name: 'Dramatiq', serviceType: 'Worker' }],
  ['rq', { kind: 'service', name: 'RQ', serviceType: 'Worker' }],
  ['arq', { kind: 'service', name: 'ARQ', serviceType: 'Worker' }],
  ['huey', { kind: 'service', name: 'Huey', serviceType: 'Worker' }],
  ['temporalio', { kind: 'service', name: 'Temporal', serviceType: 'Worker' }],
  ['stripe', { kind: 'service', name: 'Stripe', serviceType: 'API' }],
  ['openai', { kind: 'service', name: 'OpenAI', serviceType: 'API' }],
  ['anthropic', { kind: 'service', name: 'Anthropic', serviceType: 'API' }],
  ['sentry-sdk', { kind: 'service', name: 'Sentry', serviceType: 'API' }],
  ['resend', { kind: 'service', name: 'Resend', serviceType: 'API' }],
  ['sendgrid', { kind: 'service', name: 'SendGrid', serviceType: 'API' }],
  ['twilio', { kind: 'service', name: 'Twilio', serviceType: 'API' }],
  ['firebase-admin', { kind: 'service', name: 'Firebase', serviceType: 'API' }],
  ['boto3', { kind: 'service', name: 'AWS', serviceType: 'API' }],
  ['aioboto3', { kind: 'service', name: 'AWS', serviceType: 'API' }],
  ['clerk-backend-api', { kind: 'service', name: 'Clerk', serviceType: 'API' }],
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
function stackLabel(labels: string[], fallback = 'Node.js'): string {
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
  return kept.length ? `${kept.join(' + ')}${suffix}` : fallback
}

/** Read dependency names only; scripts, versions and registry URLs are never copied. Dev dependencies are excluded unless opted in. */
export function parsePackageJson(text: string, options?: DependencyImportOptions): Detected {
  checkSize(text)
  let parsed: unknown
  try { parsed = JSON.parse(text) } catch { throw new InfrastructureImportError('syntax') }
  const pkg = object(parsed)
  if (!pkg) throw new InfrastructureImportError('format')
  const includeDev = options?.includeDev ?? false
  const hasDependencyGroup = ['dependencies', 'devDependencies', 'peerDependencies', 'optionalDependencies']
    .some((field) => Object.hasOwn(pkg, field) && object(pkg[field]) !== undefined)
  const fields = includeDev ? ['dependencies', 'peerDependencies', 'devDependencies'] : ['dependencies', 'peerDependencies']
  const deps = new Set<string>()
  for (const field of fields) {
    const group = Object.hasOwn(pkg, field) ? object(pkg[field]) : undefined
    if (group) for (const dep of Object.keys(group)) deps.add(dep)
  }
  const hasName = Object.hasOwn(pkg, 'name') && typeof pkg.name === 'string'
  if (!hasDependencyGroup && !hasName) throw new InfrastructureImportError('format')
  const stack = [...deps].map((dep) => stackPackages.get(dep)).filter((label) => label !== undefined)
  const nodes = dedupe([...deps].map((dep) => packageNodes.get(dep)).filter((node) => node !== undefined))
  if (nodes.length > infrastructureNodeLimit) throw new InfrastructureImportError('node-limit')
  if (!stack.length && !nodes.length) throw new InfrastructureImportError('empty')
  const rawName = hasName ? (pkg.name as string).replace(/^@[^/]+\//, '') : ''
  const projectName = name(rawName, /^[a-zA-Z0-9][a-zA-Z0-9._-]*$/)
  return { stack: stack.length ? stackLabel(stack, 'Node.js') : 'Node.js', nodes, projectName }
}

type TomlTable = Map<string, TomlValue>
type TomlValue = string | boolean | null | TomlValue[] | TomlTable

const maxTomlDepth = 16
const tomlInt = /^(?:[+-]?(?:0|[1-9](?:_?\d)*)|0x[0-9a-fA-F](?:_?[0-9a-fA-F])*|0o[0-7](?:_?[0-7])*|0b[01](?:_?[01])*)$/
const tomlFloat = /^(?:[+-]?(?:inf|nan)|[+-]?(?:0|[1-9](?:_?\d)*)(?:\.\d(?:_?\d)*(?:[eE][+-]?\d(?:_?\d)*)?|[eE][+-]?\d(?:_?\d)*))$/
const tomlDateTime = /^(?:\d{4}-\d{2}-\d{2}(?:[Tt ]\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:[Zz]|[+-]\d{2}:\d{2})?)?|\d{2}:\d{2}:\d{2}(?:\.\d+)?)$/
const devGroupName = /^(?:dev(?:el(?:opment)?)?|test(?:s|ing)?|lint(?:ing)?|format|fmt|style|type(?:s|ing|check(?:ing)?|-check(?:ing)?)?|doc(?:s|umentation)?|ci|qa|checks?|debug|build|cov(?:erage)?|bench(?:marks?)?|tools?|tooling)(?:[-_].+)?$/i

function isDisallowedTomlControl(code: number): boolean {
  return (code < 0x20 && code !== 0x09) || code === 0x7f
}

/**
 * Conservative TOML 1.0 parser backed by Maps (never plain objects) so
 * inherited Object properties cannot collide with keys and sections inside
 * comments or multiline strings cannot leak across table boundaries.
 */
function parseTomlDocument(text: string): TomlTable {
  let index = text.charCodeAt(0) === 0xfeff ? 1 : 0
  const length = text.length
  const root: TomlTable = new Map()
  const explicitTables = new WeakSet<TomlTable>()
  const dottedTables = new WeakSet<TomlTable>()
  const sealedTables = new WeakSet<TomlTable>()
  const arrayTables = new WeakSet<TomlValue[]>()
  let currentTable = root

  const syntax: () => never = () => { throw new InfrastructureImportError('syntax') }

  function skipInlineSpace() {
    while (index < length && (text[index] === ' ' || text[index] === '\t')) index++
  }

  function skipComment() {
    if (text[index] !== '#') return
    index++
    while (index < length && text[index] !== '\n' && text[index] !== '\r') {
      if (isDisallowedTomlControl(text.charCodeAt(index))) syntax()
      index++
    }
  }

  function consumeNewline(): boolean {
    if (text[index] === '\r') {
      if (text[index + 1] !== '\n') syntax()
      index += 2
      return true
    }
    if (text[index] === '\n') {
      index++
      return true
    }
    return false
  }

  function skipLineEndingOrEof() {
    skipInlineSpace()
    skipComment()
    if (index < length && !consumeNewline()) syntax()
  }

  function skipWhitespaceAndComments() {
    while (index < length) {
      skipInlineSpace()
      if (text[index] === '#') { skipComment(); continue }
      if (!consumeNewline()) break
    }
  }

  function readUnicodeEscape(digits: number): string {
    const hex = text.slice(index, index + digits)
    if (hex.length !== digits || !/^[0-9a-fA-F]+$/.test(hex)) syntax()
    const code = Number.parseInt(hex, 16)
    if (code > 0x10ffff || (code >= 0xd800 && code <= 0xdfff)) syntax()
    index += digits
    return String.fromCodePoint(code)
  }

  function readEscape(): string {
    if (index >= length) syntax()
    const ch = text[index++]
    switch (ch) {
      case 'b': return '\b'
      case 't': return '\t'
      case 'n': return '\n'
      case 'f': return '\f'
      case 'r': return '\r'
      case '"': return '"'
      case '\\': return '\\'
      case 'u': return readUnicodeEscape(4)
      case 'U': return readUnicodeEscape(8)
      default: return syntax()
    }
  }

  function readBasicString(): string {
    index++ // opening "
    let out = ''
    while (index < length) {
      const ch = text[index]
      if (ch === '"') { index++; return out }
      if (ch === '\n' || ch === '\r') syntax()
      if (ch === '\\') { index++; out += readEscape(); continue }
      if (isDisallowedTomlControl(text.charCodeAt(index))) syntax()
      out += ch
      index++
    }
    return syntax()
  }

  function readMultilineBasicString(): string {
    index += 3 // opening """
    consumeNewline()
    let out = ''
    while (index < length) {
      if (text.startsWith('"""', index)) {
        let quotes = 0
        while (text[index + quotes] === '"') quotes++
        if (quotes > 5) syntax()
        out += '"'.repeat(quotes - 3)
        index += quotes
        return out
      }
      const ch = text[index]
      if (ch === '\\') {
        index++
        let probe = index
        while (probe < length && (text[probe] === ' ' || text[probe] === '\t')) probe++
        if (text[probe] === '\n' || (text[probe] === '\r' && text[probe + 1] === '\n')) {
          index = probe
          while (index < length && (text[index] === ' ' || text[index] === '\t' || text[index] === '\n' || text[index] === '\r')) {
            if (text[index] === '\r' && text[index + 1] !== '\n') syntax()
            index++
          }
          continue
        }
        out += readEscape()
        continue
      }
      if (ch === '\r') {
        if (text[index + 1] !== '\n') syntax()
        out += '\n'
        index += 2
        continue
      }
      if (ch === '\n') { out += '\n'; index++; continue }
      if (isDisallowedTomlControl(text.charCodeAt(index))) syntax()
      out += ch
      index++
    }
    return syntax()
  }

  function readLiteralString(): string {
    index++ // opening '
    let out = ''
    while (index < length) {
      const ch = text[index]
      if (ch === "'") { index++; return out }
      if (ch === '\n' || ch === '\r') syntax()
      if (isDisallowedTomlControl(text.charCodeAt(index))) syntax()
      out += ch
      index++
    }
    return syntax()
  }

  function readMultilineLiteralString(): string {
    index += 3 // opening '''
    consumeNewline()
    let out = ''
    while (index < length) {
      if (text.startsWith("'''", index)) {
        let quotes = 0
        while (text[index + quotes] === "'") quotes++
        if (quotes > 5) syntax()
        out += "'".repeat(quotes - 3)
        index += quotes
        return out
      }
      const ch = text[index]
      if (ch === '\r') {
        if (text[index + 1] !== '\n') syntax()
        out += '\n'
        index += 2
        continue
      }
      if (ch === '\n') { out += '\n'; index++; continue }
      if (isDisallowedTomlControl(text.charCodeAt(index))) syntax()
      out += ch
      index++
    }
    return syntax()
  }

  function readKey(): string {
    if (index >= length) syntax()
    if (text.startsWith('"""', index) || text.startsWith("'''", index)) syntax()
    if (text[index] === '"') return readBasicString()
    if (text[index] === "'") return readLiteralString()
    const start = index
    while (index < length && /[A-Za-z0-9_-]/.test(text[index])) index++
    if (index === start) syntax()
    return text.slice(start, index)
  }

  function readKeyPath(): string[] {
    const keys = [readKey()]
    while (true) {
      skipInlineSpace()
      if (text[index] !== '.') break
      index++
      skipInlineSpace()
      keys.push(readKey())
    }
    return keys
  }

  function assignKeyPath(target: TomlTable, keys: string[], value: TomlValue) {
    let table = target
    for (let i = 0; i < keys.length - 1; i++) {
      const key = keys[i]
      const existing = table.get(key)
      if (existing === undefined) {
        const next: TomlTable = new Map()
        dottedTables.add(next)
        table.set(key, next)
        table = next
      } else if (existing instanceof Map && !sealedTables.has(existing) && !explicitTables.has(existing)) {
        table = existing
      } else {
        syntax()
      }
    }
    const last = keys[keys.length - 1]
    if (table.has(last)) syntax()
    table.set(last, value)
  }

  function resolveHeader(keys: string[], isArrayTable: boolean): TomlTable {
    let table = root
    for (let i = 0; i < keys.length - 1; i++) {
      const key = keys[i]
      const existing = table.get(key)
      if (existing === undefined) {
        const next: TomlTable = new Map()
        table.set(key, next)
        table = next
      } else if (existing instanceof Map && !sealedTables.has(existing)) {
        table = existing
      } else if (Array.isArray(existing) && arrayTables.has(existing) && existing.length > 0) {
        const lastEntry = existing[existing.length - 1]
        if (!(lastEntry instanceof Map)) syntax()
        table = lastEntry
      } else {
        syntax()
      }
    }
    const last = keys[keys.length - 1]
    const existing = table.get(last)
    if (isArrayTable) {
      let arr: TomlValue[]
      if (existing === undefined) {
        arr = []
        arrayTables.add(arr)
        table.set(last, arr)
      } else if (Array.isArray(existing) && arrayTables.has(existing)) {
        arr = existing
      } else {
        return syntax()
      }
      const entry: TomlTable = new Map()
      arr.push(entry)
      return entry
    }
    if (existing === undefined) {
      const next: TomlTable = new Map()
      explicitTables.add(next)
      table.set(last, next)
      return next
    }
    if (existing instanceof Map && !explicitTables.has(existing) && !dottedTables.has(existing) && !sealedTables.has(existing)) {
      explicitTables.add(existing)
      return existing
    }
    return syntax()
  }

  function readArray(depth: number): TomlValue[] {
    if (depth > maxTomlDepth) syntax()
    index++ // opening [
    const items: TomlValue[] = []
    skipWhitespaceAndComments()
    while (index < length && text[index] !== ']') {
      items.push(readValue(depth + 1))
      skipWhitespaceAndComments()
      if (text[index] === ',') {
        index++
        skipWhitespaceAndComments()
      } else if (text[index] !== ']') {
        syntax()
      }
    }
    if (text[index] !== ']') syntax()
    index++
    return items
  }

  function readInlineTable(depth: number): TomlTable {
    if (depth > maxTomlDepth) syntax()
    index++ // opening {
    const table: TomlTable = new Map()
    skipInlineSpace()
    if (text[index] !== '}') {
      while (true) {
        skipInlineSpace()
        const keys = readKeyPath()
        skipInlineSpace()
        if (text[index] !== '=') syntax()
        index++
        skipInlineSpace()
        const value = readValue(depth + 1)
        assignKeyPath(table, keys, value)
        skipInlineSpace()
        if (text[index] === ',') {
          index++
          skipInlineSpace()
        } else if (text[index] === '}') {
          break
        } else {
          syntax()
        }
      }
    }
    if (text[index] !== '}') syntax()
    index++
    sealedTables.add(table)
    return table
  }

  function readBareScalar(): boolean | null {
    const start = index
    while (index < length) {
      const ch = text[index]
      if (ch === ',' || ch === ']' || ch === '}' || ch === '#' || ch === '\r' || ch === '\n') break
      index++
    }
    let end = index
    while (end > start && (text[end - 1] === ' ' || text[end - 1] === '\t')) end--
    const raw = text.slice(start, end)
    if (!raw) syntax()
    if (raw === 'true') return true
    if (raw === 'false') return false
    if (tomlInt.test(raw) || tomlFloat.test(raw) || tomlDateTime.test(raw)) return null
    return syntax()
  }

  function readValue(depth: number): TomlValue {
    if (index >= length) syntax()
    const ch = text[index]
    if (ch === '"') return text.startsWith('"""', index) ? readMultilineBasicString() : readBasicString()
    if (ch === "'") return text.startsWith("'''", index) ? readMultilineLiteralString() : readLiteralString()
    if (ch === '[') return readArray(depth)
    if (ch === '{') return readInlineTable(depth)
    return readBareScalar()
  }

  while (index < length) {
    skipWhitespaceAndComments()
    if (index >= length) break
    if (text[index] === '[') {
      const isArrayTable = text[index + 1] === '['
      index += isArrayTable ? 2 : 1
      skipInlineSpace()
      const keys = readKeyPath()
      skipInlineSpace()
      if (isArrayTable) {
        if (text[index] !== ']' || text[index + 1] !== ']') syntax()
        index += 2
      } else {
        if (text[index] !== ']') syntax()
        index++
      }
      currentTable = resolveHeader(keys, isArrayTable)
      skipLineEndingOrEof()
      continue
    }
    const keys = readKeyPath()
    skipInlineSpace()
    if (text[index] !== '=') syntax()
    index++
    skipInlineSpace()
    const value = readValue(0)
    assignKeyPath(currentTable, keys, value)
    skipLineEndingOrEof()
  }

  return root
}

function tomlTable(value: TomlValue | undefined): TomlTable | undefined {
  return value instanceof Map ? value : undefined
}

function tomlPath(root: TomlTable, ...keys: string[]): TomlValue | undefined {
  let current: TomlValue | undefined = root
  for (const key of keys) {
    if (!(current instanceof Map)) return undefined
    current = current.get(key)
  }
  return current
}

function normalizePythonPackage(raw: string): string {
  return raw.toLowerCase().replace(/[-_.]+/g, '-')
}

function isAsciiAlnum(code: number): boolean {
  return (code >= 0x30 && code <= 0x39) || (code >= 0x41 && code <= 0x5a) || (code >= 0x61 && code <= 0x7a)
}

function isPythonNameChar(code: number): boolean {
  return isAsciiAlnum(code) || code === 0x2d || code === 0x2e || code === 0x5f
}

/**
 * Extract only the PEP 503-normalized package name from a PEP 508 dependency
 * specifier (`name[extras] >= 1.0 ; marker` or `name @ url`) in a single
 * deterministic linear pass. Extras, constraints, URLs and markers are never
 * copied into output.
 */
function parsePythonDependencyName(spec: string): string | undefined {
  const trimmed = spec.trim()
  if (!trimmed || trimmed.includes('\n') || trimmed.includes('\r')) return undefined
  const length = trimmed.length
  let index = 0
  if (!isAsciiAlnum(trimmed.charCodeAt(index))) return undefined
  while (index < length && isPythonNameChar(trimmed.charCodeAt(index))) index++
  if (!isAsciiAlnum(trimmed.charCodeAt(index - 1))) return undefined
  const rawName = trimmed.slice(0, index)

  const skipSpace = () => {
    while (index < length && (trimmed[index] === ' ' || trimmed[index] === '\t')) index++
  }

  skipSpace()
  if (trimmed[index] === '[') {
    index++
    skipSpace()
    if (trimmed[index] !== ']') {
      while (true) {
        if (index >= length || !isAsciiAlnum(trimmed.charCodeAt(index))) return undefined
        while (index < length && isPythonNameChar(trimmed.charCodeAt(index))) index++
        if (!isAsciiAlnum(trimmed.charCodeAt(index - 1))) return undefined
        skipSpace()
        if (trimmed[index] === ',') {
          index++
          skipSpace()
        } else if (trimmed[index] === ']') {
          break
        } else {
          return undefined
        }
      }
    }
    index++
    skipSpace()
  }

  if (index === length) return normalizePythonPackage(rawName)
  const next = trimmed[index]
  if (next === ';' || next === '@' || next === '(' || next === '<' || next === '>') {
    return normalizePythonPackage(rawName)
  }
  if ((next === '=' || next === '~' || next === '!') && trimmed[index + 1] === '=') {
    return normalizePythonPackage(rawName)
  }
  return undefined
}

/** Read dependency names only from pyproject.toml; scripts, URLs, credentials and arbitrary strings are never copied. Dev groups are excluded unless opted in. */
export function parsePyprojectToml(text: string, options?: DependencyImportOptions): Detected {
  checkSize(text)
  const root = parseTomlDocument(text)
  const projectRaw = root.get('project')
  const dependencyGroupsRaw = root.get('dependency-groups')
  const buildSystemRaw = root.get('build-system')
  const toolRaw = root.get('tool')

  if (projectRaw !== undefined && !tomlTable(projectRaw)) throw new InfrastructureImportError('format')
  if (dependencyGroupsRaw !== undefined && !tomlTable(dependencyGroupsRaw)) throw new InfrastructureImportError('format')
  if (buildSystemRaw !== undefined && !tomlTable(buildSystemRaw)) throw new InfrastructureImportError('format')
  if (toolRaw !== undefined && !tomlTable(toolRaw)) throw new InfrastructureImportError('format')

  const project = tomlTable(projectRaw)
  const dependencyGroups = tomlTable(dependencyGroupsRaw)
  const buildSystem = tomlTable(buildSystemRaw)
  const tool = tomlTable(toolRaw)
  const poetry = tomlTable(tool?.get('poetry'))
  const uv = tomlTable(tool?.get('uv'))
  const pdm = tomlTable(tool?.get('pdm'))

  if (!project && !dependencyGroups && !buildSystem && !tool) {
    throw new InfrastructureImportError('format')
  }
  if (project?.has('dependencies') && !Array.isArray(project.get('dependencies'))) {
    throw new InfrastructureImportError('format')
  }
  if (project?.has('optional-dependencies') && !tomlTable(project.get('optional-dependencies'))) {
    throw new InfrastructureImportError('format')
  }

  const includeDev = options?.includeDev ?? false
  const deps = new Set<string>()

  const addSpecArray = (value: TomlValue | undefined) => {
    if (!Array.isArray(value)) return
    for (const item of value) {
      if (typeof item !== 'string') continue
      const dep = parsePythonDependencyName(item)
      if (dep) deps.add(dep)
    }
  }

  const addPoetryTable = (table: TomlTable | undefined, includeOptional: boolean) => {
    if (!table) return
    for (const [key, value] of table) {
      const dep = normalizePythonPackage(key)
      if (!dep || dep === 'python') continue
      if (!includeOptional && value instanceof Map && value.get('optional') === true) continue
      deps.add(dep)
    }
  }

  addSpecArray(project?.get('dependencies'))
  addPoetryTable(tomlTable(poetry?.get('dependencies')), false)
  addPoetryTable(tomlTable(tomlPath(root, 'tool', 'poetry', 'group', 'main', 'dependencies')), false)

  if (includeDev) {
    if (dependencyGroups) {
      for (const [, group] of dependencyGroups) addSpecArray(group)
    }
    const optionalDeps = tomlTable(project?.get('optional-dependencies'))
    if (optionalDeps) {
      for (const [groupName, group] of optionalDeps) {
        if (devGroupName.test(groupName)) addSpecArray(group)
      }
    }
    addPoetryTable(tomlTable(poetry?.get('dev-dependencies')), true)
    const poetryGroups = tomlTable(poetry?.get('group'))
    if (poetryGroups) {
      for (const [groupName, groupEntry] of poetryGroups) {
        if (groupName === 'main' || !devGroupName.test(groupName)) continue
        addPoetryTable(tomlTable(tomlTable(groupEntry)?.get('dependencies')), true)
      }
    }
    addSpecArray(uv?.get('dev-dependencies'))
    const pdmDev = tomlTable(pdm?.get('dev-dependencies'))
    if (pdmDev) {
      for (const [, group] of pdmDev) addSpecArray(group)
    }
  }

  const stack = [...deps].map((dep) => pythonStackPackages.get(dep)).filter((label) => label !== undefined)
  const nodes = dedupe([...deps].map((dep) => pythonPackageNodes.get(dep)).filter((node) => node !== undefined))
  if (nodes.length > infrastructureNodeLimit) throw new InfrastructureImportError('node-limit')
  if (!stack.length && !nodes.length) throw new InfrastructureImportError('empty')
  const rawName = typeof project?.get('name') === 'string'
    ? project.get('name') as string
    : typeof poetry?.get('name') === 'string'
      ? poetry.get('name') as string
      : ''
  const projectName = name(rawName, /^[a-zA-Z0-9][a-zA-Z0-9._-]*$/)
  return { stack: stack.length ? stackLabel(stack, 'Python') : 'Python', nodes, projectName }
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

function isJsWhitespace(text: string, pos: number): boolean {
  const code = text.charCodeAt(pos)
  if (code < 0xa0) return code === 0x20 || (code >= 0x09 && code <= 0x0d)
  return /\s/.test(text[pos])
}

function firstDeclarationLine(text: string): string | undefined {
  let start = 0
  while (start < text.length) {
    const newline = text.indexOf('\n', start)
    const end = newline === -1 ? text.length : newline
    let pos = start
    while (pos < end && isJsWhitespace(text, pos)) pos++
    if (pos < end && text[pos] !== '#') return text.slice(pos, end)
    if (newline === -1) break
    start = newline + 1
  }
  return undefined
}

function isPyprojectFirstLine(line: string): boolean {
  return line.startsWith('[') || /^(?:project|dependency-groups|tool|build-system)\s*\./.test(line)
}

export function supportsDevDependencyToggle(filename: string): boolean {
  const lower = filename.toLowerCase()
  return lower === 'package.json' || lower === 'pyproject.toml'
}

export function isPastedDependencyManifest(text: string): boolean {
  const first = firstDeclarationLine(text)
  return Boolean(first && (first.startsWith('{') || isPyprojectFirstLine(first)))
}

/** Route by the first declaration, so Compose environment entries stay inside YAML. */
export async function parsePastedInfrastructure(text: string, options?: DependencyImportOptions): Promise<Detected> {
  checkSize(text)
  const first = firstDeclarationLine(text)
  if (!first) throw new InfrastructureImportError('empty')
  if (first.startsWith('{')) return parsePackageJson(text, options)
  if (isPyprojectFirstLine(first)) return parsePyprojectToml(text, options)
  if (/^(?:export\s+)?[\w]+\s*=/.test(first)) return parseEnvExample(text)
  if (/^(?:FROM|ARG)\s+[^:\s]/i.test(first)) return parseDockerfile(text)
  return { stack: 'Docker Compose', nodes: await parseCompose(text) }
}

export async function readInfrastructureFile(file: File, options?: DependencyImportOptions) {
  if (file.size > infrastructureFileLimit) throw new InfrastructureImportError('file-size')
  const filename = file.name.toLowerCase()
  if (filename.endsWith('.tfstate')) {
    return { stack: 'Terraform', nodes: parseTerraformState(await file.text()), projectName: undefined } as const
  }
  if (/^(?:dockerfile|containerfile)(?:\..+)?$|\.dockerfile$/.test(filename)) return { ...parseDockerfile(await file.text()), projectName: undefined }
  if (/\.ya?ml$/.test(filename)) {
    return { stack: 'Docker Compose', nodes: await parseCompose(await file.text()), projectName: undefined } as const
  }
  if (filename.endsWith('.prisma')) return { ...parsePrismaSchema(await file.text()), projectName: undefined }
  if (/\.[cm]?[jt]s$/.test(filename)) return { ...parseDrizzleSchema(await file.text()), projectName: undefined }
  if (filename.endsWith('.py')) return { ...parseSqlAlchemyModels(await file.text()), projectName: undefined }
  if (filename === 'package.json') return parsePackageJson(await file.text(), options)
  if (filename === 'pyproject.toml') return parsePyprojectToml(await file.text(), options)
  if (filename === '.env.example' || filename === '.env.sample' || filename === 'env.example') {
    return parseEnvExample(await file.text())
  }
  throw new InfrastructureImportError('format')
}

export function makeInfrastructureMembers(
  nodes: readonly NodeSpec[], environment: Service['environment'], portsNote = (ports: string) => `Ports: ${ports}`,
  tablesNote = (tables: string) => `Tables: ${tables}`,
): (Database | Service)[] {
  return nodes.map(({ ports, tables, ...node }) => ({
    ...node, id: crypto.randomUUID(), notes: ports ? portsNote(ports.join(', ')) : tables ? tablesNote(tables.join(', ')) : '', environment, status: 'Paused', subscriptionIds: [],
  }))
}

export function makeInfrastructureResources(
  nodes: readonly NodeSpec[], projectName: string, stack: string, environment: Service['environment'],
  portsNote?: (ports: string) => string, tablesNote?: (tables: string) => string,
): Resource[] {
  const members = makeInfrastructureMembers(nodes, environment, portsNote, tablesNote)
  const project: Project = {
    kind: 'project', id: crypto.randomUUID(), name: projectName, notes: '', repository: '',
    stack, status: 'Paused', nextSteps: '', subscriptionIds: [],
    databaseIds: members.filter((member) => member.kind === 'database').map(({ id }) => id),
    serviceIds: members.filter((member) => member.kind === 'service').map(({ id }) => id),
  }
  return [project, ...members]
}
