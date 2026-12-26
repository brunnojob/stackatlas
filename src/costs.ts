import { isHostingSubscription } from './handoff'
import type { Resource } from './model'

export function recurringCosts(resources: readonly Resource[]) {
  const databasePlans = new Set(resources.flatMap((item) => item.kind === 'database' ? item.subscriptionIds : []))
  const costs = { domains: 0, databases: 0, hosting: 0, other: 0 }

  // Count each bill once, even when several resources share the same subscription.
  for (const item of resources) {
    if (item.kind === 'domain') costs.domains += item.annualCost
    if (item.kind !== 'subscription') continue
    const annual = item.amount * (item.cycle === 'Monthly' ? 12 : 1)
    if (isHostingSubscription(item)) costs.hosting += annual
    else if (databasePlans.has(item.id)) costs.databases += annual
    else costs.other += annual
  }

  return { ...costs, annual: costs.domains + costs.databases + costs.hosting + costs.other }
}
