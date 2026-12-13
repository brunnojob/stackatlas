import test from 'node:test'
import assert from 'node:assert/strict'
import { presets, makePreset } from '../src/presets'
import { exportSchema } from '../src/model'
import { makeTranslator } from '../src/i18n'

const t = (s: string) => s

test('starter presets keep the curated templates alongside the new examples', () => {
  assert.deepEqual(presets.map((p) => p.label), [
    'Indie SaaS',
    'Self-Hosted Homelab',
    'Multi-Env App',
    'Self-Hosted Docker Stack',
    'IoT / Embedded Pipeline',
  ])
  const indie = presets.find((p) => p.label === 'Indie SaaS')
  assert.ok(indie)
  assert.equal(indie.stack, 'Next.js · Postgres · Vercel')
})

test('makePreset creates an editable starter project with linked resources', () => {
  const now = new Date('2026-01-01T00:00:00.000Z')
  const resources = makePreset(presets[0], t as never, now)
  const parsed = exportSchema.safeParse({
    format: 'stackatlas',
    version: 1,
    exportedAt: now.toISOString(),
    resources,
  })
  assert.equal(parsed.success, true)

  const project = resources.find((r) => r.kind === 'project')
  const domain = resources.find((r) => r.kind === 'domain')
  const db = resources.find((r) => r.kind === 'database')
  const service = resources.find((r) => r.kind === 'service')
  const sub = resources.find((r) => r.kind === 'subscription')
  assert.ok(project && domain && db && service && sub)
  assert.equal(project.name, 'Indie SaaS')
  assert.equal(project.nextSteps.length > 0, true)
  assert.deepEqual(project.databaseIds, [db.id])
  assert.deepEqual(project.serviceIds, [service.id])
  assert.equal(domain.projectId, project.id)
  assert.deepEqual(db.subscriptionIds, [sub.id])
  assert.deepEqual(service.subscriptionIds, [sub.id])
  // template is just normal workspace data (no special flag) so it can be edited/cleared like any resource
  assert.equal('template' in project, false)
})

test('Self-Hosted Homelab preset is preserved unchanged alongside the new examples', () => {
  const homelab = presets.find((p) => p.label === 'Self-Hosted Homelab')
  assert.ok(homelab)
  assert.deepEqual(
    { slug: homelab.slug, stack: homelab.stack, next: homelab.next, service: homelab.service, engine: homelab.engine, environment: homelab.environment, monthly: homelab.monthly, annual: homelab.annual, hosting: homelab.hosting },
    { slug: 'homelab', stack: 'Docker Compose', next: 'Restore a backup on a spare volume.', service: 'Worker', engine: 'MariaDB', environment: 'Local', monthly: 5, annual: 12, hosting: 'Example hosting' },
  )
  const resources = makePreset(homelab, t as never, new Date('2026-01-01T00:00:00.000Z'))
  const project = resources.find((r) => r.kind === 'project')
  assert.ok(project)
  assert.equal(project.databaseIds.length, 1)
  assert.equal(project.serviceIds.length, 1)
})

test('every preset produces schema-valid linked resources available in pt-BR', () => {
  const now = new Date('2026-01-01T00:00:00.000Z')
  const pt = makeTranslator('pt-BR')
  for (const preset of presets) {
    const resources = makePreset(preset, t as never, now)
    assert.equal(exportSchema.safeParse({ format: 'stackatlas', version: 1, exportedAt: now.toISOString(), resources }).success, true, preset.label)
    const project = resources.find((r) => r.kind === 'project')
    assert.ok(project)
    assert.ok(project.databaseIds.length >= 1 && project.serviceIds.length >= 1, preset.label)
    // Picker strings must translate (not fall back to the English key) in pt-BR.
    assert.notEqual(pt(preset.label), preset.label, preset.label)
    assert.notEqual(pt(preset.next), preset.next, preset.next)
    assert.notEqual(pt(preset.hosting), preset.hosting, preset.hosting)
  }
  // Restored templates keep their original Brazilian Portuguese wording.
  assert.equal(pt('Self-Hosted Homelab'), 'Laboratório doméstico auto-hospedado')
  assert.equal(pt('Multi-Env App'), 'Aplicativo com vários ambientes')
  assert.equal(pt('Restore a backup on a spare volume.'), 'Restaure um backup em um volume separado.')
})

test('Multi-Env App preset links staging and production resources', () => {
  const now = new Date('2026-01-01T00:00:00.000Z')
  const multiEnv = presets.find((p) => p.label === 'Multi-Env App')
  assert.ok(multiEnv)
  const resources = makePreset(multiEnv, t as never, now)
  const parsed = exportSchema.safeParse({
    format: 'stackatlas',
    version: 1,
    exportedAt: now.toISOString(),
    resources,
  })
  assert.equal(parsed.success, true)

  const project = resources.find((r) => r.kind === 'project')
  const databases = resources.filter((r) => r.kind === 'database')
  const services = resources.filter((r) => r.kind === 'service')
  assert.ok(project)
  assert.equal(databases.length, 2)
  assert.equal(services.length, 2)
  assert.deepEqual(project.databaseIds, databases.map((r) => r.id))
  assert.deepEqual(project.serviceIds, services.map((r) => r.id))
  assert.deepEqual(databases.map((r) => r.environment).sort(), ['Prod', 'Staging'])
  assert.deepEqual(services.map((r) => r.environment).sort(), ['Prod', 'Staging'])
})
