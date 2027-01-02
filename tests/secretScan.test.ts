import test from 'node:test'
import assert from 'node:assert/strict'
import { resourceSchema, type Resource } from '../src/model'
import { findSecrets, redactResource, redactSecrets, redactionPlaceholder, scanResources } from '../src/secretScan'

const githubToken = 'ghp_1234567890abcdefghijklmnopqrstuvwx'
const awsKeyId = 'AKIAIOSFODNN7EXAMPLE'
const apiKey = 'sk-proj-AbCdEfGhIjKlMnOpQrSt'
const bearer = 'Bearer eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9'

const resources: Resource[] = [
  {
    id: 'proj-1',
    kind: 'project',
    name: 'Orbit API',
    notes: `deploy token ${githubToken} — rotate after the demo`,
    status: 'Synced',
    stack: 'Node + TypeScript',
    repository: 'https://github.com/example/orbit-api',
    nextSteps: 'Roll out caching layer',
    databaseIds: [],
    subscriptionIds: [],
  },
  {
    id: 'svc-1',
    kind: 'service',
    name: 'webhooks',
    notes: 'POST /hooks with header Authorization: Bearer abcdef0123456789',
    serviceType: 'API',
    environment: 'Prod',
    status: 'Healthy',
    subscriptionIds: [],
  },
  {
    id: 'db-1',
    kind: 'database',
    name: 'orders-pg',
    notes: 'Customer orders and ledger rows, no credentials here',
    engine: 'PostgreSQL',
    environment: 'Prod',
    status: 'Healthy',
    subscriptionIds: [],
  },
]

test('detects the documented secret shapes', () => {
  assert.deepEqual(findSecrets(`token ${githubToken}`), ['GitHub token'])
  assert.deepEqual(findSecrets(`key id ${awsKeyId}`), ['AWS access key'])
  assert.deepEqual(findSecrets(`openai ${apiKey}`), ['API key'])
  assert.deepEqual(findSecrets(`Authorization: ${bearer}`), ['Bearer token'])
  assert.deepEqual(findSecrets(`gh: ${githubToken}\naws: ${awsKeyId}`), ['GitHub token', 'AWS access key'])
})

test('ignores prose and short look-alikes', () => {
  assert.deepEqual(findSecrets(''), [])
  assert.deepEqual(findSecrets(undefined), [])
  assert.deepEqual(findSecrets('Notes about the sk- prefix and gh_ tokens without a value'), [])
  assert.deepEqual(findSecrets('Bearer short'), [])
  assert.deepEqual(findSecrets('AKIA123'), [])
  assert.deepEqual(findSecrets(`${redactionPlaceholder} already scrubbed`), [])
})

test('redactSecrets removes the credential but keeps the surrounding text', () => {
  const text = `deploy token ${githubToken} and ${awsKeyId}`
  const redacted = redactSecrets(text)
  assert.equal(redacted, `deploy token ${redactionPlaceholder} and ${redactionPlaceholder}`)
  assert.deepEqual(findSecrets(redacted), [])
  assert.equal(redactSecrets('nothing to hide'), 'nothing to hide')
})

test('redactSecrets handles a Bearer header without leaving the token behind', () => {
  const redacted = redactSecrets('curl -H "Authorization: Bearer abcdef0123456789" https://api.example.com')
  assert.equal(redacted.includes('abcdef0123456789'), false)
  assert.match(redacted, /Authorization: \[redacted\]/)
})

test('scanResources reports only the affected nodes', () => {
  assert.deepEqual(scanResources(resources), [
    { id: 'proj-1', name: 'Orbit API', kinds: ['GitHub token'] },
    { id: 'svc-1', name: 'webhooks', kinds: ['Bearer token'] },
  ])
})

test('redacted resources stay valid and keep their other fields', () => {
  const redacted = resources.map(redactResource)
  assert.deepEqual(scanResources(redacted), [])
  assert.deepEqual(redacted[0], { ...resources[0], notes: `deploy token ${redactionPlaceholder} — rotate after the demo` })
  assert.deepEqual(redacted[2], resources[2])
  for (const resource of redacted) assert.ok(resourceSchema.safeParse(resource).success)
})
