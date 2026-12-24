import test from 'node:test'
import assert from 'node:assert/strict'
import { rankItems, resolvePaletteKey } from '../src/commandPaletteLogic.js'

type Item = {
  name: string
  type: string
  domain: string
  keywords: string[]
  category?: string
}

const exportAction: Item = {
  name: 'Export Backup JSON',
  type: 'Download all saved projects and resources as JSON.',
  domain: '',
  keywords: ['Export JSON', 'Backup', 'download'],
}

const exportProject: Item = {
  name: 'Export',
  type: 'Live · React',
  domain: '',
  keywords: ['Export', 'Live', 'React'],
}

test('exact resource name ranks ahead of action prefix matches', () => {
  const ranked = rankItems([exportAction, exportProject], 'Export')
  assert.equal(ranked[0]?.name, 'Export')
  assert.equal(ranked[1]?.name, 'Export Backup JSON')
})

test('pressing Enter selects the exact project match, not the export action', () => {
  const ranked = rankItems([exportAction, exportProject], 'Export')
  assert.deepEqual(resolvePaletteKey('Enter', { items: ranked, activeIndex: 0 }), {
    type: 'select',
    item: exportProject,
  })
})

test('actions stay selectable with an explicit query', () => {
  const ranked = rankItems([exportAction, exportProject], 'Export JSON')
  assert.equal(ranked[0]?.name, 'Export Backup JSON')
  assert.deepEqual(resolvePaletteKey('Enter', { items: ranked, activeIndex: 0 }), {
    type: 'select',
    item: exportAction,
  })
})

test('arrow keys move and wrap the active selection', () => {
  const ranked = rankItems([exportAction, exportProject], 'Export')
  assert.deepEqual(resolvePaletteKey('ArrowDown', { items: ranked, activeIndex: 1 }), { type: 'move', index: 0 })
  assert.deepEqual(resolvePaletteKey('ArrowUp', { items: ranked, activeIndex: 0 }), { type: 'move', index: 1 })
})

test('exact resource name ranks ahead of an action with the same exact name', () => {
  const exactAction: Item = {
    name: 'Export',
    type: 'Download all saved projects and resources as JSON.',
    domain: '',
    keywords: ['download'],
    category: 'Actions',
  }
  const exactProject: Item = { ...exportProject, category: 'Execution Queue' }
  const ranked = rankItems([exactAction, exactProject], 'Export')
  assert.equal(ranked[0]?.name, 'Export')
  assert.equal(ranked[0]?.category, 'Execution Queue')
  assert.deepEqual(resolvePaletteKey('Enter', { items: ranked, activeIndex: 0 }), {
    type: 'select',
    item: exactProject,
  })
})

test('exact name match ignores surrounding whitespace in the resource name', () => {
  const paddedProject: Item = { ...exportProject, name: '  Export  ' }
  const ranked = rankItems([exportAction, paddedProject], 'Export')
  assert.equal(ranked[0]?.name, '  Export  ')
  assert.deepEqual(resolvePaletteKey('Enter', { items: ranked, activeIndex: 0 }), {
    type: 'select',
    item: paddedProject,
  })
})

test('actions stay reachable with ArrowDown after an exact project match', () => {
  const ranked = rankItems([exportAction, exportProject], 'Export')
  assert.deepEqual(resolvePaletteKey('ArrowDown', { items: ranked, activeIndex: 0 }), { type: 'move', index: 1 })
  assert.deepEqual(resolvePaletteKey('Enter', { items: ranked, activeIndex: 1 }), {
    type: 'select',
    item: exportAction,
  })
})

test('Escape closes the palette even when there are no results', () => {
  assert.deepEqual(resolvePaletteKey('Escape', { items: [], activeIndex: 0 }), { type: 'close' })
})

test('a decomposed project name still beats the matching Portuguese action', () => {
  const name = 'Filtrar vencimentos próximos'
  const action = { ...exportAction, name, category: 'Actions' }
  const project = { ...exportProject, name: name.normalize('NFD'), category: 'Execution Queue' }
  for (const query of [name, project.name]) {
    const ranked = rankItems([action, project], query)
    assert.deepEqual(ranked, [project, action])
    assert.deepEqual(resolvePaletteKey('Enter', { items: ranked, activeIndex: 0 }), {
      type: 'select',
      item: project,
    })
  }
})

test('a decomposed query keeps exact matches ahead of prefixes without removing accents', () => {
  const exact = { ...exportProject, name: 'Produção' }
  const prefix = { ...exportProject, name: 'Produção API' }
  const plain = { ...exportProject, name: 'Producao' }
  const ranked = rankItems([prefix, plain, exact], ' PRODUÇÃO '.normalize('NFD'))
  assert.deepEqual(ranked, [exact, prefix])
})
