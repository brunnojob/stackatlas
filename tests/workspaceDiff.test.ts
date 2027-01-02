import test from 'node:test'
import assert from 'node:assert/strict'
import { makeDemo } from '../src/demo'
import { makeTranslator } from '../src/i18n'
import type { Database, Domain, Project, Resource, Service, Subscription } from '../src/model'
import { compareWorkspaces } from '../src/workspaceDiff'

const project: Project = {
  kind: 'project', id: 'app', name: 'App', notes: '', status: 'Synced', stack: 'React', repository: '',
  nextSteps: '', databaseIds: ['db'], subscriptionIds: [], updatedAt: '2027-01-01T00:00:00.000Z',
}
const database: Database = { kind: 'database', id: 'db', name: 'main', notes: '', engine: 'PostgreSQL', environment: 'Prod', status: 'Healthy', subscriptionIds: [] }
const domain: Domain = { kind: 'domain', id: 'web', name: 'app.example', notes: '', registrar: 'Example', expiresOn: '2027-01-01', autoRenew: true, annualCost: 12, projectId: 'app' }
const plan: Subscription = { kind: 'subscription', id: 'plan', name: 'Plan', notes: '', provider: 'Example', cycle: 'Monthly', amount: 9, billsOn: '2027-01-01' }

const compare = (before: Resource[], after: Resource[]) =>
  compareWorkspaces({ resources: before, currency: 'USD' }, { resources: after, currency: 'USD' })

test('the same workspace has no differences, whatever the order or save time', () => {
  const demo = makeDemo(makeTranslator('en'))
  assert.equal(compare(demo, structuredClone(demo).reverse()).identical, true)
  const saved: Project = { ...project, updatedAt: '2027-02-02T00:00:00.000Z', serviceIds: [], pauseReason: '' }
  assert.equal(compare([project, database], [database, saved]).identical, true)
})

test('lists added, removed and modified resources with both values', () => {
  const diff = compare([project, database, domain], [project, database, { ...domain, expiresOn: '2028-01-01', annualCost: 15 }, plan])
  assert.deepEqual(diff.added, [plan])
  assert.deepEqual(diff.removed, [])
  assert.deepEqual(diff.modified.map(({ after, fields }) => [after.id, fields]), [['web', [
    { field: 'expiresOn', before: '2027-01-01', after: '2028-01-01' },
    { field: 'annualCost', before: 12, after: 15 },
  ]]])
  assert.equal(diff.identical, false)
  assert.deepEqual(compare([plan], []).removed, [plan])
})

test('reports link changes as connections instead of resource edits', () => {
  const labeled: Project = { ...project, edgeLabels: [{ targetId: 'db', label: 'SQL' }] }
  const relabeled = compare([project, database], [labeled, database])
  assert.deepEqual(relabeled.modified, [])
  assert.deepEqual(relabeled.connections.relabeled, [{ id: 'app:db', from: 'App', to: 'main', before: undefined, after: 'SQL' }])

  const moved = compare([labeled, database, plan], [{ ...project, databaseIds: [], subscriptionIds: ['plan'] }, database, plan])
  assert.deepEqual(moved.modified, [])
  assert.deepEqual(moved.connections.added.map(({ id }) => id), ['app:plan'])
  assert.deepEqual(moved.connections.removed, [{ id: 'app:db', from: 'App', to: 'main', before: 'SQL' }])
})

test('reports linked resource changes as connections', () => {
  const service: Service = {
    kind: 'service', id: 'api', name: 'API', notes: '', status: 'Healthy', serviceType: 'API',
    environment: 'Prod', subscriptionIds: [],
  }
  const linked: Service = { ...service, linkedIds: ['db'], edgeLabels: [{ targetId: 'db', label: 'SQL' }] }
  const added = compare([service, database], [linked, database])
  assert.deepEqual(added.modified, [])
  assert.deepEqual(added.connections.added, [{ id: 'api:db', from: 'API', to: 'main', after: 'SQL' }])
  const removed = compare([linked, database], [service, database])
  assert.deepEqual(removed.modified, [])
  assert.deepEqual(removed.connections.removed, [{ id: 'api:db', from: 'API', to: 'main', before: 'SQL' }])
})

test('an ID reused for another kind is a removal and an addition', () => {
  const reused: Database = { ...database, id: 'plan' }
  const diff = compare([plan], [reused])
  assert.deepEqual([diff.added, diff.removed, diff.modified], [[reused], [plan], []])
})

test('a currency change alone is a difference', () => {
  const diff = compareWorkspaces({ resources: [plan], currency: 'USD' }, { resources: [plan], currency: 'EUR' })
  assert.equal(diff.identical, false)
  assert.deepEqual(diff.modified, [])
})
