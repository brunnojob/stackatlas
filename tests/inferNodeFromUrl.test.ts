import assert from 'node:assert/strict'
import test from 'node:test'
import { hasSensitiveUrlName, inferNodeFromUrl } from '../src/inferNodeFromUrl'

test('recognizes private URL components in resource names before a suggestion is applied', () => {
  for (const name of [
    'https://sample:demo@db.neon.tech:5432',
    'db.neon.tech:5432?view=demo',
    'https://docs.pages.dev/#demo',
    'https://custom.example/path with spaces?view=demo',
  ]) {
    assert.equal(hasSensitiveUrlName(name), true, name)
  }
})

test('keeps ordinary labels and endpoints without private URL components valid', () => {
  for (const name of ['Release #1', 'Dashboard?', 'Production API', 'localhost:5432', 'https://docs.pages.dev/']) {
    assert.equal(hasSensitiveUrlName(name), false, name)
  }
})

test('a suggestion offers the host and port without private URL components', () => {
  const match = inferNodeFromUrl('https://sample:demo@db.neon.tech:5432/path?view=demo#notes')
  assert.equal(match?.resourceKind, 'database')
  assert.equal(match?.normalizedName, 'db.neon.tech:5432')
})
