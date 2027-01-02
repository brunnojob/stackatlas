import test from 'node:test'
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { exportSchema, outgoingTargets } from '../src/model'

const run = promisify(execFile)
const script = fileURLToPath(new URL('../scripts/gen-large-stack.js', import.meta.url))

async function generate() {
  const started = Date.now()
  const { stdout } = await run(process.execPath, [script], { maxBuffer: 32 * 1024 * 1024 })
  return { stdout, elapsed: Date.now() - started }
}

test('the generator prints a schema-valid 100-node / 140-edge workspace in under a second', async () => {
  const { stdout, elapsed } = await generate()
  assert.ok(elapsed < 1000, `generator took ${elapsed}ms`)

  const parsed = exportSchema.safeParse(JSON.parse(stdout))
  assert.equal(parsed.success, true, parsed.success ? '' : parsed.error.issues[0]?.message)
  assert.ok(parsed.success)

  const { resources } = parsed.data
  // Every resource is a canvas node and every outgoing link is a canvas edge.
  assert.equal(resources.length, 100)
  assert.equal(resources.reduce((total, resource) => total + outgoingTargets(resource).length, 0), 140)
  assert.equal(new Set(resources.map((resource) => resource.id)).size, resources.length)
  for (const kind of ['project', 'domain', 'database', 'service', 'subscription']) {
    assert.ok(resources.some((resource) => resource.kind === kind), kind)
  }
})

test('the generator writes the same workspace to a file path', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'stackatlas-gen-'))
  try {
    const target = join(directory, 'large-stack.json')
    await run(process.execPath, [script, target], { maxBuffer: 32 * 1024 * 1024 })
    const written = await readFile(target, 'utf8')
    const parsed = exportSchema.safeParse(JSON.parse(written))
    assert.equal(parsed.success, true)
    assert.ok(parsed.success)
    assert.equal(parsed.data.resources.length, 100)
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
})
