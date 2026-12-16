import test from 'node:test'
import assert from 'node:assert/strict'
import { decodeSnapshot, encodeSnapshot, maxDecodedBytes, maxSnapshotLength, SnapshotTooLargeError, snapshotFromHash, snapshotUrl } from '../src/snapshot'
import { db, replaceWorkspace } from '../src/storage'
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

test('snapshot import keeps a concurrent write until replacement is explicitly confirmed', async () => {
  // In-memory stand-in for the Dexie tables replaceWorkspace transacts on, so
  // the transactional empty-workspace check can run without IndexedDB.
  type StoredWorkspace = { id: 'workspace'; resources: Resource[]; currency?: string }
  let stored: StoredWorkspace | undefined = { id: 'workspace', resources: [], currency: 'USD' }
  const originals = {
    transaction: db.transaction.bind(db),
    get: db.workspace.get.bind(db.workspace),
    put: db.workspace.put.bind(db.workspace),
    clear: db.reminders.clear.bind(db.reminders),
  }
  Object.assign(db, {
    transaction: (...args: unknown[]) => (args.at(-1) as () => Promise<boolean>)(),
  })
  Object.assign(db.workspace, {
    get: async () => stored,
    put: async (value: StoredWorkspace) => { stored = value; return value.id },
  })
  Object.assign(db.reminders, { clear: async () => {} })
  try {
    // The preview opened on an empty workspace, then a separate write landed
    // before the import click. The only-if-empty replacement the snapshot
    // import attempts first must refuse and leave that write intact.
    const concurrent: Resource = {
      id: 'proj-concurrent', kind: 'project', name: 'Saved meanwhile', notes: '', status: 'Paused',
      stack: 'TypeScript', repository: '', nextSteps: '', databaseIds: [], subscriptionIds: [],
    }
    stored = { id: 'workspace', resources: [concurrent], currency: 'USD' }
    assert.equal(await replaceWorkspace({ resources, currency: 'BRL' }, true), false)
    assert.deepEqual(stored.resources, [concurrent])

    // Only the explicit confirmation (unconditional replacement) overwrites it.
    assert.equal(await replaceWorkspace({ resources, currency: 'BRL' }), true)
    assert.deepEqual(stored.resources, resources)
    assert.equal(stored.currency, 'BRL')

    // A workspace that is still empty imports directly, without confirmation.
    stored = { id: 'workspace', resources: [], currency: 'USD' }
    assert.equal(await replaceWorkspace({ resources, currency: 'BRL' }, true), true)
    assert.deepEqual(stored.resources, resources)
  } finally {
    Object.assign(db, { transaction: originals.transaction })
    Object.assign(db.workspace, { get: originals.get, put: originals.put })
    Object.assign(db.reminders, { clear: originals.clear })
  }
})
