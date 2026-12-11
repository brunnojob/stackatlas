import test from 'node:test'
import assert from 'node:assert/strict'
import { infrastructureFileLimit, makeInfrastructureResources, parseCompose, parseTerraformState, readInfrastructureFile } from '../src/infrastructureImport'
import { exportSchema } from '../src/model'

const redact = 'SHOULD_NOT_APPEAR'
const input = (resources: unknown[]) => JSON.stringify({ version: 4, outputs: { token: { value: redact } }, resources })

test('Terraform import maps only managed resource labels and known types', () => {
  const values = parseTerraformState(input([
    { mode: 'managed', type: 'aws_db_instance', name: 'primary', module: redact, provider: redact, instances: [{ attributes: { password: redact } }] },
    { mode: 'managed', type: 'aws_db_instance', name: 'primary', module: redact },
    { mode: 'managed', type: 'google_cloud_run_v2_service', name: 'frontend' },
    { mode: 'data', type: 'aws_db_instance', name: 'external' },
    { mode: 'managed', type: 'random_password', name: 'credential' },
    { mode: 'managed', type: 'aws_db_instance', name: 'foo/path' },
  ]))
  assert.deepEqual(values, [
    { kind: 'database', engine: 'Other', name: 'primary' },
    { kind: 'service', serviceType: 'API', name: 'frontend' },
  ])
  const resources = makeInfrastructureResources(values, 'Sample', 'Terraform', 'Staging')
  assert.ok(exportSchema.safeParse({ format: 'stackatlas', version: 1, exportedAt: new Date().toISOString(), resources }).success)
  assert.ok(!JSON.stringify(resources).includes(redact))
  assert.equal(new Set(resources.map(({ id }) => id)).size, 3)
})

test('malformed, unsupported, empty and oversized states fail with safe categories', () => {
  assert.throws(() => parseTerraformState('{'), { code: 'syntax' })
  assert.throws(() => parseTerraformState('{"version":3,"resources":[]}'), { code: 'format' })
  assert.throws(() => parseTerraformState(input([])), { code: 'empty' })
  assert.throws(() => parseTerraformState('ž'.repeat(infrastructureFileLimit / 2 + 1)), { code: 'file-size' })
  assert.throws(() => parseTerraformState(input(Array.from({ length: 101 }, (_, index) => ({
    mode: 'managed', type: 'aws_db_instance', name: 'db' + index,
  })))), { code: 'node-limit' })
})

test('Compose preview links ordinary services and classifies common official images without copying their configuration', async () => {
  const values = await parseCompose(`
include: [not-read.yaml]
x-shared: &shared
  environment: { TOKEN: SHOULD_NOT_APPEAR }
services:
  pg: { image: "docker.io/library/postgres:16", environment: { PASSWORD: SHOULD_NOT_APPEAR } }
  cache: { image: "redis:7" }
  app:
    <<: *shared
    image: "internal.example/my-image"
    entrypoint: [sh, -c, SHOULD_NOT_APPEAR]
  alias-only: *shared
`)
  assert.deepEqual(values, [
    { kind: 'database', engine: 'PostgreSQL', name: 'pg' },
    { kind: 'service', serviceType: 'Cache', name: 'cache' },
    { kind: 'service', serviceType: 'API', name: 'app' },
  ])
  const entries = makeInfrastructureResources(values, 'Sample', 'Docker Compose', 'Local')
  assert.ok(entries.every(({ status }) => status === 'Paused'))
  assert.ok(!JSON.stringify(entries).includes(redact))
  assert.ok(!JSON.stringify(entries).includes('internal.example'))
})
test('Compose rejects invalid shapes and does not resolve service aliases', async () => {
  await assert.rejects(() => parseCompose('services: [foo]'), { code: 'format' })
  await assert.rejects(() => parseCompose('x: &x {web: {}}\nservices: *x'), { code: 'format' })
  await assert.rejects(() => parseCompose('services: {'), { code: 'syntax' })
  await assert.rejects(() => parseCompose('services: {a: {}, a: {}}'), { code: 'syntax' })
  await assert.rejects(() => parseCompose('services: {}'), { code: 'empty' })
})
test('File reading rejects unsupported extensions and checks byte size before reading', async () => {
  const input = { name: 'large.tfstate', size: infrastructureFileLimit + 1, text: () => assert.fail('must not read the file') }
  await assert.rejects(() => readInfrastructureFile(input as unknown as File), { code: 'file-size' })
  await assert.rejects(() => readInfrastructureFile(new File(['{}'], 'backup.json')), { code: 'format' })
})

test('Compose retains dotted names, including numeric-looking YAML keys, as linked nodes', async () => {
  const values = await parseCompose('services: {web.frontend: {}, _proxy: {}, 01: {}, bad/path: {}}')
  assert.deepEqual(values.map(({ name }) => name), ['web.frontend', '_proxy', '01'])
  const [project, ...services] = makeInfrastructureResources(values, 'Sample', 'Docker Compose', 'Local')
  assert.equal(project.kind, 'project')
  assert.deepEqual(project.serviceIds, services.map(({ id }) => id))
})

test('Terraform deduplicates within one module without merging names across modules or retaining their addresses', () => {
  const resource = { mode: 'managed', type: 'aws_db_instance', name: 'main' }
  const east = { ...resource, module: 'module.east' }
  const west = { ...resource, module: 'module.west' }
  const values = parseTerraformState(input([east, west, east, resource, resource]))
  assert.deepEqual(values, Array.from({ length: 3 }, () => ({ kind: 'database', engine: 'Other', name: 'main' })))
  const [project, ...databases] = makeInfrastructureResources(values, 'Sample', 'Terraform', 'Staging')
  assert.equal(project.kind, 'project')
  assert.deepEqual(project.databaseIds, databases.map(({ id }) => id))
  assert.equal(new Set(project.databaseIds).size, 3)
  assert.ok(!JSON.stringify([project, ...databases]).includes('module.'))
})
