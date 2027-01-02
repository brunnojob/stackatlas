import type { Backup } from './backupDiff'
import { edgeLabel, outgoingTargets, type Resource } from './model'

export type FieldChange = { field: string; before: unknown; after: unknown }
export type Connection = { id: string; from: string; to: string; before?: string; after?: string }
export type WorkspaceDiff = {
  added: Resource[]
  removed: Resource[]
  modified: { before: Resource; after: Resource; fields: FieldChange[] }[]
  connections: { added: Connection[]; removed: Connection[]; relabeled: Connection[] }
  identical: boolean
}

// Links and their labels are compared as connections. A project's save time says nothing on its own.
const skipped = new Set(['id', 'kind', 'projectId', 'databaseIds', 'serviceIds', 'subscriptionIds', 'linkedIds', 'edgeLabels', 'updatedAt'])

function changedFields(before: Resource, after: Resource): FieldChange[] {
  const left = before as Record<string, unknown>, right = after as Record<string, unknown>
  // Optional fields that are missing mean the same as empty ones.
  const isEmpty = (value: unknown) => value === undefined || value === '' || (Array.isArray(value) && !value.length)
  return [...new Set([...Object.keys(left), ...Object.keys(right)])]
    .filter((field) => !skipped.has(field) && !(isEmpty(left[field]) && isEmpty(right[field]))
      && JSON.stringify(left[field]) !== JSON.stringify(right[field]))
    .map((field) => ({ field, before: left[field], after: right[field] }))
}

function connections(resources: Resource[]) {
  const names = new Map(resources.map(({ id, name }) => [id, name]))
  return new Map(resources.flatMap((resource) => outgoingTargets(resource).map((target) => {
    const id = `${resource.id}:${target}`
    return [id, { id, from: resource.name, to: names.get(target) ?? target, label: edgeLabel(resource, target) }] as const
  })))
}

/** Lists what changed between two workspaces. Resources are matched by ID and neither side is modified. */
export function compareWorkspaces(before: Backup, after: Backup): WorkspaceDiff {
  const remaining = new Map(before.resources.map((item) => [item.id, item]))
  const added: Resource[] = []
  const modified: WorkspaceDiff['modified'] = []
  for (const item of after.resources) {
    const original = remaining.get(item.id)
    // As in the import preview, an ID reused for another kind is a removal and an addition.
    if (original?.kind !== item.kind) {
      added.push(item)
      continue
    }
    remaining.delete(item.id)
    const fields = changedFields(original, item)
    if (fields.length) modified.push({ before: original, after: item, fields })
  }
  const removed = [...remaining.values()]

  const old = connections(before.resources)
  const links: WorkspaceDiff['connections'] = { added: [], removed: [], relabeled: [] }
  for (const [id, { from, to, label }] of connections(after.resources)) {
    const original = old.get(id)
    old.delete(id)
    if (!original) links.added.push({ id, from, to, after: label })
    else if (original.label !== label) links.relabeled.push({ id, from, to, before: original.label, after: label })
  }
  for (const [id, { from, to, label }] of old) links.removed.push({ id, from, to, before: label })

  const identical = before.currency === after.currency
    && ![added, removed, modified, links.added, links.removed, links.relabeled].some((list) => list.length)
  return { added, removed, modified, connections: links, identical }
}
