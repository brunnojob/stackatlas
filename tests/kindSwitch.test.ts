import test from 'node:test'
import assert from 'node:assert/strict'
import { exportSchema, makeResource, type Resource } from '../src/model'
import { backupPayload } from '../src/files'
import { hasKindSpecificData, switchResourceKind } from '../src/kindSwitch'

const today = '2026-01-01'
const api = { ...makeResource('service', today), id: 'api', name: 'API' } as Resource
const linkedDatabase = {
  ...makeResource('database', today), id: 'db', name: 'DB',
  linkedIds: ['api'], edgeLabels: [{ targetId: 'api', label: 'SQL' }],
} as Resource

test('switching between database and service keeps linked resources and their labels', () => {
  assert.equal(hasKindSpecificData(linkedDatabase, 'service'), false)
  const switched = switchResourceKind(linkedDatabase, 'service', today)
  assert.equal(switched.kind, 'service')
  if (switched.kind === 'service') {
    assert.deepEqual(switched.linkedIds, ['api'])
    assert.deepEqual(switched.edgeLabels, [{ targetId: 'api', label: 'SQL' }])
  }
  assert.ok(exportSchema.safeParse(backupPayload([api, switched], 'USD')).success)
})

test('switching to a kind without linked resources drops links and flags the loss', () => {
  assert.equal(hasKindSpecificData(linkedDatabase, 'project'), true)
  const project = switchResourceKind(linkedDatabase, 'project', today)
  assert.equal(project.kind, 'project')
  assert.ok(!('linkedIds' in project))
  assert.equal(project.edgeLabels, undefined)
  assert.ok(exportSchema.safeParse(backupPayload([api, project], 'USD')).success)
})
