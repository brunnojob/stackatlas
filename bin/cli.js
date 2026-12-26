#!/usr/bin/env node

import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { createReadStream } from 'node:fs'
import { readFile, realpath, stat } from 'node:fs/promises'
import { createServer } from 'node:http'
import { isIPv4 } from 'node:net'
import { extname, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'

const loopbackHosts = ['127.0.0.1', '::1']
const unavailableHostCodes = ['EADDRNOTAVAIL', 'EAFNOSUPPORT', 'EPROTONOSUPPORT']
const defaultPort = 4173
const minimumNodeVersion = [22, 12, 0]
const usage = 'Usage: stackatlas [--port <port>] [--host <host>] [--no-open]\n'
  + '       stackatlas doctor [--port <port>] [--host <host>]\n\n'
  + 'Serves the bundled app on localhost. Default port: 4173. Default host: localhost.\n\n'
  + 'Options:\n'
  + '  --port <port>  Set the starting port (overrides the PORT environment variable).\n'
  + '  --host <host>  Bind to a loopback address (localhost, 127.0.0.1, ::1, or 127.x.y.z).\n'
  + '  --no-open      Start the server without opening a browser.\n'
  + '  -h, --help     Show this help message.\n\n'
  + 'Run "stackatlas doctor" to check the Node.js version, local storage, and port status.'
const contentTypes = {
  '.css': 'text/css; charset=utf-8',
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
}

async function findFile(directory, pathname) {
  const path = resolve(directory, `.${pathname}`)
  if (!path.startsWith(directory + sep)) return null

  try {
    const target = await realpath(path)
    if (!target.startsWith(directory + sep)) return null
    const details = await stat(target)
    return details.isFile() ? { target, size: details.size } : null
  } catch (error) {
    if (error.code === 'ENOENT' || error.code === 'ENOTDIR') return null
    throw error
  }
}

async function serve(request, response, directory) {
  if (request.method !== 'GET' && request.method !== 'HEAD') {
    response.writeHead(405, { Allow: 'GET, HEAD' }).end()
    return
  }

  let pathname
  try {
    pathname = decodeURIComponent(new URL(request.url, 'http://localhost').pathname)
  } catch {
    response.writeHead(400).end()
    return
  }

  if (pathname.includes('\0') || pathname.includes('\\')) {
    response.writeHead(400).end()
    return
  }

  let requestedPath = pathname === '/' ? '/index.html' : pathname
  let file = await findFile(directory, requestedPath)
  const useFallback = !file && !extname(pathname) && !pathname.startsWith('/assets/')

  if (useFallback) {
    requestedPath = '/index.html'
    file = await findFile(directory, requestedPath)
  }

  if (!file) {
    response.writeHead(404).end()
    return
  }

  // Resolve relative build assets from the server root on deep routes.
  const fallbackPage = useFallback
    ? Buffer.from((await readFile(file.target, 'utf8')).replace('<head>', '<head><base href="/">'))
    : undefined

  response.writeHead(200, {
    'Content-Type': contentTypes[extname(requestedPath)] ?? 'application/octet-stream',
    'Content-Length': fallbackPage?.length ?? file.size,
    'X-Content-Type-Options': 'nosniff',
  })

  if (request.method === 'HEAD') {
    response.end()
    return
  }

  if (fallbackPage) {
    response.end(fallbackPage)
    return
  }

  createReadStream(file.target)
    .on('error', (error) => response.destroy(error))
    .pipe(response)
}

function parsePort(raw, source) {
  const port = Number(raw)
  if (!/^\d+$/.test(raw) || port < 1 || port > 65535) {
    throw new Error(source === 'PORT'
      ? 'PORT must be an integer from 1 to 65535.'
      : '--port must be an integer from 1 to 65535.')
  }
  return port
}

function resolvePort(values) {
  if (values.port !== undefined) return { port: parsePort(values.port, '--port'), source: '--port' }
  if (process.env.PORT) return { port: parsePort(process.env.PORT, 'PORT'), source: 'PORT' }
  return { port: defaultPort, source: 'default' }
}

function parseHost(raw) {
  const value = raw.trim()
  if (value.toLowerCase() === 'localhost') return { host: 'localhost', bindHosts: loopbackHosts, urlHost: 'localhost' }
  if (value === '::1' || value === '[::1]') return { host: '::1', bindHosts: ['::1'], urlHost: '[::1]' }
  if (isIPv4(value) && value.startsWith('127.')) return { host: value, bindHosts: [value], urlHost: value }
  throw new Error('--host must be a loopback address (localhost, 127.0.0.1, ::1, or 127.x.y.z).')
}

function resolveHost(values) {
  if (values.host !== undefined) return { ...parseHost(values.host), source: '--host' }
  return { host: 'localhost', bindHosts: loopbackHosts, urlHost: 'localhost', source: 'default' }
}

async function checkPort(port, bindHosts = loopbackHosts) {
  const listeners = []
  try {
    for (const host of bindHosts) {
      const server = createServer()
      try {
        await once(server.listen(port, host), 'listening')
        listeners.push(server)
      } catch (error) {
        if (error.code === 'EADDRINUSE') return 'in use'
        if (!unavailableHostCodes.includes(error.code)) throw error
      }
    }
    return listeners.length ? 'free' : 'unavailable'
  } finally {
    await Promise.all(listeners.map((server) => new Promise((done) => server.close(done))))
  }
}

function nodeVersionSupported() {
  const version = process.version.replace(/^v/, '').split('.').map(Number)
  return minimumNodeVersion.every((minimum, index) => {
    const current = version[index] ?? 0
    const higher = version.slice(0, index).some((part, partIndex) => part > minimumNodeVersion[partIndex])
    return higher || current >= minimum
  })
}

async function doctor({ port, source }, { host, bindHosts, urlHost, source: hostSource }) {
  const distPath = resolve(fileURLToPath(new URL('../dist/', import.meta.url)))
  const directory = await realpath(distPath).catch(() => null)
  let buildStatus = 'missing (run npm run build in a source checkout or reinstall the npm package)'
  if (directory) {
    try {
      if (await findFile(directory, '/index.html')) buildStatus = 'present'
    } catch { /* Report the build as missing instead of failing the check. */ }
  }

  const origin = `http://${urlHost}:${port}`
  console.log([
    'StackAtlas doctor',
    '',
    `Node version: ${process.version} (required: >=${minimumNodeVersion.join('.')})${nodeVersionSupported() ? '' : ' — unsupported, upgrade Node.js'}`,
    `Local storage path: browser IndexedDB database "stackatlas" for ${origin} (stored by your browser for this origin; there is no server-side data file)`,
    `Bundled app path: ${directory ?? distPath} (${buildStatus})`,
    `Host: ${host} (from ${hostSource})`,
    `Port: ${port} (from ${source})`,
    `Port status: ${await checkPort(port, bindHosts)}`,
    `URL: ${origin}`,
  ].join('\n'))
}

async function listenFrom(port, bindHosts, handleRequest) {
  for (let candidate = port; candidate <= 65535; candidate += 1) {
    const listeners = []
    try {
      for (const host of bindHosts) {
        const server = createServer(handleRequest)
        try {
          await once(server.listen(candidate, host), 'listening')
          listeners.push(server)
        } catch (error) {
          if (!unavailableHostCodes.includes(error.code)) throw error
        }
      }

      if (listeners.length === 0) throw new Error(`No loopback interface is available for ${bindHosts.join(', ')}.`)
      return candidate
    } catch (error) {
      for (const server of listeners) server.close()
      if (error.code !== 'EADDRINUSE') throw error
    }
  }
  throw new Error(`No free port between ${port} and 65535.`)
}

function openBrowser(url) {
  const openers = {
    darwin: ['open', [url]],
    win32: ['rundll32.exe', ['url.dll,FileProtocolHandler', url]],
  }
  const [command, args] = openers[process.platform] ?? ['xdg-open', [url]]
  const child = spawn(command, args, { stdio: 'ignore', windowsHide: true })
  const warn = () => console.error(`Could not open the browser. Open ${url} manually.`)
  child.once('error', warn)
  child.once('exit', (code) => {
    if (code !== 0) warn()
  })
  child.unref()
}

async function main() {
  const { values, positionals } = parseArgs({
    options: {
      port: { type: 'string' },
      host: { type: 'string' },
      'no-open': { type: 'boolean' },
      help: { type: 'boolean', short: 'h' },
    },
    allowPositionals: true,
  })

  if (values.help) {
    console.log(usage)
    return
  }

  if (positionals.length > 1 || (positionals.length === 1 && positionals[0] !== 'doctor')) {
    throw new Error(positionals[0] === 'doctor'
      ? 'doctor does not take additional arguments.'
      : `Unknown command "${positionals[0]}". ${usage}`)
  }

  const portConfig = resolvePort(values)
  const hostConfig = resolveHost(values)

  if (positionals[0] === 'doctor') {
    await doctor(portConfig, hostConfig)
    return
  }

  const directory = await realpath(fileURLToPath(new URL('../dist/', import.meta.url))).catch(() => null)
  if (!directory || !await findFile(directory, '/index.html')) {
    throw new Error('The StackAtlas build is missing. Run npm run build in a source checkout or reinstall the npm package.')
  }

  const actualPort = await listenFrom(portConfig.port, hostConfig.bindHosts, (request, response) => {
    serve(request, response, directory).catch((error) => {
      if (response.headersSent) response.destroy(error)
      else response.writeHead(500).end('Unable to read StackAtlas files.')
    })
  })

  const url = `http://${hostConfig.urlHost}:${actualPort}`
  console.log(`StackAtlas is running at ${url}`)
  if (!values['no-open']) openBrowser(url)
}

main().catch((error) => {
  console.error(`StackAtlas: ${error.message}`)
  process.exitCode = 1
})
