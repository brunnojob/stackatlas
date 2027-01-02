import assert from 'node:assert/strict'
import test from 'node:test'
import { backupDiff, mergeBackup, type Backup } from '../src/backupDiff'
import { backupPayload, encryptWorkspace, readBackupFile } from '../src/files'
import type { Database, Domain, Project, Service, Subscription } from '../src/model'
import { db, deleteResource, restoreBackup } from '../src/storage'

const project: Project = {
  kind: 'project', id: 'p', name: 'App', notes: '', stack: '', repository: '', nextSteps: '',
  status: 'Paused', databaseIds: [], subscriptionIds: [],
}
const bill: Subscription = {
  kind: 'subscription', id: 'bill', name: 'Plan', notes: '', provider: 'Example',
  cycle: 'Annual', billsOn: '2027-01-01', amount: 40,
}
const local: Backup = { resources: [project, bill], currency: 'EUR' }
const backup: Backup = { resources: [{ ...project, nextSteps: 'Ship' }], currency: 'USD' }

test('merge uses complete matching records and preserves local-only entries and their currency', () => {
  const merged = mergeBackup(local, backup)
  assert.deepEqual(merged, { resources: [...backup.resources, bill], currency: 'EUR' })
  assert.equal(project.nextSteps, '')
  assert.equal(backupDiff(local.resources, backup.resources).nodes.removed, 1)
  assert.deepEqual(backupDiff(local.resources, [bill, ...backup.resources]), {
    projects: { added: 0, updated: 1, removed: 0 },
    nodes: { added: 0, updated: 0, removed: 0 },
    links: { added: 0, removed: 0 },
  })
})

test('counts each link, including shared subscriptions, and detects a changed destination', () => {
  const service: Service = { kind: 'service', id: 's', name: 'Worker', notes: '', status: 'Healthy', serviceType: 'Worker', environment: 'Prod', subscriptionIds: ['bill'] }
  const database: Database = { kind: 'database', id: 'd', name: 'DB', notes: '', status: 'Healthy', engine: 'Redis', environment: 'Prod', subscriptionIds: ['bill'] }
  const domain: Domain = { kind: 'domain', id: 'web', name: 'example.org', notes: '', projectId: 'p', annualCost: 5, autoRenew: true, registrar: 'Example', expiresOn: '2027-01-01' }
  const other = { ...project, id: 'p2' }
  const before = [project, other, { ...domain, projectId: 'p2' }, bill]
  const after = [{ ...project, databaseIds: ['d'], serviceIds: ['s'], subscriptionIds: ['bill'] }, other, domain, service, database, bill]
  assert.deepEqual(backupDiff(before, after), {
    projects: { added: 0, updated: 1, removed: 0 },
    nodes: { added: 2, updated: 1, removed: 0 },
    links: { added: 6, removed: 1 },
  })
  assert.deepEqual(backupDiff(after, [...after].reverse()).links, { added: 0, removed: 0 })
})

test('counts linked resource connections and cleans them up when a target is deleted', async (t) => {
  const service: Service = {
    kind: 'service', id: 's', name: 'API', notes: '', status: 'Healthy', serviceType: 'API',
    environment: 'Prod', subscriptionIds: [],
  }
  const linked: Service = { ...service, linkedIds: ['d'], edgeLabels: [{ targetId: 'd', label: 'SQL' }] }
  const database: Database = {
    kind: 'database', id: 'd', name: 'DB', notes: '', status: 'Healthy', engine: 'PostgreSQL',
    environment: 'Prod', subscriptionIds: [],
  }
  assert.deepEqual(backupDiff([service, database], [linked, database]).links, { added: 1, removed: 0 })
  assert.deepEqual(backupDiff([linked, database], [service, database]).links, { added: 0, removed: 1 })

  let stored: { id: 'workspace'; resources: (Service | Database)[]; currency: string } = {
    id: 'workspace', resources: [linked, database], currency: 'USD',
  }
  t.mock.method(db, 'transaction', (...args: unknown[]) => (args.at(-1) as () => Promise<void>)())
  t.mock.method(db.workspace, 'get', async () => stored)
  t.mock.method(db.workspace, 'put', async (next: typeof stored) => {
    stored = next
    return next.id
  })
  await deleteResource('d')
  assert.equal(stored.resources.length, 1)
  const remaining = stored.resources[0]
  assert.ok(remaining.kind === 'service')
  assert.equal(remaining.linkedIds, undefined)
  assert.equal(remaining.edgeLabels, undefined)
})

test('blocks cross-kind ID collisions and mixed amounts without blocking replacement', () => {
  const conflict: Backup = { ...local, resources: [{ ...bill, id: 'p' }] }
  assert.equal(typeof mergeBackup(local, conflict), 'string')
  const diff = backupDiff(local.resources, conflict.resources)
  assert.equal(diff.projects.removed, 1)
  assert.equal(diff.nodes.added, 1)
  const usd: Backup = { resources: [{ ...bill, id: 'b2' }], currency: 'USD' }
  assert.equal(typeof mergeBackup(local, usd), 'string')
  assert.deepEqual(mergeBackup({ currency: 'EUR', resources: [] }, usd), usd)
})

test('restoring the same IDs can change the currency without changing any records', () => {
  const usd = { ...local, currency: 'USD' } as const
  assert.deepEqual(mergeBackup(local, usd), usd)
  assert.deepEqual(backupDiff(local.resources, usd.resources), {
    projects: { added: 0, updated: 0, removed: 0 },
    nodes: { added: 0, updated: 0, removed: 0 },
    links: { added: 0, removed: 0 },
  })
})

test('plain and encrypted backups produce the same preview before any write', async () => {
  const plain = backupPayload(backup.resources, backup.currency)
  const encrypted = await encryptWorkspace(backup.resources, backup.currency, 'test')
  for (const data of [plain, encrypted]) {
    const parsed = await readBackupFile(new File([JSON.stringify(data)], 'backup.json'), 'test')
    assert.deepEqual(backupDiff(local.resources, parsed.resources), backupDiff(local.resources, backup.resources))
    assert.deepEqual(mergeBackup(local, parsed), mergeBackup(local, backup))
  }
})

test('rechecks resources and currency inside the write transaction and only clears reminders on replace', async (t) => {
  const put = t.mock.method(db.workspace, 'put', async () => 'workspace')
  const clear = t.mock.method(db.reminders, 'clear', async () => {})
  t.mock.method(db, 'transaction', (...args: unknown[]) => (args.at(-1) as () => Promise<boolean>)())
  t.mock.method(db.workspace, 'get', async () => ({ ...local, id: 'workspace' }))

  assert.equal(await restoreBackup({ ...local, resources: [] }, backup, false), false)
  assert.equal(await restoreBackup({ ...local, currency: 'USD' }, backup, true), false)
  assert.equal(put.mock.callCount(), 0)
  assert.equal(clear.mock.callCount(), 0)
  const merged = mergeBackup(local, backup)
  if (typeof merged === 'string') assert.fail(merged)
  assert.equal(await restoreBackup(local, merged, true), true)
  assert.equal(clear.mock.callCount(), 0)
  assert.equal(await restoreBackup(local, backup, false), true)
  assert.equal(put.mock.callCount(), 2)
  assert.equal(clear.mock.callCount(), 1)
})
