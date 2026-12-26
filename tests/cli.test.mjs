import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { createServer } from 'node:http'
import { once } from 'node:events'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

const cli = fileURLToPath(new URL('../bin/cli.js', import.meta.url))
const distIndex = fileURLToPath(new URL('../dist/index.html', import.meta.url))

function runCli(args, env = {}) {
  return new Promise((resolveRun, rejectRun) => {
    const child = spawn(process.execPath, [cli, ...args], {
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

async function freePort() {
  const server = createServer()
  await once(server.listen(0, '127.0.0.1'), 'listening')
  const { port } = server.address()
  await new Promise((done) => server.close(done))
  return port
}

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
  assert.match(stdout, /PORT environment variable/)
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
