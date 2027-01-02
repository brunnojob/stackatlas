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
const usage = 'Usage: stackatlas [--port <port>] [--host <host>] [--no-open] [--export-json] [--print-path] [--validate <path>]\n'
  + '       stackatlas doctor [--port <port>] [--host <host>] [--export-json] [--print-path]\n\n'
  + 'Serves the bundled app on localhost. Default port: 4173. Default host: localhost.\n\n'
  + 'Options:\n'
  + '  --port <port>      Set the starting port (overrides the PORT environment variable).\n'
  + '  --host <host>      Bind to a loopback address (localhost, 127.0.0.1, ::1, or 127.x.y.z).\n'
  + '  --no-open          Start the server without opening a browser.\n'
  + '  --export-json      Print local state and diagnostics as JSON and exit.\n'
  + '  --print-path       Print the current working directory and exit.\n'
  + '  --validate <path>  Check a workspace JSON export against the version 1 schema and exit.\n'
  + '  -h, --help         Show this help message.\n\n'
  + 'Run "stackatlas doctor" to check the Node.js version, local storage, and port status.\n'
  + 'Use "stackatlas --validate workspace.json" to verify a committed export in CI.\n'
  + 'The workspace backup itself lives in your browser IndexedDB; export it from the browser UI.'
const contentTypes = {
  '.css': 'text/css; charset=utf-8',
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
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

const schemaObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value)
const schemaText = (maximum, minimum = 0) => (value) => (
  typeof value === 'string' && value.trim().length >= minimum && value.trim().length <= maximum
)
const schemaId = (value) => typeof value === 'string' && /^[a-zA-Z0-9_-]{1,100}$/.test(value)
const schemaIds = (value) => Array.isArray(value) && value.every(schemaId)
const schemaMoney = (value) => Number.isFinite(value) && value >= 0 && value <= 999_999_999
const schemaOneOf = (...choices) => (value) => choices.includes(value)
const schemaMatches = (pattern) => (value) => typeof value === 'string' && pattern.test(value)
const schemaOptional = (valid) => (value) => value === undefined || valid(value)
const schemaStatuses = ['Paused', 'Critical']
const schemaDate = (value) => {
  if (!schemaMatches(/^\d{4}-\d{2}-\d{2}$/)(value)) return false
  const time = Date.parse(value)
  return Number.isFinite(time) && new Date(time).toISOString().slice(0, 10) === value
}
// Version 1 backups store UTC timestamps only, the same shape bin/action.js accepts.
const schemaTimestamp = (value) => schemaMatches(/^\d{4}-\d{2}-\d{2}T(?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d(?:\.\d+)?)?Z$/)(value)
  && schemaDate(value.slice(0, 10))
const schemaHostname = /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i

function schemaEndpoint(value) {
  if (!value.trim()) return true
  try {
    const url = new URL(value)
    return url.protocol === 'https:' && !url.username && !url.password && !url.search && !url.hash
  } catch {
    return false
  }
}

function schemaRepository(value) {
  if (!schemaText(500)(value)) return false
  if (!value.trim()) return true
  try {
    const url = new URL(value)
    return (url.protocol === 'https:' || url.protocol === 'http:') && !url.username && !url.password && !url.search && !url.hash
  } catch {
    return false
  }
}

function schemaFieldsValid(value, fields) {
  return schemaObject(value) && Object.keys(value).every((key) => Object.hasOwn(fields, key))
    && Object.entries(fields).every(([key, valid]) => valid(value[key]))
}

const schemaEdgeLabels = schemaOptional((value) => Array.isArray(value) && value.every((entry) => schemaFieldsValid(entry, {
  targetId: schemaId,
  label: (label) => schemaText(40, 1)(label) && /^[^\u0000-\u001f\u007f]+$/.test(label.trim()),
})))
const schemaCommon = {
  id: schemaId,
  name: schemaText(120, 1),
  notes: schemaText(3000),
  edgeLabels: schemaEdgeLabels,
  eolDate: schemaOptional(schemaDate),
  costTags: schemaOptional(tags => Array.isArray(tags) && tags.length <= 8 &&
    tags.every(tag => schemaText(24, 1)(tag) && !/[\u0000-\u001f\u007f]/.test(tag.trim()))),
  edgeStyles: schemaOptional(items => Array.isArray(items) && items.every(item => schemaFieldsValid(item, {
    targetId: schemaId, style: schemaOneOf('solid', 'dashed'), flow: schemaOptional(value => typeof value === 'boolean'),
  }))),
  nodeStatus: schemaOptional(schemaOneOf('active', 'planned', 'deprecated', 'warning')),
}
const schemaShapes = {
  domain: {
    ...schemaCommon,
    name: (value) => schemaCommon.name(value) && schemaHostname.test(value),
    registrar: schemaOptional(schemaText(120)),
    nameservers: schemaOptional((value) => Array.isArray(value)
      && value.every((host) => schemaText(253, 1)(host) && schemaHostname.test(host.trim()))),
    sslExpiresOn: schemaOptional(schemaDate),
    expiresOn: schemaDate,
    autoRenew: (value) => typeof value === 'boolean',
    annualCost: schemaMoney,
    projectId: (value) => value === null || schemaId(value),
  },
  project: {
    ...schemaCommon,
    status: schemaOneOf('Synced', 'In progress', ...schemaStatuses),
    stack: schemaText(160),
    repository: schemaRepository,
    nextSteps: schemaText(3000),
    databaseIds: schemaIds,
    subscriptionIds: schemaIds,
    serviceIds: schemaOptional(schemaIds),
    updatedAt: schemaOptional(schemaTimestamp),
    pauseReason: schemaOptional(schemaText(3000)),
    activity: schemaOptional((value) => Array.isArray(value) && value.every((entry) => schemaFieldsValid(entry, {
      at: schemaTimestamp,
      summary: schemaText(3000),
      completedStep: schemaOptional(schemaText(3000)),
    }))),
  },
  database: {
    ...schemaCommon,
    engine: schemaOneOf('PostgreSQL', 'Supabase', 'SQLite', 'MongoDB', 'MySQL', 'Redis', 'MariaDB', 'Other'),
    environment: schemaOneOf('Prod', 'Staging', 'Local'),
    status: schemaOneOf('Healthy', ...schemaStatuses),
    linkedIds: schemaOptional(schemaIds),
    subscriptionIds: schemaIds,
  },
  service: {
    ...schemaCommon,
    serviceType: schemaOneOf('Cache', 'Worker', 'API'),
    environment: schemaOneOf('Prod', 'Staging', 'Local'),
    status: schemaOneOf('Healthy', ...schemaStatuses),
    linkedIds: schemaOptional(schemaIds),
    subscriptionIds: schemaIds,
    url: schemaOptional((value) => schemaText(500)(value) && schemaEndpoint(value)),
  },
  subscription: {
    ...schemaCommon,
    provider: schemaText(120, 1),
    cycle: schemaOneOf('Monthly', 'Annual'),
    amount: schemaMoney,
    billsOn: schemaDate,
  },
}
const schemaFields = {
  format: schemaMatches(/^[a-z0-9-]{1,64}$/),
  version: schemaOneOf(1),
  exportedAt: schemaTimestamp,
  currency: schemaOptional(schemaOneOf('USD', 'BRL', 'EUR', 'GBP')),
  resources: Array.isArray,
  canvasNotes: schemaOptional(notes => Array.isArray(notes) && notes.every(note => schemaFieldsValid(note, {
    id: schemaId, text: schemaText(3000), x: Number.isFinite, y: Number.isFinite,
  }))),
}

function collectFields(value, fields, path, errors) {
  if (!schemaObject(value)) {
    errors.push(`${path} must be an object.`)
    return
  }

  for (const key of Object.keys(value)) {
    if (!Object.hasOwn(fields, key)) errors.push(`${path} contains the unexpected field "${key}".`)
  }

  for (const [key, check] of Object.entries(fields)) {
    if (check(value[key])) continue
    errors.push(key === 'annualCost' || key === 'amount'
      ? `${path}.${key} must be a finite number between 0 and 999999999.`
      : `${path}.${key} is missing or invalid.`)
  }
}

function collectLinks(list, kind, path, indexed, errors) {
  const seen = new Set()
  for (const link of list) {
    if (seen.has(link)) errors.push(`${path} lists ${link} more than once.`)
    else seen.add(link)
    const target = indexed.get(link)
    if (!target) errors.push(`${path} links to missing resource ${link}.`)
    else if (target.kind !== kind) errors.push(`${path} must link to a ${kind}, but ${link} is a ${target.kind}.`)
  }
}

// Link checks read arrays and objects, so only run them once those shapes hold.
function linksUsable(resource) {
  const edges = resource.edgeLabels
  if (edges !== undefined && !(Array.isArray(edges) && edges.every((edge) => schemaObject(edge) && schemaId(edge.targetId)))) {
    return false
  }

  switch (resource.kind) {
    case 'domain': return resource.projectId === null || schemaId(resource.projectId)
    case 'project': return schemaIds(resource.databaseIds) && schemaIds(resource.subscriptionIds)
      && schemaOptional(schemaIds)(resource.serviceIds)
    case 'database':
    case 'service': return schemaIds(resource.subscriptionIds)
    default: return true
  }
}

function validateWorkspace(data) {
  const errors = []
  if (!schemaObject(data)) {
    errors.push('The workspace must be a JSON object with format, version, exportedAt, and resources.')
    return errors
  }

  collectFields(data, schemaFields, 'workspace', errors)
  // Without a resource array there is nothing left to check field by field.
  if (!Array.isArray(data.resources)) return errors

  const indexed = new Map()
  data.resources.forEach((resource, index) => {
    const path = `resources[${index}]`
    if (!Object.hasOwn(schemaShapes, resource?.kind)) {
      errors.push(`${path}.kind is missing or invalid.`)
      return
    }

    if (schemaId(resource.id)) {
      const first = indexed.get(resource.id)
      if (first) errors.push(`${path}.id duplicates resources[${first.index}].id (${resource.id}).`)
      else indexed.set(resource.id, { index, kind: resource.kind })
    }
    collectFields(resource, { ...schemaShapes[resource.kind], kind: schemaOneOf(resource.kind) }, path, errors)
  })

  data.resources.forEach((resource, index) => {
    if (!schemaObject(resource) || !Object.hasOwn(schemaShapes, resource.kind) || !linksUsable(resource)) return
    const path = `resources[${index}]`

    if (resource.kind === 'domain' && resource.projectId) {
      collectLinks([resource.projectId], 'project', `${path}.projectId`, indexed, errors)
    }
    if (resource.kind === 'project') {
      collectLinks(resource.databaseIds, 'database', `${path}.databaseIds`, indexed, errors)
      collectLinks(resource.serviceIds ?? [], 'service', `${path}.serviceIds`, indexed, errors)
      collectLinks(resource.subscriptionIds, 'subscription', `${path}.subscriptionIds`, indexed, errors)
    }
    if (resource.kind === 'database' || resource.kind === 'service') {
      collectLinks(resource.subscriptionIds, 'subscription', `${path}.subscriptionIds`, indexed, errors)
    }

    const linked = ['database', 'service'].includes(resource.kind) && schemaIds(resource.linkedIds) ? resource.linkedIds : []
    if (new Set(linked).size !== linked.length || linked.some(id =>
      id === resource.id || !['database', 'service'].includes(indexed.get(id)?.kind))) {
      errors.push(`${path}.linkedIds must reference distinct database or service nodes.`)
    }
    const targets = new Set([
      ...linked,
      ...(resource.kind === 'domain' && resource.projectId ? [resource.projectId] : []),
      ...(resource.kind === 'project' ? [...resource.databaseIds, ...resource.serviceIds ?? [], ...resource.subscriptionIds] : []),
      ...(resource.kind === 'database' || resource.kind === 'service' ? resource.subscriptionIds : []),
    ])
    if (resource.edgeStyles && schemaCommon.edgeStyles(resource.edgeStyles)) {
      const styled = resource.edgeStyles.map(edge => edge.targetId)
      if (new Set(styled).size !== styled.length || styled.some(id => !targets.has(id))) {
        errors.push(`${path}.edgeStyles must reference distinct outgoing links.`)
      }
    }
    const labeled = new Set()
    const edges = resource.edgeLabels ?? []
    edges.forEach((edge, edgeIndex) => {
      const edgePath = `${path}.edgeLabels[${edgeIndex}].targetId`
      if (labeled.has(edge.targetId)) errors.push(`${edgePath} duplicates an earlier label for ${edge.targetId}.`)
      else labeled.add(edge.targetId)
      if (!targets.has(edge.targetId)) {
        errors.push(`${edgePath} must reference an outgoing link, but ${edge.targetId} is not one.`)
      }
    })
  })

  if (data.canvasNotes && schemaFields.canvasNotes(data.canvasNotes)) {
    const ids = data.canvasNotes.map(note => note.id)
    if (new Set(ids).size !== ids.length || ids.some(id => indexed.has(id))) errors.push('Note IDs must be unique.')
  }
  return errors
}

async function validateFile(file) {
  const path = resolve(file)
  let content
  try {
    content = await readFile(path, 'utf8')
  } catch (error) {
    console.error(`Unable to read ${path}: ${error.code ?? error.message}`)
    process.exitCode = 1
    return
  }

  let data
  try {
    data = JSON.parse(content)
  } catch {
    console.error(`Invalid JSON in ${path}.`)
    process.exitCode = 1
    return
  }

  const errors = validateWorkspace(data)
  if (errors.length) {
    console.error(errors.join('\n'))
    process.exitCode = 1
    return
  }

  console.log(`Valid StackAtlas workspace: ${path} (${data.resources.length} resource(s))`)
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

async function bundledApp() {
  const distPath = resolve(fileURLToPath(new URL('../dist/', import.meta.url)))
  const directory = await realpath(distPath).catch(() => null)
  let present = false
  if (directory) {
    try {
      present = Boolean(await findFile(directory, '/index.html'))
    } catch { /* Report the build as missing instead of failing the check. */ }
  }
  return { distPath, directory, path: directory ?? distPath, present }
}

async function doctor({ port, source }, { host, bindHosts, urlHost, source: hostSource }) {
  const app = await bundledApp()
  const buildStatus = app.present
    ? 'present'
    : 'missing (run npm run build in a source checkout or reinstall the npm package)'

  const origin = `http://${urlHost}:${port}`
  console.log([
    'StackAtlas doctor',
    '',
    `Node version: ${process.version} (required: >=${minimumNodeVersion.join('.')})${nodeVersionSupported() ? '' : ' — unsupported, upgrade Node.js'}`,
    `Local storage path: browser IndexedDB database "stackatlas" for ${origin} (stored by your browser for this origin; there is no server-side data file)`,
    `Bundled app path: ${app.path} (${buildStatus})`,
    `Host: ${host} (from ${hostSource})`,
    `Port: ${port} (from ${source})`,
    `Port status: ${await checkPort(port, bindHosts)}`,
    `URL: ${origin}`,
  ].join('\n'))
}

async function exportJson({ port, source }, { host, bindHosts, urlHost, source: hostSource }) {
  const app = await bundledApp()
  const origin = `http://${urlHost}:${port}`
  console.log(JSON.stringify({
    name: 'stackatlas',
    nodeVersion: process.version,
    nodeSupported: nodeVersionSupported(),
    minimumNodeVersion: `>=${minimumNodeVersion.join('.')}`,
    cwd: process.cwd(),
    bundledAppPath: app.path,
    buildPresent: app.present,
    host,
    hostSource,
    port,
    portSource: source,
    portStatus: await checkPort(port, bindHosts),
    url: origin,
    localStorage: {
      type: 'browser IndexedDB',
      database: 'stackatlas',
      origin,
      note: 'Stored by your browser for this origin; there is no server-side data file. Export a workspace backup from the browser UI.',
    },
  }, null, 2))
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
      'export-json': { type: 'boolean' },
      'print-path': { type: 'boolean' },
      validate: { type: 'string' },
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

  if (values['print-path'] && values['export-json']) {
    throw new Error('--print-path and --export-json cannot be used together.')
  }

  // --validate reads a committed workspace file and exits without touching the network.
  if (values.validate !== undefined) {
    if (positionals[0] === 'doctor') throw new Error('--validate cannot be used with doctor.')
    if (values['print-path']) throw new Error('--validate and --print-path cannot be used together.')
    if (values['export-json']) throw new Error('--validate and --export-json cannot be used together.')
    if (!values.validate.trim()) throw new Error('--validate requires a path to a workspace JSON file.')
    await validateFile(values.validate)
    return
  }

  const portConfig = resolvePort(values)
  const hostConfig = resolveHost(values)

  if (values['print-path']) {
    console.log(process.cwd())
    return
  }

  if (values['export-json']) {
    await exportJson(portConfig, hostConfig)
    return
  }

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
