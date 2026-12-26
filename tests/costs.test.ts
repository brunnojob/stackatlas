import test from 'node:test'
import assert from 'node:assert/strict'
import { recurringCosts } from '../src/costs'
import type { Database, Domain, Subscription } from '../src/model'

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
