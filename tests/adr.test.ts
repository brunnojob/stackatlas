import assert from 'node:assert/strict'
import test from 'node:test'
import { adrFileName, adrRisks, adrTitle, formatAdr } from '../src/adr'
import { makeTranslator } from '../src/i18n'
import type { Database, Domain, Project, Service, Subscription } from '../src/model'

const options = {
  today: '2027-01-01',
  t: makeTranslator('en'),
  money: (amount: number) => `USD ${amount.toFixed(2)}`,
}

const project: Project = {
  id: 'store', kind: 'project', name: 'Store & Co', stack: 'React | Node', status: 'In progress',
  repository: 'https://github.com/example/store', notes: '', nextSteps: '', databaseIds: ['db'], subscriptionIds: ['hosting'],
}
const domain: Domain = {
  kind: 'domain', id: 'site', name: 'example.org', notes: '', registrar: 'Example',
  expiresOn: '2027-01-03', sslExpiresOn: '2027-01-20', autoRenew: false, annualCost: 12, projectId: 'store',
}
const database: Database = {
  kind: 'database', id: 'db', name: 'Primary', notes: '', engine: 'PostgreSQL',
  environment: 'Prod', status: 'Healthy', subscriptionIds: ['plan'],
}
const service: Service = {
  kind: 'service', id: 'api', name: 'API', notes: '', serviceType: 'API', environment: 'Prod',
  status: 'Paused', subscriptionIds: [], url: 'https://api.example.org',
}
const hosting: Subscription = {
  kind: 'subscription', id: 'hosting', name: 'Cloud', notes: '', provider: 'Fly.io',
  cycle: 'Annual', amount: 120, billsOn: '2027-06-01',
}
const plan: Subscription = {
  kind: 'subscription', id: 'plan', name: 'Pro', notes: '', provider: 'Neon',
  cycle: 'Monthly', amount: 9.75, billsOn: '2027-03-03',
}
const stack = [project, domain, database, service, hosting, plan]

test('an empty selection produces no draft', () => {
  assert.equal(formatAdr([], options), null)
})

test('includes every requested section for the resources in scope', () => {
  const draft = formatAdr(stack, options)!
  assert.match(draft, /^# ADR: Store \\& Co$/m)
  assert.match(draft, /- \*\*Status:\*\* Proposed/)
  assert.match(draft, /- \*\*Date:\*\* 2027-01-01/)
  for (const heading of ['Context', 'Current Components', 'External Dependencies', 'Monthly Cost Summary', 'Open Risks']) {
    assert.ok(draft.includes(`## ${heading}`), `missing ${heading}`)
  }
  assert.match(draft, /6 resources in scope: 1 Domain · 1 Project · 1 Database · 1 Service · 2 Subscriptions/)
  assert.match(draft, /\| Store \\& Co \| In progress \| React \\\| Node \|/)
  assert.ok(draft.endsWith('\n'))
})

test('lists components, external dependencies and monthly costs', () => {
  const draft = formatAdr(stack, options)!
  assert.match(draft, /\| Primary \| Database \| PostgreSQL · Prod \|/)
  assert.match(draft, /\| API \| Service \| API · Prod \|/)
  assert.match(draft, /\| Pro \| Neon \| Monthly \| USD 9\.75 \| 2027-03-03 \|/)
  assert.match(draft, /- \*\*Service · API\*\* — https:\/\/api\.example\.org/)
  assert.match(draft, /- \*\*Project · Store \\& Co\*\* — https:\/\/github\.com\/example\/store/)
  // 12/year domain + 120/year hosting + 9.75*12 database plan = 249/year, 20.75/month
  assert.match(draft, /\| Domains \| USD 1\.00 \| USD 12\.00 \|/)
  assert.match(draft, /\| Databases \| USD 9\.75 \| USD 117\.00 \|/)
  assert.match(draft, /\| Hosting \| USD 10\.00 \| USD 120\.00 \|/)
  assert.match(draft, /\| \*\*Total\*\* \| \*\*USD 20\.75\*\* \| \*\*USD 249\.00\*\* \|/)
})

test('open risks call out expiring renewals, certificates and paused resources', () => {
  const draft = formatAdr(stack, options)!
  const risks = draft.slice(draft.indexOf('## Open Risks'))
  assert.match(risks, /- \*\*example\.org\*\* — Renewal: Critical \(2027-01-03, In 2d\)/)
  assert.match(risks, /- \*\*example\.org\*\* — SSL certificate: Expiring soon \(2027-01-20, In 19d\)/)
  assert.match(risks, /- \*\*Service · API\*\* — Paused/)
  assert.doesNotMatch(risks, /Primary/)
})

test('a healthy selection records that there are no open risks or dependencies', () => {
  const quietProject: Project = { ...project, name: 'Quiet', repository: '', databaseIds: [], subscriptionIds: [] }
  const draft = formatAdr([quietProject], options)!
  const risks = draft.slice(draft.indexOf('## Open Risks'))
  assert.match(risks, /- Not recorded/)
  const dependencies = draft.slice(draft.indexOf('## External Dependencies'), draft.indexOf('## Monthly Cost Summary'))
  assert.match(dependencies, /- Not recorded/)
  assert.match(draft, /\| \*\*Total\*\* \| \*\*USD 0\.00\*\* \| \*\*USD 0\.00\*\* \|/)
})

test('keeps user text on one line so it cannot break the Markdown layout', () => {
  const messy: Project = { ...project, name: 'Store\n## Injected | pipe', stack: 'React\n\n- fake item' }
  const draft = formatAdr([messy], options)!
  assert.match(draft, /^# ADR: Store ## Injected \\\| pipe$/m)
  assert.doesNotMatch(draft, /^## Injected/m)
  assert.doesNotMatch(draft, /\n- fake item/)
})

test('names the draft after the single project it describes', () => {
  assert.equal(adrTitle([project], options.t), 'Store & Co')
  assert.equal(adrTitle([project, { ...project, id: 'other', name: 'Other' }], options.t), 'Architecture decision record')
  assert.equal(adrFileName('Store & Co'), 'adr-store-co.md')
  assert.equal(adrFileName('///'), 'adr-stackatlas.md')
  assert.equal(formatAdr(stack, { ...options, title: 'Adopt Postgres' })!.split('\n')[0], '# ADR: Adopt Postgres')
})

test('localizes the draft for pt-BR workspaces', () => {
  const draft = formatAdr(stack, { ...options, t: makeTranslator('pt-BR') })!
  assert.match(draft, /^# ADR: Store \\& Co$/m)
  assert.match(draft, /- \*\*Status:\*\* Proposto/)
  assert.match(draft, /## Contexto/)
  assert.match(draft, /## Componentes atuais/)
  assert.match(draft, /## Dependências externas/)
  assert.match(draft, /## Resumo de custo mensal/)
  assert.match(draft, /## Riscos em aberto/)
  assert.match(draft, /Certificado SSL/)
})

test('risks are derived without touching the workspace', () => {
  const resources = Object.freeze(stack.map((item) => Object.freeze(item)))
  assert.equal(adrRisks(resources, '2027-01-01', options.t).length, 3)
  assert.equal(adrRisks(resources, '2026-12-01', options.t).length, 1)
  assert.deepEqual(resources, stack)
})
