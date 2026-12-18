import test from 'node:test'
import assert from 'node:assert/strict'
import { formatProjectMarkdown } from '../src/handoff'
import { makeTranslator } from '../src/i18n'
import type { Project, Resource } from '../src/model'

const t = makeTranslator('en')
const today = '2026-12-16'

const baseProject = (overrides: Partial<Project> = {}): Project => ({
  kind: 'project',
  id: 'proj-1',
  name: 'Atlas API',
  notes: '',
  status: 'In progress',
  stack: 'TypeScript · Node',
  repository: 'https://github.com/example/atlas-api',
  nextSteps: 'Ship release',
  databaseIds: [],
  subscriptionIds: [],
  serviceIds: [],
  ...overrides,
})

test('omits Hosting row when only a non-hosting email subscription is linked', () => {
  const project = baseProject({ subscriptionIds: ['sub-mailgun'] })
  const resources: Resource[] = [
    project,
    {
      kind: 'subscription',
      id: 'sub-mailgun',
      name: 'Transactional email',
      provider: 'Mailgun',
      cycle: 'Monthly',
      amount: 15,
      billsOn: '2027-01-01',
      notes: '',
    },
  ]

  const md = formatProjectMarkdown(project, resources, today, 'en', t)
  assert.doesNotMatch(md, /\|\s*Hosting\s*\|/i)
  assert.match(md, /\|\s*Repository\s*\|\s*https:\/\/github\.com\/example\/atlas-api\s*\|/)
  assert.match(md, /Transactional email/)
})

test('includes Hosting row for an actual hosting provider and excludes email subscriptions from it', () => {
  const project = baseProject({ subscriptionIds: ['sub-mailgun', 'sub-fly'] })
  const resources: Resource[] = [
    project,
    {
      kind: 'subscription',
      id: 'sub-mailgun',
      name: 'Transactional email',
      provider: 'Mailgun',
      cycle: 'Monthly',
      amount: 15,
      billsOn: '2027-01-01',
      notes: '',
    },
    {
      kind: 'subscription',
      id: 'sub-fly',
      name: 'Fly.io Compute',
      provider: 'Fly.io',
      cycle: 'Monthly',
      amount: 12,
      billsOn: '2027-01-05',
      notes: '',
    },
  ]

  const md = formatProjectMarkdown(project, resources, today, 'en', t)
  assert.match(md, /\|\s*Hosting\s*\|\s*Fly\.io \(Fly\.io Compute\)\s*\|/)
  assert.doesNotMatch(md, /\|\s*Hosting\s*\|[^\n]*Mailgun/i)
})

test('hides Paused services when showPaused is false while keeping Critical services', () => {
  const project = baseProject({ serviceIds: ['svc-paused', 'svc-critical'] })
  const resources: Resource[] = [
    project,
    {
      kind: 'service',
      id: 'svc-paused',
      name: 'batch-worker',
      serviceType: 'Worker',
      environment: 'Staging',
      status: 'Paused',
      subscriptionIds: [],
      notes: '',
    },
    {
      kind: 'service',
      id: 'svc-critical',
      name: 'billing-api',
      serviceType: 'API',
      environment: 'Prod',
      status: 'Critical',
      subscriptionIds: [],
      notes: '',
    },
  ]

  const md = formatProjectMarkdown(project, resources, today, 'en', t, { showPaused: false })
  assert.doesNotMatch(md, /batch-worker/)
  assert.match(md, /billing-api/)
})
