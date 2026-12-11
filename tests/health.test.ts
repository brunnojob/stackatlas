import test from 'node:test'
import assert from 'node:assert/strict'
import { checkEndpoint, httpsUrl, resourceEndpoint } from '../src/health'
import { resourceSchema, type Resource } from '../src/model'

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

test('service endpoint URLs are validated and optional in stored resources', () => {
  assert.ok(resourceSchema.safeParse(service).success)
  assert.ok(resourceSchema.safeParse({ ...service, url: '' }).success)
  assert.ok(!resourceSchema.safeParse({ ...service, url: 'http://api.example.com' }).success)
  const { url: _url, ...withoutUrl } = service
  assert.ok(resourceSchema.safeParse(withoutUrl).success)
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
