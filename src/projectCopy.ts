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

  const labelsFor = (resource: Resource) => resource.edgeLabels
    ?.filter(({ targetId }) => copyIds.has(targetId))
    .map(({ targetId, label }) => ({ targetId: getCopyId(targetId), label }))
  const stylesFor = (resource: Resource) => resource.edgeStyles?.filter(({ targetId }) => copyIds.has(targetId)).map(({ targetId, style, flow }) => ({
    targetId: getCopyId(targetId), style, ...(flow ? { flow: true } : {}),
  }))
  const withCopiedLabels = <T extends Resource>(resource: Resource, copied: T): T => {
    const edgeLabels = labelsFor(resource)
    const styles = stylesFor(resource)
    if (styles?.length) copied.edgeStyles = styles
    else delete copied.edgeStyles
    if (edgeLabels?.length) copied.edgeLabels = edgeLabels
    else delete copied.edgeLabels
    return copied
  }

  const copy: Project = withCopiedLabels(project, {
    ...project,
    id: getCopyId(project.id),
    name: copyName(project.name),
    updatedAt: new Date().toISOString(),
    databaseIds: project.databaseIds.map(getCopyId),
    ...(project.serviceIds && { serviceIds: project.serviceIds.map(getCopyId) }),
    subscriptionIds: project.subscriptionIds.map(getCopyId),
  })

  const linkedCopies = dependencies.map((resource): Resource => {
    const id = getCopyId(resource.id)
    const name = copyName(resource.name)
    switch (resource.kind) {
      case 'domain': {
        // Leave room for the separator and UUID in a DNS label.
        const label = resource.name.split('.')[0].toLowerCase().slice(0, 63 - id.length - 1)
        return withCopiedLabels(resource, {
          ...resource, id, name: `${label}-${id}.example`, projectId: copy.id, autoRenew: false, annualCost: 0,
        })
      }
      case 'subscription':
        return withCopiedLabels(resource, { ...resource, id, name, amount: 0 })
      case 'database':
      case 'service': {
        const linkedIds = resource.linkedIds?.filter((link) => copyIds.has(link)).map(getCopyId)
        const copied: Resource = withCopiedLabels(resource, {
          ...resource, ...(resource.edgeStyles && { edgeStyles: stylesFor(resource) }), id, name, subscriptionIds: resource.subscriptionIds.map(getCopyId),
        })
        if (linkedIds?.length) copied.linkedIds = linkedIds
        else delete copied.linkedIds
        return copied
      }
    }
  })
  return { project: copy, resources: [copy, ...linkedCopies] }
}
