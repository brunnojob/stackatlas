import { makeResource, pruneEdgeStyles, pruneEdgeLabels, type Resource, type ResourceKind } from './model'

/** Switch a resource kind while keeping shared fields and valid links, dropping relations the new kind cannot hold. */
export function switchResourceKind(current: Resource, nextKind: ResourceKind, today: string): Resource {
  if (current.kind === nextKind) return current
  const fresh = makeResource(nextKind, today)
  const base: Resource = {
    ...fresh, id: current.id, name: current.name, notes: current.notes,
    ...(current.nodeStatus ? { nodeStatus: current.nodeStatus } : {}),
    ...(current.costTags?.length ? { costTags: current.costTags } : {}),
    ...(current.eolDate ? { eolDate: current.eolDate } : {}),
    ...(current.edgeStyles ? { edgeStyles: current.edgeStyles } : {}),
  }
  if ('subscriptionIds' in current && 'subscriptionIds' in base) {
    base.subscriptionIds = current.subscriptionIds
  }
  if ('environment' in current && 'environment' in base) {
    base.environment = current.environment
  }
  if (current.edgeLabels?.length) {
    base.edgeLabels = current.edgeLabels
  }
  if (
    (current.kind === 'database' || current.kind === 'service')
    && (base.kind === 'database' || base.kind === 'service')
    && current.linkedIds?.length
  ) {
    base.linkedIds = current.linkedIds
  }
  return pruneEdgeStyles(pruneEdgeLabels(base))
}

/** True when switching kind would discard data the target kind cannot represent. */
export function hasKindSpecificData(current: Resource, targetKind: ResourceKind): boolean {
  if (current.kind === targetKind) return false
  const preservesSubscriptions = targetKind === 'project' || targetKind === 'database' || targetKind === 'service'
  switch (current.kind) {
    case 'project':
      return Boolean(
        current.nextSteps.trim()
        || current.pauseReason?.trim()
        || current.stack.trim()
        || current.repository.trim()
        || current.databaseIds.length
        || current.serviceIds?.length
        || (current.subscriptionIds.length && !preservesSubscriptions),
      )
    case 'domain':
      return Boolean(current.registrar?.trim() || current.nameservers?.length || current.sslExpiresOn || current.annualCost > 0 || current.projectId !== null)
    case 'database':
    case 'service': {
      const preservesLinked = targetKind === 'database' || targetKind === 'service'
      return Boolean(
        (current.subscriptionIds.length && !preservesSubscriptions)
        || (current.linkedIds?.length && !preservesLinked),
      )
    }
    case 'subscription':
      return Boolean(current.provider.trim() || current.amount > 0)
  }
}
