import { displayError, type Language, type Translator } from './i18n'
import { defaultCurrency, exportSchema, localDate, renewalDate, stripEmptyEndpoint, type Currency, type Renewal, type Resource } from './model'

function download(content: string, name: string, type: string) {
  downloadBlob(new Blob([content], { type }), name)
}

export function downloadBlob(blob: Blob, name: string) {
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = url
  link.download = name
  document.body.append(link)
  link.click()
  link.remove()
  window.setTimeout(() => URL.revokeObjectURL(url), 1000)
}

const encoder = new TextEncoder()
const decoder = new TextDecoder()
const pbkdf2Iterations = 310000

function bytesToBase64(bytes: Uint8Array) {
  if (typeof Buffer !== 'undefined') return Buffer.from(bytes).toString('base64')
  let binary = ''
  for (const byte of bytes) binary += String.fromCharCode(byte)
  return btoa(binary)
}

function base64ToBytes(value: string) {
  if (typeof Buffer !== 'undefined') return new Uint8Array(Buffer.from(value, 'base64'))
  const binary = atob(value)
  const bytes = new Uint8Array(binary.length)
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i)
  return bytes
}

function toArrayBuffer(bytes: Uint8Array) {
  return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer
}

async function deriveKey(passphrase: string, salt: Uint8Array, iterations: number, usages: KeyUsage[]) {
  const keyMaterial = await crypto.subtle.importKey('raw', encoder.encode(passphrase), 'PBKDF2', false, ['deriveKey'])
  return crypto.subtle.deriveKey(
    { name: 'PBKDF2', salt: toArrayBuffer(salt), iterations, hash: 'SHA-256' },
    keyMaterial,
    { name: 'AES-GCM', length: 256 },
    false,
    usages,
  )
}

export interface EncryptedBackup {
  format: 'stackatlas-encrypted'
  version: 1
  exportedAt: string
  kdf: { name: 'PBKDF2'; hash: 'SHA-256'; iterations: number; salt: string }
  cipher: { name: 'AES-GCM'; iv: string }
  ciphertext: string
}

export function isEncryptedBackup(value: unknown): value is EncryptedBackup {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const record = value as Record<string, unknown>
  const kdf = record.kdf as Record<string, unknown> | undefined
  const cipher = record.cipher as Record<string, unknown> | undefined
  return record.format === 'stackatlas-encrypted'
    && record.version === 1
    && typeof record.exportedAt === 'string'
    && typeof record.ciphertext === 'string'
    && !!kdf && kdf.name === 'PBKDF2' && kdf.hash === 'SHA-256' && typeof kdf.iterations === 'number' && typeof kdf.salt === 'string'
    && !!cipher && cipher.name === 'AES-GCM' && typeof cipher.iv === 'string'
}

export function backupPayload(resources: Resource[], currency: Currency) {
  return {
    format: 'stackatlas',
    version: 1,
    exportedAt: new Date().toISOString(),
    currency: currency === defaultCurrency ? undefined : currency,
    resources: resources.map(stripEmptyEndpoint),
  }
}

export function exportWorkspace(resources: Resource[], currency: Currency) {
  download(JSON.stringify(backupPayload(resources, currency), null, 2), `stackatlas-${localDate()}.json`, 'application/json')
}

export async function encryptWorkspace(resources: Resource[], currency: Currency, passphrase: string): Promise<EncryptedBackup> {
  if (!passphrase) throw new Error('A passphrase is required.')
  const salt = crypto.getRandomValues(new Uint8Array(16))
  const iv = crypto.getRandomValues(new Uint8Array(12))
  const key = await deriveKey(passphrase, salt, pbkdf2Iterations, ['encrypt'])
  const plaintext = encoder.encode(JSON.stringify(backupPayload(resources, currency)))
  const ciphertext = await crypto.subtle.encrypt({ name: 'AES-GCM', iv: toArrayBuffer(iv) }, key, toArrayBuffer(plaintext))
  return {
    format: 'stackatlas-encrypted',
    version: 1,
    exportedAt: new Date().toISOString(),
    kdf: { name: 'PBKDF2', hash: 'SHA-256', iterations: pbkdf2Iterations, salt: bytesToBase64(salt) },
    cipher: { name: 'AES-GCM', iv: bytesToBase64(iv) },
    ciphertext: bytesToBase64(new Uint8Array(ciphertext)),
  }
}

export async function exportWorkspaceEncrypted(resources: Resource[], currency: Currency, passphrase: string) {
  const encrypted = await encryptWorkspace(resources, currency, passphrase)
  download(JSON.stringify(encrypted, null, 2), `stackatlas-encrypted-${localDate()}.json`, 'application/json')
}

export async function decryptWorkspace(encrypted: EncryptedBackup, passphrase: string) {
  if (!passphrase) throw new Error('A passphrase is required.')
  if (!isEncryptedBackup(encrypted)) throw new Error('The encrypted backup is invalid.')
  if (encrypted.kdf.iterations < 1 || encrypted.kdf.iterations > 1_000_000) throw new Error('The encrypted backup is invalid.')
  try {
    const salt = base64ToBytes(encrypted.kdf.salt)
    const iv = base64ToBytes(encrypted.cipher.iv)
    const ciphertext = base64ToBytes(encrypted.ciphertext)
    const key = await deriveKey(passphrase, salt, encrypted.kdf.iterations, ['decrypt'])
    const plaintext = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: toArrayBuffer(iv) }, key, toArrayBuffer(ciphertext))
    return validateBackup(JSON.parse(decoder.decode(plaintext)))
  } catch (error) {
    if (error instanceof BackupValidationError || (error instanceof Error && error.message === 'The file is not valid JSON.')) throw error
    if (error instanceof SyntaxError) throw new Error('The file is not valid JSON.')
    throw new Error('The passphrase is incorrect or the backup is corrupted.')
  }
}

class BackupValidationError extends Error {
  constructor(readonly field: string, message: string) { super(message) }
}

export class EncryptedBackupError extends Error {
  constructor(readonly backup: EncryptedBackup) { super('This backup is encrypted.') }
}

function validateBackup(parsed: unknown) {
  const backup = exportSchema.safeParse(parsed)
  if (!backup.success) {
    const issue = backup.error.issues[0]
    throw new BackupValidationError(issue.path.join('.'), issue.message)
  }
  const { resources, currency } = backup.data
  return { resources, currency }
}

export async function readBackup(file: File) {
  const content = await file.text()
  let parsed: unknown
  try {
    parsed = JSON.parse(content)
  } catch {
    throw new Error('The file is not valid JSON.')
  }
  if (isEncryptedBackup(parsed)) throw new EncryptedBackupError(parsed)
  return validateBackup(parsed)
}

export async function readBackupFile(file: File, passphrase?: string) {
  const content = await file.text()
  let parsed: unknown
  try {
    parsed = JSON.parse(content)
  } catch {
    throw new Error('The file is not valid JSON.')
  }
  if (isEncryptedBackup(parsed)) return decryptWorkspace(parsed, passphrase ?? '')
  return validateBackup(parsed)
}

export function describeBackupError(error: unknown, t: Translator) {
  if (error instanceof BackupValidationError) {
    return t('Invalid value at {field}. {detail}', {
      field: error.field || t('Backup'),
      detail: displayError(error.message, 'Check the value and try again.', t),
    })
  }
  return displayError(error instanceof Error ? error.message : '', 'Check the JSON file.', t)
}

function escapeCalendar(value: string) {
  return value.replaceAll('\\', '\\\\').replace(/\r\n|\r|\n/g, '\\n').replaceAll(',', '\\,').replaceAll(';', '\\;')
}

function foldCalendar(line: string) {
  const encoder = new TextEncoder()
  const lines = ['']
  let bytes = 0
  for (const char of line) {
    const size = encoder.encode(char).length
    if (bytes + size > 75) {
      lines.push(' ')
      bytes = 1
    }
    lines[lines.length - 1] += char
    bytes += size
  }
  return lines.join('\r\n')
}

function renewalEvent(resource: Renewal, t: Translator, stamp: string) {
  const date = renewalDate(resource).replaceAll('-', '')
  const summary = escapeCalendar(`${t(resource.kind === 'domain' ? 'Domain renewal' : 'Subscription billing')}: ${resource.name}`)
  return [
    'BEGIN:VEVENT',
    `UID:${resource.id}-${date}@stackatlas.local`,
    `DTSTAMP:${stamp}`,
    `DTSTART;VALUE=DATE:${date}`,
    `SUMMARY:${summary}`,
    `DESCRIPTION:${escapeCalendar(resource.notes || t('Renewal tracked in StackAtlas.'))}`,
    'BEGIN:VALARM',
    'ACTION:DISPLAY',
    'TRIGGER:-P7D',
    `DESCRIPTION:${summary}`,
    'END:VALARM',
    'END:VEVENT',
  ]
}

export function renewalCalendar(resources: Renewal[], t: Translator, language: Language) {
  const stamp = new Date().toISOString().replaceAll(/[-:]/g, '').replace(/\.\d+Z$/, 'Z')
  return [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    `PRODID:-//StackAtlas//Renewals//${language === 'pt-BR' ? 'PT' : 'EN'}`,
    'CALSCALE:GREGORIAN',
    ...resources.flatMap((resource) => renewalEvent(resource, t, stamp)),
    'END:VCALENDAR',
    '',
  ].map(foldCalendar).join('\r\n')
}

export function exportReminder(resource: Renewal, t: Translator, language: Language) {
  download(renewalCalendar([resource], t, language), `stackatlas-${resource.id}.ics`, 'text/calendar;charset=utf-8')
}

export function exportAllRenewals(resources: Renewal[], t: Translator, language: Language) {
  if (!resources.length) return
  download(renewalCalendar(resources, t, language), 'stackatlas-renewals.ics', 'text/calendar;charset=utf-8')
}
