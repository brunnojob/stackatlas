import { mergeNotes } from './canvasNotes'
import { isRenewal, type CanvasNote, type Currency, type Resource } from './model'

export type Backup = { resources: Resource[]; currency: Currency; canvasNotes?: CanvasNote[] }

export function mergeBackup(current: Backup, backup: Backup) {
  const merged = new Map(current.resources.map((item) => [item.id, item]))
  const incoming = new Set(backup.resources.map((item) => item.id))
  const keptCosts = current.resources.some((item) => isRenewal(item) && !incoming.has(item.id))
  const importedCosts = backup.resources.some(isRenewal)
  if (keptCosts && importedCosts && current.currency !== backup.currency) {
    return 'Cannot merge recurring costs in different currencies.'
  }
  for (const item of backup.resources) {
    const local = merged.get(item.id)
    if (local && local.kind !== item.kind) return 'Cannot merge different resource types with the same ID.'
    merged.set(item.id, item)
  }
  const canvasNotes = mergeNotes(current.canvasNotes, backup.canvasNotes)
  if (canvasNotes.some((note) => merged.has(note.id))) {
    return 'Cannot merge a canvas note and a resource with the same ID.'
  }
  return {
    resources: [...merged.values()],
    currency: importedCosts || !current.resources.length ? backup.currency : current.currency,
    ...(canvasNotes.length ? { canvasNotes } : {}),
  }
}

function links(resources: Resource[]) {
  const result = new Set<string>()
  for (const item of resources) {
    const add = (target: string) => result.add(`${item.id}:${target}`)
    if (item.kind === 'domain' && item.projectId) add(item.projectId)
    if (item.kind === 'project') {
      item.databaseIds.forEach(add)
      item.serviceIds?.forEach(add)
    }
    if ('subscriptionIds' in item) item.subscriptionIds.forEach(add)
  }
  return result
}

export function backupDiff(before: Resource[], after: Resource[]) {
  const projects = { added: 0, updated: 0, removed: 0 }
  const nodes = { added: 0, updated: 0, removed: 0 }
  const counts = (item: Resource) => item.kind === 'project' ? projects : nodes
  const remaining = new Map(before.map((item) => [item.id, item]))
  for (const item of after) {
    const original = remaining.get(item.id)
    if (original?.kind !== item.kind) {
      counts(item).added++
      continue
    }
    remaining.delete(item.id)
    if (JSON.stringify(original) !== JSON.stringify(item)) counts(item).updated++
  }
  for (const item of remaining.values()) counts(item).removed++

  // A label change updates the source resource; a new destination removes one link and adds another.
  const removed = links(before)
  let added = 0
  for (const link of links(after)) if (!removed.delete(link)) added++
  return { projects, nodes, links: { added, removed: removed.size } }
}
