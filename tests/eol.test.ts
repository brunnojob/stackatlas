import test from 'node:test'
import assert from 'node:assert/strict'
import { defaultCurrency, eolState, eolWarningDays, exportSchema, resourceSchema, type Resource } from '../src/model'
import { decryptWorkspace, encryptWorkspace, readBackupFile } from '../src/files'
import { compareWorkspaces } from '../src/workspaceDiff'

const database: Resource = {
  id: 'db-1', kind: 'database', name: 'Primary DB', notes: '', engine: 'PostgreSQL', environment: 'Prod', status: 'Healthy', subscriptionIds: [], eolDate: '2027-11-11',
}
const service: Resource = {
  id: 'svc-1', kind: 'service', name: 'Worker', notes: '', serviceType: 'Worker', environment: 'Prod', status: 'Healthy', subscriptionIds: [],
}
const project: Resource = {
  id: 'proj-1', kind: 'project', name: 'Checkout', notes: '', status: 'In progress', stack: 'Node 18', repository: '', nextSteps: '', databaseIds: [], subscriptionIds: [], eolDate: '2027-04-30',
}

test('resourceSchema accepts an optional eolDate on any node and rejects malformed dates', () => {
  assert.equal(resourceSchema.parse(database).eolDate, '2027-11-11')
  assert.equal(resourceSchema.parse(service).eolDate, undefined)
  assert.equal(resourceSchema.parse(project).eolDate, '2027-04-30')

  assert.equal(resourceSchema.safeParse({ ...database, eolDate: '11/11/2027' }).success, false)
  assert.equal(resourceSchema.safeParse({ ...database, eolDate: '2027-13-01' }).success, false)
})

test('eolState warns within 90 days and after the date, and stays quiet before the window', () => {
  assert.equal(eolState(undefined, '2026-01-01'), null)
  assert.equal(eolState('2026-01-01', '2026-01-01'), 'soon')
  assert.equal(eolState('2025-12-31', '2026-01-01'), 'expired')
  // 90 days after 2026-01-01 is still inside the warning window, 91 days is not.
  assert.equal(eolState('2026-04-01', '2026-01-01'), 'soon')
  assert.equal(eolState('2026-04-02', '2026-01-01'), null)
  assert.equal(eolWarningDays, 90)
  assert.equal(eolState('2030-06-30', '2026-01-01'), null)
})

test('eolDate persists across plain and encrypted workspace round-trips and appears in diffs', async () => {
  const resources = [database, service, project]
  const plainJson = JSON.stringify({
    format: 'stackatlas',
    version: 1,
    exportedAt: '2026-12-30T12:00:00.000Z',
    currency: defaultCurrency,
    resources,
  })
  const plainBackup = await readBackupFile(new File([plainJson], 'workspace.json', { type: 'application/json' }))
  assert.deepEqual(plainBackup.resources.map((item) => item.eolDate), ['2027-11-11', undefined, '2027-04-30'])

  const encrypted = await encryptWorkspace(resources, defaultCurrency, 'test-passphrase')
  const decrypted = await decryptWorkspace(encrypted, 'test-passphrase')
  assert.deepEqual(decrypted.resources.map((item) => item.eolDate), ['2027-11-11', undefined, '2027-04-30'])

  const parsed = exportSchema.parse(JSON.parse(plainJson))
  assert.equal(parsed.resources[0].eolDate, '2027-11-11')

  const diff = compareWorkspaces(
    { resources: [service], currency: defaultCurrency },
    { resources: [{ ...service, eolDate: '2027-01-15' }], currency: defaultCurrency },
  )
  assert.deepEqual(diff.modified[0].fields, [{ field: 'eolDate', before: undefined, after: '2027-01-15' }])
})
