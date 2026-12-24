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

test('help documents doctor and the PORT environment variable', async () => {
  const { code, stdout } = await runCli(['--help'])
  assert.equal(code, 0)
  assert.match(stdout, /stackatlas doctor/)
  assert.match(stdout, /PORT environment variable/)
})

test('the server honours PORT when the build is present', { skip: !existsSync(distIndex) }, async () => {
  const port = await freePort()
  const child = spawn(process.execPath, [cli, '--no-open'], {
    env: { ...process.env, PORT: String(port) },
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  try {
    const url = await new Promise((resolveUrl, rejectUrl) => {
      let stdout = ''
      const timer = setTimeout(() => rejectUrl(new Error(`timed out waiting for the server: ${stdout}`)), 10_000)
      child.stdout.on('data', (chunk) => {
        stdout += chunk
        const match = stdout.match(/running at (http:\/\/localhost:\d+)/)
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
})
