import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { mergeBackup } from '../src/backupDiff'
import { equalResourceSnapshots } from '../src/canvasHistory'
import { addNote, noteDiff, removeNote, updateNote } from '../src/canvasNotes'
import { backupPayload, encryptWorkspace, readBackupFile, renewalsCsv } from '../src/files'
import { exportSchema, type CanvasNote, type Resource } from '../src/model'
import { changeCanvasNotes, db, observeResourceChanges, replaceWorkspace, restoreBackup } from '../src/storage'

const project: Resource = {
  id: 'proj', kind: 'project', name: 'API', notes: '', status: 'Paused',
  stack: 'TypeScript', repository: '', nextSteps: '', databaseIds: [], subscriptionIds: [],
}
const note: CanvasNote = { id: 'note-1', text: 'Needs a read replica\nin Q2', x: 12, y: -40 }
const file = (value: unknown) => new File([JSON.stringify(value)], 'workspace.json', { type: 'application/json' })

test('notes can be added, edited, moved and deleted without touching other notes', () => {
  const second = { ...note, id: 'note-2' }
  const notes = addNote(addNote([], note), second)
  const edited = updateNote(notes, note.id, () => ({ text: 'Legacy auth' }))
  const moved = updateNote(edited, note.id, ({ x }) => ({ x: x + 10 }))
  assert.deepEqual(moved, [{ ...note, text: 'Legacy auth', x: 22 }, second])
  assert.deepEqual(removeNote(moved, note.id), [second])
  assert.deepEqual(noteDiff(notes, moved), { added: 0, updated: 1, removed: 0 })
  assert.deepEqual(noteDiff(notes, [second, { ...note, id: 'note-3' }]), { added: 1, updated: 0, removed: 1 })
})

test('notes round-trip through plain and encrypted workspace JSON', async () => {
  const payload = backupPayload([project], 'USD', [note])
  assert.deepEqual((await readBackupFile(file(payload))).canvasNotes, [note])
  const encrypted = await encryptWorkspace([project], 'USD', 'test', [note])
  assert.deepEqual((await readBackupFile(file(encrypted), 'test')).canvasNotes, [note])
})

test('workspaces without notes keep the old shape and still load', async () => {
  const payload = backupPayload([project], 'USD', [])
  assert.equal('canvasNotes' in payload, false)
  assert.deepEqual(await readBackupFile(file(payload)), { resources: [project], currency: 'USD' })
})

test('invalid notes and duplicate note IDs are rejected', () => {
  const parse = (canvasNotes: unknown[]) => exportSchema.safeParse({ ...backupPayload([project], 'USD'), canvasNotes }).success
  assert.equal(parse([note]), true)
  assert.equal(parse([note, note]), false)
  assert.equal(parse([{ ...note, id: project.id }]), false)
  assert.equal(parse([{ ...note, x: 'left' }]), false)
  assert.equal(parse([{ ...note, color: 'red' }]), false)
})

test('merging a backup keeps local notes and takes the backup version of matching ones', () => {
  const local = { ...note, id: 'local' }
  const merged = mergeBackup(
    { resources: [], currency: 'USD', canvasNotes: [note, local] },
    { resources: [project], currency: 'USD', canvasNotes: [{ ...note, text: 'newer' }] },
  )
  assert.ok(typeof merged !== 'string')
  assert.deepEqual(merged.canvasNotes, [{ ...note, text: 'newer' }, local])
})

test('a note-only change is an undoable workspace change', () => {
  const before = { resources: [project], currency: 'USD' as const }
  assert.equal(equalResourceSnapshots(before, { ...before, canvasNotes: [] }), true)
  assert.equal(equalResourceSnapshots(before, { ...before, canvasNotes: [note] }), false)
})

test('notes are saved beside resources, reported for undo, and protected from a silent replace', async () => {
  let stored: Record<string, unknown> = { id: 'workspace', resources: [project], currency: 'USD' }
  const originals = { transaction: db.transaction, get: db.workspace.get, update: db.workspace.update, put: db.workspace.put }
  Object.assign(db, { transaction: (...args: unknown[]) => (args.at(-1) as () => Promise<unknown>)() })
  Object.assign(db.workspace, {
    get: async () => stored,
    update: async (_id: string, patch: object) => { stored = { ...stored, ...patch }; return 1 },
    put: async (value: Record<string, unknown>) => { stored = value },
  })
  const changes: unknown[] = []
  const stop = observeResourceChanges((change) => changes.push(change.after.canvasNotes))
  try {
    await changeCanvasNotes((notes) => addNote(notes, note))
    assert.deepEqual(stored.canvasNotes, [note])
    assert.deepEqual(stored.resources, [project])
    assert.deepEqual(changes, [[note]])

    stored = { ...stored, resources: [] }
    assert.equal(await replaceWorkspace({ resources: [project] }, true), false)
    assert.deepEqual(stored.canvasNotes, [note])
  } finally {
    stop()
    Object.assign(db, { transaction: originals.transaction })
    Object.assign(db.workspace, { get: originals.get, update: originals.update, put: originals.put })
  }
})

test('the CSV export and the workspace action leave notes out', async (t) => {
  assert.equal(renewalsCsv([project], 'USD').includes('read replica'), false)
  const directory = await mkdtemp(join(tmpdir(), 'stackatlas-notes-'))
  t.after(() => rm(directory, { recursive: true, force: true }))
  const path = join(directory, 'workspace.json')
  const run = async (canvasNotes: unknown[]) => {
    await writeFile(path, JSON.stringify({ ...backupPayload([project], 'USD'), canvasNotes }))
    return spawnSync(process.execPath, ['bin/action.js', '--', path], { encoding: 'utf8', env: {} })
  }
  const valid = await run([note])
  assert.equal(valid.status, 0, valid.stderr)
  assert.match(valid.stdout, /\| 0 \| 1 \| 0 \| 0 \| 0 \|/)
  assert.equal(valid.stdout.includes('read replica'), false)
  assert.equal((await run([{ ...note, x: null }])).status, 1)
})

test('merging valid backups cannot introduce a shared note and resource ID', () => {
  const withNote = { resources: [], canvasNotes: [{ ...note, id: project.id }], currency: 'USD' as const }
  const withProject = { resources: [project], currency: 'USD' as const }
  for (const [current, incoming] of [[withNote, withProject], [withProject, withNote]]) {
    assert.equal(mergeBackup(current, incoming), 'Cannot merge a canvas note and a resource with the same ID.')
  }
  const invalid = { ...withProject, canvasNotes: withNote.canvasNotes }
  assert.throws(() => restoreBackup(withProject, invalid, true), /Note IDs must be unique/)
})
