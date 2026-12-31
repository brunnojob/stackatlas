import test from 'node:test'
import assert from 'node:assert/strict'
import { infrastructureFileLimit, isPastedDependencyManifest, makeInfrastructureResources, parseCompose, parseDockerfile, parseDrizzleSchema, parseEnvExample, parsePackageJson, parsePastedInfrastructure, parsePrismaSchema, parsePyprojectToml, parseSqlAlchemyModels, parseTerraformState, readInfrastructureFile, supportsDevDependencyToggle } from '../src/infrastructureImport'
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
  const manifest = JSON.stringify({
    name: '@acme/shop-web',
    scripts: { postinstall: redact },
    dependencies: {
      next: '15.0.0', react: '19.0.0', '@prisma/client': '6.0.0', stripe: '17.0.0',
      ioredis: '5.0.0', bullmq: '5.0.0', 'left-pad': '1.0.0',
    },
    devDependencies: { prisma: '6.0.0', typescript: '5.0.0' },
  })
  const detected = parsePackageJson(manifest)
  assert.equal(detected.projectName, 'shop-web')
  assert.equal(detected.stack, 'Next.js + React + Prisma')
  assert.deepEqual(detected.nodes, [
    { kind: 'service', name: 'Stripe', serviceType: 'API' },
    { kind: 'service', name: 'Redis', serviceType: 'Cache' },
    { kind: 'service', name: 'BullMQ', serviceType: 'Worker' },
  ])
  const withDev = parsePackageJson(manifest, { includeDev: true })
  assert.equal(withDev.stack, 'Next.js + React + Prisma + TypeScript')
  assert.deepEqual(withDev.nodes, detected.nodes)
  const resources = makeInfrastructureResources(detected.nodes, detected.projectName!, detected.stack, 'Local')
  assert.ok(exportSchema.safeParse({ format: 'stackatlas', version: 1, exportedAt: new Date().toISOString(), resources }).success)
  assert.ok(!JSON.stringify(resources).includes(redact))
  assert.throws(() => parsePackageJson('{'), { code: 'syntax' })
  assert.throws(() => parsePackageJson('{"dependencies":{"left-pad":"1.0.0"}}'), { code: 'empty' })
})

test('package.json excludes devDependencies unless opted in and keeps private metadata out of output', () => {
  const manifest = JSON.stringify({
    name: 'billing-api',
    publishConfig: { registry: `https://token:${redact}@registry.example/` },
    repository: { url: `https://user:${redact}@git.example/repo.git` },
    scripts: { start: `node index.js --token=${redact}` },
    dependencies: {
      express: `git+https://user:${redact}@git.example/express.git`,
      '@private/secret-pkg': '1.0.0',
    },
    devDependencies: {
      typescript: '5.8.0',
      vite: '6.0.0',
      bullmq: '5.0.0',
      vitest: '3.0.0',
    },
  })
  const runtimeOnly = parsePackageJson(manifest)
  assert.deepEqual(runtimeOnly, { stack: 'Express', nodes: [], projectName: 'billing-api' })
  assert.ok(!JSON.stringify(runtimeOnly).includes(redact))
  assert.ok(!JSON.stringify(runtimeOnly).includes('registry.example'))
  assert.ok(!JSON.stringify(runtimeOnly).includes('secret-pkg'))

  const withDev = parsePackageJson(manifest, { includeDev: true })
  assert.deepEqual(withDev, {
    stack: 'Express + TypeScript + Vite',
    nodes: [{ kind: 'service', name: 'BullMQ', serviceType: 'Worker' }],
    projectName: 'billing-api',
  })
  assert.ok(!JSON.stringify(withDev).includes(redact))

  // Dev-only package.json (with or without name) is empty by default and succeeds when opted in.
  const devOnly = JSON.stringify({ devDependencies: { typescript: '5.8.0', pg: '8.13.0' } })
  assert.throws(() => parsePackageJson(devOnly), { code: 'empty' })
  assert.deepEqual(parsePackageJson(devOnly, { includeDev: true }), {
    stack: 'TypeScript',
    nodes: [{ kind: 'database', name: 'PostgreSQL', engine: 'PostgreSQL' }],
    projectName: undefined,
  })

  // peerDependencies stay part of runtime detection, while unsafe names are never copied.
  const peer = parsePackageJson(JSON.stringify({
    name: `https://user:${redact}@example.com/pkg`,
    peerDependencies: { react: '19.0.0' },
  }))
  assert.deepEqual(peer, { stack: 'React', nodes: [], projectName: undefined })
  assert.ok(!JSON.stringify(peer).includes(redact))
})

test('package.json detection ignores dependencies named like inherited Object properties', () => {
  // Raw JSON so `__proto__` is an own key, as it would be in a real file.
  const detected = parsePackageJson(
    '{"name":"api","dependencies":{"constructor":"1.0.0","toString":"1.0.0","hasOwnProperty":"1.0.0","__proto__":"1.0.0","express":"4.0.0","pg":"8.0.0"}}',
  )
  assert.equal(detected.stack, 'Express')
  assert.deepEqual(detected.nodes, [{ kind: 'database', name: 'PostgreSQL', engine: 'PostgreSQL' }])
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
  assert.deepEqual(drizzle.nodes, [{ kind: 'database', name: 'PostgreSQL', engine: 'PostgreSQL' }])

  const prisma = parsePackageJson(JSON.stringify({
    name: 'api',
    dependencies: { '@prisma/client': '6.0.0', pg: '8.0.0' },
    devDependencies: { prisma: '6.0.0' },
  }))
  assert.equal(prisma.stack, 'Prisma')
  assert.deepEqual(prisma.nodes, [{ kind: 'database', name: 'PostgreSQL', engine: 'PostgreSQL' }])

  // An ORM on its own still lands in the stack, without inventing a database.
  const ormOnly = parsePackageJson(JSON.stringify({ name: 'api', dependencies: { 'drizzle-orm': '0.44.0' } }))
  assert.equal(ormOnly.stack, 'Drizzle ORM')
  assert.deepEqual(ormOnly.nodes, [])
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

test('pyproject.toml detection parses PEP 508 extras, constraints, markers, comments and multiline arrays', () => {
  const detected = parsePyprojectToml(`
# Service manifest
[project]
name = "payments-api"
version = "0.2.0"
dependencies = [
  # "mysqlclient>=2.0", ] commented out!
  "FastAPI[standard,all]>=0.115.0,<1.0", # inline comment with ] and "pymongo"
  'SQLAlchemy[asyncio] ~= 2.0 ; python_version >= "3.11" and sys_platform != "win32"',
  "psycopg2_binary==2.9.9",
  "redis[hiredis]>=5.0",
  "celery[redis]>=5.4",
  "pydantic>=2.0",
]
`)
  assert.deepEqual(detected, {
    projectName: 'payments-api',
    stack: 'FastAPI + SQLAlchemy',
    nodes: [
      { kind: 'database', name: 'PostgreSQL', engine: 'PostgreSQL' },
      { kind: 'service', name: 'Redis', serviceType: 'Cache' },
      { kind: 'service', name: 'Celery', serviceType: 'Worker' },
    ],
  })
  const resources = makeInfrastructureResources(detected.nodes, detected.projectName!, detected.stack, 'Local')
  assert.ok(exportSchema.safeParse({ format: 'stackatlas', version: 1, exportedAt: new Date().toISOString(), resources }).success)

  // Node-only manifests fall back to Python for stack metadata.
  assert.deepEqual(parsePyprojectToml('[project]\nname = "worker"\ndependencies = ["psycopg[binary]>=3.2", "redis>=5"]'), {
    projectName: 'worker',
    stack: 'Python',
    nodes: [
      { kind: 'database', name: 'PostgreSQL', engine: 'PostgreSQL' },
      { kind: 'service', name: 'Redis', serviceType: 'Cache' },
    ],
  })

  // Dotted root keys and Poetry runtime dependencies work while skipping python and optional entries.
  assert.deepEqual(parsePyprojectToml('project.name = "dotted"\nproject.dependencies = ["django (==5.1)", "django-redis>=5"]'), {
    projectName: 'dotted',
    stack: 'Django',
    nodes: [{ kind: 'service', name: 'Redis', serviceType: 'Cache' }],
  })
  assert.deepEqual(parsePyprojectToml(`
[tool.poetry]
name = "poetry-api"
[tool.poetry.dependencies]
python = "^3.12"
fastapi = { version = "^0.115", extras = ["standard"] }
pymongo = { version = "^4.0", optional = true }
asyncpg = "^0.30"
`), {
    projectName: 'poetry-api',
    stack: 'FastAPI',
    nodes: [{ kind: 'database', name: 'PostgreSQL', engine: 'PostgreSQL' }],
  })
})

test('pyproject.toml excludes dev groups by default and includes them only when opted in', () => {
  const manifest = `
[project]
name = "orders-api"
dependencies = ["fastapi>=0.115"]

[project.optional-dependencies]
dev = ["pytest>=8", "ruff", "sqlalchemy>=2.0"]
mysql = ["pymysql>=1.1"]

[dependency-groups]
test = [{ include-group = "lint" }, "redis>=5.0", "mypy>=1.11"]
lint = ["ruff>=0.8"]

[tool.poetry.group.dev.dependencies]
celery = "^5.4"

[tool.uv]
dev-dependencies = ["prisma>=0.15"]
`
  assert.deepEqual(parsePyprojectToml(manifest), {
    projectName: 'orders-api',
    stack: 'FastAPI',
    nodes: [],
  })
  assert.deepEqual(parsePyprojectToml(manifest, { includeDev: true }), {
    projectName: 'orders-api',
    stack: 'FastAPI + SQLAlchemy + Prisma',
    nodes: [
      { kind: 'service', name: 'Redis', serviceType: 'Cache' },
      { kind: 'service', name: 'Celery', serviceType: 'Worker' },
    ],
  })

  // Dev-only pyproject.toml is rejected as empty unless opted in.
  const devOnly = '[dependency-groups]\ndev = ["fastapi>=0.115", "pytest>=8"]\n'
  assert.throws(() => parsePyprojectToml(devOnly), { code: 'empty' })
  assert.deepEqual(parsePyprojectToml(devOnly, { includeDev: true }), {
    projectName: undefined,
    stack: 'FastAPI',
    nodes: [],
  })
})

test('pyproject.toml isolates sections, ignores inherited Object properties and never copies secrets or scripts', () => {
  const manifest = `
[tool.notes]
example = """
[project]
name = "${redact}"
dependencies = ["django>=5.0", "redis>=5.0"]
"""
literal = '''
[project]
dependencies = ["flask>=3.0"]
'''

[__proto__]
dependencies = ["redis>=5.0"]

[constructor]
dependencies = ["pymongo>=4.0"]

[project]
name = "https://user:${redact}@example.com/private"
description = "Uses ${redact} and [project]"
dependencies = [
  "constructor>=1.0",
  "toString>=1.0",
  "hasOwnProperty>=1.0",
  "__proto__>=1.0",
  "valueOf>=1.0",
  "private-internal-pkg @ https://user:${redact}@registry.example/pkg.whl",
  "fastapi @ https://user:${redact}@registry.example/fastapi.whl#sha256=${redact} ; sys_platform == 'linux'",
]

[project.scripts]
serve = "uvicorn app:main --api-key ${redact}"

[project.urls]
Homepage = "https://user:${redact}@internal.example/"

[[tool.uv.index]]
url = "https://token:${redact}@pypi.internal.example/simple"
`
  const detected = parsePyprojectToml(manifest)
  assert.deepEqual(detected, { projectName: undefined, stack: 'FastAPI', nodes: [] })
  const resources = makeInfrastructureResources(detected.nodes, 'Safe', detected.stack, 'Local')
  assert.ok(exportSchema.safeParse({ format: 'stackatlas', version: 1, exportedAt: new Date().toISOString(), resources }).success)
  assert.doesNotMatch(JSON.stringify({ detected, resources }), new RegExp(`${redact}|registry\\.example|internal\\.example|private-internal-pkg|uvicorn`))

  // Inherited-property dependency names alone produce empty rather than resources.
  assert.throws(() => parsePyprojectToml('[project]\ndependencies = ["constructor>=1.0", "__proto__>=1.0"]'), { code: 'empty' })
})

test('pyproject.toml rejects malformed, unsupported and oversized TOML safely', () => {
  for (const badSyntax of [
    '[project',
    '[project] trailing',
    '[project]\ndependencies = ["fastapi"',
    '[project]\ndependencies = ["fastapi" "redis"]',
    '[project]\ndependencies = ["fastapi\n"]',
    '[project]\nname = "\\q"',
    '[project]\nname = "\\x41"',
    '[project]\nmeta = { a = 1,\n b = 2 }',
    '[project]\nmeta = { a = 1, }',
    '[project]\nname = "a"\n[project]\nversion = "1"',
    '[project]\nname = "a"\nname = "b"',
    '[project]\ndependencies = fastapi',
    '[project]\nnested = ' + '['.repeat(20) + ']'.repeat(20),
  ]) {
    assert.throws(() => parsePyprojectToml(badSyntax), { code: 'syntax' }, badSyntax)
  }

  for (const badFormat of [
    '',
    '[server]\nhost = "localhost"',
    '[package]\nname = "my-crate"',
    'tool = "not-a-table"',
    '[project]\ndependencies = "fastapi>=0.115"',
    '[project.dependencies]\nfastapi = "^0.115"',
    '[project]\noptional-dependencies = ["dev"]',
  ]) {
    assert.throws(() => parsePyprojectToml(badFormat), { code: 'format' }, badFormat)
  }

  // Valid tool-only pyproject.toml configs report empty instead of format.
  for (const toolOnly of [
    '[tool.ruff]\nline-length = 100\n',
    '[tool.pytest.ini_options]\naddopts = "-q"\n',
  ]) {
    assert.throws(() => parsePyprojectToml(toolOnly), { code: 'empty' }, toolOnly)
    assert.throws(() => parsePyprojectToml(toolOnly, { includeDev: true }), { code: 'empty' }, toolOnly)
  }

  // Non-PEP-508 URLs, flags, invalid extras/operators and non-string items are ignored safely without leaking strings.
  assert.throws(() => parsePyprojectToml(`[project]\ndependencies = [123, "https://user:${redact}@example.com/pkg.whl", "-e ./local", "fastapi[standard,]>=0.115", "fastapi=0.115", "fastapi->=0.115"]`), { code: 'empty' })

  // Long dependency specs and long space-padded bare scalars stay deterministic and reject invalid trailing tokens.
  const longPadding = ' '.repeat(50_000)
  assert.throws(() => parsePyprojectToml(`[project]\ndependencies = ["fastapi${longPadding}!", "fastapi[standard]${longPadding}!"]`), { code: 'empty' })
  assert.equal(parsePyprojectToml(`[project]\ndependencies = ["fastapi${longPadding}>=0.115", "SQLAlchemy [ asyncio , postgresql_asyncpg ] >= 2.0"]`).stack, 'FastAPI + SQLAlchemy')
  assert.throws(() => parsePyprojectToml(`[project]\ndependencies = ["fastapi"]\nflag = true${longPadding}!`), { code: 'syntax' })
  assert.throws(() => parsePyprojectToml('[project]\ndependencies = ["fastapi"]\nflag = true\u00A0'), { code: 'syntax' })
  assert.deepEqual(
    parsePyprojectToml('[project]\r\nname = "api"\r\ndependencies = ["fastapi"]\r\n[tool.ruff]\r\nline-length = 100 \t \r\npreview = true\t # comment\r\nratio = 1.5  \r\n'),
    { projectName: 'api', stack: 'FastAPI', nodes: [] },
  )

  // Oversized UTF-8 input is rejected before parsing.
  assert.throws(() => parsePyprojectToml('ž'.repeat(infrastructureFileLimit / 2 + 1)), { code: 'file-size' })

  // Many frameworks stay within the 160-character project stack limit.
  const kitchenSink = parsePyprojectToml(`[project]\nname = "many"\ndependencies = [${[
    'fastapi', 'django', 'djangorestframework', 'flask', 'starlette', 'litestar', 'sanic',
    'aiohttp', 'tornado', 'streamlit', 'gradio', 'sqlalchemy', 'sqlmodel', 'tortoise-orm', 'peewee', 'prisma',
  ].map((pkg) => `"${pkg}"`).join(', ')}]`)
  assert.ok(kitchenSink.stack.length <= 160, `stack label is ${kitchenSink.stack.length} characters`)
  assert.ok(kitchenSink.stack.endsWith(' + more'))
  const resources = makeInfrastructureResources(kitchenSink.nodes, kitchenSink.projectName!, kitchenSink.stack, 'Local')
  assert.ok(exportSchema.safeParse({ format: 'stackatlas', version: 1, exportedAt: new Date().toISOString(), resources }).success)
})

test('file and paste routes support pyproject.toml and opt-in dev dependencies while rejecting unsupported files', async () => {
  const pyText = '[project]\nname = "py-svc"\ndependencies = ["fastapi>=0.115", "psycopg[binary]>=3.2"]\n[dependency-groups]\ndev = ["redis>=5.0"]\n'
  const pyFile = new File([pyText], 'PyProject.toml')
  assert.deepEqual(await readInfrastructureFile(pyFile), {
    projectName: 'py-svc',
    stack: 'FastAPI',
    nodes: [{ kind: 'database', name: 'PostgreSQL', engine: 'PostgreSQL' }],
  })
  assert.deepEqual(await readInfrastructureFile(pyFile, { includeDev: true }), {
    projectName: 'py-svc',
    stack: 'FastAPI',
    nodes: [
      { kind: 'database', name: 'PostgreSQL', engine: 'PostgreSQL' },
      { kind: 'service', name: 'Redis', serviceType: 'Cache' },
    ],
  })

  // Size limit is enforced before reading pyproject.toml.
  const largePy = { name: 'pyproject.toml', size: infrastructureFileLimit + 1, text: () => assert.fail('must not read the file') }
  await assert.rejects(() => readInfrastructureFile(largePy as unknown as File), { code: 'file-size' })

  // Other .toml filenames stay rejected; tool-only pyproject.toml reports empty.
  for (const name of ['Cargo.toml', 'other.toml', 'pyproject.toml.bak']) {
    await assert.rejects(() => readInfrastructureFile(new File([pyText], name)), { code: 'format' }, name)
  }
  await assert.rejects(() => readInfrastructureFile(new File(['[tool.ruff]\nline-length = 100\n'], 'pyproject.toml')), { code: 'empty' })

  // Package.json file route also honors dev opt-in.
  const pkgFile = new File([JSON.stringify({ name: 'api', dependencies: { express: '4.19.0' }, devDependencies: { typescript: '5.8.0' } })], 'package.json')
  assert.equal((await readInfrastructureFile(pkgFile)).stack, 'Express')
  assert.equal((await readInfrastructureFile(pkgFile, { includeDev: true })).stack, 'Express + TypeScript')

  // Paste routing handles pyproject.toml (including comments and dotted root keys) and dev opt-in.
  const pastedPy = `# comment\n${pyText}`
  assert.deepEqual(await parsePastedInfrastructure(pastedPy), parsePyprojectToml(pastedPy))
  assert.deepEqual(await parsePastedInfrastructure(pastedPy, { includeDev: true }), parsePyprojectToml(pastedPy, { includeDev: true }))
  assert.equal((await parsePastedInfrastructure('project.dependencies = ["fastapi"]')).stack, 'FastAPI')
  assert.equal((await parsePastedInfrastructure('{"dependencies":{"express":"4.0.0"},"devDependencies":{"typescript":"5.0.0"}}')).stack, 'Express')
  assert.equal((await parsePastedInfrastructure('{"dependencies":{"express":"4.0.0"},"devDependencies":{"typescript":"5.0.0"}}', { includeDev: true })).stack, 'Express + TypeScript')

  // Dev-toggle helpers identify dependency manifests accurately.
  assert.equal(supportsDevDependencyToggle('package.json'), true)
  assert.equal(supportsDevDependencyToggle('PyProject.toml'), true)
  assert.equal(supportsDevDependencyToggle('Cargo.toml'), false)
  assert.equal(supportsDevDependencyToggle('docker-compose.yml'), false)
  assert.equal(isPastedDependencyManifest('  {"dependencies":{}}'), true)
  assert.equal(isPastedDependencyManifest('# comment\n[project]\ndependencies = []'), true)
  assert.equal(isPastedDependencyManifest('project.dependencies = []'), true)
  assert.equal(isPastedDependencyManifest('services:\n  web:\n    image: redis'), false)
  assert.equal(isPastedDependencyManifest('REDIS_URL=redis://localhost'), false)
})

test('paste classification skips BOM, NBSP and other JS whitespace across manifests and older formats', async () => {
  // Manifest classification handles BOM, NBSP and whitespace-prefixed comments.
  assert.equal(isPastedDependencyManifest('\uFEFF{"dependencies":{}}'), true)
  assert.equal(isPastedDependencyManifest('\u00A0{"dependencies":{}}'), true)
  assert.equal(isPastedDependencyManifest('\uFEFF# comment\n[project]\ndependencies = []'), true)
  assert.equal(isPastedDependencyManifest('\u00A0\n\u00A0[project]\ndependencies = []'), true)
  assert.equal(isPastedDependencyManifest('\uFEFF# comment\nREDIS_URL=redis://localhost'), false)
  assert.equal(isPastedDependencyManifest('\u00A0\n\uFEFF# comment only'), false)

  // Older paste formats (.env, Dockerfile, Compose) and empty whitespace/comment input still route properly.
  assert.deepEqual((await parsePastedInfrastructure('\uFEFFREDIS_URL=redis://localhost')).nodes, [
    { kind: 'service', name: 'Redis', serviceType: 'Cache' },
  ])
  assert.deepEqual((await parsePastedInfrastructure('\u00A0export POSTGRES_URL=postgres://localhost/db')).nodes, [
    { kind: 'database', name: 'PostgreSQL', engine: 'PostgreSQL' },
  ])
  assert.equal((await parsePastedInfrastructure('\uFEFFFROM golang:1.24\nEXPOSE 8080')).stack, 'Go')
  assert.equal((await parsePastedInfrastructure('\u00A0\n\u00A0# comment\n\u00A0FROM python:3.12')).stack, 'Python')
  assert.deepEqual(
    (await parsePastedInfrastructure('\uFEFF# comment\nservices:\n  cache:\n    image: redis:7')).nodes,
    [{ kind: 'service', name: 'cache', serviceType: 'Cache' }],
  )
  // Single leading BOM on TOML is accepted consistently across direct, pasted, and file inputs, while double BOM and NBSP stay invalid TOML.
  const bomPy = '\uFEFF[project]\nname = "bom-api"\ndependencies = ["fastapi>=0.115"]\n'
  const expectedBomPy = { projectName: 'bom-api', stack: 'FastAPI', nodes: [] }
  assert.deepEqual(parsePyprojectToml(bomPy), expectedBomPy)
  assert.deepEqual(await parsePastedInfrastructure(bomPy), expectedBomPy)
  assert.deepEqual(await readInfrastructureFile(new File([bomPy], 'pyproject.toml')), expectedBomPy)
  assert.throws(() => parsePyprojectToml(`\uFEFF${bomPy}`), { code: 'syntax' })
  assert.throws(() => parsePyprojectToml('\u00A0[project]\ndependencies = ["fastapi"]'), { code: 'syntax' })
  await assert.rejects(() => parsePastedInfrastructure('\u00A0[project]\ndependencies = ["fastapi"]'), { code: 'syntax' })

  // BOM-prefixed JSON still routes to package.json (syntax) rather than falling through to Compose (format).
  await assert.rejects(() => parsePastedInfrastructure('\uFEFF{"dependencies":{"express":"4.0.0"}}'), { code: 'syntax' })
  await assert.rejects(() => parsePastedInfrastructure('\uFEFF\u00A0\n\u00A0# nothing'), { code: 'empty' })
})
