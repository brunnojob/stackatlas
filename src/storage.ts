import Dexie, { type Table } from 'dexie'
import { budgetCapSchema, currencySchema, defaultCurrency, exportSchema, isRenewal, pruneEdgeLabels, pruneEdgeStyles, stripEmptyEndpoint, canvasNoteSchema, type CanvasNote, type Currency, type Database, type Domain, type Project, type Resource, type Service } from './model'
import type { Backup } from './backupDiff'
import { copyProjectStack } from './projectCopy'
import { cloneResource } from './duplicateResource'
import { moveQueueOrder } from './queueOrder'
import { equalResourceSnapshots, type ResourceChange, type ResourceSnapshot } from './canvasHistory'

interface Workspace {
  id: 'workspace'
  resources: Resource[]
  canvasNotes?: CanvasNote[]
  currency?: Currency
  monthlyCap?: number
  queueOrder?: string[]
}

interface ReminderReceipt {
  key: string
  day: string
}

class CanvasDatabase extends Dexie {
  workspace!: Table<Workspace, Workspace['id']>
  reminders!: Table<ReminderReceipt, string>

  constructor() {
    super('stackatlas')
    this.version(1).stores({ workspace: 'id', reminders: 'key, day' })
  }
}

export const db = new CanvasDatabase()

export async function readWorkspace() {
  const workspace = await db.workspace.get('workspace')
  return workspace && { ...workspace, currency: workspace.currency ?? defaultCurrency }
}

// In-memory observers capture successful local resource writes, not another tab's writes.
const resourceObservers = new Set<(change: ResourceChange) => void>()

export function observeResourceChanges(observer: (change: ResourceChange) => void) {
  resourceObservers.add(observer)
  return () => { resourceObservers.delete(observer) }
}

async function trackResourceChange<T>(mutate: () => Promise<T>): Promise<T> {
  const { before, after, result } = await db.transaction('rw', db.workspace, async () => {
    const current = await readWorkspace()
    const before = current && { currency: current.currency, resources: structuredClone(current.resources), canvasNotes: structuredClone(current.canvasNotes) }
    const result = await mutate()
    const after = await readWorkspace()
    return { before, after, result }
  })
  if (before && after && !equalResourceSnapshots(before, after)) {
    for (const observer of resourceObservers) observer({ kind: 'resources', before, after })
  }
  return result
}

export function restoreResourceSnapshot(expected: ResourceSnapshot, replacement: ResourceSnapshot): Promise<boolean> {
  return db.transaction('rw', db.workspace, async () => {
    const current = await readWorkspace()
    if (!current || !equalResourceSnapshots(current, expected) || current.currency !== replacement.currency) return false
    // Only resources are restored. Never clear reminder receipts or overwrite queue
    // order, currency or other metadata as part of a canvas undo.
    await db.workspace.update('workspace', {
      resources: validatedResources(replacement.resources),
      canvasNotes: validatedNotes(replacement.canvasNotes ?? []),
    })
    return true
  })
}

function validatedResources(resources: Resource[], canvasNotes?: CanvasNote[]) {
  return exportSchema.parse({
    format: 'stackatlas',
    version: 1,
    exportedAt: new Date().toISOString(),
    resources,
    canvasNotes,
  }).resources.map(stripEmptyEndpoint)
}

function validatedNotes(notes: CanvasNote[]) {
  return canvasNoteSchema.array().parse(notes)
}

export function changeCanvasNotes(change: (notes: CanvasNote[]) => CanvasNote[]) {
  return trackResourceChange(() => db.transaction('rw', db.workspace, async () => {
    const workspace = await readWorkspace()
    if (!workspace) throw new Error('Workspace is unavailable.')
    await db.workspace.update('workspace', { canvasNotes: validatedNotes(change(workspace.canvasNotes ?? [])) })
  }))
}

export function replaceWorkspace({ resources, currency, canvasNotes = [] }: { resources: Resource[]; currency?: Currency; canvasNotes?: CanvasNote[] }, onlyIfEmpty = false) {
  const validated = validatedResources(resources)
  const notes = validatedNotes(canvasNotes)
  return db.transaction('rw', db.workspace, db.reminders, async () => {
    // Read directly in this transaction (not via the readWorkspace helper) so
    // the emptiness check and the put stay in the same read-write transaction:
    // a concurrent write queued meanwhile either commits before this read (and
    // is seen here) or waits until after the replacement commits.
    const workspace = await db.workspace.get('workspace')
    if (onlyIfEmpty && (workspace?.resources.length || workspace?.canvasNotes?.length)) return false
    await db.workspace.put({ id: 'workspace', resources: validated, ...(notes.length ? { canvasNotes: notes } : {}), currency: currency ?? workspace?.currency ?? defaultCurrency })
    await db.reminders.clear()
    return true
  })
}

export function restoreBackup(current: Backup, result: Backup, merge: boolean) {
  const resources = validatedResources(result.resources, result.canvasNotes)
  const canvasNotes = validatedNotes(result.canvasNotes ?? [])
  return db.transaction('rw', db.workspace, db.reminders, async () => {
    // Confirm the exact preview, including an empty workspace, before writing.
    const stored = await readWorkspace()
    if (stored?.currency !== current.currency || JSON.stringify(stored.resources) !== JSON.stringify(current.resources)
      || JSON.stringify(stored.canvasNotes ?? []) !== JSON.stringify(current.canvasNotes ?? [])) return false
    await db.workspace.put({
      id: 'workspace', resources, currency: result.currency,
      ...(canvasNotes.length ? { canvasNotes } : {}),
      ...(merge ? { queueOrder: stored.queueOrder, monthlyCap: stored.monthlyCap } : {}),
    })
    if (!merge) await db.reminders.clear()
    return true
  })
}

export function reorderQueueProject(sourceId: string, targetId: string) {
  return db.transaction('rw', db.workspace, async () => {
    const workspace = await readWorkspace()
    if (!workspace) return false
    const queueOrder = moveQueueOrder(workspace.resources, workspace.queueOrder, sourceId, targetId)
    if (!queueOrder) return false
    await db.workspace.update('workspace', { queueOrder })
    return true
  })
}

export async function setMonthlyCap(cap?: number) {
  const updated = await db.workspace.update('workspace', { monthlyCap: budgetCapSchema.parse(cap) })
  if (!updated) throw new Error('Workspace is unavailable.')
}

export async function setWorkspaceCurrency(currency: Currency) {
  const updated = await db.workspace.update('workspace', { currency: currencySchema.parse(currency) })
  if (!updated) throw new Error('Workspace is unavailable.')
}

export function appendWorkspaceResources(additions: Resource[], projectId?: string) {
  return trackResourceChange(() => db.transaction('rw', db.workspace, async () => {
    const current = await readWorkspace()
    const resources = current?.resources ?? []
    if (projectId) {
      const index = resources.findIndex((resource) => resource.id === projectId)
      const project = resources[index]
      if (project?.kind !== 'project') throw new Error('Project not found.')
      resources[index] = {
        ...project,
        databaseIds: [...project.databaseIds, ...additions.filter((item) => item.kind === 'database').map(({ id }) => id)],
        serviceIds: [...(project.serviceIds ?? []), ...additions.filter((item) => item.kind === 'service').map(({ id }) => id)],
        updatedAt: new Date().toISOString(),
      }
    }
    await db.workspace.put({ ...current, id: 'workspace', resources: validatedResources([...resources, ...additions]) })
  }))
}

export function initializeWorkspace() {
  return db.transaction('rw', db.workspace, async () => {
    if (await readWorkspace()) return
    await db.workspace.add({ id: 'workspace', resources: [], currency: defaultCurrency })
  })
}

const staleResource = 'This resource changed in another tab. Close the editor and open the resource again.'

export function saveResource(resource: Resource, original: Resource | null, editCurrency: Currency) {
  return trackResourceChange(() => db.transaction('rw', db.workspace, async () => {
    const workspace = await readWorkspace()
    if (isRenewal(resource) && editCurrency !== (workspace?.currency ?? defaultCurrency)) {
      throw new Error('The workspace currency changed. Close the editor and open the resource again.')
    }
    const resources = workspace?.resources ?? []
    const index = resources.findIndex(({ id }) => id === resource.id)
    const saved = pruneEdgeStyles(pruneEdgeLabels(resource.kind === 'project' ? { ...resource, updatedAt: new Date().toISOString() } : resource))
    if (original) {
      if (JSON.stringify(resources[index]) !== JSON.stringify(original)) throw new Error(staleResource)
      resources[index] = saved
    } else {
      if (index >= 0) throw new Error('This resource ID already exists. Close the editor and try again.')
      resources.push(saved)
    }
    await db.workspace.put({ ...workspace, id: 'workspace', resources: validatedResources(resources) })
  }))
}

export function duplicateProject(projectId: string, copySuffix: string): Promise<Project> {
  return trackResourceChange(() => db.transaction('rw', db.workspace, async () => {
    const workspace = await readWorkspace()
    const resources = workspace?.resources ?? []
    const source = resources.find((resource) => resource.id === projectId)
    if (source?.kind !== 'project') throw new Error('Project not found.')
    const copy = copyProjectStack(source, resources, copySuffix)
    await db.workspace.put({ ...workspace, id: 'workspace', resources: validatedResources([...resources, ...copy.resources]) })
    return copy.project
  }))
}

export function duplicateResource(resourceId: string, copySuffix: string): Promise<Resource> {
  return trackResourceChange(() => db.transaction('rw', db.workspace, async () => {
    const workspace = await readWorkspace()
    const resources = workspace?.resources ?? []
    const source = resources.find((resource) => resource.id === resourceId)
    if (!source) throw new Error('Resource not found.')
    const cloned = cloneResource(source, resources, copySuffix)
    await db.workspace.put({ ...workspace, id: 'workspace', resources: validatedResources([...resources, cloned]) })
    return cloned
  }))
}

type Dependency = Domain | Database | Service
export type ProjectChange = {
  nextSteps?: string
  pauseReason?: string
  status?: Project['status']
  activity?: Omit<NonNullable<Project['activity']>[number], 'at'>
  dependency?: { existingId: string } | { create: Dependency }
}

export function updateProject(original: Project, { activity, dependency, ...fields }: ProjectChange) {
  return trackResourceChange(() => db.transaction('rw', db.workspace, async () => {
    const workspace = await readWorkspace()
    const resources = workspace?.resources ?? []
    const index = resources.findIndex(({ id }) => id === original.id)
    const current = resources[index]
    if (current?.kind !== 'project' ||
      Object.keys(fields).some((key) => current[key as keyof typeof fields] !== original[key as keyof typeof fields])) {
      throw new Error('This project changed in another tab. Cancel and reopen the editor.')
    }
    const at = new Date().toISOString()
    const project: Project = { ...current, ...fields, updatedAt: at }
    if (activity) project.activity = [...current.activity ?? [], { ...activity, at }]

    if (dependency) {
      const isNew = 'create' in dependency
      const item = isNew ? dependency.create : resources.find((resource) => resource.id === dependency.existingId)
      if (item?.kind === 'domain' && (!item.projectId || item.projectId === project.id)) {
        const domain = { ...item, projectId: project.id }
        if (isNew) resources.push(domain)
        else resources[resources.indexOf(item)] = domain
      } else if (item?.kind === 'database' || item?.kind === 'service') {
        if (isNew) resources.push(item)
        if (item.kind === 'database') project.databaseIds = [...new Set([...project.databaseIds, item.id])]
        else project.serviceIds = [...new Set([...project.serviceIds ?? [], item.id])]
      } else {
        throw new Error('The dependency is unavailable or already linked to a different project.')
      }
    }
    resources[index] = project
    const validated = validatedResources(resources)
    await db.workspace.put({ ...workspace, id: 'workspace', resources: validated })
    return validated[index] as Project
  }))
}

export function deleteResource(id: string) {
  return trackResourceChange(() => db.transaction('rw', db.workspace, async () => {
    const workspace = await readWorkspace()
    if (!workspace) return

    const resources = workspace.resources.filter((resource) => resource.id !== id).map((resource) => {
      switch (resource.kind) {
        case 'domain': return resource.projectId === id ? { ...resource, projectId: null } : resource
        case 'project': return {
          ...resource,
          databaseIds: resource.databaseIds.filter((link) => link !== id),
          ...(resource.serviceIds ? { serviceIds: resource.serviceIds.filter((link) => link !== id) } : {}),
          subscriptionIds: resource.subscriptionIds.filter((link) => link !== id),
        }
        case 'database':
        case 'service': {
          const next = { ...resource, subscriptionIds: resource.subscriptionIds.filter((link) => link !== id) }
          if (next.linkedIds) {
            const linkedIds = next.linkedIds.filter((link) => link !== id)
            if (linkedIds.length) next.linkedIds = linkedIds
            else delete next.linkedIds
          }
          return next
        }
        case 'subscription': return resource
      }
    })
    await db.workspace.put({ ...workspace, resources: resources.map(pruneEdgeLabels).map(pruneEdgeStyles).map(stripEmptyEndpoint) })
  }))
}

export function claimReminder(key: string, today: string) {
  return db.transaction('rw', db.reminders, async () => {
    if (await db.reminders.get(key)) return false
    await db.reminders.where('day').below(today).delete()
    await db.reminders.add({ key, day: today })
    return true
  })
}
