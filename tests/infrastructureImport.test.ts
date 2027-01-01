import test from 'node:test'
import assert from 'node:assert/strict'
import { infrastructureFileLimit, makeInfrastructureResources, parseCompose, parseDockerfile, parseDrizzleSchema, parseEnvExample, parsePackageJson, parsePastedInfrastructure, parsePrismaSchema, parsePyprojectToml, parseSqlAlchemyModels, parseSqlSchema, parseTerraformState, readInfrastructureFile } from '../src/infrastructureImport'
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

test('PEP 621 dev import reads test, lint and dev extras in source order with file and paste parity', async () => {
  const marker = 'SYNTHETIC_DEV_URL_MARKER'
  const text = [
    '[project]',
    'name = "billing-api"',
    'dependencies = ["fastapi>=0.115", "redis"]',
    '[project.scripts]',
    'start = "app:main"',
    'dev = "app:dev"',
    '[project.optional-dependencies]',
    'lint = [ # linter group',
    `  "Ruff @ https://example.org/${marker}/ruff-0.8.whl",`,
    '  "redis>=5",',
    ']',
    'test = [',
    '  "pytest>=8", # runner',
    '  "django>=5",',
    '  "ruff",',
    ']',
    `dev = ["mypy @ https://example.org/${marker}/mypy.whl#sha256=deadbeef", "fastapi", "celery",]`,
  ].join('\n')
  const crlf = text.replaceAll('\n', '\r\n')

  const off = parsePyprojectToml(text)
  assert.deepEqual(off, {
    stack: 'Python',
    projectName: 'billing-api',
    nodes: [{ kind: 'service', name: 'Python service', serviceType: 'API', runtimeTags: ['fastapi', 'redis', 'script:start'] }],
  })
  assert.deepEqual(parsePyprojectToml(crlf), off)
  assert.deepEqual(await readInfrastructureFile(new File([crlf], 'pyproject.toml')), off)
  assert.deepEqual(await parsePastedInfrastructure(crlf), off)

  const expectedDev = {
    stack: 'Python',
    projectName: 'billing-api',
    nodes: [{
      kind: 'service', name: 'Python service', serviceType: 'API',
      runtimeTags: ['fastapi', 'redis', 'ruff', 'pytest', 'django', 'mypy', 'celery', 'script:start', 'script:dev'],
    }],
  }
  const on = parsePyprojectToml(text, true)
  assert.deepEqual(on, expectedDev)
  assert.deepEqual(parsePyprojectToml(crlf, true), expectedDev)
  assert.deepEqual(await readInfrastructureFile(new File([crlf], 'pyproject.toml'), true), expectedDev)
  assert.deepEqual(await parsePastedInfrastructure(crlf, true), expectedDev)

  const resources = makeInfrastructureResources(on.nodes, on.projectName!, on.stack, 'Local')
  assert.equal(resources[1].notes, 'Runtime tags: fastapi, redis, ruff, pytest, django, mypy, celery, script:start, script:dev')
  assert.ok(exportSchema.safeParse({ format: 'stackatlas', version: 1, exportedAt: new Date().toISOString(), resources }).success)
  assert.doesNotMatch(JSON.stringify([off, on, resources]), /SYNTHETIC_DEV_URL_MARKER|example\.org|deadbeef|\.whl/)
})

test('PEP 621 dev import reads test and lint without dev on both file and paste', async () => {
  const text = '[project]\ndependencies = ["fastapi"]\n[project.optional-dependencies]\ntest = ["pytest"]\nlint = ["ruff"]'
  assert.deepEqual(parsePyprojectToml(text).nodes[0].runtimeTags, ['fastapi'])
  const expected = ['fastapi', 'pytest', 'ruff']
  assert.deepEqual(parsePyprojectToml(text, true).nodes[0].runtimeTags, expected)
  assert.deepEqual((await readInfrastructureFile(new File([text], 'pyproject.toml'), true)).nodes[0].runtimeTags, expected)
  assert.deepEqual((await parsePastedInfrastructure(text, true)).nodes[0].runtimeTags, expected)
})

test('PEP 621 dev import keeps the narrow subset and ignores other extras, tables and non-literal keys', () => {
  const text = [
    '[project]',
    'dependencies = ["fastapi"]',
    'dependencies = ["flask"]',
    '[project.optional-dependencies]',
    'test-tools = ["pytest"]',
    'testing = ["django"]',
    'linting = ["ruff"]',
    'extra = ["celery"]',
    '"test" = ["pytest"]',
    "'lint' = ['ruff']",
    '"dev" = ["mypy"]',
    '# test = ["pytest"]',
    '# lint = ["ruff"]',
    '# dev = ["mypy"]',
    'note = "test = [\'pytest\']"',
    'docs = ["lint = [\'ruff\']"]',
    '[project.optional-dependencies.test]',
    'test = ["pytest"]',
    'dev = ["mypy"]',
    '[dependency-groups]',
    'dev = ["pytest"]',
    'test = ["ruff"]',
    'lint = ["mypy"]',
    '[tool.poetry.group.dev.dependencies]',
    'pytest = "^8"',
    'dev = ["mypy"]',
  ].join('\n')

  assert.deepEqual(parsePyprojectToml(text, true).nodes[0].runtimeTags, ['fastapi'])
})

test('PEP 621 opt-in extras reject malformed arrays after valid groups and stay empty when off', async () => {
  const malformedAfterValid = [
    '[project]',
    'dependencies = ["fastapi"]',
    '[project.optional-dependencies]',
    'test = ["pytest"]',
    'lint = "ruff"',
  ].join('\n')
  assert.deepEqual(parsePyprojectToml(malformedAfterValid).nodes[0].runtimeTags, ['fastapi'])
  assert.throws(() => parsePyprojectToml(malformedAfterValid, true), { code: 'format' })

  const unclosedAfterValid = [
    '[project]',
    'dependencies = ["fastapi"]',
    '[project.optional-dependencies]',
    'test = ["pytest"]',
    'lint = ["ruff"',
  ].join('\n')
  assert.deepEqual(parsePyprojectToml(unclosedAfterValid).nodes[0].runtimeTags, ['fastapi'])
  assert.throws(() => parsePyprojectToml(unclosedAfterValid, true), { code: 'format' })

  const onlyExtras = [
    '[project]',
    'name = "extras-only"',
    '[project.optional-dependencies]',
    'test = ["fastapi", "pytest"]',
    'lint = ["ruff"]',
  ].join('\n')
  assert.throws(() => parsePyprojectToml(onlyExtras), { code: 'empty' })
  await assert.rejects(() => readInfrastructureFile(new File([onlyExtras], 'pyproject.toml')), { code: 'empty' })
  await assert.rejects(() => parsePastedInfrastructure(onlyExtras), { code: 'empty' })
  assert.deepEqual(parsePyprojectToml(onlyExtras, true), {
    stack: 'Python',
    projectName: 'extras-only',
    nodes: [{ kind: 'service', name: 'Python service', serviceType: 'API', runtimeTags: ['fastapi', 'pytest', 'ruff'] }],
  })
  assert.throws(() => parsePyprojectToml('[project.optional-dependencies]\ntest = ["pytest"]\nlint = ["ruff"]', true), { code: 'format' })
})
