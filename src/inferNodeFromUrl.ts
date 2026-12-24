import type { Database, ResourceKind, Service } from './model'

type Environment = Database['environment']

export type InferredCategory = 'Hosting' | 'Database' | 'Queue' | 'DNS/CDN' | 'Storage'

export type InferredNode = {
  category: InferredCategory
  resourceKind: ResourceKind
  provider: string
  normalizedName: string
  badge: InferredCategory
  color: string
  edgeColor: string
  engine?: Database['engine']
  serviceType?: Service['serviceType']
  environment?: Environment
}

type PatternRule = {
  category: InferredCategory
  resourceKind: ResourceKind
  provider: string
  match: (url: URL) => boolean
  engine?: Database['engine']
  serviceType?: Service['serviceType']
  environment?: Environment
}

function hostMatches(hostname: string, domain: string): boolean {
  return hostname === domain || hostname.endsWith(`.${domain}`)
}

function isLocalhost(hostname: string): boolean {
  return hostname === 'localhost' || hostname === '127.0.0.1'
}

const rules: PatternRule[] = [
  // Storage (checked before DNS/CDN and Database so specific storage paths/subdomains win)
  {
    category: 'Storage',
    resourceKind: 'service',
    serviceType: 'API',
    provider: 'AWS S3',
    match: (url) => hostMatches(url.hostname, 's3.amazonaws.com'),
  },
  {
    category: 'Storage',
    resourceKind: 'service',
    serviceType: 'API',
    provider: 'Cloudflare R2',
    match: (url) => hostMatches(url.hostname, 'r2.cloudflarestorage.com'),
  },
  {
    category: 'Storage',
    resourceKind: 'service',
    serviceType: 'API',
    provider: 'Vercel Blob',
    match: (url) => hostMatches(url.hostname, 'blob.vercel-storage.com'),
  },
  {
    category: 'Storage',
    resourceKind: 'service',
    serviceType: 'API',
    provider: 'Supabase Storage',
    match: (url) => hostMatches(url.hostname, 'supabase.co') && url.pathname.startsWith('/storage'),
  },

  // Hosting
  {
    category: 'Hosting',
    resourceKind: 'project',
    provider: 'Vercel',
    match: (url) => hostMatches(url.hostname, 'vercel.app'),
  },
  {
    category: 'Hosting',
    resourceKind: 'project',
    provider: 'Netlify',
    match: (url) => hostMatches(url.hostname, 'netlify.app'),
  },
  {
    category: 'Hosting',
    resourceKind: 'project',
    provider: 'Fly.io',
    match: (url) => hostMatches(url.hostname, 'fly.dev'),
  },
  {
    category: 'Hosting',
    resourceKind: 'project',
    provider: 'Render',
    match: (url) => hostMatches(url.hostname, 'render.com'),
  },
  {
    category: 'Hosting',
    resourceKind: 'project',
    provider: 'Railway',
    match: (url) => hostMatches(url.hostname, 'railway.app'),
  },
  {
    category: 'Hosting',
    resourceKind: 'project',
    provider: 'Localhost',
    environment: 'Local',
    match: (url) => isLocalhost(url.hostname) && (url.port === '3000' || url.port === '5173'),
  },

  // Database
  {
    category: 'Database',
    resourceKind: 'database',
    engine: 'Supabase',
    provider: 'Supabase',
    match: (url) => hostMatches(url.hostname, 'supabase.co'),
  },
  {
    category: 'Database',
    resourceKind: 'database',
    engine: 'PostgreSQL',
    provider: 'Neon',
    match: (url) => hostMatches(url.hostname, 'neon.tech'),
  },
  {
    category: 'Database',
    resourceKind: 'database',
    engine: 'MySQL',
    provider: 'PlanetScale',
    match: (url) => hostMatches(url.hostname, 'planetscale.com'),
  },
  {
    category: 'Database',
    resourceKind: 'database',
    engine: 'SQLite',
    provider: 'Turso',
    match: (url) => hostMatches(url.hostname, 'turso.io'),
  },
  {
    category: 'Database',
    resourceKind: 'database',
    engine: 'MongoDB',
    provider: 'MongoDB Atlas',
    match: (url) => hostMatches(url.hostname, 'mongodb.net'),
  },
  {
    category: 'Database',
    resourceKind: 'database',
    engine: 'PostgreSQL',
    environment: 'Local',
    provider: 'PostgreSQL',
    match: (url) => isLocalhost(url.hostname) && url.port === '5432',
  },
  {
    category: 'Database',
    resourceKind: 'database',
    engine: 'MySQL',
    environment: 'Local',
    provider: 'MySQL',
    match: (url) => isLocalhost(url.hostname) && url.port === '3306',
  },
  {
    category: 'Database',
    resourceKind: 'database',
    engine: 'MongoDB',
    environment: 'Local',
    provider: 'MongoDB',
    match: (url) => isLocalhost(url.hostname) && url.port === '27017',
  },

  // Queue
  {
    category: 'Queue',
    resourceKind: 'service',
    serviceType: 'Cache',
    provider: 'Upstash',
    match: (url) => hostMatches(url.hostname, 'upstash.io'),
  },
  {
    category: 'Queue',
    resourceKind: 'service',
    serviceType: 'Worker',
    provider: 'CloudAMQP',
    match: (url) => hostMatches(url.hostname, 'cloudamqp.com'),
  },
  {
    category: 'Queue',
    resourceKind: 'service',
    serviceType: 'Cache',
    environment: 'Local',
    provider: 'Redis',
    match: (url) => isLocalhost(url.hostname) && url.port === '6379',
  },
  {
    category: 'Queue',
    resourceKind: 'service',
    serviceType: 'Worker',
    environment: 'Local',
    provider: 'RabbitMQ',
    match: (url) => isLocalhost(url.hostname) && url.port === '5672',
  },

  // DNS/CDN
  {
    category: 'DNS/CDN',
    resourceKind: 'domain',
    provider: 'Cloudflare',
    match: (url) => hostMatches(url.hostname, 'cloudflare.com'),
  },
  {
    category: 'DNS/CDN',
    resourceKind: 'domain',
    provider: 'Cloudflare Workers',
    match: (url) => hostMatches(url.hostname, 'workers.dev'),
  },
  {
    category: 'DNS/CDN',
    resourceKind: 'domain',
    provider: 'Cloudflare Pages',
    match: (url) => hostMatches(url.hostname, 'pages.dev'),
  },
  {
    category: 'DNS/CDN',
    resourceKind: 'domain',
    provider: 'Fastly',
    match: (url) => hostMatches(url.hostname, 'fastly.net'),
  },
  {
    category: 'DNS/CDN',
    resourceKind: 'domain',
    provider: 'CloudFront',
    match: (url) => hostMatches(url.hostname, 'cloudfront.net'),
  },
]

const urlScheme = /^[a-z][a-z0-9+.-]*:\/\//i

function parseUrlSafely(input: string): URL | null {
  try {
    const parsed = new URL(urlScheme.test(input) ? input : `http://${input}`)
    if (!parsed.hostname) return null
    return parsed
  } catch {
    return null
  }
}

export function hasSensitiveUrlName(rawInput: string): boolean {
  const name = rawInput.trim()
  const url = parseUrlSafely(name)
  if (!url || !(url.username || url.password || url.search || url.hash)) return false
  return urlScheme.test(name) || rules.some((rule) => rule.match(url))
}

/**
 * Pure client-side matcher that infers node category, provider badge, and StackAtlas colors
 * from a URL, hostname, or localhost:port endpoint without making any network requests.
 */
export function inferNodeFromUrl(rawInput: string): InferredNode | null {
  const input = rawInput.trim().toLowerCase()
  if (!input || /\s/.test(input)) return null
  const parsed = parseUrlSafely(input)
  if (!parsed) return null

  for (const rule of rules) {
    if (rule.match(parsed)) {
      const normalizedName = rule.resourceKind === 'domain' || !parsed.port
        ? parsed.hostname
        : `${parsed.hostname}:${parsed.port}`

      return {
        category: rule.category,
        resourceKind: rule.resourceKind,
        provider: rule.provider,
        normalizedName,
        badge: rule.category,
        color: `var(--${rule.resourceKind}-tone)`,
        edgeColor: `var(--${rule.resourceKind}-edge)`,
        engine: rule.engine,
        serviceType: rule.serviceType,
        environment: rule.environment,
      }
    }
  }

  return null
}
