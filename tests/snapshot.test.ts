import test from 'node:test'
import assert from 'node:assert/strict'
import { decodeSnapshot, encodeSnapshot, maxDecodedBytes, maxSnapshotLength, SnapshotTooLargeError, snapshotFromHash, snapshotUrl } from '../src/snapshot'
import type { Resource } from '../src/model'

const resources: Resource[] = [
  { id: 'db-1', kind: 'database', name: 'Main DB', notes: '', engine: 'PostgreSQL', environment: 'Prod', status: 'Healthy', subscriptionIds: [] },
  {
    id: 'proj-1', kind: 'project', name: '日本語プロジェクト', notes: 'メモ', status: 'In progress',
    stack: 'TypeScript', repository: 'https://github.com/example/app', nextSteps: 'Ship it',
    databaseIds: ['db-1'], subscriptionIds: [],
  },
]

test('snapshot round-trips resources and currency through the URL hash', async () => {
  const payload = await encodeSnapshot(resources, 'BRL')
  assert.match(payload, /^1[zj][A-Za-z0-9_-]+$/)
  assert.equal(snapshotFromHash(`#snapshot=${payload}`), payload)
  assert.equal(snapshotFromHash('#projects'), null)
  const decoded = await decodeSnapshot(payload)
  assert.deepEqual(decoded.resources, resources)
  assert.equal(decoded.currency, 'BRL')
})

test('snapshotUrl keeps the payload in the fragment only', async () => {
  const payload = await encodeSnapshot(resources, 'USD')
  const url = snapshotUrl(payload, { origin: 'https://example.com', pathname: '/app/' })
  assert.equal(url, `https://example.com/app/#snapshot=${payload}`)
})

test('encodeSnapshot rejects a highly compressible workspace over the decoded-size limit', async () => {
  // Repeated notes gzip to a short link, but the decoded JSON exceeds the
  // 2 MiB limit decodeSnapshot enforces, so the link could never be reopened.
  const large: Resource[] = Array.from({ length: 800 }, (_, index) => ({
    id: `db-${index}`, kind: 'database', name: `DB ${index}`, notes: 'a'.repeat(3000),
    engine: 'PostgreSQL', environment: 'Prod', status: 'Healthy', subscriptionIds: [],
  }))
  assert.ok(JSON.stringify(large).length > maxDecodedBytes)
  await assert.rejects(encodeSnapshot(large, 'USD'), SnapshotTooLargeError)
})

test('decodeSnapshot rejects malformed and oversized payloads', async () => {
  await assert.rejects(decodeSnapshot('2zAAAA'), /not recognized/)
  await assert.rejects(decodeSnapshot('1j!!!'), /base64url/)
  await assert.rejects(decodeSnapshot(`1j${'A'.repeat(maxSnapshotLength)}`), /too large/)
  const notAWorkspace = `1j${Buffer.from(JSON.stringify({ hello: 'world' })).toString('base64url')}`
  await assert.rejects(decodeSnapshot(notAWorkspace), /invalid workspace/)
})
