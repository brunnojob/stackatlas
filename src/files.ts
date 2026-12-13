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

export function exportWorkspace(resources: Resource[], currency: Currency) {
  const content = {
    format: 'stackatlas',
    version: 1,
    exportedAt: new Date().toISOString(),
    currency: currency === defaultCurrency ? undefined : currency,
    resources: resources.map(stripEmptyEndpoint),
  }
  download(JSON.stringify(content, null, 2), `stackatlas-${localDate()}.json`, 'application/json')
}

class BackupValidationError extends Error {
  constructor(readonly field: string, message: string) { super(message) }
}

export async function readBackup(file: File) {
  const content = await file.text()
  let parsed: unknown
  try {
    parsed = JSON.parse(content)
  } catch {
    throw new Error('The file is not valid JSON.')
  }

  const backup = exportSchema.safeParse(parsed)
  if (!backup.success) {
    const issue = backup.error.issues[0]
    throw new BackupValidationError(issue.path.join('.'), issue.message)
  }
  const { resources, currency } = backup.data
  return { resources, currency }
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

export function exportReminder(resource: Renewal, t: Translator, language: Language) {
  const date = renewalDate(resource).replaceAll('-', '')
  const stamp = new Date().toISOString().replaceAll(/[-:]/g, '').replace(/\.\d+Z$/, 'Z')
  const summary = escapeCalendar(`${t(resource.kind === 'domain' ? 'Domain renewal' : 'Subscription billing')}: ${resource.name}`)
  const calendar = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    `PRODID:-//StackAtlas//Renewals//${language === 'pt-BR' ? 'PT' : 'EN'}`,
    'CALSCALE:GREGORIAN',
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
    'END:VCALENDAR',
  ].map(foldCalendar).join('\r\n')
  download(`${calendar}\r\n`, `stackatlas-${resource.id}.ics`, 'text/calendar;charset=utf-8')
}
