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
  upstreams?: string[]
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

/** Return the index after the string opened at `start`. A `"` inside `${…}` or `%{…}` does not close it; `$${` and `%%{` are literal. A newline ends the innermost string, and the end of text ends the scan. Iterative, so nesting depth cannot overflow the stack. */
function skipHclString(text: string, start: number): number {
  // One entry per open context: -1 is a string, any other value counts the unclosed `{` of an interpolation.
  const stack = [-1]
  let i = start + 1
  while (i < text.length) {
    const top = stack.length - 1
    const char = text[i]
    if (stack[top] === -1) {
      if (char === '\\') i += 2
      else if (text.startsWith('$${', i) || text.startsWith('%%{', i)) i += 3
      else if ((char === '$' || char === '%') && text[i + 1] === '{') { stack.push(0); i += 2 }
      else if (char === '"' || char === '\n') {
        stack.pop()
        if (char === '"') i++
        if (!stack.length) return i
      } else i++
    } else if (char === '"') { stack.push(-1); i++ }
    else if (char === '{') { stack[top]++; i++ }
    else if (char === '}') { if (stack[top] === 0) stack.pop(); else stack[top]--; i++ }
    else i++
  }
  return text.length
}

/** Read top-level `resource "type" "label" {` headers only. Bodies, values, comments, strings and heredocs are skipped, never copied. */
export function parseTerraformHcl(text: string): NodeSpec[] {
  if (new TextEncoder().encode(text).byteLength > infrastructureFileLimit) throw new InfrastructureImportError('file-size')
  const header = /resource[ \t]+"([^"\\\n]*)"[ \t]+"([^"\\\n]*)"[ \t]*\{/y
  const heredoc = /<<-?([\p{ID_Start}_][\p{ID_Continue}-]*)[ \t]*\r?\n/uy
  const nodes: NodeSpec[] = []
  const seen = new Set<string>()
  let depth = 0
  for (let i = 0; i < text.length;) {
    const char = text[i]
    heredoc.lastIndex = i
    const opening = char === '<' ? heredoc.exec(text) : null
    if (char === '#' || text.startsWith('//', i)) {
      const end = text.indexOf('\n', i)
      i = end < 0 ? text.length : end
    } else if (text.startsWith('/*', i)) {
      const end = text.indexOf('*/', i + 2)
      i = end < 0 ? text.length : end + 2
    } else if (char === '"') {
      i = skipHclString(text, i)
    } else if (opening) {
      const bodyStart = heredoc.lastIndex
      const tag = opening[1]
      const end = new RegExp(`^[ \\t]*${tag}[ \\t]*\\r?$`, 'm').exec(text.slice(bodyStart))
      i = end ? bodyStart + end.index + end[0].length : text.length
    } else if (char === '{') {
      depth++
      i++
    } else if (char === '}') {
      depth = Math.max(0, depth - 1)
      i++
    } else if (depth === 0 && char === 'r' && !/[\w-]/.test(text[i - 1] ?? '')) {
      header.lastIndex = i
      const match = header.exec(text)
      if (!match) { i++; continue }
      i = header.lastIndex
      depth++
      const label = name(match[2], /^[a-zA-Z0-9][a-zA-Z0-9_-]*$/)
      const spec = label && terraformResource(match[1], label)
      const key = JSON.stringify([match[1], label])
      if (!spec || seen.has(key)) continue
      seen.add(key)
      nodes.push(spec)
      if (nodes.length > infrastructureNodeLimit) throw new InfrastructureImportError('node-limit')
    } else i++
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

/** Read a YAML document without resolving aliases, so only its literal text is inspected. */
async function yamlRoot(text: string): Promise<unknown> {
  checkSize(text)
  const { parseDocument } = await import('yaml')
  let document: ReturnType<typeof parseDocument>
  try { document = parseDocument(text, { version: '1.2', schema: 'core', stringKeys: true }) }
  catch { throw new InfrastructureImportError('syntax') }
  if (document.errors.length) throw new InfrastructureImportError('syntax')
  return document.contents
}

/** Inspect only direct YAML mappings. Aliases, environment, commands, and external includes are never resolved. */
async function composeNodes(root: unknown): Promise<NodeSpec[]> {
  const { isMap, isScalar, isSeq } = await import('yaml')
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

export async function parseCompose(text: string): Promise<NodeSpec[]> {
  return composeNodes(await yamlRoot(text))
}

function deployTarget(label: string): NodeSpec {
  return { kind: 'service', name: label, serviceType: 'API' }
}

/** Known GitHub Actions publishers and the deploy target they reach. */
const workflowActions: [RegExp, string][] = [
  [/^vercel\//, 'Vercel'],
  [/^amondnet\/vercel-action$/, 'Vercel'],
  [/^netlify\//, 'Netlify'],
  [/\/[^/]*netlify[^/]*$/, 'Netlify'],
  [/^superfly\//, 'Fly.io'],
  [/^aws-actions\/|^aws\//, 'AWS'],
  [/^google-github-actions\//, 'Google Cloud'],
  [/^azure\//, 'Azure'],
  [/^cloudflare\//, 'Cloudflare'],
  [/^digitalocean\//, 'DigitalOcean'],
  [/^docker\/(?:build-push-action|login-action)$/, 'Docker Hub'],
  [/^heroku\//, 'Heroku'],
  [/^railwayapp\//, 'Railway'],
  [/^actions\/deploy-pages$|\/github-pages[^/]*$/, 'GitHub Pages'],
  [/^supabase\//, 'Supabase'],
]

/** Literal host names only; expressions and secret references are left out. */
function sshHostName(host: string): string | undefined {
  return name(host.trim(), /^[a-zA-Z0-9][a-zA-Z0-9.-]{0,63}$/)?.toLowerCase()
}

function sshNode(host: string | undefined): NodeSpec {
  return deployTarget(host ? `SSH ${host}` : 'SSH host')
}

/** Registry domains name a target; the image tags and credentials beside them are never copied. */
function registryTargets(value: string): NodeSpec[] {
  const targets: NodeSpec[] = []
  if (/ghcr\.io\//i.test(value)) targets.push(deployTarget('GHCR'))
  if (/(?:docker\.io|registry\.hub\.docker\.com)\//i.test(value)) targets.push(deployTarget('Docker Hub'))
  return targets
}

/** Read `owner/repo[/path]@ref` and map known publishers to their deploy target. */
function actionTargets(uses: string, host?: string): NodeSpec[] {
  const reference = uses.trim().split('@')[0].toLowerCase()
  if (reference.startsWith('./') || reference.startsWith('../')) return []
  const target = workflowActions.find(([pattern]) => pattern.test(reference))?.[1]
  if (target) return [deployTarget(target)]
  // Forks and vendored copies keep the `ssh-action` repository name.
  if (/\/ssh-action$/.test(reference)) return [sshNode(host)]
  return registryTargets(reference)
}

/** Read command text only; expressions, environment values and credentials inside it are ignored. */
function commandTargets(run: string): NodeSpec[] {
  const targets: NodeSpec[] = []
  if (/\bvercel\b/i.test(run)) targets.push(deployTarget('Vercel'))
  if (/\bnetlify\s+deploy\b/i.test(run)) targets.push(deployTarget('Netlify'))
  if (/\bfly(?:ctl)?\s+(?:deploy|launch)\b/i.test(run)) targets.push(deployTarget('Fly.io'))
  if (/\baws\s+(?:s3|sync|cloudfront|ecs|ecr|lambda|amplify|cloudformation|deploy)\b/i.test(run)) targets.push(deployTarget('AWS'))
  if (/\bgcloud\s+run\s+deploy\b|\bgsutil\b/i.test(run)) targets.push(deployTarget('Google Cloud'))
  if (/\baz\s+(?:login|aks|webapp|container|storage)\b/i.test(run)) targets.push(deployTarget('Azure'))
  if (/\bwrangler\s+(?:deploy|publish)\b/i.test(run)) targets.push(deployTarget('Cloudflare'))
  if (/\bdoctl\s+(?:apps|compute)\b/i.test(run)) targets.push(deployTarget('DigitalOcean'))
  if (/\bheroku\s+(?:container|stack|releases)\b/i.test(run)) targets.push(deployTarget('Heroku'))
  if (/\bdocker\s+push\b|\bdocker\s+buildx\s+build\b[^\n]*--push\b/i.test(run) && !/ghcr\.io\//i.test(run)) {
    targets.push(deployTarget('Docker Hub'))
  }
  targets.push(...registryTargets(run))
  for (const [, host] of run.matchAll(/\b(?:ssh|scp|rsync)\b[^\n]*?[\s:](?:[\w.-]+@)?([a-z0-9][a-z0-9.-]*\.[a-z]{2,})/gi)) {
    const label = sshHostName(host)
    if (label) targets.push(sshNode(label))
  }
  return targets
}

/**
 * Map the deploy targets of a GitHub Actions workflow. Only job step action names,
 * `with` registry values and `run` commands are read: environment variables,
 * secrets, expressions and any other configuration stay out of the import.
 */
async function workflowNodes(root: unknown): Promise<Detected> {
  const { isMap, isScalar, isSeq } = await import('yaml')
  if (!isMap(root)) throw new InfrastructureImportError('format')
  const jobs = root.get('jobs', true)
  if (!isMap(jobs)) throw new InfrastructureImportError('format')
  const nodes: NodeSpec[] = []
  const names = new Set<string>()
  const add = (spec: NodeSpec) => {
    if (names.has(spec.name)) return
    names.add(spec.name)
    nodes.push(spec)
    if (nodes.length > infrastructureNodeLimit) throw new InfrastructureImportError('node-limit')
  }
  for (const { value: job } of jobs.items) {
    if (!isMap(job)) continue
    const steps = job.get('steps', true)
    if (!isSeq(steps)) continue
    for (const step of steps.items) {
      if (!isMap(step)) continue
      const inputs = step.get('with', true)
      const host = isMap(inputs) && typeof inputs.get('host') === 'string' ? sshHostName(String(inputs.get('host'))) : undefined
      const uses = step.get('uses')
      if (typeof uses === 'string') for (const spec of actionTargets(uses, host)) add(spec)
      if (isMap(inputs)) {
        for (const { value } of inputs.items) {
          // Values stay as YAML nodes here, so registry domains are read from scalars only.
          if (isScalar(value)) for (const spec of registryTargets(String(value.value))) add(spec)
        }
      }
      const run = step.get('run')
      if (typeof run === 'string') for (const spec of commandTargets(run)) add(spec)
    }
  }
  if (!nodes.length) throw new InfrastructureImportError('empty')
  return { stack: 'GitHub Actions', nodes }
}

/** Read action names, registry domains and commands only; tokens, environment and secrets are never copied. */
export async function parseGitHubWorkflow(text: string): Promise<Detected> {
  return workflowNodes(await yamlRoot(text))
}

/** Route YAML by its top-level shape: `jobs` is a GitHub Actions workflow, `services` is Compose. */
async function parseYamlInfrastructure(text: string): Promise<Detected> {
  const { isMap } = await import('yaml')
  const root = await yamlRoot(text)
  const workflow = isMap(root) && isMap(root.get('jobs', true)) && !isMap(root.get('services', true))
  return workflow ? workflowNodes(root) : { stack: 'Docker Compose', nodes: await composeNodes(root) }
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
  const arrayPattern = /\[\s*(?:\0\d+\0\s*(?:,\s*\0\d+\0\s*)*(?:,\s*)?)?\][ \t]*\r?$/my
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
    const assignments = runtime ? /^[ \t]*dependencies[ \t]*=[ \t]*/gm : /^[ \t]*(?:dev|test|lint)[ \t]*=[ \t]*/gm
    while (assignments.exec(body)) {
      arrayPattern.lastIndex = assignments.lastIndex
      const array = arrayPattern.exec(body)
      if (!array) throw new InfrastructureImportError('format')
      for (const [, index] of array[0].matchAll(/\0(\d+)\0/g)) {
        const dep = /^\s*([a-z\d][a-z\d._-]*)\s*(?=$|[\[<>=!~;@ (])/i.exec(strings[Number(index)])?.[1].toLowerCase()
        if (dep && (pythonPackages.has(dep) || (includeDev && pythonTools.has(dep)))) dependencies.add(dep)
      }
      if (runtime) break
      assignments.lastIndex = arrayPattern.lastIndex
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

/** Process categories of a Procfile or supervisord program, mapped onto the workspace service types. */
type ProcessCategory = 'web' | 'worker' | 'scheduler'

const processKeywords: [ProcessCategory, RegExp][] = [
  ['web', /^(?:web|www|http|httpd|server|app|api|frontend|puma|unicorn|gunicorn|uwsgi)$/],
  ['scheduler', /^(?:sched|scheduler|cron|cronjob|clock|beat|timer|periodic)$/],
  ['worker', /^(?:worker|workers|queue|queues|job|jobs|sidekiq|resque|celery|consumer|processor|background|async|task|tasks)$/],
]

/** Classify a process by its name first and its command words second. Unknown processes stay a generic service. */
function processCategory(processName: string, command: string): ProcessCategory | undefined {
  const words = [processName, command].flatMap((value) => value.toLowerCase().split(/[^a-z0-9]+/))
  for (const word of words) {
    const category = processKeywords.find(([, pattern]) => pattern.test(word))?.[0]
    if (category) return category
  }
  return undefined
}

/**
 * Leading words of a command without paths, flags, quotes or variables, so the
 * preview can tell what a process runs without copying arguments or secrets.
 */
function commandSummary(command: string): string | undefined {
  const words: string[] = []
  for (const token of command.trim().split(/\s+/)) {
    if (words.length >= 3 || token.startsWith('-') || !/^[\w.@%+./][\w.@%+./-]*$/.test(token)) break
    const base = token.split('/').filter((part) => part && part !== '.' && part !== '..').at(-1)
    if (!base) break
    words.push(base)
  }
  return words.length ? words.join(' ') : undefined
}

function processNode(processName: string, command: string): NodeSpec {
  const category = processCategory(processName, command)
  const summary = commandSummary(command)
  const runtimeTags = [category && `process:${category}`, summary && `command:${summary}`].filter((tag) => tag !== undefined)
  const serviceType = category === 'worker' || category === 'scheduler' ? 'Worker' : 'API'
  return { kind: 'service', name: processName, serviceType, ...(runtimeTags.length ? { runtimeTags } : {}) }
}

/** Read `process: command` lines. Commands are summarized, so their arguments are never copied. */
export function parseProcfile(text: string): Detected {
  checkSize(text)
  const nodes: NodeSpec[] = []
  const seen = new Set<string>()
  for (const line of text.split(/\r?\n/)) {
    if (/^\s*(?:#|$)/.test(line)) continue
    const [, rawName, command = ''] = /^([A-Za-z0-9][A-Za-z0-9_-]*)\s*:(.*)$/.exec(line) ?? []
    const processName = name(rawName, /^[a-zA-Z0-9][a-zA-Z0-9_-]*$/)
    if (!processName || seen.has(processName)) continue
    seen.add(processName)
    nodes.push(processNode(processName, command.trim()))
    if (nodes.length > infrastructureNodeLimit) throw new InfrastructureImportError('node-limit')
  }
  if (!nodes.length) throw new InfrastructureImportError('empty')
  return { stack: 'Procfile', nodes }
}

/** Read `[program:name]` sections and summarized `command` values; other options are ignored. */
export function parseSupervisord(text: string): Detected {
  checkSize(text)
  const programs = new Map<string, string>()
  let current: string | undefined
  for (const line of text.split(/\r?\n/)) {
    if (/^\s*(?:[;#]|$)/.test(line)) continue
    const section = /^\s*\[([^\]\r\n]*)\]\s*(?:[;#].*)?$/.exec(line)
    if (section) {
      const rawName = /^program\s*:\s*(.*)$/i.exec(section[1].trim())?.[1].trim()
      current = name(rawName, /^[a-zA-Z0-9][a-zA-Z0-9._-]*$/)
      if (current !== undefined && !programs.has(current)) programs.set(current, '')
      continue
    }
    if (current === undefined || programs.get(current)) continue
    const setting = /^\s*command\s*=\s*(.*)$/i.exec(line)
    if (setting) programs.set(current, setting[1])
  }
  if (!programs.size) throw new InfrastructureImportError('empty')
  if (programs.size > infrastructureNodeLimit) throw new InfrastructureImportError('node-limit')
  return { stack: 'Supervisord', nodes: [...programs].map(([processName, command]) => processNode(processName, command)) }
}

/** One configuration statement: its words plus the statements of a `{ … }` block, when present. */
type Directive = { words: string[]; block?: Directive[] }

/** Split proxy configuration into statements. Comments never become directives and quotes are stripped. */
function directives(text: string, newlineTerminated: boolean): Directive[] {
  const tokens = /#[^\n]*|"(?:\\[^\n]|[^"\\\n])*"|'[^'\n]*'|`[^`]*`|\r?\n|[{};]|[^\s{};]+/g
  const root: Directive[] = []
  const stack = [root]
  const push = (words: string[]) => { stack[stack.length - 1].push({ words }) }
  let words: string[] = []
  for (const [token] of text.matchAll(tokens)) {
    if (token.startsWith('#')) continue
    if (token === ';' || (newlineTerminated && /^\r?\n$/.test(token))) {
      if (words.length) push(words)
      words = []
    } else if (token === '{') {
      const directive: Directive = { words, block: [] }
      stack[stack.length - 1].push(directive)
      stack.push(directive.block!)
      words = []
    } else if (token === '}') {
      if (words.length) push(words)
      words = []
      if (stack.length > 1) stack.pop()
    } else if (/^\r?\n$/.test(token)) {
      // Nginx ends statements with `;`, so its line breaks are whitespace only.
      continue
    } else {
      words.push(/^["'`]/.test(token) ? token.slice(1, -1) : token)
    }
  }
  if (words.length) push(words)
  return root
}

/** Visit every statement, so routing wrapped in `http { server { … } }` or `handle { … }` is still found. */
function eachDirective(list: readonly Directive[], visit: (directive: Directive) => void): void {
  for (const directive of list) {
    visit(directive)
    if (directive.block) eachDirective(directive.block, visit)
  }
}

/** Host of a proxy target or listen address, without scheme, credentials, port or path. */
function proxyHost(value = ''): string | undefined {
  const host = value.trim().replace(/^[a-z][a-z0-9+.-]*:\/\//i, '').replace(/^[^@/]*@/, '').split('/')[0]
    .replace(/:\d{1,5}$/, '').replace(/^\[|\]$/g, '')
  return host.startsWith('unix:') ? undefined : name(host, /^[a-zA-Z0-9][a-zA-Z0-9._-]*$/)
}

/** Literal port of an address such as `8080`, `127.0.0.1:8080` or `https://api:8443/`. */
function proxyPort(value = ''): string | undefined {
  const port = /(?:^|:)(\d{1,5})$/.exec(value.trim().replace(/^[a-z][a-z0-9+.-]*:\/\//i, '').split('/')[0])
  return port ? portLabel(port[1]) : undefined
}

type RouteEntry = { ports: Set<string>; upstreams: Set<string> }
type Routes = Map<string, RouteEntry>

function routeEntry(routes: Routes, label: string): RouteEntry {
  const existing = routes.get(label)
  if (existing) return existing
  const created: RouteEntry = { ports: new Set(), upstreams: new Set() }
  routes.set(label, created)
  return created
}

/** Known official image names keep their database or service type; any other upstream stays an API service. */
function proxyNode(label: string): NodeSpec {
  const known = dataImages.get(label)
  return known ? { ...known, name: label } : { kind: 'service', name: label, serviceType: 'API' }
}

/** Front nodes first, each listing only upstreams that were imported too. */
function routedNodes(routes: Routes): NodeSpec[] {
  const nodes: NodeSpec[] = []
  for (const [label, { ports, upstreams }] of routes) {
    const targets = [...upstreams].filter((target) => target !== label && routes.has(target)).slice(0, portLimit)
    const node = proxyNode(label)
    nodes.push(withPorts(targets.length ? { ...node, upstreams: targets } : node, [...ports]))
    if (nodes.length > infrastructureNodeLimit) throw new InfrastructureImportError('node-limit')
  }
  if (!nodes.length) throw new InfrastructureImportError('empty')
  return nodes
}

/**
 * Read `upstream` blocks and `server`/`location` routing only. Every `server_name` becomes a front
 * node whose upstreams are the parsed `proxy_pass` targets; certificates, headers and credentials
 * are never copied.
 */
export function parseNginxConfig(text: string): Detected {
  checkSize(text)
  const tree = directives(text, false)
  const routes: Routes = new Map()
  // Upstream blocks are read first, because `proxy_pass` may reference them before they appear.
  eachDirective(tree, (directive) => {
    const label = directive.words[0] === 'upstream' && directive.block ? proxyHost(directive.words[1]) : undefined
    if (!label) return
    eachDirective(directive.block!, (server) => {
      const port = server.words[0] === 'server' ? proxyPort(server.words[1]) : undefined
      if (port) routeEntry(routes, label).ports.add(port)
    })
  })
  eachDirective(tree, (directive) => {
    if (directive.words[0] !== 'server' || !directive.block) return
    const names: string[] = []
    const ports: string[] = []
    const targets: [string, string | undefined][] = []
    eachDirective(directive.block, ({ words: [keyword, ...args] }) => {
      if (keyword === 'server_name') names.push(...args.map((value) => proxyHost(value) ?? '').filter(Boolean))
      if (keyword === 'listen') { const port = proxyPort(args[0]); if (port) ports.push(port) }
      if (keyword === 'proxy_pass' && args[0]) { const target = proxyHost(args[0]); if (target) targets.push([target, proxyPort(args[0])]) }
    })
    if (!targets.length) return
    for (const front of names.length ? new Set(names) : new Set(['Nginx'])) {
      const entry = routeEntry(routes, front)
      for (const port of ports) entry.ports.add(port)
      for (const [target] of targets) if (target !== front) entry.upstreams.add(target)
    }
    for (const [target, port] of targets) if (port) routeEntry(routes, target).ports.add(port)
  })
  return { stack: 'Nginx', nodes: routedNodes(routes) }
}

/**
 * Read site addresses and `reverse_proxy` upstreams only. Each site address becomes a front node
 * connected to the parsed upstreams; matchers, headers and credentials are never copied.
 */
export function parseCaddyfile(text: string): Detected {
  checkSize(text)
  const routes: Routes = new Map()
  for (const site of directives(text, true)) {
    if (!site.block) continue
    const addresses = site.words.flatMap((word) => word.split(',')).filter(Boolean)
    // `(snippet) { … }` blocks are templates, not routing, and global options have no addresses.
    if (!addresses.length || addresses.every((address) => /^\(.*\)$/.test(address))) continue
    const targets: [string, string | undefined][] = []
    eachDirective(site.block, (directive) => {
      if (directive.words[0] !== 'reverse_proxy') return
      const to = (directive.block ?? []).flatMap((inner) => inner.words[0] === 'to' ? inner.words.slice(1) : [])
      for (const word of [...directive.words.slice(1), ...to]) {
        // Matchers select requests; the remaining words name upstreams.
        if (word === '*' || /^[/@]/.test(word)) continue
        const target = proxyHost(word)
        if (target) targets.push([target, proxyPort(word)])
      }
    })
    if (!targets.length) continue
    const fronts = new Set<string>()
    const ports = new Set<string>()
    for (const address of addresses) {
      const front = proxyHost(address)
      if (!front) continue
      fronts.add(front)
      const port = proxyPort(address)
      if (port) ports.add(port)
    }
    for (const front of fronts.size ? fronts : new Set(['Caddy'])) {
      const entry = routeEntry(routes, front)
      for (const port of ports) entry.ports.add(port)
      for (const [target] of targets) if (target !== front) entry.upstreams.add(target)
    }
    for (const [target, port] of targets) if (port) routeEntry(routes, target).ports.add(port)
  }
  return { stack: 'Caddy', nodes: routedNodes(routes) }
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

/** Every declaration has to be a `process: command` line with a readable command, so Compose keys such as `version:` or `services:` are not read as a Procfile. */
function looksLikeProcfile(text: string): boolean {
  const lines = text.split(/\r?\n/).filter((line) => /^\s*[^#\s]/.test(line))
  return lines.length > 0 && lines.every((line) => {
    const [, , command = ''] = /^([A-Za-z0-9][A-Za-z0-9_-]*)\s*:(.*)$/.exec(line) ?? []
    return commandSummary(command) !== undefined
  })
}

export type PaasProvider = 'vercel' | 'netlify' | 'fly' | 'render' | 'railway'

const paasStacks: Record<PaasProvider, string> = { vercel: 'Vercel', netlify: 'Netlify', fly: 'Fly.io', render: 'Render', railway: 'Railway' }
const paasTagLimit = 12

/** Only short printable values of known keys become tags; every other value is dropped unread. */
function paasTag(key: string, value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined
  const trimmed = value.trim()
  return /^[\w .,:/@^~+&|*?=-]{1,60}$/.test(trimmed) ? `${key}:${trimmed}` : undefined
}

function paasCount(key: string, total: number): string | undefined {
  return total ? `${key}:${Math.min(total, 99)}` : undefined
}

function paasNode(label: string, tags: (string | undefined)[]): Extract<NodeSpec, { kind: 'service' }> {
  const unique = [...new Set(tags.filter((tag): tag is string => tag !== undefined))].slice(0, paasTagLimit)
  return { kind: 'service', name: label, serviceType: 'API', ...(unique.length ? { runtimeTags: unique } : {}) }
}

/** One node per PaaS config, named after the app when the file states it. */
function paasDetected(provider: PaasProvider, label: string | undefined, tags: (string | undefined)[], ports: string[] = []): Detected {
  const node = paasNode(label ?? `${paasStacks[provider]} app`, tags)
  if (!node.runtimeTags && !ports.length) throw new InfrastructureImportError('empty')
  return { stack: paasStacks[provider], nodes: [withPorts(node, ports)], projectName: label }
}

type TomlEntry = { section: string; key: string; value?: string }

/** Read the literal keys of tables and arrays of tables; inline tables, arrays and comments are skipped. */
function tomlEntries(text: string): TomlEntry[] {
  if (text.includes('\0')) throw new InfrastructureImportError('syntax')
  const strings: string[] = []
  const masked = text.replace(/#[^\n]*|"""|'''|"(?:\\[^\r\n]|[^"\\\r\n])*"|'[^'\r\n]*'|["']/g, (token) => {
    if (token.startsWith('#')) return ''
    if (token.length === 1 || token === '"""' || token === "'''") throw new InfrastructureImportError('format')
    strings.push(token.slice(1, -1))
    return `\0${strings.length - 1}\0`
  })
  const entries: TomlEntry[] = []
  let section = ''
  for (const line of masked.split(/\r?\n/)) {
    const header = /^[ \t]*\[(\[?)([^\]\n]+)\]\]?[ \t]*$/.exec(line)
    if (header) { section = header[2].trim(); continue }
    const pair = /^[ \t]*([A-Za-z_][\w-]*)[ \t]*=(.*)$/.exec(line)
    if (!pair) continue
    const quoted = /^[ \t]*\0(\d+)\0[ \t]*$/.exec(pair[2])
    if (quoted) { entries.push({ section, key: pair[1], value: strings[Number(quoted[1])] }); continue }
    const scalar = /^[ \t]*([\w.\/:@-]{1,40})[ \t]*$/.exec(pair[2])
    entries.push(scalar ? { section, key: pair[1], value: scalar[1] } : { section, key: pair[1] })
  }
  return entries
}

function paasTomlProvider(entries: readonly TomlEntry[]): PaasProvider | undefined {
  const has = (section: string, key: string) => entries.some((entry) => entry.section === section && entry.key === key)
  const hasSection = (sections: string[]) => entries.some((entry) => sections.includes(entry.section))
  if (has('', 'primary_region') || has('', 'kill_signal') || has('', 'kill_timeout')
    || (has('', 'app') && (hasSection(['http_service', 'services', 'deploy']) || has('build', 'dockerfile') || has('build', 'image')))) return 'fly'
  if (has('build', 'command') || has('build', 'publish') || hasSection(['redirects', 'headers', 'functions', 'build.environment', 'context'])) return 'netlify'
  return undefined
}

function paasJsonProvider(config: Record<string, unknown>): PaasProvider | undefined {
  const schema = typeof config.$schema === 'string' ? config.$schema : ''
  if (/railway/i.test(schema) || object(config.deploy) || object(config.build)) return 'railway'
  if (/vercel/i.test(schema)) return 'vercel'
  if (['dependencies', 'devDependencies', 'peerDependencies', 'scripts', 'name'].some((key) => key in config)) return undefined
  const keys = ['framework', 'regions', 'crons', 'rewrites', 'redirects', 'cleanUrls', 'trailingSlash', 'functions', 'outputDirectory', 'buildCommand', 'installCommand']
  return keys.some((key) => key in config) ? 'vercel' : undefined
}

function paasProviderFromFilename(filename: string): PaasProvider | undefined {
  const base = filename.toLowerCase().replace(/^.*[\\/]/, '')
  if (base === 'vercel.json') return 'vercel'
  if (base === 'railway.json') return 'railway'
  if (base === 'netlify.toml') return 'netlify'
  if (base === 'fly.toml') return 'fly'
  if (base === 'render.yaml' || base === 'render.yml') return 'render'
  return undefined
}

/** Route pasted text by its first declaration; only known PaaS keys are recognized. */
function paasProvider(text: string): PaasProvider | undefined {
  const first = text.split(/\r?\n/).find((line) => /^\s*[^#\s]/.test(line))?.trimStart()
  if (!first) return undefined
  if (first.startsWith('{')) {
    let parsed: unknown
    try { parsed = JSON.parse(text) } catch { return undefined }
    const config = object(parsed)
    return config ? paasJsonProvider(config) : undefined
  }
  try {
    const toml = paasTomlProvider(tomlEntries(text))
    if (toml) return toml
  } catch { /* Not TOML, so Compose and the other YAML imports keep handling it. */ }
  // Compose services are mappings; a Render blueprint lists them as a sequence.
  return /^[ \t]*(?:services|databases|envVarGroups):[ \t]*\r?\n[ \t]*- /m.test(text) ? 'render' : undefined
}

function parseVercelConfig(text: string): Detected {
  let parsed: unknown
  try { parsed = JSON.parse(text) } catch { throw new InfrastructureImportError('syntax') }
  const config = object(parsed)
  if (!config) throw new InfrastructureImportError('format')
  const functions = object(config.functions)
  const regions = Array.isArray(config.regions) ? config.regions : [config.regions]
  const tags = [
    ...regions.map((region) => paasTag('region', region)),
    ...(functions ? Object.values(functions).map((value) => paasTag('runtime', object(value)?.runtime)) : []),
    paasTag('runtime', config.framework ?? config.runtime),
    paasTag('build', config.buildCommand),
    paasCount('crons', Array.isArray(config.crons) ? config.crons.length : 0),
    paasCount('redirects', Array.isArray(config.redirects) ? config.redirects.length : 0),
  ]
  return paasDetected('vercel', undefined, tags)
}

function parseRailwayConfig(text: string): Detected {
  let parsed: unknown
  try { parsed = JSON.parse(text) } catch { throw new InfrastructureImportError('syntax') }
  const config = object(parsed)
  if (!config) throw new InfrastructureImportError('format')
  const build = object(config.build)
  const deploy = object(config.deploy)
  const tags = [
    paasTag('region', deploy?.region ?? config.region),
    paasTag('runtime', build?.builder),
    paasTag('build', build?.buildCommand),
  ]
  return paasDetected('railway', undefined, tags)
}

function parseNetlifyConfig(entries: readonly TomlEntry[]): Detected {
  const value = (section: string, key: string) => entries.find((entry) => entry.section === section && entry.key === key)?.value
  const version = value('build.environment', 'NODE_VERSION')
  const redirects = entries.filter((entry) => entry.section === 'redirects' && entry.key === 'from' && entry.value).length
  const tags = [
    version && /^[\d.]+$/.test(version) ? paasTag('runtime', `node${version}`) : undefined,
    paasTag('build', value('build', 'command')),
    paasTag('publish', value('build', 'publish')),
    paasCount('redirects', redirects),
  ]
  return paasDetected('netlify', undefined, tags)
}

function parseFlyConfig(entries: readonly TomlEntry[]): Detected {
  const value = (section: string, key: string) => entries.find((entry) => entry.section === section && entry.key === key)?.value
  const app = name(value('', 'app'), /^[a-zA-Z0-9][a-zA-Z0-9._-]*$/)
  const ports = entries
    .filter((entry) => entry.key === 'internal_port' && (entry.section === 'http_service' || entry.section === 'services'))
    .map((entry) => portLabel(entry.value ?? ''))
    .filter((port) => port !== undefined)
  const tags = [
    paasTag('region', value('', 'primary_region')),
    app ? paasTag('url', `${app}.fly.dev`) : undefined,
  ]
  return paasDetected('fly', app, tags, ports)
}

/** Multi-service Render blueprints become one node per service, plus their declared databases. */
async function parseRenderConfig(text: string): Promise<Detected> {
  const { isMap, isScalar, isSeq, parseDocument } = await import('yaml')
  let document: ReturnType<typeof parseDocument>
  try { document = parseDocument(text, { version: '1.2', schema: 'core', stringKeys: true }) }
  catch { throw new InfrastructureImportError('syntax') }
  if (document.errors.length) throw new InfrastructureImportError('syntax')
  const root = document.contents
  if (!isMap(root)) throw new InfrastructureImportError('format')
  const nodes: NodeSpec[] = []
  let projectName: string | undefined
  for (const collection of ['services', 'databases']) {
    const list = root.get(collection, true)
    for (const item of isSeq(list) ? list.items : []) {
      if (!isMap(item)) continue
      const value = (field: string) => {
        const raw: unknown = item.get(field, true)
        return isScalar(raw) ? String(raw.value) : undefined
      }
      const label = name(value('name'), /^[a-zA-Z0-9][a-zA-Z0-9._-]*$/)
      if (!label) continue
      if (collection === 'databases') {
        nodes.push({ kind: 'database', name: label, engine: value('postgresMajorVersion') ? 'PostgreSQL' : 'Other' })
        continue
      }
      if (!projectName) projectName = label
      const type = value('type') ?? ''
      const published = /^(?:web|static|static_site)$/.test(type) ? paasTag('url', `${label}.onrender.com`) : undefined
      const node = paasNode(label, [
        paasTag('region', value('region')),
        paasTag('runtime', value('runtime')),
        paasTag('build', value('buildCommand')),
        paasTag('schedule', value('schedule')),
        published,
      ])
      nodes.push({ ...node, serviceType: /^(?:worker|background|background_worker|cron|private_service)$/.test(type) ? 'Worker' : 'API' })
    }
  }
  if (!nodes.length) throw new InfrastructureImportError('empty')
  if (nodes.length > infrastructureNodeLimit) throw new InfrastructureImportError('node-limit')
  return { stack: 'Render', nodes, projectName }
}

/** Read region, runtime, build, cron, redirect and public URL tags of a PaaS config; env values are never copied. */
export async function parsePaasConfig(text: string, provider?: PaasProvider): Promise<Detected> {
  checkSize(text)
  const kind = provider ?? paasProvider(text)
  if (!kind) throw new InfrastructureImportError('format')
  if (kind === 'vercel') return parseVercelConfig(text)
  if (kind === 'railway') return parseRailwayConfig(text)
  if (kind === 'render') return parseRenderConfig(text)
  const entries = tomlEntries(text)
  return kind === 'fly' ? parseFlyConfig(entries) : parseNetlifyConfig(entries)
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
  const paas = paasProvider(text)
  if (paas) return parsePaasConfig(text, paas)
  if (first.startsWith('{')) {
    // A Caddyfile may open with a global options block, so proxy syntax wins over JSON here.
    if (/\breverse_proxy\b/.test(text)) return parseCaddyfile(text)
    return parsePackageJson(text, includeDev)
  }
  if (/^\[(?:program:|fcgi-program:|supervisord|supervisorctl|include|group:|unix_http_server|inet_http_server)/i.test(first)) return parseSupervisord(text)
  if (/^\[+[\w.-]+\]+\s*(?:#|$)/.test(first)) return parsePyprojectToml(text, includeDev)
  if (/^(?:export\s+)?[\w]+\s*=/.test(first)) return parseEnvExample(text)
  if (/^(?:FROM|ARG)\s+[^:\s]/i.test(first)) return parseDockerfile(text)
  const yamlKind = await detectYamlKind(text)
  if (yamlKind === 'kubernetes') return { stack: 'Kubernetes', nodes: await parseKubernetesManifest(text) }
  if (yamlKind === 'helm') return { stack: 'Helm', nodes: await parseHelmValues(text) }
  if (/\breverse_proxy\b/.test(text)) return parseCaddyfile(text)
  if (/\bproxy_pass\b/.test(text)) return parseNginxConfig(text)
  if (looksLikeProcfile(text)) return parseProcfile(text)
  return parseYamlInfrastructure(text)
}

export async function readInfrastructureFile(file: File, includeDev = false) {
  if (file.size > infrastructureFileLimit) throw new InfrastructureImportError('file-size')
  const filename = file.name.toLowerCase()
  if (filename.endsWith('.tfstate')) {
    return { stack: 'Terraform', nodes: parseTerraformState(await file.text()), projectName: undefined } as const
  }
  if (filename.endsWith('.tf')) return { stack: 'Terraform', nodes: parseTerraformHcl(await file.text()), projectName: undefined } as const
  if (/^(?:dockerfile|containerfile)(?:\..+)?$|\.dockerfile$/.test(filename)) return { ...parseDockerfile(await file.text()), projectName: undefined }
  if (filename === 'procfile' || /^procfile[.-][\w.-]+$/.test(filename)) return { ...parseProcfile(await file.text()), projectName: undefined }
  if (/^supervisord?\.conf$/.test(filename)) return { ...parseSupervisord(await file.text()), projectName: undefined }
  const paas = paasProviderFromFilename(filename)
  if (paas) return parsePaasConfig(await file.text(), paas)
  if (/\.ya?ml$/.test(filename)) {
    if (/^values(?:[-.].*)?\.ya?ml$/.test(filename)) {
      return { stack: 'Helm', nodes: await parseHelmValues(await file.text()), projectName: undefined } as const
    }
    const text = await file.text()
    const yamlKind = await detectYamlKind(text)
    if (yamlKind === 'kubernetes') return { stack: 'Kubernetes', nodes: await parseKubernetesManifest(text), projectName: undefined } as const
    if (yamlKind === 'helm') return { stack: 'Helm', nodes: await parseHelmValues(text), projectName: undefined } as const
    return { ...await parseYamlInfrastructure(text), projectName: undefined }
  }
  if (filename.endsWith('.prisma')) return { ...parsePrismaSchema(await file.text()), projectName: undefined }
  if (/\.[cm]?[jt]s$/.test(filename)) return { ...parseDrizzleSchema(await file.text()), projectName: undefined }
  if (/^nginx(?:[.-][\w.-]*)?\.conf$|\.nginx\.conf$/.test(filename)) return { ...parseNginxConfig(await file.text()), projectName: undefined }
  if (/^caddyfile(?:[.-][\w.-]*)?$/.test(filename)) return { ...parseCaddyfile(await file.text()), projectName: undefined }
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
  upstreamNote = (upstreams: string) => `Upstreams: ${upstreams}`,
  imagesNote = (images: string) => `Images: ${images}`,
): (Database | Service)[] {
  const members = nodes.map(({ ports, tables, runtimeTags, upstreams, images, links: _links, ...node }) => {
    const notes = [
      upstreams?.length ? upstreamNote(upstreams.join(", ")) : "",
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
  upstreamNote?: (upstreams: string) => string,
  imagesNote?: (images: string) => string,
): Resource[] {
  const members = makeInfrastructureMembers(nodes, environment, portsNote, tablesNote, runtimeNote, upstreamNote, imagesNote)
  const project: Project = {
    kind: 'project', id: crypto.randomUUID(), name: projectName, notes: '', repository: '',
    stack, status: 'Paused', nextSteps: '', subscriptionIds: [],
    databaseIds: members.filter((member) => member.kind === 'database').map(({ id }) => id),
    serviceIds: members.filter((member) => member.kind === 'service').map(({ id }) => id),
  }
  return [project, ...members]
}
