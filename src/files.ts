import { isHostingSubscription } from './handoff'
import { displayError, type Language, type Translator } from './i18n'
import { defaultCurrency, exportSchema, isRenewal, localDate, reminderDays, renewalDate, renewalEvents, stripEmptyEndpoint, type CanvasNote, type Currency, type Project, type Renewal, type RenewalEvent, type Resource } from './model'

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

export function backupPayload(resources: Resource[], currency: Currency, canvasNotes: CanvasNote[] = []) {
  return {
    format: 'stackatlas',
    version: 1,
    exportedAt: new Date().toISOString(),
    currency: currency === defaultCurrency ? undefined : currency,
    resources: resources.map(stripEmptyEndpoint),
    ...(canvasNotes.length ? { canvasNotes } : {}),
  }
}

export function exportWorkspace(resources: Resource[], currency: Currency, canvasNotes?: CanvasNote[]) {
  download(JSON.stringify(backupPayload(resources, currency, canvasNotes), null, 2), `stackatlas-${localDate()}.json`, 'application/json')
}

export async function encryptWorkspace(resources: Resource[], currency: Currency, passphrase: string, canvasNotes?: CanvasNote[]): Promise<EncryptedBackup> {
  if (!passphrase) throw new Error('A passphrase is required.')
  const salt = crypto.getRandomValues(new Uint8Array(16))
  const iv = crypto.getRandomValues(new Uint8Array(12))
  const key = await deriveKey(passphrase, salt, pbkdf2Iterations, ['encrypt'])
  const plaintext = encoder.encode(JSON.stringify(backupPayload(resources, currency, canvasNotes)))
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

export async function exportWorkspaceEncrypted(resources: Resource[], currency: Currency, passphrase: string, canvasNotes?: CanvasNote[]) {
  const encrypted = await encryptWorkspace(resources, currency, passphrase, canvasNotes)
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
  const { resources, currency, canvasNotes } = backup.data
  return { resources, currency, ...(canvasNotes?.length ? { canvasNotes } : {}) }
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

function calendarEvent({ resource, type, date }: RenewalEvent, t: Translator, stamp: string) {
  const day = date.replaceAll('-', '')
  const label = type === 'ssl' ? 'SSL expiry' : resource.kind === 'domain' ? 'Domain renewal' : 'Subscription billing'
  const summary = escapeCalendar(`${t(label)}: ${resource.name}`)
  return [
    'BEGIN:VEVENT',
    `UID:${resource.id}${type === 'ssl' ? '.ssl' : ''}-${day}@stackatlas.local`,
    `DTSTAMP:${stamp}`,
    `DTSTART;VALUE=DATE:${day}`,
    `SUMMARY:${summary}`,
    `DESCRIPTION:${escapeCalendar(resource.notes || t('Renewal tracked in StackAtlas.'))}`,
    'BEGIN:VALARM',
    'ACTION:DISPLAY',
    `TRIGGER:-P${reminderDays[type]}D`,
    `DESCRIPTION:${summary}`,
    'END:VALARM',
    'END:VEVENT',
  ]
}

export function renewalCalendar(resources: Renewal[], t: Translator, language: Language, from?: string) {
  const stamp = new Date().toISOString().replaceAll(/[-:]/g, '').replace(/\.\d+Z$/, 'Z')
  return [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    `PRODID:-//StackAtlas//Renewals//${language === 'pt-BR' ? 'PT' : 'EN'}`,
    'CALSCALE:GREGORIAN',
    ...resources.flatMap(renewalEvents).filter(({ date }) => !from || date >= from)
      .flatMap((event) => calendarEvent(event, t, stamp)),
    'END:VCALENDAR',
    '',
  ].map(foldCalendar).join('\r\n')
}

export function exportReminder(resource: Renewal, t: Translator, language: Language) {
  download(renewalCalendar([resource], t, language), `stackatlas-${resource.id}.ics`, 'text/calendar;charset=utf-8')
}

export function exportAllRenewals(resources: Renewal[], t: Translator, language: Language, today: string) {
  if (!resources.length) return
  download(renewalCalendar(resources, t, language, today), 'stackatlas-renewals.ics', 'text/calendar;charset=utf-8')
}

export function escapeCsvCell(value: string | number | null | undefined): string {
  if (value === null || value === undefined) return ''
  const raw = String(value)
  if (!raw) return ''
  const safe = typeof value === 'string' && /^(?:[\t\r\n]|\s*[=+\-@])/.test(raw) ? `'${raw}` : raw
  return /[",\r\n]/.test(safe) ? `"${safe.replaceAll('"', '""')}"` : safe
}

export function renewalsCsv(resources: readonly Resource[], currency: Currency): string {
  const projects = resources.filter((resource): resource is Project => resource.kind === 'project')
  const projectsById = new Map(projects.map((project) => [project.id, project]))
  const databasesById = new Map(resources.filter((resource) => resource.kind === 'database').map((db) => [db.id, db]))
  const servicesById = new Map(resources.filter((resource) => resource.kind === 'service').map((svc) => [svc.id, svc]))
  const databasePlans = new Set(resources.flatMap((resource) => resource.kind === 'database' ? resource.subscriptionIds : []))

  const linkedProjects = (item: Renewal): string => {
    if (item.kind === 'domain') {
      return item.projectId ? (projectsById.get(item.projectId)?.name ?? '') : ''
    }
    return projects
      .filter((project) =>
        project.subscriptionIds.includes(item.id)
        || project.databaseIds.some((id) => databasesById.get(id)?.subscriptionIds.includes(item.id))
        || (project.serviceIds ?? []).some((id) => servicesById.get(id)?.subscriptionIds.includes(item.id)),
      )
      .map((project) => project.name)
      .join(', ')
  }

  const categoryOf = (item: Renewal): string => {
    if (item.kind === 'domain') return 'Domain'
    if (isHostingSubscription(item)) return 'Hosting'
    if (databasePlans.has(item.id)) return 'Database'
    return 'Subscription'
  }

  const entries = resources
    .filter(isRenewal)
    .sort((a, b) => renewalDate(a).localeCompare(renewalDate(b)) || a.name.localeCompare(b.name))

  const header = ['name', 'category', 'provider', 'billing_cycle', 'amount', 'currency', 'next_renewal', 'project']
  const rows = entries.map((item) => [
    item.name,
    categoryOf(item),
    item.kind === 'domain' ? item.registrar : item.provider,
    item.kind === 'domain' ? 'Annual' : item.cycle,
    item.kind === 'domain' ? item.annualCost : item.amount,
    currency,
    renewalDate(item),
    linkedProjects(item),
  ].map(escapeCsvCell).join(','))

  return [header.join(','), ...rows].join('\r\n') + '\r\n'
}

export function exportRenewalsCsv(resources: readonly Resource[], currency: Currency) {
  if (!resources.some(isRenewal)) return
  download(renewalsCsv(resources, currency), `stackatlas-renewals-${localDate()}.csv`, 'text/csv;charset=utf-8')
}
