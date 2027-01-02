import { isHostingSubscription } from './handoff'
import { daysUntil, isRenewal, renewalDate, type Renewal, type Resource } from './model'

/** What a bill costs per year, whatever its billing cycle. */
export function annualCost(item: Renewal) {
  return item.kind === 'domain' ? item.annualCost : item.amount * (item.cycle === 'Monthly' ? 12 : 1)
}

/** Paid domains and subscriptions, most expensive per year first. */
export function billsByCost(resources: readonly Resource[]) {
  return resources.filter(isRenewal).filter((item) => annualCost(item) > 0)
    .sort((a, b) => annualCost(b) - annualCost(a) || a.name.localeCompare(b.name))
}

/**
 * Bills that charge a whole year at once within the next `days` days, soonest
 * first. Monthly bills are left out: they cost the same every month.
 */
export function renewalSpikes(resources: readonly Resource[], today: string, days = 30) {
  return billsByCost(resources).filter((item) => {
    if (item.kind === 'subscription' && item.cycle === 'Monthly') return false
    const left = daysUntil(renewalDate(item), today)
    return left >= 0 && left <= days
  }).sort((a, b) => renewalDate(a).localeCompare(renewalDate(b)))
}

export function recurringCosts(resources: readonly Resource[]) {
  const databasePlans = new Set(resources.flatMap((item) => item.kind === 'database' ? item.subscriptionIds : []))
  const costs = { domains: 0, databases: 0, hosting: 0, other: 0 }

  // Count each bill once, even when several resources share the same subscription.
  for (const item of resources) {
    if (item.kind === 'domain') costs.domains += annualCost(item)
    if (item.kind !== 'subscription') continue
    const annual = annualCost(item)
    if (isHostingSubscription(item)) costs.hosting += annual
    else if (databasePlans.has(item.id)) costs.databases += annual
    else costs.other += annual
  }

  return { ...costs, annual: costs.domains + costs.databases + costs.hosting + costs.other }
}

/** What a tag costs per year, whatever the billing cycle. `tag` is null for untagged bills. */
export type TagCost = { tag: string | null; annual: number }

/**
 * Annual cost per node tag, most expensive first. Bills are counted once, and a
 * bill carrying several tags splits its cost evenly between them, so the tags
 * always add up to the annual total.
 */
export function costsByTag(resources: readonly Resource[]): TagCost[] {
  const totals = new Map<string | null, number>()

  for (const item of billsByCost(resources)) {
    const tags = item.costTags?.length ? item.costTags : [null]
    for (const tag of tags) totals.set(tag, (totals.get(tag) ?? 0) + annualCost(item) / tags.length)
  }

  return [...totals].map(([tag, annual]) => ({ tag, annual }))
    .sort((a, b) => b.annual - a.annual || (a.tag ?? '').localeCompare(b.tag ?? ''))
}

/** The next recorded charge for each renewal, including both ends of the window. */
export function renewalsWithin(entries: readonly Renewal[], today: string, days: number) {
  return entries.filter(item => {
    const left = daysUntil(renewalDate(item), today)
    return left >= 0 && left <= days
  }).sort((a, b) => renewalDate(a).localeCompare(renewalDate(b)))
}

/** Compare in cents so a fraction of a cent cannot trigger an over-budget alert. */
export function monthlyBudget(annual: number, cap?: number) {
  if (cap === undefined || !Number.isFinite(cap) || cap < 0.01) return
  const limit = Math.round(cap * 100)
  const spent = Math.round(annual * 100 / 12)
  return { spent: spent / 100, remaining: (limit - spent) / 100, percent: Math.min(100, spent * 100 / limit) }
}
