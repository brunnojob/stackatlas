#!/usr/bin/env node
/**
 * Generates a synthetic 100-node / 140-link workspace backup so the Topology
 * Canvas can be stress tested locally without hand-building data.
 *
 * Node stdlib only: no dependencies, no network, deterministic shape.
 *
 *   node scripts/gen-large-stack.js            # JSON to stdout
 *   node scripts/gen-large-stack.js big.json   # JSON written to big.json
 *
 * The output matches the "Export JSON" backup format, so it can be imported
 * with **Import JSON** in the app.
 */
import { writeFile } from 'node:fs/promises'

/** Target graph size: every resource is a canvas node, every link is an edge. */
const nodeTarget = 100
const edgeTarget = 140

const pad = (value) => String(value).padStart(2, '0')

/** Local ISO date, matching the app's `localDate` helper. */
const isoDate = (daysFromToday) => {
  const date = new Date()
  date.setDate(date.getDate() + daysFromToday)
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`
}

const projectStatuses = ['Synced', 'In progress', 'Paused', 'Critical']
const databaseStatuses = ['Healthy', 'Paused', 'Critical']
const engines = ['PostgreSQL', 'Redis', 'MySQL', 'MongoDB', 'SQLite']
const environments = ['Prod', 'Staging', 'Local']
const serviceTypes = ['API', 'Worker', 'Cache']
const providers = ['Neon', 'Fly.io', 'Upstash', 'Backblaze B2']

const projectCount = 20
const serviceCount = 24
const subscriptionCount = 16
const serviceGroups = 4 // projects that own two services each

/** Subscriptions are shared: a subscription id is reused across resources. */
const subscriptionId = (index) => `sub-${pad(((index - 1) % subscriptionCount) + 1)}`

const resources = []

for (let index = 1; index <= subscriptionCount; index += 1) {
  resources.push({
    id: `sub-${pad(index)}`,
    kind: 'subscription',
    name: `plan-${pad(index)}`,
    provider: providers[(index - 1) % providers.length],
    cycle: index % 3 === 0 ? 'Annual' : 'Monthly',
    amount: 9 + index,
    billsOn: isoDate(4 + index * 3),
    notes: '',
  })
}

for (let index = 1; index <= projectCount; index += 1) {
  // Projects 1..4 own services 1..8; the remaining projects own one service each.
  const serviceIds = index <= serviceGroups
    ? [`service-${pad(index * 2 - 1)}`, `service-${pad(index * 2)}`]
    : [`service-${pad(serviceGroups * 2 + index - serviceGroups)}`]
  const databaseIds = [`database-${pad(index)}`]
  const subscriptionIds = [subscriptionId(index + 3)]

  resources.push({
    id: `project-${pad(index)}`,
    kind: 'project',
    name: `stack-${pad(index)}-app`,
    status: projectStatuses[(index - 1) % projectStatuses.length],
    stack: 'React · Vite · Node.js',
    repository: `https://github.com/example/stack-${pad(index)}-app`,
    nextSteps: '',
    notes: `Synthetic project ${pad(index)} for canvas loading tests.`,
    databaseIds,
    serviceIds,
    subscriptionIds,
    updatedAt: new Date(Date.now() - index * 3_600_000).toISOString(),
    // Labels exercise the edge badge layout on larger graphs.
    ...(index % 2 === 0
      ? { edgeLabels: [{ targetId: databaseIds[0], label: 'primary' }] }
      : {}),
  })

  resources.push({
    id: `domain-${pad(index)}`,
    kind: 'domain',
    name: `stack-${pad(index)}.example.com`,
    registrar: 'Cloudflare',
    expiresOn: isoDate(30 + index * 5),
    sslExpiresOn: isoDate(15 + index * 3),
    autoRenew: index % 2 === 0,
    annualCost: 12,
    projectId: `project-${pad(index)}`,
    notes: '',
  })

  resources.push({
    id: databaseIds[0],
    kind: 'database',
    name: `stack-${pad(index)}-db`,
    engine: engines[(index - 1) % engines.length],
    environment: environments[(index - 1) % environments.length],
    status: databaseStatuses[(index - 1) % databaseStatuses.length],
    subscriptionIds: index <= 12
      ? [subscriptionId(index), subscriptionId(index + 7)]
      : [subscriptionId(index)],
    notes: '',
  })
}

for (let index = 1; index <= serviceCount; index += 1) {
  const serviceType = serviceTypes[(index - 1) % serviceTypes.length]
  resources.push({
    id: `service-${pad(index)}`,
    kind: 'service',
    name: `stack-${pad(index)}-${serviceType.toLowerCase()}`,
    serviceType,
    environment: environments[index % environments.length],
    status: databaseStatuses[index % databaseStatuses.length],
    subscriptionIds: [subscriptionId(index)],
    ...(serviceType === 'API' ? { url: `https://stack-${pad(index)}-api.example.com` } : {}),
    notes: '',
  })
}

/** Same traversal as the canvas: every outgoing link becomes one edge. */
function linkCount(list) {
  return list.reduce((total, resource) => {
    if (resource.kind === 'domain') return total + (resource.projectId ? 1 : 0)
    if (resource.kind === 'project') {
      // Projects link to databases, services, and subscriptions.
      return total + resource.databaseIds.length + (resource.serviceIds?.length ?? 0) + resource.subscriptionIds.length
    }
    return total + ('subscriptionIds' in resource ? resource.subscriptionIds.length : 0)
  }, 0)
}

const nodes = resources.length
const edges = linkCount(resources)
if (nodes !== nodeTarget || edges !== edgeTarget) {
  throw new Error(`Expected ${nodeTarget} nodes and ${edgeTarget} links, built ${nodes} and ${edges}.`)
}

const workspace = {
  format: 'stackatlas',
  version: 1,
  exportedAt: new Date().toISOString(),
  resources,
}

const outputPath = process.argv[2]
if (outputPath) {
  await writeFile(outputPath, `${JSON.stringify(workspace, null, 2)}\n`)
  console.log(`Wrote ${nodes} nodes and ${edges} links to ${outputPath}`)
} else {
  process.stdout.write(`${JSON.stringify(workspace, null, 2)}\n`)
}
