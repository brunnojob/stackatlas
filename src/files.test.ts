import test from 'node:test'
import assert from 'node:assert/strict'
import { decryptWorkspace, encryptWorkspace, isEncryptedBackup, readBackupFile } from './files'
import { defaultCurrency, type Resource } from './model'

const resources: Resource[] = [
  { id: 'p1', kind: 'project', name: 'Alpha', notes: '', status: 'In progress', stack: 'ts', repository: '', nextSteps: 'ship', databaseIds: [], subscriptionIds: [] },
  { id: 'd1', kind: 'database', name: 'DB', notes: 'secret-ish note', engine: 'PostgreSQL', environment: 'Prod', status: 'Healthy', subscriptionIds: [] },
]

test('encrypts and decrypts a workspace backup round trip', async () => {
  const encrypted = await encryptWorkspace(resources, defaultCurrency, 'correct horse battery staple')
  assert.equal(encrypted.format, 'stackatlas-encrypted')
  assert.equal(encrypted.version, 1)
  assert.equal(encrypted.cipher.name, 'AES-GCM')
  assert.equal(encrypted.kdf.name, 'PBKDF2')
  assert.equal(encrypted.kdf.hash, 'SHA-256')
  assert.ok(encrypted.kdf.iterations >= 100000)
  assert.ok(encrypted.kdf.salt.length > 0)
  assert.ok(encrypted.cipher.iv.length > 0)
  assert.ok(encrypted.ciphertext.length > 0)
  assert.equal(isEncryptedBackup(encrypted), true)
  assert.notEqual(encrypted.ciphertext, JSON.stringify(resources))

  const decrypted = await decryptWorkspace(encrypted, 'correct horse battery staple')
  assert.deepEqual(decrypted.resources, resources)
  assert.equal(decrypted.currency, defaultCurrency)
})

test('fails to decrypt with the wrong passphrase', async () => {
  const encrypted = await encryptWorkspace(resources, defaultCurrency, 'right-pass')
  await assert.rejects(() => decryptWorkspace(encrypted, 'wrong-pass'), /passphrase is incorrect|corrupted/)
})

test('rejects invalid encrypted payloads', async () => {
  await assert.rejects(() => decryptWorkspace({} as never, 'x'), /invalid/)
})

test('readBackupFile decrypts encrypted backups and reads plain backups', async () => {
  const encrypted = await encryptWorkspace(resources, defaultCurrency, 'pw')
  const encryptedFile = new File([JSON.stringify(encrypted)], 'backup.json', { type: 'application/json' })
  const decrypted = await readBackupFile(encryptedFile, 'pw')
  assert.deepEqual(decrypted.resources, resources)

  const plainFile = new File([JSON.stringify({ format: 'stackatlas', version: 1, exportedAt: new Date().toISOString(), resources })], 'plain.json', { type: 'application/json' })
  const plain = await readBackupFile(plainFile)
  assert.deepEqual(plain.resources, resources)
})
