import test from 'node:test'
import assert from 'node:assert/strict'
import { infrastructureFileLimit, makeInfrastructureResources, parseCaddyfile, parseCompose, parseDockerfile, parseDrizzleSchema, parseEnvExample, parseHelmValues, parseKubernetesManifest, parseNginxConfig, parseGitHubWorkflow, parsePackageJson, parsePaasConfig, parsePastedInfrastructure, parsePrismaSchema, parseProcfile, parsePyprojectToml, parseSqlAlchemyModels, parseSqlSchema, parseSupervisord, parseTerraformHcl, parseTerraformState, readInfrastructureFile, type NodeSpec } from '../src/infrastructureImport'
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

test('Procfile import classifies web, worker and scheduler processes and keeps one command summary', async () => {
  const procfile = [
    '# Processes',
    'web: bundle exec puma -C config/puma.rb --token=SHOULD_NOT_APPEAR',
    'worker: python worker.py --queue SHOULD_NOT_APPEAR',
    'scheduler: ./bin/scheduler -v',
    'release: ./bin/migrate',
    'web: node ignored.js',
  ].join('\n')
  const detected = parseProcfile(procfile)
  assert.equal(detected.stack, 'Procfile')
  assert.deepEqual(detected.nodes, [
    { kind: 'service', name: 'web', serviceType: 'API', runtimeTags: ['process:web', 'command:bundle exec puma'] },
    { kind: 'service', name: 'worker', serviceType: 'Worker', runtimeTags: ['process:worker', 'command:python worker.py'] },
    { kind: 'service', name: 'scheduler', serviceType: 'Worker', runtimeTags: ['process:scheduler', 'command:scheduler'] },
    { kind: 'service', name: 'release', serviceType: 'API', runtimeTags: ['command:migrate'] },
  ])
  const resources = makeInfrastructureResources(detected.nodes, 'Sample', detected.stack, 'Local')
  assert.ok(exportSchema.safeParse({ format: 'stackatlas', version: 1, exportedAt: new Date().toISOString(), resources }).success)
  assert.ok(!JSON.stringify(resources).includes(redact))
  const pasted = '# Processes\nweb: node server.js\nworker: node worker.js'
  assert.deepEqual(await parsePastedInfrastructure(pasted), parseProcfile(pasted))
  assert.deepEqual(await readInfrastructureFile(new File([procfile], 'Procfile')), { ...detected, projectName: undefined })
})

test('Procfile import ignores invalid lines and stops at the node limit', async () => {
  assert.throws(() => parseProcfile('# comment only\n\n'), { code: 'empty' })
  assert.throws(() => parseProcfile('web node server.js'), { code: 'empty' })
  assert.throws(() => parseProcfile('bad/name: node server.js'), { code: 'empty' })
  assert.throws(() => parseProcfile('web: ' + 'x'.repeat(infrastructureFileLimit)), { code: 'file-size' })
  assert.deepEqual(parseProcfile('web: node server.js\nconsole: node console.js\nweb: node again.js').nodes.map(({ name }) => name), ['web', 'console'])
  const many = Array.from({ length: 101 }, (_, index) => `process${index}: node worker.js`).join('\n')
  assert.throws(() => parseProcfile(many), { code: 'node-limit' })
  await assert.rejects(() => parsePastedInfrastructure('web node server.js'), { code: 'format' })
})

test('supervisord import maps program sections to process nodes without copying other options', async () => {
  const config = [
    '[supervisord]',
    'nodaemon=true',
    '',
    '[program:web]',
    'directory=/srv/app',
    'command=node server.js --secret=SHOULD_NOT_APPEAR',
    'environment=TOKEN="SHOULD_NOT_APPEAR"',
    '',
    '; a commented program is not read',
    '[program:queue-worker]',
    'command = /usr/bin/python worker.py --key SHOULD_NOT_APPEAR',
    'numprocs=2',
    '',
    '[program:cron]',
    'command=cron -f',
    '',
    '[include]',
    'files = conf/*.conf',
    '[program:web]',
    'command=node ignored.js',
  ].join('\n')
  const detected = parseSupervisord(config)
  assert.equal(detected.stack, 'Supervisord')
  assert.deepEqual(detected.nodes, [
    { kind: 'service', name: 'web', serviceType: 'API', runtimeTags: ['process:web', 'command:node server.js'] },
    { kind: 'service', name: 'queue-worker', serviceType: 'Worker', runtimeTags: ['process:worker', 'command:python worker.py'] },
    { kind: 'service', name: 'cron', serviceType: 'Worker', runtimeTags: ['process:scheduler', 'command:cron'] },
  ])
  const resources = makeInfrastructureResources(detected.nodes, 'Sample', detected.stack, 'Local')
  assert.ok(exportSchema.safeParse({ format: 'stackatlas', version: 1, exportedAt: new Date().toISOString(), resources }).success)
  assert.ok(!JSON.stringify(resources).includes(redact))
  assert.deepEqual(await parsePastedInfrastructure(config), detected)
  assert.deepEqual(await readInfrastructureFile(new File([config], 'supervisord.conf')), { ...detected, projectName: undefined })
})

test('supervisord import needs named programs and stops at the node limit', () => {
  assert.throws(() => parseSupervisord('[supervisord]\nnodaemon=true'), { code: 'empty' })
  assert.throws(() => parseSupervisord('[program:]\ncommand=node server.js'), { code: 'empty' })
  assert.throws(() => parseSupervisord('[program:bad/name]\ncommand=node server.js'), { code: 'empty' })
  assert.throws(() => parseSupervisord('[program:p]'.repeat(1) + 'x'.repeat(infrastructureFileLimit)), { code: 'file-size' })
  const many = Array.from({ length: 101 }, (_, index) => `[program:program${index}]\ncommand=node worker.js`).join('\n')
  assert.throws(() => parseSupervisord(many), { code: 'node-limit' })
})

test('process declarations do not take over Compose documents that start with a version key', async () => {
  const composed = await parsePastedInfrastructure("version: '3'\nservices:\n  web: {}\n")
  assert.equal(composed.stack, 'Docker Compose')
  assert.deepEqual(composed.nodes, [{ kind: 'service', serviceType: 'API', name: 'web' }])
})

test('vercel.json import keeps region, runtime, build, cron and redirect metadata', async () => {
  const config = {
    $schema: 'https://openapi.vercel.sh/vercel.json',
    framework: 'nextjs',
    buildCommand: 'npm run build',
    regions: ['iad1', 'sfo1'],
    crons: [{ path: '/api/cron', schedule: '0 5 * * *' }],
    redirects: [{ source: '/old', destination: `/${redact}`, permanent: true }],
    functions: { 'api/*.js': { runtime: 'nodejs20.x', maxDuration: 10 } },
    env: { TOKEN: redact },
  }
  const detected = await parsePaasConfig(JSON.stringify(config))
  assert.equal(detected.stack, 'Vercel')
  assert.deepEqual(detected.nodes, [{
    kind: 'service', name: 'Vercel app', serviceType: 'API',
    runtimeTags: ['region:iad1', 'region:sfo1', 'runtime:nodejs20.x', 'runtime:nextjs', 'build:npm run build', 'crons:1', 'redirects:1'],
  }])
  const resources = makeInfrastructureResources(detected.nodes, 'Sample', detected.stack, 'Prod')
  const service = resources[1]
  assert.ok(service.kind === 'service' && service.notes.includes('region:iad1'))
  assert.ok(exportSchema.safeParse({ format: 'stackatlas', version: 1, exportedAt: new Date().toISOString(), resources }).success)
  assert.ok(!JSON.stringify(resources).includes(redact))
  assert.deepEqual(await parsePastedInfrastructure(JSON.stringify(config)), detected)
  assert.equal((await readInfrastructureFile(new File([JSON.stringify(config)], 'vercel.json'))).stack, 'Vercel')
})

test('railway.json import reads region, builder and build command without copying commands values', async () => {
  const config = {
    $schema: 'https://railway.app/railway.schema.json',
    build: { builder: 'NIXPACKS', buildCommand: 'npm ci' },
    deploy: { region: 'us-west1', startCommand: `npm start ${redact}`, numReplicas: 2 },
  }
  const detected = await parsePaasConfig(JSON.stringify(config))
  assert.equal(detected.stack, 'Railway')
  assert.deepEqual(detected.nodes, [{
    kind: 'service', name: 'Railway app', serviceType: 'API',
    runtimeTags: ['region:us-west1', 'runtime:NIXPACKS', 'build:npm ci'],
  }])
  assert.ok(!JSON.stringify(detected).includes(redact))
  assert.deepEqual(await parsePastedInfrastructure(JSON.stringify(config)), detected)
  assert.equal((await readInfrastructureFile(new File([JSON.stringify(config)], 'railway.json'))).stack, 'Railway')
})

test('netlify.toml import reads build command, publish directory, redirects and Node version', async () => {
  const toml = `# ${redact}\n[build]\n  command = "npm run build"\n  publish = "dist"\n\n[build.environment]\n`
    + `  NODE_VERSION = "20"\n  API_TOKEN = "${redact}"\n\n[[redirects]]\n  from = "/old"\n  to = "/new"\n  status = 301\n\n`
    + `[[redirects]]\n  from = "/legacy"\n  to = "/"\n`
  const detected = await parsePaasConfig(toml)
  assert.equal(detected.stack, 'Netlify')
  assert.deepEqual(detected.nodes, [{
    kind: 'service', name: 'Netlify app', serviceType: 'API',
    runtimeTags: ['runtime:node20', 'build:npm run build', 'publish:dist', 'redirects:2'],
  }])
  assert.ok(!JSON.stringify(detected).includes(redact))
  assert.deepEqual(await parsePastedInfrastructure(toml), detected)
  assert.equal((await readInfrastructureFile(new File([toml], 'netlify.toml'))).stack, 'Netlify')
})

test('fly.toml import reads the app name, primary region and internal port', async () => {
  const toml = `app = "atlas-web"\nprimary_region = "iad"\nkill_signal = "SIGINT"\n\n[build]\n  dockerfile = "Dockerfile"\n\n`
    + `[env]\n  SECRET = "${redact}"\n\n[http_service]\n  internal_port = 8080\n  force_https = true\n`
  const detected = await parsePaasConfig(toml)
  assert.equal(detected.stack, 'Fly.io')
  assert.equal(detected.projectName, 'atlas-web')
  assert.deepEqual(detected.nodes, [{
    kind: 'service', name: 'atlas-web', serviceType: 'API', ports: ['8080'],
    runtimeTags: ['region:iad', 'url:atlas-web.fly.dev'],
  }])
  assert.ok(!JSON.stringify(detected).includes(redact))
  assert.deepEqual(await parsePastedInfrastructure(toml), detected)
  assert.equal((await readInfrastructureFile(new File([toml], 'fly.toml'))).projectName, 'atlas-web')
})

test('render.yaml import adds one node per service and database with hosting metadata', async () => {
  const blueprint = `services:
  - type: web
    name: atlas-web
    runtime: node
    region: oregon
    buildCommand: npm ci && npm run build
    startCommand: npm start
    envVars:
      - key: SECRET
        value: ${redact}
  - type: cron
    name: nightly
    runtime: docker
    region: frankfurt
    schedule: "0 3 * * *"
  - type: worker
    name: jobs
databases:
  - name: atlas-db
    postgresMajorVersion: "16"
  - name: cache
`
  const detected = await parsePaasConfig(blueprint, 'render')
  assert.equal(detected.stack, 'Render')
  assert.equal(detected.projectName, 'atlas-web')
  assert.deepEqual(detected.nodes, [
    { kind: 'service', name: 'atlas-web', serviceType: 'API', runtimeTags: ['region:oregon', 'runtime:node', 'build:npm ci && npm run build', 'url:atlas-web.onrender.com'] },
    { kind: 'service', name: 'nightly', serviceType: 'Worker', runtimeTags: ['region:frankfurt', 'runtime:docker', 'schedule:0 3 * * *'] },
    { kind: 'service', name: 'jobs', serviceType: 'Worker' },
    { kind: 'database', name: 'atlas-db', engine: 'PostgreSQL' },
    { kind: 'database', name: 'cache', engine: 'Other' },
  ])
  assert.ok(!JSON.stringify(detected).includes(redact))
  assert.equal((await readInfrastructureFile(new File([blueprint], 'render.yaml'))).stack, 'Render')
  assert.deepEqual(await parsePastedInfrastructure(blueprint), detected)
})

test('PaaS configs reject malformed, unsupported and empty content', async () => {
  await assert.rejects(parsePaasConfig('{', 'vercel'), { code: 'syntax' })
  await assert.rejects(parsePaasConfig('{}', 'vercel'), { code: 'empty' })
  await assert.rejects(parsePaasConfig('{"cleanUrls":true}'), { code: 'empty' })
  await assert.rejects(parsePaasConfig('- one\n- two\n', 'render'), { code: 'format' })
  await assert.rejects(parsePaasConfig('hello world'), { code: 'format' })
  await assert.rejects(parsePaasConfig('a'.repeat(infrastructureFileLimit + 1)), { code: 'file-size' })
  // A manifest that only shares JSON syntax keeps routing to the package.json parser.
  const manifest = await parsePastedInfrastructure('{"name":"api","dependencies":{"pg":"8.0.0"}}')
  assert.equal(manifest.stack, 'Node.js')
  assert.deepEqual(manifest.nodes.at(-1), { kind: 'database', name: 'PostgreSQL', engine: 'PostgreSQL' })
})

test('Python runtime tags accept common drivers without retaining direct URLs or markers', () => {
  const result = parsePyprojectToml('[project]\ndependencies = ["psycopg2-binary>=2", "djangorestframework @ https://example.org/private"]')
  assert.deepEqual(result.nodes[0].runtimeTags, ['psycopg2-binary', 'djangorestframework'])
  assert.equal(JSON.stringify(result).includes('private'), false)
})

test('PEP 621 dev import reads lint, test and dev extras in source order across file and paste', async () => {
  const marker = 'SYNTHETIC_DEV_URL_MARKER'
  const text = [
    '[project]', 'name = "billing-api"', 'dependencies = ["fastapi>=0.115", "redis"]',
    '[project.scripts]', 'start = "app:main"', 'dev = "app:dev"',
    '[project.optional-dependencies]',
    'lint = [ # linter group', `  "Ruff @ https://example.org/${marker}/ruff-0.8.whl",`, '  "redis>=5",', ']',
    'test = ["pytest>=8", "django>=5", "ruff"]',
    `dev = ["mypy @ https://example.org/${marker}/mypy.whl#sha256=deadbeef", "fastapi", "celery",]`,
  ].join('\r\n')
  const off = parsePyprojectToml(text)
  const on = parsePyprojectToml(text, true)
  assert.deepEqual(off, {
    stack: 'Python', projectName: 'billing-api',
    nodes: [{ kind: 'service', name: 'Python service', serviceType: 'API', runtimeTags: ['fastapi', 'redis', 'script:start'] }],
  })
  assert.deepEqual(on, {
    stack: 'Python', projectName: 'billing-api',
    nodes: [{ kind: 'service', name: 'Python service', serviceType: 'API', runtimeTags: ['fastapi', 'redis', 'ruff', 'pytest', 'django', 'mypy', 'celery', 'script:start', 'script:dev'] }],
  })
  for (const [includeDev, expected] of [[false, off], [true, on]] as const) {
    assert.deepEqual(await readInfrastructureFile(new File([text], 'pyproject.toml'), includeDev), expected)
    assert.deepEqual(await parsePastedInfrastructure(text, includeDev), expected)
  }
  const resources = makeInfrastructureResources(on.nodes, on.projectName!, on.stack, 'Local')
  assert.equal(resources[1].notes, 'Runtime tags: fastapi, redis, ruff, pytest, django, mypy, celery, script:start, script:dev')
  assert.ok(exportSchema.safeParse({ format: 'stackatlas', version: 1, exportedAt: new Date().toISOString(), resources }).success)
  assert.doesNotMatch(JSON.stringify([off, on, resources]), /SYNTHETIC_DEV_URL_MARKER|example\.org|deadbeef|\.whl/)
})

test('PEP 621 dev import ignores other extras, quoted keys, comments, strings and unsupported tables', () => {
  const text = [
    '[project]', 'dependencies = ["fastapi"]',
    '[project.optional-dependencies]',
    'test-tools = ["pytest"]', 'testing = ["django"]', 'linting = ["ruff"]', 'extra = ["celery"]',
    '"test" = ["pytest"]', "'lint' = ['ruff']", '"dev" = ["mypy"]',
    '# test = ["pytest"]', '# lint = ["ruff"]', 'note = "dev = [\'mypy\']"',
    '[project.optional-dependencies.other]', 'test = ["pytest"]', 'dev = ["mypy"]',
    '[dependency-groups]', 'dev = ["pytest"]', 'test = ["ruff"]', 'lint = ["mypy"]',
    '[tool.poetry.group.dev.dependencies]', 'pytest = "^8"', 'dev = ["mypy"]',
  ].join('\n')
  assert.deepEqual(parsePyprojectToml(text, true).nodes[0].runtimeTags, ['fastapi'])
})

test('PEP 621 extras-only manifests stay empty when off and reject malformed arrays after valid groups', async () => {
  const onlyExtras = '[project]\nname = "extras-only"\n[project.optional-dependencies]\ntest = ["fastapi", "pytest"]\nlint = ["ruff"]'
  assert.throws(() => parsePyprojectToml(onlyExtras), { code: 'empty' })
  await assert.rejects(() => readInfrastructureFile(new File([onlyExtras], 'pyproject.toml')), { code: 'empty' })
  await assert.rejects(() => parsePastedInfrastructure(onlyExtras), { code: 'empty' })
  const expected = {
    stack: 'Python', projectName: 'extras-only',
    nodes: [{ kind: 'service', name: 'Python service', serviceType: 'API', runtimeTags: ['fastapi', 'pytest', 'ruff'] }],
  }
  assert.deepEqual(parsePyprojectToml(onlyExtras, true), expected)
  assert.deepEqual(await readInfrastructureFile(new File([onlyExtras], 'pyproject.toml'), true), expected)
  assert.deepEqual(await parsePastedInfrastructure(onlyExtras, true), expected)
  assert.throws(() => parsePyprojectToml('[project.optional-dependencies]\ntest = ["pytest"]\nlint = ["ruff"]', true), { code: 'format' })

  for (const bad of ['lint = "ruff"', 'lint = ["ruff"']) {
    const text = `[project]\ndependencies = ["fastapi"]\n[project.optional-dependencies]\ntest = ["pytest"]\n${bad}`
    assert.deepEqual(parsePyprojectToml(text).nodes[0].runtimeTags, ['fastapi'])
    assert.throws(() => parsePyprojectToml(text, true), { code: 'format' })
  }
})

const workflow = `name: Deploy
on:
  push:
    branches: [main]
env:
  VERCEL_TOKEN: ${redact}
jobs:
  web:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - uses: amondnet/vercel-action@v25
        with:
          vercel-token: \${{ secrets.${redact} }}
      - uses: nwtgck/actions-netlify@v3
      - run: npx netlify deploy --prod --auth-token ${redact}
      - uses: superfly/flyctl-actions/setup-flyctl@master
      - run: flyctl deploy --remote-only --access-token ${redact}
  api:
    runs-on: ubuntu-latest
    steps:
      - uses: aws-actions/configure-aws-credentials@v4
        with:
          aws-secret-access-key: \${{ secrets.${redact} }}
      - uses: docker/build-push-action@v6
        with:
          tags: ghcr.io/acme/api:latest
          push: true
      - run: docker push acme/api:1.2.3
      - uses: appleboy/ssh-action@v1
        with:
          host: deploy.example.com
          key: \${{ secrets.${redact} }}
      - run: ssh deploy@prod.example.com 'cd app && ./restart.sh'
      - uses: some/unknown-action@v1
`

test('GitHub Actions workflows map deploy targets without copying tokens or environment values', async () => {
  const detected = await parseGitHubWorkflow(workflow)
  assert.equal(detected.stack, 'GitHub Actions')
  assert.deepEqual(detected.nodes.map((node) => node.name), [
    'Vercel', 'Netlify', 'Fly.io', 'AWS', 'Docker Hub', 'GHCR', 'SSH deploy.example.com', 'SSH prod.example.com',
  ])
  assert.ok(detected.nodes.every((node) => node.kind === 'service' && node.serviceType === 'API'))
  assert.equal(JSON.stringify(detected).includes(redact), false)
  const resources = makeInfrastructureResources(detected.nodes, 'Sample', detected.stack, 'Prod')
  assert.ok(exportSchema.safeParse({ format: 'stackatlas', version: 1, exportedAt: new Date().toISOString(), resources }).success)
  assert.equal(JSON.stringify(resources).includes(redact), false)
})

test('workflow targets deduplicate and secret-managed hosts stay unnamed', async () => {
  const detected = await parseGitHubWorkflow(`jobs:
  deploy:
    steps:
      - run: vercel deploy --token=\${{ secrets.${redact} }}
      - uses: vercel/action@v1
      - uses: appleboy/ssh-action@v1
        with:
          host: \${{ secrets.SSH_HOST }}
      - uses: mailto/other-ssh-action@v1
        with:
          host: 'not a host!'
      - run: scp ./dist deploy@edge.example.com:/srv
`)
  assert.deepEqual(detected.nodes.map((node) => node.name), ['Vercel', 'SSH host', 'SSH edge.example.com'])
  assert.equal(JSON.stringify(detected).includes(redact), false)
  assert.equal(JSON.stringify(detected).includes('SSH_HOST'), false)
})

test('workflow import reads only GitHub Actions shapes and reports safe error categories', async () => {
  await assert.rejects(() => parseGitHubWorkflow('jobs: {deploy: {steps: [{uses: actions/checkout@v4}]}}'), { code: 'empty' })
  await assert.rejects(() => parseGitHubWorkflow('services: {web: {image: node}}'), { code: 'format' })
  await assert.rejects(() => parseGitHubWorkflow('jobs: ['), { code: 'syntax' })
  await assert.rejects(() => parseGitHubWorkflow('#'.repeat(infrastructureFileLimit + 1)), { code: 'file-size' })
  const many = Array.from({ length: 101 }, (_, index) => `      - run: ssh deploy@host${index}.example.com`).join('\n')
  await assert.rejects(() => parseGitHubWorkflow(`jobs:\n  deploy:\n    steps:\n${many}`), { code: 'node-limit' })
})

test('YAML imports route workflows by name and shape, and keep Compose routing unchanged', async () => {
  const file = (name: string, text: string) => new File([text], name)
  const fromFile = await readInfrastructureFile(file('deploy.yml', workflow))
  assert.equal(fromFile.stack, 'GitHub Actions')
  assert.equal(fromFile.projectName, undefined)
  assert.deepEqual(fromFile.nodes.map((node) => node.name).slice(0, 3), ['Vercel', 'Netlify', 'Fly.io'])
  assert.equal((await readInfrastructureFile(file('compose.yaml', 'services: {web: {image: node}}'))).stack, 'Docker Compose')
  assert.deepEqual(await parsePastedInfrastructure(workflow), await parseGitHubWorkflow(workflow))
  assert.equal((await parsePastedInfrastructure('services: {web: {image: node}}')).stack, 'Docker Compose')
})

const nginxSite = `# nginx.conf comment ${redact}
upstream api_pool {
  server 10.0.0.1:3000 weight=2;
  server 10.0.0.2:3000;
  keepalive 32;
}
server {
  listen 80;
  listen [::]:443 ssl;
  server_name example.com www.example.com;
  ssl_certificate /etc/letsencrypt/${redact}.pem;
  location /api/ { proxy_pass http://api_pool; }
  location / { proxy_pass http://127.0.0.1:8080/; }
  location /static/ { root /var/www/${redact}; }
}
server {
  server_name admin.example.com;
  location / { proxy_pass http://$upstream; }
}
`

const caddySite = `# Caddyfile comment ${redact}
{
  debug
}

(common) {
  header_up X-Secret ${redact}
}

api.example.com, www.example.com {
  reverse_proxy api:3000 10.0.0.2:3000
}

example.com {
  handle_path /api/* {
    reverse_proxy /api/* backend:8080
  }
  reverse_proxy {
    to localhost:5000
  }
}

:80 {
  reverse_proxy sites:80
}
`

test('Nginx import connects each server_name to its upstream and proxy_pass targets', () => {
  const detected = parseNginxConfig(nginxSite)
  assert.deepEqual(detected, {
    stack: 'Nginx',
    nodes: [
      { kind: 'service', name: 'api_pool', serviceType: 'API', ports: ['3000'] },
      { kind: 'service', name: 'example.com', serviceType: 'API', upstreams: ['api_pool', '127.0.0.1'], ports: ['80', '443'] },
      { kind: 'service', name: 'www.example.com', serviceType: 'API', upstreams: ['api_pool', '127.0.0.1'], ports: ['80', '443'] },
      { kind: 'service', name: '127.0.0.1', serviceType: 'API', ports: ['8080'] },
    ],
  })
  const resources = makeInfrastructureResources(detected.nodes, 'Sample', detected.stack, 'Prod')
  assert.ok(exportSchema.safeParse({ format: 'stackatlas', version: 1, exportedAt: new Date().toISOString(), resources }).success)
  assert.equal(resources[2].notes, 'Upstreams: api_pool, 127.0.0.1; Ports: 80, 443')
  assert.ok(!JSON.stringify(resources).includes(redact))
  assert.ok(!JSON.stringify(resources).includes('letsencrypt'))
})

test('Caddyfile import connects site addresses to reverse_proxy upstreams', () => {
  const detected = parseCaddyfile(caddySite)
  assert.deepEqual(detected, {
    stack: 'Caddy',
    nodes: [
      { kind: 'service', name: 'api.example.com', serviceType: 'API', upstreams: ['api', '10.0.0.2'] },
      { kind: 'service', name: 'www.example.com', serviceType: 'API', upstreams: ['api', '10.0.0.2'] },
      { kind: 'service', name: 'api', serviceType: 'API', ports: ['3000'] },
      { kind: 'service', name: '10.0.0.2', serviceType: 'API', ports: ['3000'] },
      { kind: 'service', name: 'example.com', serviceType: 'API', upstreams: ['backend', 'localhost'] },
      { kind: 'service', name: 'backend', serviceType: 'API', ports: ['8080'] },
      { kind: 'service', name: 'localhost', serviceType: 'API', ports: ['5000'] },
      { kind: 'service', name: 'Caddy', serviceType: 'API', upstreams: ['sites'] },
      { kind: 'service', name: 'sites', serviceType: 'API', ports: ['80'] },
    ],
  })
  assert.ok(!JSON.stringify(detected).includes(redact))
})

test('Proxy configurations are routed by pasted text and by file name', async () => {
  assert.deepEqual(await parsePastedInfrastructure(nginxSite), parseNginxConfig(nginxSite))
  assert.deepEqual(await parsePastedInfrastructure(caddySite), parseCaddyfile(caddySite))
  assert.deepEqual(await readInfrastructureFile(new File([nginxSite], 'nginx.conf')), { ...parseNginxConfig(nginxSite), projectName: undefined })
  assert.deepEqual(await readInfrastructureFile(new File([caddySite], 'Caddyfile.prod')), { ...parseCaddyfile(caddySite), projectName: undefined })
  await assert.rejects(() => readInfrastructureFile(new File([nginxSite], 'site.conf')), { code: 'format' })
})

test('Proxy configs without routing, malformed and oversized inputs fail with safe categories', async () => {
  assert.throws(() => parseNginxConfig('server { listen 80; server_name example.com; }'), { code: 'empty' })
  assert.throws(() => parseCaddyfile('# nothing here'), { code: 'empty' })
  assert.throws(() => parseNginxConfig('a'.repeat(infrastructureFileLimit + 1)), { code: 'file-size' })
  assert.throws(() => parseCaddyfile('a'.repeat(infrastructureFileLimit + 1)), { code: 'file-size' })
  const manySites = Array.from({ length: 120 }, (_, index) => `s${index}.example.com {\n  reverse_proxy api:3000\n}`).join('\n')
  assert.throws(() => parseCaddyfile(manySites), { code: 'node-limit' })
  assert.throws(() => parseNginxConfig(Array.from({ length: 120 }, (_, index) => `server { server_name s${index}.example.com; location / { proxy_pass http://api:3000; } }`).join('\n')), { code: 'node-limit' })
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

test('Terraform HCL import reads top-level resource labels and ignores everything else', async () => {
  const hcl = [
    '# resource "aws_db_instance" "commented" {}',
    '// resource "aws_lambda_function" "commented" {}',
    '/* resource "aws_ecs_service" "commented" {',
    '} */',
    'variable "password" { default = "SHOULD_NOT_APPEAR" }',
    'data "aws_db_instance" "existing" {}',
    'module "cache" {',
    '  source = "./cache"',
    '  resource "aws_elasticache_cluster" "nested" {}',
    '}',
    'resource "aws_db_instance" "primary" {',
    '  password = "SHOULD_NOT_APPEAR"',
    '  tags = { Name = "resource \\"aws_lambda_function\\" \\"quoted\\" {" }',
    '  lifecycle { ignore_changes = [tags] }',
    '  user_data = <<-EOT',
    '    resource "aws_ecs_service" "heredoc" {',
    '  EOT',
    '}',
    'resource "aws_db_instance" "primary" {}',
    'resource "aws_lambda_function" "worker" { runtime = "${var.x}" }',
    'resource "aws_vpc" "unknown" {}',
    'resource "google_redis_instance" "bad label!" {}',
    'resource "google_redis_instance" "sessions" {}',
  ].join('\n')
  const values = parseTerraformHcl(hcl)
  assert.deepEqual(values, [
    { kind: 'database', name: 'primary', engine: 'Other' },
    { kind: 'service', name: 'worker', serviceType: 'Worker' },
    { kind: 'service', name: 'sessions', serviceType: 'Cache' },
  ])
  assert.ok(!JSON.stringify(values).includes('SHOULD_NOT_APPEAR'))
  const file = await readInfrastructureFile(new File([hcl], 'Main.TF'))
  assert.equal(file.stack, 'Terraform')
  assert.equal(file.nodes.length, 3)
})

test('Terraform HCL import rejects files without supported resources and over the limits', () => {
  assert.throws(() => parseTerraformHcl(''), { code: 'empty' })
  assert.throws(() => parseTerraformHcl('# resource "aws_db_instance" "x" {}\ndata "aws_db_instance" "y" {}\nmodule "m" {}'), { code: 'empty' })
  assert.throws(() => parseTerraformHcl('resource "aws_vpc" "main" {}'), { code: 'empty' })
  assert.throws(() => parseTerraformHcl('ž'.repeat(infrastructureFileLimit / 2 + 1)), { code: 'file-size' })
  assert.throws(() => parseTerraformHcl(Array.from({ length: 101 }, (_, index) => `resource "aws_db_instance" "db${index}" {}`).join('\n')), { code: 'node-limit' })
})

test('Terraform HCL import follows string interpolation and literal escapes', () => {
  // An interpolation holding a brace inside quotes must not shift the depth of the resources after it.
  assert.deepEqual(parseTerraformHcl([
    'locals {',
    '  x = "${ "{" }"',
    '}',
    'resource "aws_db_instance" "after_brace" {}',
  ].join('\n')), [{ kind: 'database', name: 'after_brace', engine: 'Other' }])
  // A quoted brace inside an interpolation nested in a block, then a root resource.
  assert.deepEqual(parseTerraformHcl([
    'resource "aws_s3_bucket" "bucket" {',
    '  tags = { Name = "${ lookup({ a = "}" }, "a", "") }" }',
    '}',
    'resource "aws_db_instance" "root" {}',
  ].join('\n')), [{ kind: 'database', name: 'root', engine: 'Other' }])
  // `$${` and `%%{` are literal, so the quote after them still closes the string.
  assert.deepEqual(parseTerraformHcl('x = "$${ "}" }"\nx = "%%{ }"\nresource "aws_db_instance" "escaped" {}'), [{ kind: 'database', name: 'escaped', engine: 'Other' }])
})

test('Terraform HCL import reads CRLF files and ignores resource-like text in heredocs and words', () => {
  assert.deepEqual(parseTerraformHcl([
    '# comment',
    'resource "aws_db_instance" "crlf" {',
    '  name = "x"',
    '}',
    'resource "aws_lambda_function" "worker" { runtime = "${var.x}" }',
    '',
  ].join('\r\n')), [
    { kind: 'database', name: 'crlf', engine: 'Other' },
    { kind: 'service', name: 'worker', serviceType: 'Worker' },
  ])
  assert.deepEqual(parseTerraformHcl([
    'resource "aws_db_instance" "before" {',
    '  user_data = <<EOT',
    'resource "aws_lambda_function" "heredoc" {',
    'EOT',
    '}',
    'resource "aws_lambda_function" "real" {}',
  ].join('\n')), [
    { kind: 'database', name: 'before', engine: 'Other' },
    { kind: 'service', name: 'real', serviceType: 'Worker' },
  ])
  assert.deepEqual(parseTerraformHcl('myresource "aws_db_instance" "d" {}\nresource "aws_db_instance" "e" {}'), [{ kind: 'database', name: 'e', engine: 'Other' }])
  assert.deepEqual(parseTerraformHcl('resource "aws_db_instance" "a" {\n}resource "aws_db_instance" "c" {}'), [
    { kind: 'database', name: 'a', engine: 'Other' },
    { kind: 'database', name: 'c', engine: 'Other' },
  ])
})

test('Terraform HCL import stops cleanly on unclosed strings, braces and interpolations', () => {
  assert.deepEqual(parseTerraformHcl('resource "aws_db_instance" "f" {}\nx = "abc'), [{ kind: 'database', name: 'f', engine: 'Other' }])
  assert.deepEqual(parseTerraformHcl('resource "aws_db_instance" "g" {'), [{ kind: 'database', name: 'g', engine: 'Other' }])
  assert.deepEqual(parseTerraformHcl('resource "aws_db_instance" "h" {}\nx = "${ "{'), [{ kind: 'database', name: 'h', engine: 'Other' }])
  assert.throws(() => parseTerraformHcl('x = "${ abc'), { code: 'empty' })
  assert.throws(() => parseTerraformHcl('x = "abc\\'), { code: 'empty' })
})

test('long and Unicode heredoc markers keep example resources inside plain text', () => {
  for (const tag of ['A'.repeat(220), 'Exemplo_α']) {
    const hcl = ['locals {', '  doc = <<' + tag, '}', 'resource "aws_db_instance" "inside_text" {}', tag,
      '}', 'resource "aws_db_instance" "real" {}'].join('\n')
    assert.deepEqual(parseTerraformHcl(hcl).map(node => node.name), ['real'])
  }
})
