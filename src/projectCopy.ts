import { projectLinks, resourceNameLimit, type Project, type Resource } from './model'

export function copyProjectStack(project: Project, resources: Resource[], suffix: string) {
  const direct = projectLinks(project, resources)
  const relatedSubscriptions = new Set(direct.flatMap((resource) =>
    resource.kind === 'database' || resource.kind === 'service' ? resource.subscriptionIds : [],
  ))
  const included = new Set(direct.map(({ id }) => id))
  const dependencies = resources.filter((resource) => resource.kind !== 'project').filter((resource) =>
    included.has(resource.id) || (resource.kind === 'subscription' && relatedSubscriptions.has(resource.id)),
  )

  const copyIds = new Map([project, ...dependencies].map(({ id }) => [id, crypto.randomUUID()]))
  const getCopyId = (id: string) => {
    const copyId = copyIds.get(id)
    if (!copyId) throw new Error('A linked resource is missing.')
    return copyId
  }
  const copyName = (name: string) => name.slice(0, resourceNameLimit - suffix.length)
    .replace(/[\uD800-\uDBFF]$/, '').trimEnd() + suffix

  const labelsFor = (resource: Resource) => resource.edgeLabels?.map(({ targetId, label }) => ({ targetId: getCopyId(targetId), label }))
  const stylesFor = (resource: Resource) => resource.edgeStyles?.map(({ targetId, style, flow }) => ({
    targetId: getCopyId(targetId), style, ...(flow ? { flow: true } : {}),
  }))

  const copy: Project = {
    ...project,
    ...(project.edgeLabels && { edgeLabels: labelsFor(project) }),
    ...(project.edgeStyles && { edgeStyles: stylesFor(project) }),
    id: getCopyId(project.id),
    name: copyName(project.name),
    updatedAt: new Date().toISOString(),
    databaseIds: project.databaseIds.map(getCopyId),
    ...(project.serviceIds && { serviceIds: project.serviceIds.map(getCopyId) }),
    subscriptionIds: project.subscriptionIds.map(getCopyId),
  }

  const linkedCopies = dependencies.map((resource): Resource => {
    const id = getCopyId(resource.id)
    const name = copyName(resource.name)
    switch (resource.kind) {
      case 'domain': {
        // Leave room for the separator and UUID in a DNS label.
        const label = resource.name.split('.')[0].toLowerCase().slice(0, 63 - id.length - 1)
        return { ...resource, ...(resource.edgeLabels && { edgeLabels: labelsFor(resource) }), ...(resource.edgeStyles && { edgeStyles: stylesFor(resource) }), id, name: `${label}-${id}.example`, projectId: copy.id, autoRenew: false, annualCost: 0 }
      }
      case 'subscription':
        return { ...resource, id, name, amount: 0 }
      case 'database':
      case 'service':
        return { ...resource, ...(resource.edgeLabels && { edgeLabels: labelsFor(resource) }), ...(resource.edgeStyles && { edgeStyles: stylesFor(resource) }), id, name, subscriptionIds: resource.subscriptionIds.map(getCopyId) }
    }
  })
  return { project: copy, resources: [copy, ...linkedCopies] }
}
