import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

const cli = fileURLToPath(new URL('../bin/cli.js', import.meta.url))
const distIndex = fileURLToPath(new URL('../dist/index.html', import.meta.url))

function runCli(args, env = {}, cwd) {
  return new Promise((resolveRun, rejectRun) => {
    const child = spawn(process.execPath, [cli, ...args], {
      cwd,
      env: { ...process.env, ...env },
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    let stdout = ''
    let stderr = ''
    child.stdout.on('data', (chunk) => { stdout += chunk })
    child.stderr.on('data', (chunk) => { stderr += chunk })
    child.once('error', rejectRun)
    child.once('exit', (code) => resolveRun({ code, stdout, stderr }))
  })
}

async function expectedBundledAppPath() {
  const distPath = fileURLToPath(new URL('../dist', import.meta.url))
  return realpath(distPath).catch(() => distPath)
}

async function freePort() {
  const server = createServer()
  await once(server.listen(0, '127.0.0.1'), 'listening')
  const { port } = server.address()
  await new Promise((done) => server.close(done))
  return port
}

const emptyWorkspace = {
  format: 'stackatlas',
  version: 1,
  exportedAt: '2026-01-01T00:00:00.000Z',
  resources: [],
}

const fullWorkspace = {
  format: 'stackatlas-export',
  version: 1,
  exportedAt: '2026-01-01T00:00:00Z',
  currency: 'EUR',
  resources: [
    {
      kind: 'project', id: 'proj', name: 'Atlas', notes: 'Main project', nodeStatus: 'active',
      edgeLabels: [{ targetId: 'db', label: 'primary' }, { targetId: 'sub', label: 'billing' }],
      status: 'Synced', stack: 'Node, Vite', repository: 'https://example.com/atlas', nextSteps: 'Ship it',
      databaseIds: ['db'], subscriptionIds: ['sub'], serviceIds: ['svc'],
      updatedAt: '2026-01-02T03:04:05.000Z', pauseReason: 'Waiting on review',
      activity: [{ at: '2026-01-02T03:04:05.000Z', summary: 'Wired up', completedStep: 'Schema' }],
    },
    {
      kind: 'domain', id: 'dom', name: 'atlas.example.com', notes: 'Primary domain', nodeStatus: 'planned',
      edgeLabels: [{ targetId: 'proj', label: 'primary' }],
      registrar: 'Example Registrar', nameservers: ['ns1.example.com', 'ns2.example.com'],
      sslExpiresOn: '2026-06-01', expiresOn: '2026-09-01', autoRenew: true, annualCost: 12.5, projectId: 'proj',
    },
    {
      kind: 'database', id: 'db', name: 'Primary DB', notes: 'App data', nodeStatus: 'active',
      edgeLabels: [{ targetId: 'sub', label: 'billing' }],
      engine: 'PostgreSQL', environment: 'Prod', status: 'Healthy', subscriptionIds: ['sub'],
    },
    {
      kind: 'service', id: 'svc', name: 'Cache', notes: 'Shared cache', nodeStatus: 'warning',
      serviceType: 'Cache', environment: 'Staging', status: 'Paused', subscriptionIds: ['sub'],
      url: 'https://cache.example.com/health',
    },
    {
      kind: 'subscription', id: 'sub', name: 'Hosting', notes: 'Annual plan', nodeStatus: 'deprecated',
      provider: 'Example Host', cycle: 'Annual', amount: 240, billsOn: '2026-03-01',
    },
  ],
}

function workspaceWith(resources, overrides = {}) {
  return { ...emptyWorkspace, currency: 'USD', ...overrides, resources }
}

async function withWorkspace(workspace, run) {
  const directory = await mkdtemp(join(tmpdir(), 'stackatlas-validate-'))
  const file = join(directory, 'workspace.json')
  try {
    await writeFile(file, typeof workspace === 'string' ? workspace : JSON.stringify(workspace), 'utf8')
    return await run(file)
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
}

async function validateWorkspace(workspace) {
  return withWorkspace(workspace, (file) => runCli(['--validate', file]))
}

function errorLines({ stderr }) {
  return stderr.split('\n').filter(Boolean)
}

test('--validate accepts an empty workspace', async () => {
  const { code, stdout, stderr } = await withWorkspace(emptyWorkspace, (file) => runCli(['--validate', file]))
  assert.equal(code, 0, stderr)
  assert.equal(stderr, '')
  assert.match(stdout, /^Valid StackAtlas workspace: .*workspace\.json \(0 resource\(s\)\)\n$/)
})

test('--validate accepts a full workspace covering every resource kind', async () => {
  const { code, stdout, stderr } = await withWorkspace(fullWorkspace, (file) => runCli(['--validate', file]))
  assert.equal(code, 0, stderr)
  assert.equal(stderr, '')
  assert.match(stdout, /\(5 resource\(s\)\)/)
})

test('--validate fails for a missing file and for malformed JSON', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'stackatlas-validate-'))
  try {
    const missing = await runCli(['--validate', join(directory, 'absent.json')])
    assert.equal(missing.code, 1)
    assert.equal(errorLines(missing).length, 1)
    assert.match(missing.stderr, /Unable to read .*absent\.json/)

    const file = join(directory, 'broken.json')
    await writeFile(file, '{"format": "stackatlas", ', 'utf8')
    const malformed = await runCli(['--validate', file])
    assert.equal(malformed.code, 1)
    assert.equal(errorLines(malformed).length, 1)
    assert.match(malformed.stderr, /Invalid JSON in /)
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
})

test('--validate reports a non-object workspace and unexpected or invalid top-level fields', async () => {
  const array = await withWorkspace([], (file) => runCli(['--validate', file]))
  assert.equal(array.code, 1)
  assert.match(array.stderr, /The workspace must be a JSON object/)

  const unexpected = await withWorkspace({ ...emptyWorkspace, extra: true }, (file) => runCli(['--validate', file]))
  assert.equal(unexpected.code, 1)
  assert.match(unexpected.stderr, /workspace contains the unexpected field "extra"\./)

  const missing = await withWorkspace({ resources: [] }, (file) => runCli(['--validate', file]))
  assert.equal(missing.code, 1)
  assert.deepEqual(errorLines(missing), [
    'workspace.format is missing or invalid.',
    'workspace.version is missing or invalid.',
    'workspace.exportedAt is missing or invalid.',
  ])

  for (const version of [2, '1']) {
    const invalid = await withWorkspace({ ...emptyWorkspace, version }, (file) => runCli(['--validate', file]))
    assert.equal(invalid.code, 1)
    assert.match(invalid.stderr, /workspace\.version is missing or invalid\./)
  }
})

test('--validate reports missing resource fields and duplicate node IDs', async () => {
  const missing = await validateWorkspace(workspaceWith([
    { kind: 'database', id: 'db', name: 'DB', notes: '', engine: 'PostgreSQL', environment: 'Prod', status: 'Healthy' },
  ]))
  assert.equal(missing.code, 1)
  assert.deepEqual(errorLines(missing), ['resources[0].subscriptionIds is missing or invalid.'])

  const kind = await validateWorkspace(workspaceWith([{ id: 'x', name: 'X', notes: '' }]))
  assert.equal(kind.code, 1)
  assert.deepEqual(errorLines(kind), ['resources[0].kind is missing or invalid.'])

  const duplicates = await validateWorkspace(workspaceWith([
    { kind: 'subscription', id: 'dup', name: 'A', notes: '', provider: 'P', cycle: 'Monthly', amount: 0, billsOn: '2026-01-01' },
    { kind: 'subscription', id: 'dup', name: 'B', notes: '', provider: 'P', cycle: 'Monthly', amount: 0, billsOn: '2026-01-01' },
  ]))
  assert.equal(duplicates.code, 1)
  assert.deepEqual(errorLines(duplicates), ['resources[1].id duplicates resources[0].id (dup).'])
})

test('--validate reports dangling, duplicate, and wrong-kind links and dangling edge labels', async () => {
  const sub = { kind: 'subscription', id: 'sub', name: 'Hosting', notes: '', provider: 'P', cycle: 'Monthly', amount: 9, billsOn: '2026-01-01' }
  const project = (fields) => ({ kind: 'project', id: 'proj', name: 'P', notes: '', status: 'Synced', stack: '', repository: '', nextSteps: '', ...fields })

  const dangling = await validateWorkspace(workspaceWith([
    project({ databaseIds: ['ghost'], subscriptionIds: [] }),
  ]))
  assert.equal(dangling.code, 1)
  assert.deepEqual(errorLines(dangling), ['resources[0].databaseIds links to missing resource ghost.'])

  const duplicate = await validateWorkspace(workspaceWith([
    sub,
    project({ databaseIds: [], subscriptionIds: ['sub', 'sub'] }),
  ]))
  assert.equal(duplicate.code, 1)
  assert.deepEqual(errorLines(duplicate), ['resources[1].subscriptionIds lists sub more than once.'])

  const wrongKind = await validateWorkspace(workspaceWith([
    { kind: 'database', id: 'db', name: 'DB', notes: '', engine: 'PostgreSQL', environment: 'Prod', status: 'Healthy', subscriptionIds: [] },
    project({ databaseIds: ['db'], serviceIds: ['db'], subscriptionIds: [] }),
  ]))
  assert.equal(wrongKind.code, 1)
  assert.deepEqual(errorLines(wrongKind), ['resources[1].serviceIds must link to a service, but db is a database.'])

  const danglingEdge = await validateWorkspace(workspaceWith([
    { ...sub, edgeLabels: [{ targetId: 'proj', label: 'not an outgoing link' }] },
    project({ databaseIds: [], subscriptionIds: [] }),
  ]))
  assert.equal(danglingEdge.code, 1)
  assert.deepEqual(errorLines(danglingEdge), ['resources[0].edgeLabels[0].targetId must reference an outgoing link, but proj is not one.'])

  const domainWithoutProject = await validateWorkspace(workspaceWith([{
    kind: 'domain', id: 'dom', name: 'example.com', notes: '', expiresOn: '2026-09-01',
    autoRenew: false, annualCost: 0, projectId: null,
  }]))
  assert.equal(domainWithoutProject.code, 0, domainWithoutProject.stderr)
})

test('--validate reports invalid cost numbers with a dedicated message', async () => {
  for (const annualCost of [-5, '10', 1_000_000_000]) {
    const { code, stderr } = await validateWorkspace(workspaceWith([{
      kind: 'domain', id: 'dom', name: 'example.com', notes: '', expiresOn: '2026-09-01',
      autoRenew: false, annualCost, projectId: null,
    }]))
    assert.equal(code, 1)
    assert.deepEqual(errorLines({ stderr }), [
      'resources[0].annualCost must be a finite number between 0 and 999999999.',
    ])
  }

  for (const amount of [-5, '10', 1_000_000_000]) {
    const { code, stderr } = await validateWorkspace(workspaceWith([{
      kind: 'subscription', id: 'sub', name: 'Hosting', notes: '', provider: 'P', cycle: 'Monthly', amount, billsOn: '2026-01-01',
    }]))
    assert.equal(code, 1)
    assert.deepEqual(errorLines({ stderr }), [
      'resources[0].amount must be a finite number between 0 and 999999999.',
    ])
  }
})

test('--validate reports every error in a single run, one per line', async () => {
  const { code, stderr } = await validateWorkspace(workspaceWith([
    {
      kind: 'domain', id: 'dom', name: 'not a hostname', notes: '', expiresOn: '2026-02-30',
      autoRenew: 'yes', annualCost: -1, projectId: 'ghost',
    },
    {
      kind: 'project', id: 'dom', name: 'Duplicate', notes: '', status: 'Unknown', stack: '', repository: 'ftp://x',
      nextSteps: '', databaseIds: ['dom'], subscriptionIds: ['dom'], edgeLabels: [{ targetId: 'ghost', label: 'x' }],
    },
  ], { version: 2 }))

  assert.equal(code, 1)
  assert.deepEqual(errorLines({ stderr }), [
    'workspace.version is missing or invalid.',
    'resources[0].name is missing or invalid.',
    'resources[0].expiresOn is missing or invalid.',
    'resources[0].autoRenew is missing or invalid.',
    'resources[0].annualCost must be a finite number between 0 and 999999999.',
    'resources[1].id duplicates resources[0].id (dom).',
    'resources[1].status is missing or invalid.',
    'resources[1].repository is missing or invalid.',
    'resources[0].projectId links to missing resource ghost.',
    'resources[1].databaseIds must link to a database, but dom is a domain.',
    'resources[1].subscriptionIds must link to a subscription, but dom is a domain.',
    'resources[1].edgeLabels[0].targetId must reference an outgoing link, but ghost is not one.',
  ])
})

test('--validate conflicts with doctor, --print-path, and --export-json and rejects an empty path', async () => {
  const base = join(tmpdir(), 'workspace.json')

  const doctor = await runCli(['doctor', '--validate', base])
  assert.equal(doctor.code, 1)
  assert.match(doctor.stderr, /^StackAtlas: --validate cannot be used with doctor\.\n$/)

  const printPath = await runCli(['--validate', base, '--print-path'])
  assert.equal(printPath.code, 1)
  assert.match(printPath.stderr, /^StackAtlas: --validate and --print-path cannot be used together\.\n$/)

  const exportJson = await runCli(['--validate', base, '--export-json'])
  assert.equal(exportJson.code, 1)
  assert.match(exportJson.stderr, /^StackAtlas: --validate and --export-json cannot be used together\.\n$/)

  for (const conflict of [['doctor'], ['--print-path'], ['--export-json']]) {
    const combined = await runCli(['--validate', '', ...conflict])
    assert.equal(combined.code, 1)
    assert.match(combined.stderr, /^StackAtlas: --validate (cannot be used with doctor|and --(?:print-path|export-json) cannot be used together)\.\n$/)
  }

  const empty = await runCli(['--validate', '   '])
  assert.equal(empty.code, 1)
  assert.match(empty.stderr, /^StackAtlas: --validate requires a path to a workspace JSON file\.\n$/)
})

test('--validate runs without resolving the bundled build or the network', async () => {
  const { code, stdout, stderr } = await withWorkspace(emptyWorkspace, (file) => runCli(['--validate', file], {}, tmpdir()))
  assert.equal(code, 0, stderr)
  assert.match(stdout, /^Valid StackAtlas workspace/)
  assert.doesNotMatch(stdout, /running at/)
  assert.equal(stderr, '')
})

test('doctor prints the Node version, local storage path, and port status', async () => {
  const port = await freePort()
  const { code, stdout, stderr } = await runCli(['doctor', '--port', String(port)])
  assert.equal(code, 0, stderr)
  assert.match(stdout, new RegExp(`Node version: ${process.version.replaceAll('.', '\\.')}`))
  assert.match(stdout, /Local storage path: browser IndexedDB database "stackatlas"/)
  assert.match(stdout, /Host: localhost \(from default\)/)
  assert.match(stdout, new RegExp(`Port: ${port} \\(from --port\\)`))
  assert.match(stdout, /Port status: free/)
})

test('doctor reports a port in use and respects the PORT environment variable', async () => {
  const port = await freePort()
  const other = await freePort()

  const fromEnv = await runCli(['doctor'], { PORT: String(port) })
  assert.equal(fromEnv.code, 0, fromEnv.stderr)
  assert.match(fromEnv.stdout, new RegExp(`Port: ${port} \\(from PORT\\)`))
  assert.match(fromEnv.stdout, /Port status: free/)

  const explicit = await runCli(['doctor', '--port', String(other)], { PORT: String(port) })
  assert.equal(explicit.code, 0, explicit.stderr)
  assert.match(explicit.stdout, new RegExp(`Port: ${other} \\(from --port\\)`))

  const server = createServer()
  await once(server.listen(port, '127.0.0.1'), 'listening')
  try {
    const inUse = await runCli(['doctor', '--port', String(port)])
    assert.equal(inUse.code, 0, inUse.stderr)
    assert.match(inUse.stdout, /Port status: in use/)
  } finally {
    await new Promise((done) => server.close(done))
  }
})

test('invalid ports and unknown commands fail', async () => {
  const badFlag = await runCli(['doctor', '--port', '70000'])
  assert.equal(badFlag.code, 1)
  assert.match(badFlag.stderr, /--port must be an integer from 1 to 65535\./)

  const badEnv = await runCli(['doctor'], { PORT: 'abc' })
  assert.equal(badEnv.code, 1)
  assert.match(badEnv.stderr, /PORT must be an integer from 1 to 65535\./)

  const unknown = await runCli(['bogus'])
  assert.equal(unknown.code, 1)
  assert.match(unknown.stderr, /Unknown command "bogus"/)
})

test('doctor accepts loopback --host values and rejects non-loopback hosts', async () => {
  const port = await freePort()

  const ipv4 = await runCli(['doctor', '--host', '127.0.0.1', '--port', String(port)])
  assert.equal(ipv4.code, 0, ipv4.stderr)
  assert.match(ipv4.stdout, /Host: 127\.0\.0\.1 \(from --host\)/)
  assert.match(ipv4.stdout, new RegExp(`URL: http://127\\.0\\.0\\.1:${port}`))

  const ipv4Alt = await runCli(['doctor', '--host', '127.0.0.2', '--port', String(port)])
  assert.equal(ipv4Alt.code, 0, ipv4Alt.stderr)
  assert.match(ipv4Alt.stdout, /Host: 127\.0\.0\.2 \(from --host\)/)
  assert.match(ipv4Alt.stdout, new RegExp(`URL: http://127\\.0\\.0\\.2:${port}`))

  const ipv6 = await runCli(['doctor', '--host', '::1', '--port', String(port)])
  assert.equal(ipv6.code, 0, ipv6.stderr)
  assert.match(ipv6.stdout, /Host: ::1 \(from --host\)/)
  assert.match(ipv6.stdout, new RegExp(`URL: http://\\[::1\\]:${port}`))

  const ipv6Bracketed = await runCli(['doctor', '--host', '[::1]', '--port', String(port)])
  assert.equal(ipv6Bracketed.code, 0, ipv6Bracketed.stderr)
  assert.match(ipv6Bracketed.stdout, /Host: ::1 \(from --host\)/)
  assert.match(ipv6Bracketed.stdout, new RegExp(`URL: http://\\[::1\\]:${port}`))

  const named = await runCli(['doctor', '--host', 'LOCALHOST', '--port', String(port)])
  assert.equal(named.code, 0, named.stderr)
  assert.match(named.stdout, /Host: localhost \(from --host\)/)
  assert.match(named.stdout, new RegExp(`URL: http://localhost:${port}`))

  for (const invalid of ['0.0.0.0', '192.168.1.1', 'example.com', '']) {
    const result = await runCli(['doctor', '--host', invalid])
    assert.equal(result.code, 1, `expected --host ${JSON.stringify(invalid)} to fail`)
    assert.match(result.stderr, /--host must be a loopback address/)
  }
})

test('help documents doctor, --no-open, --port, --host, and the PORT environment variable', async () => {
  const { code, stdout } = await runCli(['--help'])
  assert.equal(code, 0)
  assert.match(stdout, /stackatlas doctor/)
  assert.match(stdout, /--port <port>/)
  assert.match(stdout, /--host <host>/)
  assert.match(stdout, /--no-open/)
  assert.match(stdout, /--export-json/)
  assert.match(stdout, /--print-path/)
  assert.match(stdout, /--validate <path>/)
  assert.match(stdout, /PORT environment variable/)
})

test('--print-path prints only the caller working directory and exits', async () => {
  const elsewhere = await realpath(tmpdir())
  for (const args of [['--print-path'], ['doctor', '--print-path']]) {
    for (const cwd of [process.cwd(), elsewhere]) {
      const { code, stdout, stderr } = await runCli(args, {}, cwd)
      assert.equal(code, 0, stderr)
      assert.equal(stderr, '')
      assert.equal(stdout.trim(), cwd)
      assert.equal(stdout.trim().split('\n').length, 1)
    }
  }
})

test('--export-json prints parseable local state JSON without starting the server', async () => {
  const port = await freePort()
  const expectedPath = await expectedBundledAppPath()

  for (const args of [
    ['--export-json', '--port', String(port)],
    ['doctor', '--export-json', '--port', String(port)],
  ]) {
    const { code, stdout, stderr } = await runCli(args)
    assert.equal(code, 0, stderr)
    assert.equal(stderr, '')

    const info = JSON.parse(stdout)
    assert.equal(info.name, 'stackatlas')
    assert.equal(info.nodeVersion, process.version)
    assert.equal(typeof info.nodeSupported, 'boolean')
    assert.equal(info.minimumNodeVersion, '>=22.12.0')
    assert.equal(info.cwd, process.cwd())
    assert.equal(info.bundledAppPath, expectedPath)
    assert.equal(typeof info.buildPresent, 'boolean')
    assert.equal(info.host, 'localhost')
    assert.equal(info.hostSource, 'default')
    assert.equal(info.port, port)
    assert.equal(info.portSource, '--port')
    assert.equal(info.portStatus, 'free')
    assert.equal(info.url, `http://localhost:${port}`)
    assert.equal(info.localStorage.type, 'browser IndexedDB')
    assert.equal(info.localStorage.database, 'stackatlas')
    assert.equal(info.localStorage.origin, `http://localhost:${port}`)
    assert.match(info.localStorage.note, /no server-side data file/)
  }

  const fromEnv = await runCli(['--export-json'], { PORT: String(port) })
  assert.equal(fromEnv.code, 0, fromEnv.stderr)
  const envInfo = JSON.parse(fromEnv.stdout)
  assert.equal(envInfo.port, port)
  assert.equal(envInfo.portSource, 'PORT')

  const elsewhere = await realpath(tmpdir())
  const fromElsewhere = await runCli(['--export-json', '--port', String(port)], {}, elsewhere)
  assert.equal(fromElsewhere.code, 0, fromElsewhere.stderr)
  const elsewhereInfo = JSON.parse(fromElsewhere.stdout)
  assert.equal(elsewhereInfo.cwd, elsewhere)
  assert.equal(elsewhereInfo.bundledAppPath, expectedPath)
})

test('--export-json and --print-path conflict and still validate --port, --host, and commands', async () => {
  const conflict = await runCli(['--print-path', '--export-json'])
  assert.equal(conflict.code, 1)
  assert.match(conflict.stderr, /--print-path and --export-json cannot be used together\./)

  const badPort = await runCli(['--export-json', '--port', '70000'])
  assert.equal(badPort.code, 1)
  assert.match(badPort.stderr, /--port must be an integer from 1 to 65535\./)

  const badPrintPort = await runCli(['--print-path', '--port', 'abc'])
  assert.equal(badPrintPort.code, 1)
  assert.match(badPrintPort.stderr, /--port must be an integer from 1 to 65535\./)

  const badHost = await runCli(['--export-json', '--host', '0.0.0.0'])
  assert.equal(badHost.code, 1)
  assert.match(badHost.stderr, /--host must be a loopback address/)

  const unknown = await runCli(['bogus', '--print-path'])
  assert.equal(unknown.code, 1)
  assert.match(unknown.stderr, /Unknown command "bogus"/)
})

const validWorkspace = () => ({
  format: 'stackatlas',
  version: 1,
  exportedAt: '2024-05-01T10:00:00.000Z',
  currency: 'USD',
  resources: [
    {
      id: 'proj',
      kind: 'project',
      name: 'API',
      notes: '',
      status: 'Synced',
      stack: 'Next.js',
      repository: 'https://github.com/example/api',
      nextSteps: '',
      databaseIds: ['db'],
      subscriptionIds: ['sub'],
    },
    { id: 'db', kind: 'database', name: 'Postgres', notes: '', engine: 'PostgreSQL', environment: 'Prod', status: 'Healthy', subscriptionIds: [] },
    { id: 'sub', kind: 'subscription', name: 'Hosting', notes: '', provider: 'Vercel', cycle: 'Monthly', amount: 20, billsOn: '2024-06-01' },
    { id: 'dom', kind: 'domain', name: 'example.com', notes: '', expiresOn: '2025-01-01', autoRenew: true, annualCost: 12.5, projectId: 'proj' },
  ],
})

async function withWorkspaceFile(content, run) {
  const directory = await mkdtemp(join(tmpdir(), 'stackatlas-validate-'))
  const file = join(directory, 'stackatlas.json')
  await writeFile(file, typeof content === 'string' ? content : JSON.stringify(content, null, 2))
  try {
    return await run(file)
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
}

test('--validate accepts a committed workspace export and exits 0', async () => {
  await withWorkspaceFile(validWorkspace(), async (file) => {
    const { code, stdout, stderr } = await runCli(['--validate', file])
    assert.equal(code, 0, stderr)
    assert.equal(stderr, '')
    assert.match(stdout, /Valid StackAtlas workspace: .*\(4 resource\(s\)\)/)
  })
})

test('--validate reports duplicate IDs, dangling links, and invalid costs line by line', async () => {
  const workspace = validWorkspace()
  workspace.resources[1].subscriptionIds = ['ghost']
  workspace.resources[2].amount = 'twenty'
  workspace.resources[3].annualCost = -5
  workspace.resources.push({ ...workspace.resources[1] })

  await withWorkspaceFile(workspace, async (file) => {
    const { code, stderr } = await runCli(['--validate', file])
    assert.equal(code, 1)
    const lines = stderr.trim().split('\n')
    assert.equal(lines.length, 5, stderr)
    assert.ok(lines.includes("resources[4].subscriptionIds links to missing resource ghost."), stderr)
    assert.ok(lines.includes('resources[4].id duplicates resources[1].id (db).'), stderr)
    assert.ok(lines.includes('resources[1].subscriptionIds links to missing resource ghost.'), stderr)
    assert.match(stderr, /resources\[2\]\.amount must be a finite number/)
    assert.match(stderr, /resources\[3\]\.annualCost must be a finite number/)
  })
})

test('--validate reports missing fields, malformed JSON, and unreadable paths', async () => {
  const missingFields = validWorkspace()
  delete missingFields.resources[1].engine
  missingFields.resources[3].expiresOn = '2025-13-45'

  await withWorkspaceFile(missingFields, async (file) => {
    const { code, stderr } = await runCli(['--validate', file])
    assert.equal(code, 1)
    assert.match(stderr, /resources\[1\]\.engine is missing or invalid/)
    assert.match(stderr, /resources\[3\]\.expiresOn is missing or invalid/)
  })

  await withWorkspaceFile('{ not json', async (file) => {
    const { code, stderr } = await runCli(['--validate', file])
    assert.equal(code, 1)
    assert.ok(stderr.includes('Invalid JSON in ' + file))
  })

  const absent = await runCli(['--validate', join(tmpdir(), 'stackatlas-missing-workspace.json')])
  assert.equal(absent.code, 1)
  assert.match(absent.stderr, /Unable to read .*ENOENT/)

  const noPath = await runCli(['--validate'])
  assert.equal(noPath.code, 1)
  assert.match(noPath.stderr, /--validate/)
})

test('--validate cannot be combined with --print-path or --export-json', async () => {
  await withWorkspaceFile(validWorkspace(), async (file) => {
    for (const args of [['--validate', file, '--print-path'], ['--validate', file, '--export-json']]) {
      const { code, stderr } = await runCli(args)
      assert.equal(code, 1)
      assert.ok(stderr.includes("--validate and " + args[2] + " cannot be used together."))
    }
  })
})

test('the server honours PORT and --host when the build is present', { skip: !existsSync(distIndex) }, async () => {
  for (const { args, expectedHost } of [
    { args: ['--no-open'], expectedHost: 'localhost' },
    { args: ['--no-open', '--host', '127.0.0.1'], expectedHost: '127.0.0.1' },
  ]) {
    const port = await freePort()
    const child = spawn(process.execPath, [cli, ...args], {
      env: { ...process.env, PORT: String(port) },
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    try {
      const url = await new Promise((resolveUrl, rejectUrl) => {
        let stdout = ''
        const timer = setTimeout(() => rejectUrl(new Error(`timed out waiting for the server: ${stdout}`)), 10_000)
        child.stdout.on('data', (chunk) => {
          stdout += chunk
          const match = stdout.match(new RegExp(`running at (http://${expectedHost.replaceAll('.', '\\.')}:\\d+)`))
          if (match) {
            clearTimeout(timer)
            resolveUrl(match[1])
          }
        })
        child.once('error', (error) => { clearTimeout(timer); rejectUrl(error) })
        child.once('exit', (code) => { clearTimeout(timer); rejectUrl(new Error(`server exited with ${code}: ${stdout}`)) })
      })
      assert.equal(new URL(url).port, String(port))

      const response = await fetch(url)
      assert.equal(response.status, 200)
      assert.match(await response.text(), /<html/i)
    } finally {
      child.kill()
      await once(child, 'exit').catch(() => {})
    }
  }
})

test('the build has the app icons its manifest declares', { skip: !existsSync(distIndex) && 'run npm run build first' }, async () => {
  const manifest = JSON.parse(await readFile(new URL('../dist/manifest.webmanifest', import.meta.url), 'utf8'))
  const icons = manifest.icons.filter(({ type }) => type === 'image/png')
  assert.deepEqual(icons.map(({ sizes, purpose }) => `${sizes} ${purpose}`), ['192x192 any', '512x512 any', '512x512 maskable'])
  const worker = await readFile(new URL('../dist/sw.js', import.meta.url), 'utf8')
  for (const { src, sizes } of icons) {
    const png = await readFile(new URL(`../dist/${src}`, import.meta.url))
    assert.equal(`${png.readUInt32BE(16)}x${png.readUInt32BE(20)}`, sizes)
    assert.ok(worker.includes(src.replace('./', '')), `${src} is available offline`)
  }
})

test('--validate accepts styled workspaces and rejects orphaned styles and colliding notes', async () => {
  const data = validWorkspace()
  data.canvasNotes = [{ id: 'memo', text: 'Demo', x: 5, y: 4 }]
  data.resources[0].edgeStyles = [{ targetId: 'db', style: 'dashed', flow: true }]
  data.resources[1].costTags = ['prod']
  data.resources[1].eolDate = '2029-12-23'
  await withWorkspaceFile(data, async file => {
    const result = await runCli(['--validate', file])
    assert.equal(result.code, 0, result.stderr)
  })
  data.canvasNotes[0].id = 'db'
  data.resources[0].edgeStyles[0].targetId = 'missing'
  await withWorkspaceFile(data, async file => {
    const result = await runCli(['--validate', file])
    assert.equal(result.code, 1)
    assert.match(result.stderr, /Note IDs/)
    assert.match(result.stderr, /edgeStyles/)
  })
})
