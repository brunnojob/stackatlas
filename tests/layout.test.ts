import test from 'node:test'
import assert from 'node:assert/strict'
import {
  SNAP_GRID_SIZE,
  autoLayout,
  mergePositions,
  positionsEqual,
  snapPosition,
  snapPositions,
  snapToGridValue,
  withPositions,
  type PositionMap,
} from '../src/layout'
import {
  canRedo,
  canUndo,
  commitHistory,
  createHistory,
  pushHistory,
  redoHistory,
  replaceHistoryPresent,
  undoHistory,
} from '../src/history'

const nodes = (...ids: string[]) => ids.map((id) => ({ id }))
const chain = [
  { source: 'a', target: 'b' },
  { source: 'b', target: 'c' },
]

test('TB layout stacks a chain top-to-bottom without overlap', () => {
  const positions = autoLayout(nodes('a', 'b', 'c'), chain, { direction: 'TB' })
  assert.deepEqual(Object.fromEntries(positions), {
    a: { x: 0, y: 0 },
    b: { x: 0, y: 132 },
    c: { x: 0, y: 264 },
  })
})

test('LR layout stacks a chain left-to-right without overlap', () => {
  const positions = autoLayout(nodes('a', 'b', 'c'), chain, { direction: 'LR' })
  assert.deepEqual(Object.fromEntries(positions), {
    a: { x: 0, y: 0 },
    b: { x: 240, y: 0 },
    c: { x: 480, y: 0 },
  })
})

test('TB and LR are transposes of each other for the same graph', () => {
  const edges = [
    { source: 'root', target: 'left' },
    { source: 'root', target: 'right' },
    { source: 'left', target: 'leaf' },
    { source: 'right', target: 'leaf' },
  ]
  // Equal steps on both axes so TB and LR positions are exact transposes.
  const square = { nodeWidth: 100, nodeHeight: 100, gapX: 20, gapY: 20 }
  const tb = autoLayout(nodes('root', 'left', 'right', 'leaf'), edges, { ...square, direction: 'TB' })
  const lr = autoLayout(nodes('root', 'left', 'right', 'leaf'), edges, { ...square, direction: 'LR' })
  // Longest-path layers: root=0, left/right=1, leaf=2.
  assert.equal(tb.get('root')?.y, 0)
  assert.equal(tb.get('left')?.y, tb.get('right')?.y)
  assert.ok(tb.get('left')?.y > tb.get('root')?.y)
  assert.equal(tb.get('leaf')?.y, tb.get('left')?.y * 2)
  assert.notEqual(tb.get('left')?.x, tb.get('right')?.x)
  assert.equal(tb.get('root')?.x, (tb.get('left')?.x + tb.get('right')?.x) / 2)
  assert.equal(tb.get('leaf')?.x, tb.get('root')?.x)
  for (const id of ['root', 'left', 'right', 'leaf']) {
    const tbPos = tb.get(id)
    const lrPos = lr.get(id)
    assert.deepEqual(lrPos, { x: tbPos?.y ?? 0, y: tbPos?.x ?? 0 })
  }
})

test('disconnected nodes share the first layer in input order', () => {
  const tb = autoLayout(nodes('a', 'b'), [], { direction: 'TB' })
  assert.deepEqual(Object.fromEntries(tb), { a: { x: 0, y: 0 }, b: { x: 240, y: 0 } })
  const lr = autoLayout(nodes('a', 'b'), [], { direction: 'LR' })
  assert.deepEqual(Object.fromEntries(lr), { a: { x: 0, y: 0 }, b: { x: 0, y: 132 } })
})

test('cycles and unknown endpoints terminate with every node placed once', () => {
  const positions = autoLayout(nodes('a', 'b', 'c'), [
    { source: 'a', target: 'b' },
    { source: 'b', target: 'a' },
    { source: 'a', target: 'ghost' },
    { source: 'ghost', target: 'c' },
    { source: 'c', target: 'c' },
  ])
  assert.deepEqual([...positions.keys()].sort(), ['a', 'b', 'c'])
  const placed = [...positions.values()].map(({ x, y }) => `${x},${y}`)
  assert.equal(new Set(placed).size, placed.length)
})

test('custom spacing and origin are honoured', () => {
  const positions = autoLayout(nodes('a', 'b'), [{ source: 'a', target: 'b' }], {
    direction: 'LR',
    nodeWidth: 100,
    nodeHeight: 50,
    gapX: 10,
    gapY: 20,
    originX: 5,
    originY: 7,
  })
  assert.deepEqual(Object.fromEntries(positions), { a: { x: 5, y: 7 }, b: { x: 115, y: 7 } })
})

test('snap-to-grid rounds positions to the grid', () => {
  assert.equal(SNAP_GRID_SIZE, 20)
  assert.equal(snapToGridValue(13), 20)
  assert.equal(snapToGridValue(9), 0)
  assert.equal(snapToGridValue(-13), -20)
  assert.deepEqual(snapPosition({ x: 13, y: 27 }), { x: 20, y: 20 })
  assert.deepEqual(snapPositions(new Map([['a', { x: 31, y: 49 }]])), new Map([['a', { x: 40, y: 40 }]]))
  assert.deepEqual(snapPosition({ x: 13, y: 27 }, 10), { x: 10, y: 30 })
})

test('withPositions overlays saved positions, falls back to node positions, and ignores unknown ids', () => {
  const canvasNodes = [
    { id: 'a', position: { x: 0, y: 0 } },
    { id: 'b', position: { x: 240, y: 0 } },
    { id: 'c', position: { x: 480, y: 0 } },
  ]
  const positioned = withPositions(canvasNodes, new Map([['b', { x: 10, y: 20 }], ['ghost', { x: 99, y: 99 }]]))
  assert.deepEqual(positioned.map((node) => node.position), [
    { x: 0, y: 0 },
    { x: 10, y: 20 },
    { x: 480, y: 0 },
  ])
  // Inputs are not mutated and untouched nodes keep their identity.
  assert.deepEqual(canvasNodes[1].position, { x: 240, y: 0 })
  assert.equal(positioned[0], canvasNodes[0])
  assert.equal(positioned[2], canvasNodes[2])
})

test('autoLayout produces valid positions for IDs like constructor and __proto__', () => {
  const positions = autoLayout(
    [{ id: 'constructor' }, { id: '__proto__' }, { id: 'a' }],
    [],
    { direction: 'TB' }
  )
  assert.ok(positions.get('constructor'))
  assert.ok(positions.get('__proto__'))
  assert.ok(positions.get('a'))
  assert.equal(positions.get('constructor')?.x, 0)
  assert.equal(positions.get('__proto__')?.x, 240)
  assert.equal(positions.get('a')?.x, 480)
})

test('withPositions handles Map with IDs like constructor and __proto__', () => {
  const canvasNodes = [
    { id: 'a', position: { x: 0, y: 0 } },
    { id: 'b', position: { x: 240, y: 0 } },
  ]
  const positions = new Map([
    ['constructor', { x: 100, y: 100 }],
    ['__proto__', { x: 200, y: 200 }],
  ])
  const positioned = withPositions(canvasNodes, positions)
  assert.deepEqual(positioned.map((node) => node.position), [{ x: 0, y: 0 }, { x: 240, y: 0 }])
  // Unknown IDs (constructor, __proto__) should not affect the nodes
})

test('default layout resolves saved positions for node IDs like constructor and __proto__', () => {
  const canvasNodes = [
    { id: 'constructor', position: { x: 0, y: 0 } },
    { id: '__proto__', position: { x: 240, y: 0 } },
    { id: 'a', position: { x: 480, y: 0 } },
  ]
  const saved = new Map([
    ['constructor', { x: 20, y: 40 }],
    ['__proto__', { x: 260, y: 40 }],
  ])
  const positioned = withPositions(canvasNodes, saved)
  assert.deepEqual(positioned.map((node) => node.position), [
    { x: 20, y: 40 },
    { x: 260, y: 40 },
    { x: 480, y: 0 },
  ])
})

test('mergePositions keeps Map semantics for IDs like constructor and __proto__', () => {
  const base = new Map([
    ['constructor', { x: 0, y: 0 }],
    ['a', { x: 240, y: 0 }],
  ])
  const merged = mergePositions(base, new Map([
    ['__proto__', { x: 10, y: 20 }],
    ['constructor', { x: 30, y: 40 }],
  ]))
  assert.ok(merged instanceof Map)
  assert.deepEqual(merged.get('__proto__'), { x: 10, y: 20 })
  assert.deepEqual(merged.get('constructor'), { x: 30, y: 40 })
  assert.deepEqual(merged.get('a'), { x: 240, y: 0 })
  // The base map is not mutated.
  assert.deepEqual(base.get('constructor'), { x: 0, y: 0 })
  assert.equal(base.has('__proto__'), false)
})

test('positionsEqual works with Map containing IDs like constructor and __proto__', () => {
  const a = new Map([
    ['constructor', { x: 1, y: 2 }],
    ['__proto__', { x: 3, y: 4 }],
    ['a', { x: 5, y: 6 }],
  ])
  const b = new Map([
    ['constructor', { x: 1, y: 2 }],
    ['__proto__', { x: 3, y: 4 }],
    ['a', { x: 5, y: 6 }],
  ])
  assert.ok(positionsEqual(a, b))
})

test('positionsEqual detects difference with Map containing IDs like constructor and __proto__', () => {
  const a = new Map([
    ['constructor', { x: 1, y: 2 }],
    ['a', { x: 5, y: 6 }],
  ])
  const b = new Map([
    ['constructor', { x: 1, y: 3 }],  // different y
    ['a', { x: 5, y: 6 }],
  ])
  assert.ok(!positionsEqual(a, b))
})

test('history is capped at the limit, oldest entries dropped first', () => {
  // The canvas builds fresh default nodes on every mount; the parent-held
  // history is what carries positions and undo across the switch.
  const canvasNodes = [
    { id: 'a', position: { x: 0, y: 0 } },
    { id: 'b', position: { x: 240, y: 0 } },
    { id: 'c', position: { x: 480, y: 0 } },
  ]
  let history = createHistory<PositionMap>(new Map())
  // TB differs from the default row positions, so a fallback could not pass.
  history = pushHistory(history, autoLayout(canvasNodes, chain, { direction: 'TB' }), 50, positionsEqual)

  // Execution Queue opens (canvas unmounts), then Topology Canvas returns
  // (canvas remounts and re-applies the parent-held present).
  const restored = withPositions(canvasNodes, history.present)
  assert.deepEqual(restored.map((node) => node.position), [
    { x: 0, y: 0 },
    { x: 0, y: 132 },
    { x: 0, y: 264 },
  ])
  assert.ok(canUndo(history), 'Undo stays enabled after returning to the canvas')

  history = undoHistory(history)
  assert.deepEqual(withPositions(canvasNodes, history.present).map((node) => node.position), [
    { x: 0, y: 0 },
    { x: 240, y: 0 },
    { x: 480, y: 0 },
  ])
})

test('positionsEqual compares maps by value', () => {
  assert.ok(positionsEqual(new Map([['a', { x: 1, y: 2 }]]), new Map([['a', { x: 1, y: 2 }]])))
  assert.ok(!positionsEqual(new Map([['a', { x: 1, y: 2 }]]), new Map([['a', { x: 1, y: 3 }]])))
  assert.ok(!positionsEqual(new Map([['a', { x: 1, y: 2 }]]), new Map([['a', { x: 1, y: 2 }], ['b', { x: 0, y: 0 }]])))
})

test('undo/redo walks pushed snapshots and clears the future on a new push', () => {
  const first = new Map([['a', { x: 0, y: 0 }]])
  const second = new Map([['a', { x: 240, y: 0 }]])
  const third = new Map([['a', { x: 0, y: 132 }]])
  let history = createHistory(first)
  assert.ok(!canUndo(history))
  assert.ok(!canRedo(history))

  history = pushHistory(history, second, 50, positionsEqual)
  history = pushHistory(history, third, 50, positionsEqual)
  assert.ok(canUndo(history))

  history = undoHistory(history)
  assert.deepEqual(history.present, second)
  assert.ok(canRedo(history))

  history = undoHistory(history)
  assert.deepEqual(Object.fromEntries(history.present), Object.fromEntries(first))
  assert.ok(!canUndo(history))
  assert.equal(undoHistory(history), history)

  history = redoHistory(history)
  assert.deepEqual(Object.fromEntries(history.present), Object.fromEntries(second))

  // A fresh push after undo discards the redo branch.
  history = pushHistory(history, new Map([['a', { x: 99, y: 99 }]]), 50, positionsEqual)
  assert.deepEqual(Object.fromEntries(history.present), { a: { x: 99, y: 99 } })
  assert.ok(!canRedo(history))

  // Pushing an equal snapshot is a no-op.
  assert.equal(pushHistory(history, new Map([['a', { x: 99, y: 99 }]]), 50, positionsEqual), history)
})

test('positions work with IDs like constructor and __proto__ (no prototype pollution)', () => {
  const positions = new Map([
    ['constructor', { x: 10, y: 20 }],
    ['__proto__', { x: 30, y: 40 }],
    ['a', { x: 0, y: 0 }],
  ])
  assert.equal(positions.get('constructor')?.x, 10)
  assert.equal(positions.get('__proto__')?.x, 30)
  assert.equal(positions.get('a')?.x, 0)
  assert.equal(positions.get('missing'), undefined)
})

test('history is capped at the limit, oldest entries dropped first', () => {
  let history = createHistory(0)
  for (let value = 1; value <= 5; value += 1) history = pushHistory(history, value, 3)
  assert.equal(history.present, 5)
  assert.deepEqual(history.past, [2, 3, 4])
})

test('commitHistory records the pre-drag snapshot once, after live replacements', () => {
  const start = new Map([['a', { x: 0, y: 0 }]])
  let history = createHistory(start)
  history = replaceHistoryPresent(history, new Map([['a', { x: 40, y: 0 }]]))
  history = replaceHistoryPresent(history, new Map([['a', { x: 80, y: 0 }]]))
  assert.ok(!canUndo(history))

  history = commitHistory(history, start, 50, positionsEqual)
  assert.ok(canUndo(history))
  assert.deepEqual(Object.fromEntries(history.present), { a: { x: 80, y: 0 } })

  history = undoHistory(history)
  assert.deepEqual(Object.fromEntries(history.present), Object.fromEntries(start))

  // Committing an unchanged snapshot adds nothing.
  const unchanged = createHistory(start)
  assert.deepEqual(Object.fromEntries(commitHistory(unchanged, start, 50, positionsEqual).present), Object.fromEntries(start))
})
