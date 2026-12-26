import Dexie, { type Table } from 'dexie'
import { currencySchema, defaultCurrency, exportSchema, isRenewal, stripEmptyEndpoint, type Currency, type Database, type Domain, type Project, type Resource, type Service } from './model'
import type { Backup } from './backupDiff'
import { copyProjectStack } from './projectCopy'

interface Workspace {
  id: 'workspace'
  resources: Resource[]
  currency?: Currency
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

function validatedResources(resources: Resource[]) {
  return exportSchema.parse({
    format: 'stackatlas',
    version: 1,
    exportedAt: new Date().toISOString(),
    resources,
  }).resources.map(stripEmptyEndpoint)
}

export function replaceWorkspace({ resources, currency }: { resources: Resource[]; currency?: Currency }, onlyIfEmpty = false) {
  const validated = validatedResources(resources)
  return db.transaction('rw', db.workspace, db.reminders, async () => {
    // Read directly in this transaction (not via the readWorkspace helper) so
    // the emptiness check and the put stay in the same read-write transaction:
    // a concurrent write queued meanwhile either commits before this read (and
    // is seen here) or waits until after the replacement commits.
    const workspace = await db.workspace.get('workspace')
    if (onlyIfEmpty && workspace?.resources.length) return false
    await db.workspace.put({ id: 'workspace', resources: validated, currency: currency ?? workspace?.currency ?? defaultCurrency })
    await db.reminders.clear()
    return true
  })
}

export function restoreBackup(current: Backup, result: Backup, merge: boolean) {
  const resources = validatedResources(result.resources)
  return db.transaction('rw', db.workspace, db.reminders, async () => {
    // Confirm the exact preview, including an empty workspace, before writing.
    const stored = await readWorkspace()
    if (stored?.currency !== current.currency || JSON.stringify(stored.resources) !== JSON.stringify(current.resources)) return false
    await db.workspace.put({ id: 'workspace', resources, currency: result.currency })
    if (!merge) await db.reminders.clear()
    return true
  })
}

export async function setWorkspaceCurrency(currency: Currency) {
  const updated = await db.workspace.update('workspace', { currency: currencySchema.parse(currency) })
  if (!updated) throw new Error('Workspace is unavailable.')
}

export function appendWorkspaceResources(additions: Resource[], projectId?: string) {
  return db.transaction('rw', db.workspace, async () => {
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
  })
}

export function initializeWorkspace() {
  return db.transaction('rw', db.workspace, async () => {
    if (await readWorkspace()) return
    await db.workspace.add({ id: 'workspace', resources: [], currency: defaultCurrency })
  })
}

const staleResource = 'This resource changed in another tab. Close the editor and open the resource again.'

export function saveResource(resource: Resource, original: Resource | null, editCurrency: Currency) {
  return db.transaction('rw', db.workspace, async () => {
    const workspace = await readWorkspace()
    if (isRenewal(resource) && editCurrency !== (workspace?.currency ?? defaultCurrency)) {
      throw new Error('The workspace currency changed. Close the editor and open the resource again.')
    }
    const resources = workspace?.resources ?? []
    const index = resources.findIndex(({ id }) => id === resource.id)
    const saved = resource.kind === 'project' ? { ...resource, updatedAt: new Date().toISOString() } : resource
    if (original) {
      if (JSON.stringify(resources[index]) !== JSON.stringify(original)) throw new Error(staleResource)
      resources[index] = saved
    } else {
      if (index >= 0) throw new Error('This resource ID already exists. Close the editor and try again.')
      resources.push(saved)
    }
    await db.workspace.put({ ...workspace, id: 'workspace', resources: validatedResources(resources) })
  })
}

export function duplicateProject(projectId: string, copySuffix: string): Promise<Project> {
  return db.transaction('rw', db.workspace, async () => {
    const workspace = await readWorkspace()
    const resources = workspace?.resources ?? []
    const source = resources.find((resource) => resource.id === projectId)
    if (source?.kind !== 'project') throw new Error('Project not found.')
    const copy = copyProjectStack(source, resources, copySuffix)
    await db.workspace.put({ ...workspace, id: 'workspace', resources: validatedResources([...resources, ...copy.resources]) })
    return copy.project
  })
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
  return db.transaction('rw', db.workspace, async () => {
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
  })
}

export function deleteResource(id: string) {
  return db.transaction('rw', db.workspace, async () => {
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
        case 'service': return { ...resource, subscriptionIds: resource.subscriptionIds.filter((link) => link !== id) }
        case 'subscription': return resource
      }
    })
    await db.workspace.put({ ...workspace, resources: resources.map(stripEmptyEndpoint) })
  })
}

export function claimReminder(key: string, today: string) {
  return db.transaction('rw', db.reminders, async () => {
    if (await db.reminders.get(key)) return false
    await db.reminders.where('day').below(today).delete()
    await db.reminders.add({ key, day: today })
    return true
  })
}
