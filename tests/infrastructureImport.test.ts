import test from 'node:test'
import assert from 'node:assert/strict'
import { infrastructureFileLimit, makeInfrastructureResources, parseCompose, parseDockerfile, parseDrizzleSchema, parseEnvExample, parseHelmValues, parseKubernetesManifest, parsePackageJson, parsePastedInfrastructure, parsePrismaSchema, parsePyprojectToml, parseSqlAlchemyModels, parseSqlSchema, parseTerraformState, readInfrastructureFile, type NodeSpec } from '../src/infrastructureImport'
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

test('package.json detection maps frameworks to the stack and SDKs to linked resources', () => {
  const detected = parsePackageJson(JSON.stringify({
    name: '@acme/shop-web',
    scripts: { postinstall: redact },
    dependencies: {
      next: '15.0.0', react: '19.0.0', '@prisma/client': '6.0.0', stripe: '17.0.0',
      ioredis: '5.0.0', bullmq: '5.0.0', 'left-pad': '1.0.0',
    },
    devDependencies: { prisma: '6.0.0', typescript: '5.0.0' },
  }))
  assert.equal(detected.projectName, 'shop-web')
  assert.equal(detected.stack, 'Next.js + React + Prisma')
  assert.deepEqual(detected.nodes, [
    { kind: 'service', name: 'Node.js service', serviceType: 'API', runtimeTags: ['next', 'react', '@prisma/client', 'stripe', 'ioredis', 'bullmq'] },
    { kind: 'service', name: 'Stripe', serviceType: 'API' },
    { kind: 'service', name: 'Redis', serviceType: 'Cache' },
    { kind: 'service', name: 'BullMQ', serviceType: 'Worker' },
  ])
  const resources = makeInfrastructureResources(detected.nodes, detected.projectName!, detected.stack, 'Local')
  assert.ok(exportSchema.safeParse({ format: 'stackatlas', version: 1, exportedAt: new Date().toISOString(), resources }).success)
  assert.ok(!JSON.stringify(resources).includes(redact))
  assert.throws(() => parsePackageJson('{'), { code: 'syntax' })
  assert.throws(() => parsePackageJson('{"dependencies":{"left-pad":"1.0.0"}}'), { code: 'empty' })
})

test('package.json detection ignores dependencies named like inherited Object properties', () => {
  // Raw JSON so `__proto__` is an own key, as it would be in a real file.
  const detected = parsePackageJson(
    '{"name":"api","dependencies":{"constructor":"1.0.0","toString":"1.0.0","hasOwnProperty":"1.0.0","__proto__":"1.0.0","express":"4.0.0","pg":"8.0.0"}}',
  )
  assert.equal(detected.stack, 'Express')
  assert.deepEqual(detected.nodes, [
    { kind: 'service', name: 'Node.js service', serviceType: 'API', runtimeTags: ['express', 'pg'] },
    { kind: 'database', name: 'PostgreSQL', engine: 'PostgreSQL' },
  ])
  const resources = makeInfrastructureResources(detected.nodes, detected.projectName!, detected.stack, 'Local')
  assert.ok(exportSchema.safeParse({ format: 'stackatlas', version: 1, exportedAt: new Date().toISOString(), resources }).success)
  // Unknown dependencies alone are left alone, not turned into resources.
  assert.throws(() => parsePackageJson('{"dependencies":{"constructor":"1.0.0"}}'), { code: 'empty' })
})

test('package.json detection shows ORMs in the stack and reserves database nodes for database technologies', () => {
  const drizzle = parsePackageJson(JSON.stringify({
    name: 'api',
    dependencies: { 'drizzle-orm': '0.44.0', pg: '8.0.0' },
  }))
  assert.equal(drizzle.stack, 'Drizzle ORM')
  assert.deepEqual(drizzle.nodes, [
    { kind: 'service', name: 'Node.js service', serviceType: 'API', runtimeTags: ['drizzle-orm', 'pg'] },
    { kind: 'database', name: 'PostgreSQL', engine: 'PostgreSQL' },
  ])

  const prisma = parsePackageJson(JSON.stringify({
    name: 'api',
    dependencies: { '@prisma/client': '6.0.0', pg: '8.0.0' },
    devDependencies: { prisma: '6.0.0' },
  }))
  assert.equal(prisma.stack, 'Prisma')
  assert.deepEqual(prisma.nodes, [
    { kind: 'service', name: 'Node.js service', serviceType: 'API', runtimeTags: ['@prisma/client', 'pg'] },
    { kind: 'database', name: 'PostgreSQL', engine: 'PostgreSQL' },
  ])

  // An ORM on its own still lands in the stack, without inventing a database.
  const ormOnly = parsePackageJson(JSON.stringify({ name: 'api', dependencies: { 'drizzle-orm': '0.44.0' } }))
  assert.equal(ormOnly.stack, 'Drizzle ORM')
  assert.deepEqual(ormOnly.nodes, [
    { kind: 'service', name: 'Node.js service', serviceType: 'API', runtimeTags: ['drizzle-orm'] },
  ])
})

test('package.json detection keeps the stack label within the saved-project limit', () => {
  // Enough recognized dependencies that joining every label would exceed the
  // 160-character stack limit: the preview must still show a stack value that
  // saving accepts, instead of failing only when the import is saved.
  const detected = parsePackageJson(JSON.stringify({
    name: 'kitchen-sink',
    dependencies: {
      next: '15.0.0', react: '19.0.0', vue: '3.0.0', nuxt: '3.0.0', '@angular/core': '19.0.0',
      svelte: '5.0.0', '@sveltejs/kit': '2.0.0', express: '4.0.0', fastify: '5.0.0',
      '@nestjs/core': '11.0.0', hono: '4.0.0', astro: '5.0.0', remix: '2.0.0',
      'react-native': '0.79.0', electron: '35.0.0', vite: '6.0.0', typescript: '5.0.0',
      prisma: '6.0.0', 'drizzle-orm': '0.44.0', pg: '8.0.0',
    },
  }))
  assert.ok(detected.stack.length <= 160, `stack label is ${detected.stack.length} characters`)
  assert.ok(detected.stack.endsWith(' + more'))
  const resources = makeInfrastructureResources(detected.nodes, detected.projectName!, detected.stack, 'Local')
  assert.ok(exportSchema.safeParse({ format: 'stackatlas', version: 1, exportedAt: new Date().toISOString(), resources }).success)
})

test('Node runtime tags use recognized names only and include dev dependencies on request', async () => {
  const text = JSON.stringify({
    name: '@org/api', scripts: { start: `node /private/${redact}` },
    dependencies: { express: '4.1.2', pg: `https://user:${redact}@example.org`, prisma: 'latest', bullmq: '*' },
    optionalDependencies: { redis: 'file:../cache' }, peerDependencies: { express: '*' },
    devDependencies: { typescript: '*', pg: '*', [redact]: '*' },
  })
  const preview = await parsePastedInfrastructure(text)
  const tags = ['express', 'pg', 'prisma', 'bullmq', 'redis']
  assert.deepEqual(preview.nodes[0].runtimeTags, [...tags, 'script:start'])
  const resources = makeInfrastructureResources(preview.nodes, 'API', preview.stack, 'Local')
  assert.equal(resources[1].notes, `Runtime tags: ${tags.join(', ')}, script:start`)
  assert.doesNotMatch(JSON.stringify([preview, resources]), /SHOULD_NOT_APPEAR|4\.1\.2|private|example\.org|file:|node \/|"start"/)
  const dev = await readInfrastructureFile(new File([text], 'package.json'), true)
  assert.deepEqual(dev.nodes[0].runtimeTags, [...tags, 'typescript', 'script:start'])
  assert.equal(dev.stack, 'Express + Prisma + TypeScript')
  assert.throws(() => parsePackageJson('{"name":"api","devDependencies":{"typescript":"*"}}'), { code: 'empty' })
})

test('script-only manifests expose bounded entry tags without commands or private keys', () => {
  const node = JSON.stringify({ scripts: {
    start: `node /private/${redact}`, serve: 'npm run internal', worker: 'secret-command',
    dev: 'watch', private_task: 'internal', 'start:private': 'internal', __proto__: null,
  } })
  const python = `[project.scripts]
start = "private.app:main"
serve = 'private.web:serve'
worker = "private.jobs:run"
dev = "private.dev:run"
private_task = "${redact}:run"
start-private = 'private.app:main'
[tool.example]
start = "ignored"`
  for (const [parse, text] of [[parsePackageJson, node], [parsePyprojectToml, python]] as const) {
    const tags = ['script:start', 'script:serve', 'script:worker']
    const preview = parse(text)
    assert.equal(preview.nodes.length, 1)
    assert.deepEqual(preview.nodes[0].runtimeTags, tags)
    const dev = parse(text, true)
    assert.deepEqual(dev.nodes[0].runtimeTags, [...tags, 'script:dev'])
    const resources = makeInfrastructureResources(dev.nodes, 'API', dev.stack, 'Local')
    assert.equal(resources[1].notes, `Runtime tags: ${tags.join(', ')}, script:dev`)
    assert.doesNotMatch(JSON.stringify([preview, dev, resources]), /private|SHOULD_NOT_APPEAR|internal|watch|secret-command|:run/)
  }
  assert.throws(() => parsePackageJson('{"scripts":{"dev":"watch","private_task":"run"}}'), { code: 'empty' })
  assert.throws(() => parsePyprojectToml('[project.scripts]\ndev = "app:run"'), { code: 'empty' })
})

test('Python tooling requires opt-in even in the main dependency array', () => {
  const text = '[project]\ndependencies = ["pytest", "ruff", "mypy"]'
  assert.throws(() => parsePyprojectToml(text), { code: 'empty' })
  assert.deepEqual(parsePyprojectToml(text, true).nodes[0].runtimeTags, ['pytest', 'ruff', 'mypy'])
})

test('PEP 621 imports only recognized dependency names from the selected tables', async () => {
  const text = `# sample
[build-system]
requires = ["flask"]
[project] # metadata
name = 'orders-api'
description = "# redis, django"
dependencies = [
  "FastAPI[standard]>=0.115", # flask
  'redis>=5; python_version >= "3.10"',
  "psycopg[binary] @ https://user:${redact}@example.org/pkg#sha256=abc",
  "fastapi", "unlisted", "../private/redis",
]
[project.scripts]
start = "${redact}:run"
[project.optional-dependencies]
extra = ["django"]
dev = ["pytest", "redis", "ruff"]
[tool.example]
dependencies = ["celery"]`
  const preview = parsePyprojectToml(text)
  assert.deepEqual(preview, {
    stack: 'Python', projectName: 'orders-api',
    nodes: [{ kind: 'service', name: 'Python service', serviceType: 'API', runtimeTags: ['fastapi', 'redis', 'psycopg', 'script:start'] }],
  })
  assert.deepEqual(await readInfrastructureFile(new File([text], 'pyproject.toml')), preview)
  const dev = await parsePastedInfrastructure(text.replaceAll('\n', '\r\n'), true)
  assert.deepEqual(dev.nodes[0].runtimeTags, ['fastapi', 'redis', 'psycopg', 'pytest', 'ruff', 'script:start'])
  const resources = makeInfrastructureResources(dev.nodes, 'Orders', dev.stack, 'Local')
  assert.equal(resources[1].notes, 'Runtime tags: fastapi, redis, psycopg, pytest, ruff, script:start')
  assert.ok(exportSchema.safeParse({ format: 'stackatlas', version: 1, exportedAt: new Date().toISOString(), resources }).success)
  assert.doesNotMatch(JSON.stringify([preview, dev, resources]), /SHOULD_NOT_APPEAR|0\.115|example\.org|private|:run|sha256/)
})

test('pyproject rejects unsupported shapes and enforces the offline import size limit', () => {
  assert.throws(() => parsePyprojectToml('[tool.poetry]\ndependencies = ["redis"]'), { code: 'format' })
  assert.throws(() => parsePyprojectToml('[project]\ndependencies = ["redis"'), { code: 'format' })
  assert.throws(() => parsePyprojectToml('[project]\ndependencies = "redis"'), { code: 'format' })
  assert.throws(() => parsePyprojectToml('[project]\n[project.optional-dependencies]\ndev = ["pytest"]'), { code: 'empty' })
  assert.throws(() => parsePyprojectToml('[project]\n' + '#'.repeat(infrastructureFileLimit)), { code: 'file-size' })
})

test('.env.example detection reads key names only and never values', () => {
  const detected = parseEnvExample([
    '# copy to .env',
    `DATABASE_URL=postgres://user:${redact}@db.example/app`,
    `STRIPE_SECRET_KEY=${redact}`,
    'NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY=pk_test_example',
    'REDIS_URL=redis://localhost:6379',
    'UNRELATED_FLAG=true',
    'not a key line',
  ].join('\n'))
  assert.deepEqual(detected.nodes, [
    { kind: 'database', name: 'PostgreSQL', engine: 'PostgreSQL' },
    { kind: 'service', name: 'Stripe', serviceType: 'API' },
    { kind: 'service', name: 'Clerk', serviceType: 'API' },
    { kind: 'service', name: 'Redis', serviceType: 'Cache' },
  ])
  assert.ok(!JSON.stringify(detected).includes(redact))
  assert.throws(() => parseEnvExample('FOO=bar\n'), { code: 'empty' })
})

test('readInfrastructureFile routes package.json and .env.example by name', async () => {
  const pkg = new File(['{"name":"api","dependencies":{"express":"4.0.0","pg":"8.0.0"}}'], 'package.json')
  const fromPkg = await readInfrastructureFile(pkg)
  assert.equal(fromPkg.stack, 'Express')
  assert.equal(fromPkg.projectName, 'api')
  const env = new File(['OPENAI_API_KEY=\n'], '.env.example')
  assert.deepEqual((await readInfrastructureFile(env)).nodes, [{ kind: 'service', name: 'OpenAI', serviceType: 'API' }])
  await assert.rejects(readInfrastructureFile(new File(['{}'], 'other.json')), { code: 'format' })
})

test('pasted env text uses only key names, even with comments, export and CRLF', async () => {
  const text = ['# local', '', ' export POSTGRES_URL=' + redact, 'REDIS_URL=' + redact,
    'REDIS_USER=' + redact, 'S3_BUCKET=' + redact, 'VERCEL=1', 'STRIPE_KEY=' + redact].join('\r\n')
  const preview = await parsePastedInfrastructure(text)
  assert.deepEqual(preview.nodes.map((node) => node.name), ['PostgreSQL', 'Redis', 'S3', 'Vercel', 'Stripe'])
  assert.ok(!JSON.stringify(preview).includes(redact))
})

test('paste reuses package and Compose previews without importing configuration values', async () => {
  const pkg = '  ' + JSON.stringify({ name: 'shop', dependencies: { pg: 'latest' } })
  assert.deepEqual(await parsePastedInfrastructure(pkg), parsePackageJson(pkg))
  const compose = '# demo\nservices:\n  cache:\n    image: redis\n    environment:\n      - REDIS_URL=' + redact
  assert.deepEqual(await parsePastedInfrastructure(compose), { stack: 'Docker Compose', nodes: await parseCompose(compose) })
})

test('paste rejects invalid, empty and oversized input', async () => {
  await assert.rejects(parsePastedInfrastructure('{bad'), { code: 'syntax' })
  await assert.rejects(parsePastedInfrastructure('  \n# nothing'), { code: 'empty' })
  await assert.rejects(parsePastedInfrastructure('REDIS_URL=' + 'é'.repeat(infrastructureFileLimit / 2)), { code: 'file-size' })
})

test('Compose ports are listed per service without host addresses or variables', async () => {
  const values = await parseCompose(`
services:
  web:
    build: .
    ports: ["8080:80", "127.0.0.1:8443:443", "[::1]:9000:9000", 3000, "3000", "6060:6060/udp", "5000-5002:5000-5002"]
  db:
    image: postgres:16@sha256:abc
    ports:
      - { target: 5432, published: "15432", host_ip: 10.1.2.3, protocol: tcp }
      - target: 53
        protocol: udp
  variables:
    ports: ["\${PORT:-4000}:4000", "8000:\${INNER:-80}", "\${ALL}", "\${SHOULD_NOT_APPEAR}:81"]
  none: { ports: [], expose: ["9000"] }
  invalid: { ports: 80 }
`)
  assert.deepEqual(values, [
    { kind: 'service', serviceType: 'API', name: 'web', ports: ['8080:80', '8443:443', '9000:9000', '3000', '6060:6060/udp', '5000-5002:5000-5002'] },
    { kind: 'database', engine: 'PostgreSQL', name: 'db', ports: ['15432:5432', '53/udp'] },
    { kind: 'service', serviceType: 'API', name: 'variables', ports: ['4000', '81'] },
    { kind: 'service', serviceType: 'API', name: 'none' },
    { kind: 'service', serviceType: 'API', name: 'invalid' },
  ])
  const resources = makeInfrastructureResources(values, 'Sample', 'Docker Compose', 'Local')
  assert.deepEqual(resources.slice(2, 5).map(({ notes }) => notes), ['Ports: 15432:5432, 53/udp', 'Ports: 4000, 81', ''])
  assert.ok(exportSchema.safeParse({ format: 'stackatlas', version: 1, exportedAt: new Date().toISOString(), resources }).success)
  assert.doesNotMatch(JSON.stringify(resources), /SHOULD_NOT_APPEAR|10\.1\.2\.3|127\.0\.0\.1/)
})

test('Dockerfile detection reads base images and exposed ports only', () => {
  const detected = parseDockerfile([
    '# syntax=docker/dockerfile:1',
    'ARG NODE_VERSION=22',
    'FROM --platform=$BUILDPLATFORM node:${NODE_VERSION}-alpine AS build',
    `ENV TOKEN=${redact}`,
    'EXPOSE 9229',
    'RUN npm ci && \\',
    '  # FROM python',
    '  npm run build',
    'RUN <<EOF',
    'FROM ruby:3',
    'EXPOSE 1',
    'EOF',
    '',
    'from docker.io/library/nginx:1.27 as base',
    'expose 80/tcp 443',
    'FROM base',
    'EXPOSE 53/udp $PORT \\',
    '  8080',
  ].join('\n'))
  assert.deepEqual(detected, {
    stack: 'Node.js + Nginx',
    nodes: [{ kind: 'service', name: 'Docker container', serviceType: 'API', ports: ['80', '443', '53/udp', '8080'] }],
  })
  assert.deepEqual(parseDockerfile('FROM postgres:16\nEXPOSE 5432').nodes, [
    { kind: 'database', name: 'PostgreSQL', engine: 'PostgreSQL', ports: ['5432'] },
  ])
  // With another escape character, a trailing backslash does not continue the line.
  assert.deepEqual(parseDockerfile('# escape=`\r\nFROM registry.example:5000/node:1\r\nRUN dir C:\\\r\nEXPOSE `\r\n  80\r\n'), {
    stack: 'Docker', nodes: [{ kind: 'service', name: 'Docker container', serviceType: 'API', ports: ['80'] }],
  })
  assert.deepEqual(parseDockerfile('FROM nginx\nEXPOSE 0 65536 123/surprise 100-99 8080').nodes[0].ports, ['8080'])
  assert.throws(() => parseDockerfile('RUN true'), { code: 'format' })
  assert.throws(() => parseDockerfile('FROM'), { code: 'syntax' })
  assert.throws(() => parseDockerfile('#'.repeat(infrastructureFileLimit + 1)), { code: 'file-size' })
})

test('Dockerfiles are recognized by file name and when pasted', async () => {
  const text = '# app\nFROM golang:1.24\nEXPOSE 8080\n'
  for (const name of ['Dockerfile', 'Dockerfile.dev', 'Dockerfile.yaml', 'api.Dockerfile', 'Containerfile']) {
    assert.equal((await readInfrastructureFile(new File([text], name))).stack, 'Go', name)
  }
  await assert.rejects(() => readInfrastructureFile(new File([text], 'dockerfile-notes')), { code: 'format' })
  assert.equal((await parsePastedInfrastructure(text)).stack, 'Go')
  assert.equal((await parsePastedInfrastructure('ARG V=1\nFROM python:$V')).stack, 'Python')
  assert.equal((await parsePastedInfrastructure('services: { web: { image: node } }')).stack, 'Docker Compose')
})

test('Prisma schemas give the engine and model names only', () => {
  const detected = parsePrismaSchema(`
generator client {
  provider = "prisma-client-js"
}
datasource db {
  url      = "postgresql://user:}${redact}@localhost/db" // provider = "mysql"
  provider = "postgresql"
}
model User {
  id    Int    @id
  posts Post[]
  model String @default("${redact}")
}
/// A blog post
model Post { id Int @id }
// model Draft { id Int @id }
enum Role { ADMIN }
`)
  const database = { kind: 'database', name: 'PostgreSQL', engine: 'PostgreSQL', tables: ['User', 'Post'] }
  assert.deepEqual(detected, { stack: 'Prisma', nodes: [database] })
  for (const [provider, engine] of [['mysql', 'MySQL'], ['sqlite', 'SQLite'], ['mongodb', 'MongoDB'], ['sqlserver', 'Other']]) {
    const [node] = parsePrismaSchema(`datasource db { \n provider = "${provider}" \n }`).nodes
    assert.equal(node.kind === 'database' && node.engine, engine)
  }
  assert.throws(() => parsePrismaSchema('enum Role { ADMIN }'), { code: 'empty' })
  assert.throws(() => parsePrismaSchema('/'.repeat(infrastructureFileLimit + 1)), { code: 'file-size' })
})

test('Drizzle schemas give the dialect and table names only', () => {
  const detected = parseDrizzleSchema(`
import { pgSchema, pgTable, pgTableCreator, text } from 'drizzle-orm/pg-core'
const createTable = pgTableCreator((name) => \`app_\${name}\`)
export const auth = pgSchema('auth')
export const users = pgTable('users', { url: text('url').default('https://${redact}') })
// export const drafts = pgTable('drafts', {})
/* pgTable('old', {}) */
export const posts = createTable(
  "posts",
  { id: text("id") },
)
export const sessions = auth.table('sessions', {})
`)
  assert.deepEqual(detected, {
    stack: 'Drizzle ORM', nodes: [{ kind: 'database', name: 'PostgreSQL', engine: 'PostgreSQL', tables: ['users', 'posts', 'sessions'] }],
  })
  for (const [dialect, engine] of [['mysql', 'MySQL'], ['sqlite', 'SQLite'], ['singlestore', 'Other']]) {
    const [node] = parseDrizzleSchema(`import { ${dialect}Table } from "drizzle-orm/${dialect}-core"\n${dialect}Table("users", {})`).nodes
    assert.deepEqual([node.kind === 'database' && node.engine, node.tables], [engine, ['users']])
  }
  for (const code of [
    "import { pgTable as table } from 'drizzle-orm/pg-core'\ntable('users', {})",
    "import * as p from 'drizzle-orm/pg-core'\np.pgTable('users', {})",
    "import * as p from 'drizzle-orm/pg-core'\nconst create = p.pgTableCreator((name) => name)\ncreate('users', {})",
    "import { pgTable } from 'drizzle-orm/pg-core'\npgTable.withRLS('users', {})",
  ]) assert.deepEqual(parseDrizzleSchema(code).nodes[0].tables, ['users'], code)
  assert.throws(() => parseDrizzleSchema('export const a = 1'), { code: 'format' })
  assert.throws(() => parseDrizzleSchema("import { pgEnum } from 'drizzle-orm/pg-core'"), { code: 'empty' })
})

test('SQLModel adds table models without treating validation models as tables', () => {
  const schema = 'from sqlmodel import SQLModel\nclass BlogPost(SQLModel, table=True):\n    pass\nclass Payload(SQLModel):\n    pass'
  assert.deepEqual(parseSqlAlchemyModels(schema).nodes, [
    { kind: 'database', name: 'Database', engine: 'Other', tables: ['blogpost'] },
  ])
})

test('SQLAlchemy models give the dialect and table names only', () => {
  const detected = parseSqlAlchemyModels(`
"""Models. __tablename__ = 'docs'"""
from sqlalchemy import Column, ForeignKey, Table, create_engine
docs = "https://example.com"
engine = create_engine("mysql+pymysql://user:${redact}@localhost/db")
class User(Base):
    __tablename__ = "users"  # Table("comment")
    team = Column(ForeignKey("teams.id"))
members = Table(
    'members', Base.metadata)
`)
  assert.deepEqual(detected, {
    stack: 'SQLAlchemy', nodes: [{ kind: 'database', name: 'MySQL', engine: 'MySQL', tables: ['users', 'members'] }],
  })
  const model = "class A(db.Model):\n    __tablename__ = 'a'\n"
  for (const [imports, engine] of [
    ['from flask_sqlalchemy import SQLAlchemy', 'Other'],
    ['from sqlalchemy.dialects.postgresql import JSONB', 'PostgreSQL'],
    ['from sqlalchemy.dialects import sqlite', 'SQLite'],
  ]) {
    const [node] = parseSqlAlchemyModels(`${imports}\n${model}`).nodes
    assert.equal(node.kind === 'database' && node.engine, engine, imports)
  }
  const flask = `from flask_sqlalchemy import SQLAlchemy\n${model}class Timed(db.Model):\n    __abstract__ = True\nclass BlogPost(Mixin, db.Model):\n    id = 1\nclass Tag(Timed):\n    id = 1\nclass Form(Base):\n    id = 1\n`
  assert.deepEqual(parseSqlAlchemyModels(flask).nodes[0].tables, ['a', 'blog_post', 'tag'])
  assert.throws(() => parseSqlAlchemyModels(model), { code: 'format' })
  assert.throws(() => parseSqlAlchemyModels('import sqlalchemy'), { code: 'empty' })
})

test('ORM schemas are recognized by file name and their tables are saved in the notes', async () => {
  const drizzle = "import { pgTable } from 'drizzle-orm/pg-core'\nexport const users = pgTable('users', {})"
  assert.equal((await readInfrastructureFile(new File([drizzle], 'schema.ts'))).stack, 'Drizzle ORM')
  assert.equal((await readInfrastructureFile(new File(["import sqlalchemy\nTable('a')"], 'models.py'))).stack, 'SQLAlchemy')
  const models = Array.from({ length: 500 }, (_, index) => `model Model${index} { id Int @id }`).join('\n')
  const { stack, nodes } = await readInfrastructureFile(new File([models], 'schema.prisma'))
  assert.equal(nodes[0].tables?.at(-1), '+ more')
  const resources = makeInfrastructureResources(nodes, 'Sample', stack, 'Local')
  assert.match(resources[1].notes, /^Tables: Model0, Model1, /)
  assert.ok(exportSchema.safeParse({ format: 'stackatlas', version: 1, exportedAt: new Date().toISOString(), resources }).success)
})

test('SQL schema DDL extracts dialect, CREATE TABLE and REFERENCES table names without comments or literals', async () => {
  const pgSql = `
-- CREATE TABLE ignored_comment (id int);
/* CREATE TABLE ignored_block (id int); */
CREATE TABLE IF NOT EXISTS public."users" (
  id BIGSERIAL PRIMARY KEY,
  secret TEXT DEFAULT '${redact}',
  org_id INT REFERENCES public.organizations(id)
);
CREATE TABLE orders (
  id SERIAL PRIMARY KEY,
  user_id INT REFERENCES users(id),
  payload JSONB
);
`
  const detected = parseSqlSchema(pgSql)
  assert.deepEqual(detected, {
    stack: 'SQL',
    nodes: [{ kind: 'database', name: 'PostgreSQL', engine: 'PostgreSQL', tables: ['users', 'orders', 'organizations'] }],
  })
  assert.ok(!JSON.stringify(detected).includes(redact))
  assert.deepEqual(await parsePastedInfrastructure(pgSql), detected)
  assert.deepEqual(await readInfrastructureFile(new File([pgSql], 'schema.sql')), { ...detected, projectName: undefined })

  const mysqlSql = 'CREATE TABLE `accounts` (id INT AUTO_INCREMENT PRIMARY KEY) ENGINE=InnoDB;'
  assert.deepEqual(parseSqlSchema(mysqlSql), {
    stack: 'SQL',
    nodes: [{ kind: 'database', name: 'MySQL', engine: 'MySQL', tables: ['accounts'] }],
  })

  const sqliteSql = 'CREATE TABLE sessions (id INTEGER PRIMARY KEY AUTOINCREMENT);'
  assert.deepEqual(parseSqlSchema(sqliteSql), {
    stack: 'SQL',
    nodes: [{ kind: 'database', name: 'SQLite', engine: 'SQLite', tables: ['sessions'] }],
  })

  const genericSql = 'CREATE TABLE items (id INT PRIMARY KEY);'
  assert.deepEqual(parseSqlSchema(genericSql), {
    stack: 'SQL',
    nodes: [{ kind: 'database', name: 'Database', engine: 'Other', tables: ['items'] }],
  })

  assert.throws(() => parseSqlSchema('SELECT 1;'), { code: 'empty' })
  assert.throws(() => parseSqlSchema('a'.repeat(infrastructureFileLimit + 1)), { code: 'file-size' })
})

test('SQL import ignores literal DDL and recognizes temporary tables', async () => {
  const sql = "CREATE TEMP TABLE actual (label TEXT DEFAULT 'REFERENCES private_label');\n" +
    "INSERT INTO actual VALUES ($tag$CREATE TABLE private_seed (id SERIAL)$tag$);"
  const result = parseSqlSchema(sql)
  assert.deepEqual(result.nodes[0].tables, ['actual'])
  assert.equal(result.nodes[0].kind === 'database' && result.nodes[0].engine, 'Other')
  assert.deepEqual(await parsePastedInfrastructure(sql), result)
})

test('COPY data with format options is rejected before previewing files or pasted SQL', async () => {
  const sql = 'CREATE TABLE notes (label text);\nCOPY notes FROM STDIN WITH (FORMAT csv);\nREFERENCES private_row\n\\.'
  assert.throws(() => parseSqlSchema(sql), { code: 'format' })
  await assert.rejects(readInfrastructureFile(new File([sql], 'dump.sql')), { code: 'format' })
  await assert.rejects(parsePastedInfrastructure(sql), { code: 'format' })
})

test('array defaults keep bracket characters and DDL-looking text inside strings', () => {
  const sql = "CREATE TABLE [notes] (labels text[] DEFAULT ARRAY['] REFERENCES private_label'], owner int REFERENCES [users](id));"
  assert.deepEqual(parseSqlSchema(sql).nodes[0].tables, ['notes', 'users'])
})

test('ambiguous MySQL double-quote escapes never expose default values', () => {
  const sql = String.raw`CREATE TABLE notes (label TEXT DEFAULT "a\" REFERENCES private_label");`
  assert.throws(() => parseSqlSchema(sql), { code: 'format' })
  assert.deepEqual(parseSqlSchema('CREATE TABLE stdin (id int); SELECT * FROM stdin;').nodes[0].tables, ['stdin'])
})

test('Python runtime tags accept common drivers without retaining direct URLs or markers', () => {
  const result = parsePyprojectToml('[project]\ndependencies = ["psycopg2-binary>=2", "djangorestframework @ https://example.org/private"]')
  assert.deepEqual(result.nodes[0].runtimeTags, ['psycopg2-binary', 'djangorestframework'])
  assert.equal(JSON.stringify(result).includes('private'), false)
})

test('Kubernetes manifests map workloads, services, ingresses and PVCs with hints and links', async () => {
  const manifest = `
apiVersion: v1
kind: List
items:
  - apiVersion: apps/v1
    kind: Deployment
    metadata:
      name: web
      annotations: { token: ${redact} }
    spec:
      selector: { matchLabels: { app: web } }
      template:
        metadata: { labels: { app: web } }
        spec:
          containers:
            - name: web
              image: nginx:1.27
              env: [{ name: TOKEN, value: ${redact} }]
              ports:
                - { containerPort: 8080, protocol: TCP }
                - { containerPort: 8443, protocol: tcp }
          volumes:
            - name: data
              persistentVolumeClaim: { claimName: data }
---
apiVersion: v1
kind: Service
metadata: { name: web }
spec:
  selector: { app: web }
  ports:
    - { port: 80, targetPort: 8080, protocol: TCP }
---
apiVersion: v1
kind: Service
metadata: { name: metrics }
spec:
  selector: { app: worker }
  ports:
    - { port: 9090, targetPort: 9000 }
---
apiVersion: networking.k8s.io/v1
kind: Ingress
metadata: { name: web }
spec:
  tls:
    - secretName: ${redact}
  rules:
    - host: shop.example.com
      http:
        paths:
          - path: /
            pathType: Prefix
            backend:
              service:
                name: web
                port: { number: 80 }
---
apiVersion: apps/v1
kind: StatefulSet
metadata: { name: worker }
spec:
  serviceName: worker
  template:
    metadata: { labels: { app: worker } }
    spec:
      containers:
        - name: worker
          image: python:3.12
          ports:
            - { containerPort: 9000 }
---
apiVersion: v1
kind: PersistentVolumeClaim
metadata: { name: data }
spec: { accessModes: [ReadWriteOnce] }
---
apiVersion: v1
kind: PersistentVolumeClaim
metadata: { name: worker }
spec: { accessModes: [ReadWriteOnce] }
`
  const nodes = await parseKubernetesManifest(manifest)
  assert.deepEqual(nodes, [
    {
      kind: 'service', name: 'web', serviceType: 'API',
      ports: ['8080', '8443', '80:8080'], images: ['nginx'], runtimeTags: ['Deployment', 'Service'],
      links: [{ kind: 'database', name: 'data', label: 'mounts' }],
    },
    {
      kind: 'service', name: 'metrics', serviceType: 'API',
      ports: ['9090:9000'], runtimeTags: ['Service'],
      links: [{ kind: 'service', name: 'worker', label: 'selector' }],
    },
    {
      kind: 'service', name: 'web-ingress', serviceType: 'API',
      ports: ['80'], runtimeTags: ['Ingress'],
      links: [{ kind: 'service', name: 'web', label: 'routes' }],
    },
    {
      kind: 'service', name: 'worker', serviceType: 'API',
      ports: ['9000'], images: ['python'], runtimeTags: ['StatefulSet'],
    },
    { kind: 'database', name: 'data', engine: 'Other', runtimeTags: ['PersistentVolumeClaim'] },
    { kind: 'database', name: 'worker', engine: 'Other', runtimeTags: ['PersistentVolumeClaim'] },
  ])
  const resources = makeInfrastructureResources(nodes, 'Shop', 'Kubernetes', 'Prod')
  const byName = new Map(resources.map((resource) => [`${resource.kind}:${resource.name}`, resource]))
  const web = byName.get('service:web')
  const metrics = byName.get('service:metrics')
  const ingress = byName.get('service:web-ingress')
  const data = byName.get('database:data')
  const worker = byName.get('service:worker')
  assert.ok(web && web.kind === 'service' && metrics?.kind === 'service' && ingress?.kind === 'service' && data && worker)
  assert.deepEqual(web.linkedIds, [data.id])
  assert.deepEqual(web.edgeLabels, [{ targetId: data.id, label: 'mounts' }])
  assert.deepEqual(metrics.linkedIds, [worker.id])
  assert.deepEqual(metrics.edgeLabels, [{ targetId: worker.id, label: 'selector' }])
  assert.deepEqual(ingress.linkedIds, [web.id])
  assert.deepEqual(ingress.edgeLabels, [{ targetId: web.id, label: 'routes' }])
  assert.equal(web.notes, 'Ports: 8080, 8443, 80:8080; Images: nginx; Runtime tags: Deployment, Service')
  assert.equal(data.notes, 'Runtime tags: PersistentVolumeClaim')
  assert.ok(exportSchema.safeParse({ format: 'stackatlas', version: 1, exportedAt: new Date().toISOString(), resources }).success)
  assert.doesNotMatch(JSON.stringify([nodes, resources]), /SHOULD_NOT_APPEAR|shop\.example\.com/)
})

test('Kubernetes manifests reject unsupported or malformed input and skip dangling links', async () => {
  await assert.rejects(() => parseKubernetesManifest('apiVersion: v1\nkind: Service\nmetadata: [bad'), { code: 'syntax' })
  await assert.rejects(() => parseKubernetesManifest('- just\n- a\n- list'), { code: 'format' })
  await assert.rejects(() => parseKubernetesManifest('apiVersion: v1\nkind: ConfigMap\nmetadata: { name: config }'), { code: 'empty' })
  await assert.rejects(() => parseKubernetesManifest('apiVersion: apps/v1\nkind: Deployment\nmetadata: { name: ../escape }'), { code: 'empty' })
  await assert.rejects(() => parseKubernetesManifest('#'.repeat(infrastructureFileLimit + 1)), { code: 'file-size' })
  const many = Array.from({ length: 101 }, (_, index) =>
    `apiVersion: apps/v1\nkind: Deployment\nmetadata: { name: app-${index} }\n`).join('---\n')
  await assert.rejects(() => parseKubernetesManifest(many), { code: 'node-limit' })

  const dangling = await parseKubernetesManifest(`
apiVersion: networking.k8s.io/v1
kind: Ingress
metadata: { name: edge }
spec:
  rules:
    - http:
        paths:
          - backend:
              service:
                name: missing
---
apiVersion: apps/v1
kind: Deployment
metadata: { name: app }
spec:
  template:
    metadata: { labels: { app: app } }
    spec:
      containers:
        - name: app
          image: app:1
      volumes:
        - name: data
          persistentVolumeClaim: { claimName: missing-claim }
---
apiVersion: v1
kind: Service
metadata: { name: orphan }
spec:
  selector: { app: other }
`)
  assert.deepEqual(dangling, [
    { kind: 'service', name: 'edge', serviceType: 'API', runtimeTags: ['Ingress'] },
    { kind: 'service', name: 'app', serviceType: 'API', images: ['app'], runtimeTags: ['Deployment'] },
    { kind: 'service', name: 'orphan', serviceType: 'API', runtimeTags: ['Service'] },
  ])

  const aliased = await parseKubernetesManifest(`
x-labels: &labels
  app: web
apiVersion: apps/v1
kind: Deployment
metadata: { name: web }
spec:
  template:
    metadata: { labels: *labels }
    spec:
      containers:
        - { name: web, image: nginx }
---
apiVersion: v1
kind: Service
metadata: { name: web-svc }
spec:
  selector: { app: web }
  ports: [{ port: 80 }]
`)
  assert.equal(aliased.length, 2)
  assert.equal(aliased[1].links, undefined)
})

test('Helm values detect workloads, services, ingresses and PVCs without copying secrets', async () => {
  const values = `
fullnameOverride: shop
replicaCount: 2
image:
  repository: nginx
  tag: "1.27"
  pullPolicy: IfNotPresent
service:
  type: ClusterIP
  port: 80
  targetPort: 8080
ingress:
  enabled: true
  hosts:
    - host: shop.example.com
      paths: ["/"]
  tls:
    - secretName: ${redact}
persistence:
  enabled: true
  size: 5Gi
  password: ${redact}
env:
  TOKEN: ${redact}
`
  const nodes = await parseHelmValues(values)
  assert.deepEqual(nodes, [
    {
      kind: 'service', name: 'shop', serviceType: 'API',
      ports: ['80:8080'], images: ['nginx'], runtimeTags: ['Workload', 'Service'],
      links: [{ kind: 'database', name: 'shop-pvc', label: 'mounts' }],
    },
    {
      kind: 'service', name: 'shop-ingress', serviceType: 'API',
      runtimeTags: ['Ingress'], links: [{ kind: 'service', name: 'shop', label: 'routes' }],
    },
    { kind: 'database', name: 'shop-pvc', engine: 'Other', runtimeTags: ['PersistentVolumeClaim'] },
  ])
  const resources = makeInfrastructureResources(nodes, 'Shop', 'Helm', 'Staging')
  assert.ok(exportSchema.safeParse({ format: 'stackatlas', version: 1, exportedAt: new Date().toISOString(), resources }).success)
  assert.doesNotMatch(JSON.stringify([nodes, resources]), /SHOULD_NOT_APPEAR|shop\.example\.com|1\.27|5Gi/)

  const multi = await parseHelmValues(`
frontend:
  image: { repository: ghcr.io/acme/web, tag: ${redact} }
  containerPorts: [3000]
  service: { enabled: true, port: 3000 }
  ingress: { enabled: true, hosts: [{ host: shop.example.com }] }
  persistence: { enabled: false }
database:
  image: { repository: bitnami/postgresql, tag: "16" }
  service:
    enabled: true
    ports:
      postgresql: 5432
  primary:
    persistence:
      enabled: true
      existingClaim: shared-data
ignored:
  image: { repository: redis:7 }
  ingress: { enabled: false }
unrelated:
  password: ${redact}
`)
  assert.deepEqual(multi, [
    {
      kind: 'service', name: 'frontend', serviceType: 'API',
      ports: ['3000'], images: ['web'], runtimeTags: ['Workload', 'Service'],
    },
    {
      kind: 'service', name: 'frontend-ingress', serviceType: 'API',
      runtimeTags: ['Ingress'], links: [{ kind: 'service', name: 'frontend', label: 'routes' }],
    },
    {
      kind: 'database', name: 'database', engine: 'PostgreSQL',
      ports: ['5432'], images: ['postgresql'], runtimeTags: ['Workload', 'Service'],
      links: [{ kind: 'database', name: 'shared-data', label: 'mounts' }],
    },
    { kind: 'database', name: 'shared-data', engine: 'Other', runtimeTags: ['PersistentVolumeClaim'] },
    { kind: 'service', name: 'ignored', serviceType: 'Cache', images: ['redis'], runtimeTags: ['Workload'] },
  ])
  assert.doesNotMatch(JSON.stringify(multi), /SHOULD_NOT_APPEAR|shop\.example\.com|bitnami|ghcr\.io|"16"/)

  const bitnami = await parseHelmValues(`
image: { repository: bitnami/postgresql, tag: "16" }
primary:
  persistence: { enabled: true }
`)
  assert.deepEqual(bitnami.map(({ name }) => name), ['postgresql', 'postgresql-pvc'])
  assert.deepEqual(bitnami[1], { kind: 'database', name: 'postgresql-pvc', engine: 'Other', runtimeTags: ['PersistentVolumeClaim'] })
})

test('Helm values reject malformed or empty input and enforce import limits', async () => {
  await assert.rejects(() => parseHelmValues('image: [bad'), { code: 'syntax' })
  await assert.rejects(() => parseHelmValues('- just\n- a\n- list'), { code: 'format' })
  await assert.rejects(() => parseHelmValues('unrelated: value\n'), { code: 'empty' })
  await assert.rejects(() => parseHelmValues('ingress: { enabled: false }\npersistence: { enabled: false }\n'), { code: 'empty' })
  await assert.rejects(() => parseHelmValues('#'.repeat(infrastructureFileLimit + 1)), { code: 'file-size' })
  await assert.rejects(() => parseHelmValues('"bad/path": { image: { repository: nginx } }\n'), { code: 'empty' })
  const aliased = await parseHelmValues('defaults: &d { image: { repository: nginx } }\napp: *d\n')
  assert.deepEqual(aliased.map(({ name }) => name), ['defaults'])
  const many = Array.from({ length: 101 }, (_, index) =>
    `app-${index}:\n  image:\n    repository: nginx\n`).join('')
  await assert.rejects(() => parseHelmValues(many), { code: 'node-limit' })
})

test('YAML files and pasted YAML route between Kubernetes, Helm and Compose inputs', async () => {
  const manifest = 'apiVersion: v1\nkind: Service\nmetadata: { name: api }\nspec: { ports: [{ port: 80 }] }\n'
  const values = 'image: { repository: nginx }\nservice: { port: 80 }\n'
  const compose = 'services:\n  api:\n    image: node:22\n'
  const k8s = await readInfrastructureFile(new File([manifest], 'k8s/service.yaml'))
  assert.equal(k8s.stack, 'Kubernetes')
  assert.deepEqual(k8s.nodes, await parseKubernetesManifest(manifest))
  assert.equal(k8s.projectName, undefined)
  const helm = await readInfrastructureFile(new File([values], 'values-prod.yaml'))
  assert.equal(helm.stack, 'Helm')
  assert.deepEqual(helm.nodes, await parseHelmValues(values))
  const fromContent = await readInfrastructureFile(new File([values], 'chart.yaml'))
  assert.equal(fromContent.stack, 'Helm')
  const docker = await readInfrastructureFile(new File([compose], 'compose.yaml'))
  assert.equal(docker.stack, 'Docker Compose')
  assert.deepEqual(docker.nodes, await parseCompose(compose))
  assert.deepEqual(await parsePastedInfrastructure(`---\n${manifest}`), { stack: 'Kubernetes', nodes: await parseKubernetesManifest(manifest) })
  assert.deepEqual(await parsePastedInfrastructure(values), { stack: 'Helm', nodes: await parseHelmValues(values) })
  assert.deepEqual(await parsePastedInfrastructure(compose), { stack: 'Docker Compose', nodes: await parseCompose(compose) })
})

test('import node links become typed resource links and drop invalid targets', () => {
  const nodes: NodeSpec[] = [
    {
      kind: 'service', name: 'gateway', serviceType: 'API',
      links: [
        { kind: 'service', name: 'api', label: 'HTTP' },
        { kind: 'database', name: 'missing', label: 'SQL' },
        { kind: 'service', name: 'gateway', label: 'self' },
        { kind: 'service', name: 'api', label: 'duplicate' },
      ],
    },
    { kind: 'service', name: 'api', serviceType: 'API' },
  ]
  const [project, gateway, api] = makeInfrastructureResources(nodes, 'Shop', 'Kubernetes', 'Local')
  assert.equal(project.kind, 'project')
  assert.ok(gateway.kind === 'service' && api.kind === 'service')
  assert.deepEqual(gateway.linkedIds, [api.id])
  assert.deepEqual(gateway.edgeLabels, [{ targetId: api.id, label: 'HTTP' }])
  assert.equal(api.linkedIds, undefined)
  assert.ok(exportSchema.safeParse({ format: 'stackatlas', version: 1, exportedAt: new Date().toISOString(), resources: [project, gateway, api] }).success)
  assert.equal(exportSchema.safeParse({
    format: 'stackatlas', version: 1, exportedAt: new Date().toISOString(),
    resources: [project, gateway, api].map((resource) => resource.id === gateway.id ? { ...resource, linkedIds: [api.id, gateway.id] } : resource),
  }).success, false)
})

test('Kubernetes Ingress reads legacy spec.backend service name and port', async () => {
  const nodes = await parseKubernetesManifest(`
apiVersion: v1
kind: Service
metadata: { name: web }
spec:
  ports:
    - { port: 8080 }
---
apiVersion: extensions/v1beta1
kind: Ingress
metadata: { name: old }
spec:
  backend:
    serviceName: web
    servicePort: 8080
`)
  assert.deepEqual(nodes, [
    { kind: 'service', name: 'web', serviceType: 'API', ports: ['8080'], runtimeTags: ['Service'] },
    {
      kind: 'service', name: 'old', serviceType: 'API', ports: ['8080'], runtimeTags: ['Ingress'],
      links: [{ kind: 'service', name: 'web', label: 'routes' }],
    },
  ])
})

test('Kubernetes same-named Service merges into a database workload node', async () => {
  const nodes = await parseKubernetesManifest(`
apiVersion: apps/v1
kind: Deployment
metadata: { name: db }
spec:
  template:
    metadata: { labels: { app: db } }
    spec:
      containers:
        - name: db
          image: postgres:16
          ports: [{ containerPort: 5432 }]
---
apiVersion: v1
kind: Service
metadata: { name: db }
spec:
  selector: { app: db }
  ports: [{ port: 5432, targetPort: 5432 }]
---
apiVersion: networking.k8s.io/v1
kind: Ingress
metadata: { name: db-ingress }
spec:
  rules:
    - http:
        paths:
          - backend:
              service:
                name: db
                port: { number: 5432 }
`)
  assert.deepEqual(nodes, [
    {
      kind: 'database', name: 'db', engine: 'PostgreSQL',
      ports: ['5432'], images: ['postgres'], runtimeTags: ['Deployment', 'Service'],
    },
    {
      kind: 'service', name: 'db-ingress', serviceType: 'API', ports: ['5432'], runtimeTags: ['Ingress'],
      links: [{ kind: 'database', name: 'db', label: 'routes' }],
    },
  ])
})

test('Helm values treat explicit null enabled flags as disabled', async () => {
  const nodes = await parseHelmValues(`
image: { repository: postgres }
service: { enabled: null, port: 5432 }
ingress: { enabled: null, hosts: [{ host: shop.example.com }] }
persistence: { enabled: null }
`)
  assert.deepEqual(nodes, [
    { kind: 'database', name: 'postgres', engine: 'PostgreSQL', images: ['postgres'], runtimeTags: ['Workload'] },
  ])
})
