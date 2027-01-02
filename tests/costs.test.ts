import test from 'node:test'
import assert from 'node:assert/strict'
import { billsByCost, costsByTag, monthlyBudget, recurringCosts, renewalSpikes, renewalsWithin } from '../src/costs'
import { budgetCapSchema, parseCostTags, pruneCostTags, resourceSchema, type Database, type Domain, type Subscription } from '../src/model'
import { readBackupFile } from '../src/files'

const domain: Domain = {
  kind: 'domain', id: 'web', name: 'example.org', notes: '', registrar: 'Example',
  expiresOn: '2027-01-01', autoRenew: false, annualCost: 15, projectId: null,
}
const plan: Subscription = {
  kind: 'subscription', id: 'plan', name: 'Pro', notes: '', provider: 'Example',
  billsOn: '2027-01-01', cycle: 'Monthly', amount: 9.75,
}
const database: Database = {
  kind: 'database', id: 'db', name: 'App', notes: '', engine: 'PostgreSQL',
  environment: 'Prod', status: 'Healthy', subscriptionIds: [plan.id],
}

test('annualizes monthly plans once, including shared plans, without dropping unlinked bills', () => {
  const costs = recurringCosts([
    domain, plan, database, { ...database, id: 'other-db' },
    { ...plan, id: 'cloud', provider: 'Fly.io', cycle: 'Annual', amount: 120 },
    { ...plan, id: 'email', name: 'SES', provider: 'AWS', amount: 2 },
  ])
  assert.deepEqual(costs, { domains: 15, databases: 117, hosting: 120, other: 24, annual: 276 })
  assert.equal(costs.annual / 12, 23)
})

test('a hosting bundle linked to a database stays in Hosting', () => {
  const costs = recurringCosts([database, { ...plan, name: 'Hospedagem', cycle: 'Annual' }])
  assert.deepEqual(costs, { domains: 0, databases: 0, hosting: 9.75, other: 0, annual: 9.75 })
})

test('empty workspaces and free renewals have no projected costs', () => {
  assert.equal(recurringCosts([]).annual, 0)
  assert.equal(recurringCosts([{ ...domain, annualCost: 0 }, { ...plan, amount: 0 }]).annual, 0)
})

test('ranks paid bills by annual cost, whatever the billing cycle', () => {
  const bills = billsByCost([
    domain, database, plan,
    { ...plan, id: 'cloud', name: 'Cloud', cycle: 'Annual', amount: 120 },
    { ...plan, id: 'free', name: 'Free', amount: 0 },
  ])
  assert.deepEqual(bills.map(({ id }) => id), ['cloud', 'plan', 'web'])
})

test('renewal spikes are annual bills due within 30 days, soonest first', () => {
  const annual = (id: string, billsOn: string): Subscription => ({ ...plan, id, cycle: 'Annual', billsOn })
  const spikes = renewalSpikes([
    { ...domain, expiresOn: '2027-01-31' },
    plan,
    annual('today', '2027-01-01'),
    annual('late', '2027-02-01'),
    annual('overdue', '2026-12-31'),
    { ...annual('free', '2027-01-05'), amount: 0 },
  ], '2027-01-01')
  assert.deepEqual(spikes.map(({ id }) => id), ['today', 'web'])
})

test('leaving a bill out lowers the projection without changing the resources', () => {
  const resources = Object.freeze([domain, plan, database].map((item) => Object.freeze(item)))
  const kept = resources.filter(({ id }) => id !== plan.id)
  assert.equal(recurringCosts(resources).annual, 132)
  assert.equal(recurringCosts(kept).annual, 15)
  assert.deepEqual(resources, [domain, plan, database])
})

test('renewal windows include today and the last day, excluding overdue and later dates', () => {
  const today = '2027-01-01'
  const bills = [
    { ...domain, id: 'late', expiresOn: '2027-04-02' },
    { ...plan, id: 'overdue', billsOn: '2026-12-31' },
    { ...domain, id: '90', expiresOn: '2027-04-01' },
    { ...plan, id: '60', billsOn: '2027-03-02', cycle: 'Annual' as const },
    { ...domain, id: '30', expiresOn: '2027-01-31' },
    plan,
  ]
  assert.deepEqual(renewalsWithin(bills, today, 30).map(item => item.id), ['plan', '30'])
  assert.deepEqual(renewalsWithin(bills, today, 60).map(item => item.id), ['plan', '30', '60'])
  assert.deepEqual(renewalsWithin(bills, today, 90).map(item => item.id), ['plan', '30', '60', '90'])
  assert.equal(bills[0].id, 'late')
})

test('compares the monthly equivalent to the cap at currency precision', () => {
  const annual = recurringCosts([plan, domain, database]).annual
  assert.deepEqual(monthlyBudget(annual, 20), { spent: 11, remaining: 9, percent: 55 })
  assert.deepEqual(monthlyBudget(annual, 10), { spent: 11, remaining: -1, percent: 100 })
  assert.deepEqual(monthlyBudget(100, 8.33), { spent: 8.33, remaining: 0, percent: 100 })
  assert.deepEqual(monthlyBudget(0, 1), { spent: 0, remaining: 1, percent: 0 })
})

test('missing, invalid or zero caps have no budget indicator', () => {
  for (const cap of [undefined, 0, -5, NaN, Infinity, 0.001]) {
    assert.equal(monthlyBudget(120, cap), undefined)
  }
})

test('rolls recurring costs up by tag, keeping untagged bills apart', () => {
  const tagged = [
    { ...domain, costTags: ['prod'] },
    { ...plan, costTags: ['prod'] },
    { ...plan, id: 'cloud', provider: 'Fly.io', cycle: 'Annual' as const, amount: 120, costTags: ['client-billed'] },
    { ...plan, id: 'free', name: 'Free', amount: 0, costTags: ['prod'] },
    { ...plan, id: 'other', name: 'SES', provider: 'AWS', amount: 2 },
  ]
  const tags = costsByTag(tagged)
  assert.deepEqual(tags.map(({ tag }) => tag), ['prod', 'client-billed', null])
  assert.equal(tags.find((item) => item.tag === 'prod')?.annual, 132)
  assert.equal(tags.find((item) => item.tag === 'client-billed')?.annual, 120)
  assert.equal(tags.find((item) => item.tag === null)?.annual, 24)
  assert.equal(tags.reduce((sum, item) => sum + item.annual, 0), recurringCosts(tagged).annual)
})

test('a bill with several tags splits its cost evenly between them', () => {
  const shared: Subscription = { ...plan, id: 'shared', cycle: 'Annual', amount: 120, costTags: ['prod', 'staging'] }
  const tags = costsByTag([shared, { ...domain, costTags: ['staging'] }])
  assert.deepEqual(tags, [
    { tag: 'staging', annual: 75 },
    { tag: 'prod', annual: 60 },
  ])
  assert.equal(costsByTag([]).length, 0)
  assert.equal(costsByTag([{ ...domain, annualCost: 0, costTags: ['prod'] }]).length, 0)
})

test('cost tags are trimmed, lowercased, deduplicated, and rejected when invalid', () => {
  assert.deepEqual(parseCostTags(' Prod , staging,prod ,, '), ['prod', 'staging'])
  assert.deepEqual(resourceSchema.parse({ ...domain, costTags: ['prod', 'client-billed'] }).costTags, ['prod', 'client-billed'])
  assert.equal(resourceSchema.safeParse({ ...domain, costTags: ['   '] }).success, false)
  assert.equal(resourceSchema.safeParse({ ...domain, costTags: ['x'.repeat(25)] }).success, false)
  assert.equal(resourceSchema.safeParse({ ...domain, costTags: Array.from({ length: 9 }, (_, index) => `tag-${index}`) }).success, false)
  assert.equal('costTags' in pruneCostTags({ ...domain, costTags: [] }), false)
  assert.deepEqual(pruneCostTags({ ...domain, costTags: ['prod'] }).costTags, ['prod'])
})

test('cost tags survive a workspace JSON backup round-trip', async () => {
  const resources = [{ ...domain, costTags: ['prod'] }, { ...plan, costTags: ['prod', 'client-billed'] }]
  const json = JSON.stringify({
    format: 'stackatlas', version: 1, exportedAt: '2026-12-30T12:00:00.000Z', currency: 'USD', resources,
  })
  const backup = await readBackupFile(new File([json], 'workspace.json', { type: 'application/json' }))
  assert.deepEqual(backup.resources.map((item) => item.costTags), [['prod'], ['prod', 'client-billed']])
})

test('only positive caps in whole cents or an unset preference can be saved', () => {
  for (const value of [undefined, 0.01, 10.05, 999_999_999]) {
    assert.equal(budgetCapSchema.parse(value), value)
  }
  for (const value of [0, -1, 1.123, Number.NaN, Infinity, 1_000_000_000, '25']) {
    assert.equal(budgetCapSchema.safeParse(value).success, false)
  }
})
