import test from 'node:test'
import assert from 'node:assert/strict'
import { edgeStyle, exportSchema, makeResource, pruneEdgeStyles, type Project, type Resource } from '../src/model'
import { copyProjectStack } from '../src/projectCopy'
import { backupPayload } from '../src/files'
import { decodeSnapshot, encodeSnapshot } from '../src/snapshot'

const today = '2026-01-01'
const database = { ...makeResource('database', today), id: 'db', name: 'Database' } as Resource
const project = { ...makeResource('project', today), id: 'app', name: 'App', databaseIds: ['db'] } as Project
const styled = { ...project, edgeStyles: [{ targetId: 'db', style: 'dashed' as const, flow: true }] }

test('edge styles survive backup serialization and old workspaces omit the field', () => {
  const old = exportSchema.parse(backupPayload([project, database], 'USD'))
  assert.ok(!('edgeStyles' in old.resources[0]))
  const imported = exportSchema.parse(JSON.parse(JSON.stringify(backupPayload([styled, database], 'USD'))))
  assert.deepEqual(imported.resources[0].edgeStyles, styled.edgeStyles)
})

test('shareable snapshots preserve optional edge styles', async () => {
  const snapshot = await decodeSnapshot(await encodeSnapshot([styled, database], 'USD'))
  assert.deepEqual(snapshot.resources[0].edgeStyles, styled.edgeStyles)
})

test('edge styles default to solid without flow and validate outgoing links', () => {
  assert.deepEqual(edgeStyle(project, 'db'), { style: 'solid', flow: false })
  assert.deepEqual(edgeStyle(styled, 'db'), { style: 'dashed', flow: true })
  const backup = (edgeStyles: Project['edgeStyles']) => backupPayload([{ ...project, edgeStyles }, database], 'USD')
  assert.equal(exportSchema.safeParse(backup([{ targetId: 'db', style: 'dashed' }])).success, true)
  assert.equal(exportSchema.safeParse(backup([{ targetId: 'db', style: 'dotted' as 'dashed' }])).success, false)
  assert.equal(exportSchema.safeParse(backup([{ targetId: 'missing', style: 'dashed' }])).success, false)
  assert.equal(exportSchema.safeParse(backup([{ targetId: 'db', style: 'dashed' }, { targetId: 'db', style: 'solid' }])).success, false)
})

test('pruning drops missing links and default solid styles, and omits the unused field', () => {
  assert.ok(!('edgeStyles' in pruneEdgeStyles({ ...project, edgeStyles: [{ targetId: 'db', style: 'solid' }] })))
  assert.ok(!('edgeStyles' in pruneEdgeStyles({ ...project, databaseIds: [], edgeStyles: [{ targetId: 'db', style: 'dashed' }] })))
  assert.deepEqual(pruneEdgeStyles(styled).edgeStyles, styled.edgeStyles)
  assert.deepEqual(pruneEdgeStyles({ ...project, edgeStyles: [{ targetId: 'db', style: 'solid', flow: true }] }).edgeStyles, [
    { targetId: 'db', style: 'solid', flow: true },
  ])
})

test('duplicating a project remaps its edge styles to the copied target', () => {
  const copy = copyProjectStack(styled, [styled, database], ' Copy')
  const target = copy.resources.find(({ kind }) => kind === 'database')
  assert.ok(target)
  assert.deepEqual(copy.project.edgeStyles, [{ targetId: target.id, style: 'dashed', flow: true }])
  assert.doesNotThrow(() => exportSchema.parse(backupPayload(copy.resources, 'USD')))
})
