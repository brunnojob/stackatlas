import test from 'node:test'
import assert from 'node:assert/strict'
import { z } from 'zod'
import { checkEndpoint, httpsUrl, resourceEndpoint } from '../src/health'
import { exportSchema, makeResource, resourceSchema, stripEmptyEndpoint, type Resource } from '../src/model'

const originalFetch = globalThis.fetch

function stubFetch(handler: typeof fetch) {
  globalThis.fetch = handler
  return () => { globalThis.fetch = originalFetch }
}

const service = {
  kind: 'service', id: 'api', name: 'API', notes: '', serviceType: 'API', environment: 'Prod',
  status: 'Healthy', subscriptionIds: [], url: 'https://api.example.com/health',
} as const

test('only HTTPS URLs are eligible for a status check', () => {
  assert.equal(httpsUrl('https://api.example.com/health'), 'https://api.example.com/health')
  assert.equal(httpsUrl('http://api.example.com/health'), null)
  assert.equal(httpsUrl('not a url'), null)
  assert.equal(resourceEndpoint(service as Resource), 'https://api.example.com/health')
  assert.equal(resourceEndpoint({ ...service, url: 'http://api.example.com' } as Resource), null)
})

test('credentials, query parameters, and fragments are blocked before fetching', () => {
  for (const url of [
    'https://api.example.com/health?access_token=secret',
    'https://api.example.com/health?token=secret#section',
    'https://api.example.com/health#access_token=secret',
    'https://user:pass@api.example.com/health',
  ]) {
    assert.equal(httpsUrl(url), null, url)
    assert.equal(resourceEndpoint({ ...service, url } as Resource), null, url)
  }
})

test('service endpoint URLs are validated and optional in stored resources', () => {
  assert.ok(resourceSchema.safeParse(service).success)
  assert.ok(resourceSchema.safeParse({ ...service, url: '' }).success)
  assert.ok(!resourceSchema.safeParse({ ...service, url: 'http://api.example.com' }).success)
  assert.ok(!resourceSchema.safeParse({ ...service, url: 'https://api.example.com/health?access_token=secret' }).success)
  assert.ok(!resourceSchema.safeParse({ ...service, url: 'https://user:pass@api.example.com/health' }).success)
  assert.ok(!resourceSchema.safeParse({ ...service, url: 'https://api.example.com/health#access_token=secret' }).success)
  const { url: _url, ...withoutUrl } = service
  assert.ok(resourceSchema.safeParse(withoutUrl).success)
})

test('a backup with an ordinary new service can be imported by the current reader', () => {
  const created = makeResource('service', '2026-01-01')
  assert.equal(created.kind, 'service')
  assert.ok(!('url' in created))
  const newService = { ...created, name: 'New Service' }
  const backup = {
    format: 'stackatlas', version: 1, exportedAt: new Date().toISOString(), currency: 'USD', resources: [newService],
  }
  const exported = JSON.parse(JSON.stringify(backup)) as typeof backup
  assert.ok(exportSchema.safeParse(exported).success)
  // The reader before endpoint support: a strict service schema without `url`.
  const currentReaderService = z.strictObject({
    id: z.string(), name: z.string(), notes: z.string(), kind: z.literal('service'),
    serviceType: z.string(), environment: z.string(), status: z.string(), subscriptionIds: z.array(z.string()),
  })
  assert.ok(currentReaderService.safeParse(exported.resources[0]).success)
  assert.ok(!currentReaderService.safeParse({ ...newService, url: '' }).success)
})

test('an empty endpoint is omitted from saved and exported service records', () => {
  const parsed = resourceSchema.parse({ ...service, url: '' })
  assert.ok(!('url' in parsed))
  assert.ok(!JSON.stringify(parsed).includes('"url"'))
  assert.ok(!('url' in stripEmptyEndpoint({ ...service, url: '' } as Resource)))
  const parsedValid = resourceSchema.parse(service)
  assert.equal(parsedValid.kind === 'service' ? parsedValid.url : undefined, 'https://api.example.com/health')
  assert.deepEqual(stripEmptyEndpoint(service as unknown as Resource), service)
})

test('a backup import cannot restore a service endpoint that carries credentials', () => {
  const backup = {
    format: 'stackatlas', version: 1, exportedAt: new Date().toISOString(),
    resources: [{ ...service, url: 'https://api.example.com/health?access_token=secret' }],
  }
  assert.ok(!exportSchema.safeParse(backup).success)
  assert.ok(exportSchema.safeParse({ ...backup, resources: [service] }).success)
})

test('an unsafe endpoint is rejected without an outbound request', async () => {
  const calls: unknown[] = []
  const restore = stubFetch(async (input) => {
    calls.push(input)
    return new Response(null, { status: 200 })
  })
  try {
    await assert.rejects(checkEndpoint('https://api.example.com/health?access_token=secret'))
    assert.equal(calls.length, 0)
  } finally {
    restore()
  }
})

test('an allowed response is online and reports elapsed milliseconds', async () => {
  const calls: Array<{ input: RequestInfo | URL; init?: RequestInit }> = []
  const restore = stubFetch(async (input, init) => {
    calls.push({ input, init })
    return new Response(null, { status: 200 })
  })
  try {
    const result = await checkEndpoint('https://api.example.com/health')
    assert.equal(result.state, 'online')
    assert.ok(result.latencyMs >= 0)
    assert.equal(calls.length, 1)
    assert.equal(calls[0].init?.mode, 'cors')
    assert.equal(calls[0].init?.credentials, 'omit')
  } finally {
    restore()
  }
})

test('a blocked CORS request that succeeds without CORS is reported as restricted', async () => {
  const modes: string[] = []
  const restore = stubFetch(async (_input, init) => {
    modes.push(String(init?.mode))
    if (init?.mode === 'cors') throw new TypeError('Failed to fetch')
    return new Response(null, { status: 200 })
  })
  try {
    const result = await checkEndpoint('https://api.example.com/health')
    assert.equal(result.state, 'cors')
    assert.ok(result.latencyMs >= 0)
    assert.deepEqual(modes, ['cors', 'no-cors'])
  } finally {
    restore()
  }
})

test('a request that fails with and without CORS is unreachable', async () => {
  const restore = stubFetch(async () => { throw new TypeError('Failed to fetch') })
  try {
    const result = await checkEndpoint('https://api.example.com/health')
    assert.equal(result.state, 'unreachable')
  } finally {
    restore()
  }
})

test('an error response is not reported as online', async () => {
  const restore = stubFetch(async () => new Response(null, { status: 503 }))
  try {
    const result = await checkEndpoint('https://api.example.com/health')
    assert.equal(result.state, 'unreachable')
  } finally {
    restore()
  }
})

test('a hanging endpoint is aborted by the manual check timeout', async () => {
  const restore = stubFetch((_input, init) => new Promise<Response>((_resolve, reject) => {
    init?.signal?.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')))
  }))
  try {
    const result = await checkEndpoint('https://api.example.com/health', { timeoutMs: 10 })
    assert.equal(result.state, 'unreachable')
  } finally {
    restore()
  }
})
