#!/usr/bin/env node

import { appendFile, readFile } from 'node:fs/promises'
import { parseArgs } from 'node:util'

const dayMs = 86_400_000
const object = (value) => value !== null && typeof value === 'object' && !Array.isArray(value)
const text = (maximum, minimum = 0) => (value) => (
  typeof value === 'string' && value.trim().length >= minimum && value.trim().length <= maximum
)
const id = (value) => typeof value === 'string' && /^[a-zA-Z0-9_-]{1,100}$/.test(value)
const ids = (value) => Array.isArray(value) && value.every(id)
const money = (value) => Number.isFinite(value) && value >= 0 && value <= 999_999_999
const oneOf = (...choices) => (value) => choices.includes(value)
const matches = (pattern) => (value) => typeof value === 'string' && pattern.test(value)
const optional = (valid) => (value) => value === undefined || valid(value)
const statuses = ['Paused', 'Critical']
const date = (value) => {
  if (!matches(/^\d{4}-\d{2}-\d{2}$/)(value)) return false
  const time = Date.parse(value)
  return Number.isFinite(time) && new Date(time).toISOString().slice(0, 10) === value
}
const timestamp = (value) => matches(/^\d{4}-\d{2}-\d{2}T(?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d(?:\.\d+)?)?Z$/)(value)
  && date(value.slice(0, 10))

function fieldsValid(value, fields) {
  return object(value) && Object.keys(value).every((key) => Object.hasOwn(fields, key))
    && Object.entries(fields).every(([key, valid]) => valid(value[key]))
}
const repository = (value) => {
  if (!text(500)(value)) return false
  if (!value.trim()) return true
  try {
    const url = new URL(value)
    return oneOf('https:', 'http:')(url.protocol) && !url.username && !url.password && !url.search && !url.hash
  } catch {
    return false
  }
}

const edgeLabels = optional((value) => Array.isArray(value) && value.every((entry) => fieldsValid(entry, {
  targetId: id, label: (label) => text(40, 1)(label) && /^[^\u0000-\u001f\u007f]+$/.test(label.trim()),
})))
const common = { id, name: text(120, 1), notes: text(3000), edgeLabels,
  nodeStatus: optional(oneOf('active', 'planned', 'deprecated', 'warning')),
  eolDate: optional(date),
  costTags: optional(tags => Array.isArray(tags) && tags.length <= 8 &&
    tags.every(tag => text(24, 1)(tag) && !/[\u0000-\u001f\u007f]/.test(tag.trim()))),
  edgeStyles: optional(items => Array.isArray(items) && items.every(item => fieldsValid(item, {
    targetId: id, style: oneOf('solid', 'dashed'), flow: optional(value => typeof value === 'boolean'),
  }))),
}
const hostname = /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i
const shapes = {
  domain: {
    ...common,
    name: (value) => common.name(value) && hostname.test(value),
    registrar: optional(text(120)),
    nameservers: optional((value) => Array.isArray(value) && value.every((host) => text(253, 1)(host) && hostname.test(host.trim()))),
    sslExpiresOn: optional(date), expiresOn: date, autoRenew: (value) => typeof value === 'boolean',
    annualCost: money, projectId: (value) => value === null || id(value),
  },
  project: {
    ...common, status: oneOf('Synced', 'In progress', ...statuses), stack: text(160),
    repository, nextSteps: text(3000), databaseIds: ids, subscriptionIds: ids,
    serviceIds: optional(ids), updatedAt: optional(timestamp), pauseReason: optional(text(3000)),
    activity: optional((value) => Array.isArray(value) && value.every((entry) => fieldsValid(entry, {
      at: timestamp, summary: text(3000), completedStep: optional(text(3000)),
    }))),
  },
  database: {
    ...common, engine: oneOf('PostgreSQL', 'Supabase', 'SQLite', 'MongoDB', 'MySQL', 'Redis', 'MariaDB', 'Other'),
    environment: oneOf('Prod', 'Staging', 'Local'), status: oneOf('Healthy', ...statuses), subscriptionIds: ids, linkedIds: optional(ids),
  },
  service: {
    url: optional(value => {
      if (!text(500)(value)) return false
      if (!value.trim()) return true
      try {
        const url = new URL(value)
        return url.protocol === 'https:' && !url.username && !url.password && !url.search && !url.hash
      } catch { return false }
    }),
    ...common, serviceType: oneOf('Cache', 'Worker', 'API'),
    environment: oneOf('Prod', 'Staging', 'Local'), status: oneOf('Healthy', ...statuses), subscriptionIds: ids, linkedIds: optional(ids),
  },
  subscription: { ...common, provider: text(120, 1), cycle: oneOf('Monthly', 'Annual'), amount: money, billsOn: date },
}

function checkFields(value, fields, path) {
  if (!object(value)) throw new Error(`${path} must be an object.`)
  for (const key of Object.keys(value)) {
    if (!Object.hasOwn(fields, key)) throw new Error(`${path} contains an unexpected field.`)
  }
  for (const [key, valid] of Object.entries(fields)) {
    if (!valid(value[key])) throw new Error(`${path}.${key} is missing or invalid.`)
  }
}

function validate(data) {
  checkFields(data, {
    format: matches(/^[a-z0-9-]{1,64}$/),
    version: oneOf(1),
    exportedAt: timestamp,
    currency: optional(oneOf('USD', 'BRL', 'EUR', 'GBP')),
    resources: Array.isArray,
    canvasNotes: optional(Array.isArray),
  }, 'workspace')

  const indexed = new Map()
  for (const [index, resource] of data.resources.entries()) {
    const path = `resources[${index}]`
    if (!object(resource) || !Object.hasOwn(shapes, resource.kind)) throw new Error(`${path}.kind is missing or invalid.`)
    checkFields(resource, { ...shapes[resource.kind], kind: oneOf(resource.kind) }, path)
    if (indexed.has(resource.id)) throw new Error(`${path}.id is duplicated.`)
    indexed.set(resource.id, resource)
  }

  // Notes are only checked: they are not resources and are left out of the summary.
  const noteIds = new Set()
  for (const [index, note] of (data.canvasNotes ?? []).entries()) {
    const path = `canvasNotes[${index}]`
    checkFields(note, { id, text: text(3000), x: Number.isFinite, y: Number.isFinite }, path)
    if (indexed.has(note.id) || noteIds.has(note.id)) throw new Error(`${path}.id is duplicated.`)
    noteIds.add(note.id)
  }

  const checkLinks = (links, kind, path) => {
    if (new Set(links).size !== links.length || links.some((link) => indexed.get(link)?.kind !== kind)) {
      throw new Error(`${path} must point to distinct ${kind} records in the workspace.`)
    }
  }
  data.resources.forEach((resource, index) => {
    const linked = resource.linkedIds ?? []
    if (new Set(linked).size !== linked.length || linked.some(key =>
      key === resource.id || !['database', 'service'].includes(indexed.get(key)?.kind))) {
      throw new Error(`resources[${index}].linkedIds must reference distinct service or database nodes.`)
    }
    const targets = new Set([
      ...linked,
      ...(resource.kind === 'domain' && resource.projectId ? [resource.projectId] : []),
      ...(resource.kind === 'project' ? [...resource.databaseIds, ...resource.serviceIds ?? []] : []),
      ...resource.subscriptionIds ?? [],
    ])
    const styled = resource.edgeStyles?.map(edge => edge.targetId) ?? []
    if (new Set(styled).size !== styled.length || styled.some(key => !targets.has(key))) {
      throw new Error(`resources[${index}].edgeStyles must reference distinct outgoing links.`)
    }
    const labeled = resource.edgeLabels?.map(({ targetId }) => targetId) ?? []
    if (new Set(labeled).size !== labeled.length || labeled.some((target) => !targets.has(target))) {
      throw new Error(`resources[${index}].edgeLabels must reference distinct outgoing links.`)
    }
    if (resource.kind === 'domain' && resource.projectId) checkLinks([resource.projectId], 'project', `resources[${index}].projectId`)
    if (resource.kind === 'project') {
      checkLinks(resource.databaseIds, 'database', `resources[${index}].databaseIds`)
      checkLinks(resource.serviceIds ?? [], 'service', `resources[${index}].serviceIds`)
    }
    if ('subscriptionIds' in resource) {
      checkLinks(resource.subscriptionIds, 'subscription', `resources[${index}].subscriptionIds`)
    }
  })
  return indexed
}

function summarize(indexed, warnDays, currency = 'USD') {
  const counts = { domain: 0, project: 0, database: 0, service: 0, subscription: 0 }
  const linkedSubscriptions = new Set()
  const warnings = []
  const today = Date.parse(new Date().toISOString().slice(0, 10))
  const formatCost = new Intl.NumberFormat('en-US', { style: 'currency', currency }).format
  function warnExpiry(name, expiresOn) {
    const days = (Date.parse(expiresOn) - today) / dayMs
    if (days <= warnDays) {
      const when = days < 0 ? `expired ${-days} day(s) ago` : `expires in ${days} day(s)`
      warnings.push(`${name} ${when} (${expiresOn}).`)
    }
  }

  for (const resource of indexed.values()) {
    counts[resource.kind] += 1
    if (resource.kind === 'project') {
      resource.subscriptionIds.forEach((subscription) => linkedSubscriptions.add(subscription))
      for (const dependency of [...resource.databaseIds, ...resource.serviceIds ?? []]) {
        indexed.get(dependency).subscriptionIds.forEach((subscription) => linkedSubscriptions.add(subscription))
      }
    }
    if (resource.kind === 'domain') {
      warnExpiry(resource.name, resource.expiresOn)
      if (resource.sslExpiresOn) warnExpiry(`SSL certificate for ${resource.name}`, resource.sslExpiresOn)
      if (resource.annualCost > 0 && resource.projectId === null) {
        warnings.push(`${resource.name} costs ${formatCost(resource.annualCost)} annually and has no linked project.`)
      }
    }
  }

  for (const resource of indexed.values()) {
    if (resource.kind === 'subscription' && resource.amount > 0 && !linkedSubscriptions.has(resource.id)) {
      warnings.push(`${resource.name} costs ${formatCost(resource.amount)} per ${resource.cycle === 'Monthly' ? 'month' : 'year'} and has no linked project.`)
    }
  }

  return { counts, warnings }
}

const escapeCommand = (value) => value.replaceAll('%', '%25').replaceAll('\r', '%0D').replaceAll('\n', '%0A')
const escapeMarkdown = (value) => value.replace(/[\r\n]+/g, ' ').replace(/[&<>"\x60\\*_\[\]~|!]/g, (character) => `&#${character.codePointAt(0)};`)

async function writeSummary(markdown) {
  if (process.env.GITHUB_STEP_SUMMARY) await appendFile(process.env.GITHUB_STEP_SUMMARY, markdown)
}

async function main() {
  const { values, positionals } = parseArgs({
    options: { 'warn-days': { type: 'string', default: '30' } },
    allowPositionals: true,
  })
  if (positionals.length > 1) throw new Error('Provide one workspace JSON path.')
  const warnDays = Number(values['warn-days'])
  if (!/^\d+$/.test(values['warn-days']) || !Number.isSafeInteger(warnDays)) {
    throw new Error('--warn-days must be a nonnegative integer.')
  }
  const file = positionals[0] ?? 'stackatlas-workspace.json'
  const content = await readFile(file, 'utf8')
  let data
  try { data = JSON.parse(content) } catch { throw new Error('The workspace must contain valid JSON.') }
  const { counts, warnings } = summarize(validate(data), warnDays, data.currency)
  for (const warning of warnings) {
    if (process.env.GITHUB_ACTIONS) console.log(`::warning title=StackAtlas::${escapeCommand(warning)}`)
    else console.warn(warning)
  }

  const summary = [
    '## StackAtlas workspace',
    '',
    '| Domains | Projects | Databases | Services | Subscriptions |',
    '| ---: | ---: | ---: | ---: | ---: |',
    `| ${counts.domain} | ${counts.project} | ${counts.database} | ${counts.service} | ${counts.subscription} |`,
    '',
    `### Warnings (${warnings.length})`,
    '',
    ...(warnings.length ? warnings.map((warning) => `- ${escapeMarkdown(warning)}`) : ['No upcoming renewals or unlinked recurring costs.']),
    '',
    '',
  ].join('\n')
  await writeSummary(summary)
  if (!process.env.GITHUB_STEP_SUMMARY) console.log(summary)
}

main().catch(async (error) => {
  const message = `Workspace validation failed. ${error.message}`
  console.error(process.env.GITHUB_ACTIONS ? `::error title=StackAtlas::${escapeCommand(message)}` : message)
  process.exitCode = 1
  await writeSummary(`## StackAtlas workspace\n\n${escapeMarkdown(message)}\n`).catch(() => {})
})
