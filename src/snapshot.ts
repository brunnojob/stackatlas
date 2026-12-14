import { defaultCurrency, exportSchema, type Currency, type Resource } from './model'

/**
 * Shareable workspace snapshots encoded entirely in the URL fragment
 * (`#snapshot=...`), so sharing needs no backend and the payload is never
 * sent to a server. The payload is the same validated export document used
 * for JSON backups, gzip-compressed when the browser supports it and
 * base64url-encoded either way:
 *
 *   `1z<base64url(gzip(json))>`  compressed
 *   `1j<base64url(json)>`        plain fallback
 */

// URLs stop being practical to share long before this, but the cap mainly
// keeps a hostile or corrupted link from making the tab chew on megabytes.
export const maxSnapshotLength = 200_000
export const maxDecodedBytes = 2 * 1024 * 1024

/** The workspace is too large to share as a link that decodeSnapshot can reopen. */
export class SnapshotTooLargeError extends Error {
  constructor(message = 'Snapshot is too large.') {
    super(message)
    this.name = 'SnapshotTooLargeError'
  }
}

export interface Snapshot {
  resources: Resource[]
  currency: Currency
}

function toBase64Url(bytes: Uint8Array) {
  let binary = ''
  const chunk = 0x8000
  for (let index = 0; index < bytes.length; index += chunk) {
    binary += String.fromCharCode(...bytes.subarray(index, index + chunk))
  }
  return btoa(binary).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '')
}

function fromBase64Url(value: string) {
  if (!/^[A-Za-z0-9_-]+$/.test(value)) throw new Error('Snapshot payload is not base64url.')
  const base64 = value.replaceAll('-', '+').replaceAll('_', '/').padEnd(Math.ceil(value.length / 4) * 4, '=')
  const binary = atob(base64)
  return Uint8Array.from(binary, (char) => char.charCodeAt(0))
}

async function pipeThrough(bytes: Uint8Array, stream: CompressionStream | DecompressionStream) {
  const piped = new Blob([bytes as BlobPart]).stream().pipeThrough(stream)
  const reader = piped.getReader()
  const chunks: Uint8Array[] = []
  let total = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    total += value.length
    if (total > maxDecodedBytes) {
      await reader.cancel()
      throw new SnapshotTooLargeError()
    }
    chunks.push(value)
  }
  const out = new Uint8Array(total)
  let offset = 0
  for (const chunk of chunks) {
    out.set(chunk, offset)
    offset += chunk.length
  }
  return out
}

export async function encodeSnapshot(resources: Resource[], currency: Currency): Promise<string> {
  const document = exportSchema.parse({
    format: 'stackatlas',
    version: 1,
    exportedAt: new Date().toISOString(),
    currency: currency === defaultCurrency ? undefined : currency,
    resources,
  })
  const json = new TextEncoder().encode(JSON.stringify(document))
  // Apply decodeSnapshot's decoded-size limit up front: a highly compressible
  // workspace would otherwise produce a short link that cannot be reopened.
  if (json.length > maxDecodedBytes) throw new SnapshotTooLargeError()
  const payload = typeof CompressionStream !== 'undefined'
    ? `1z${toBase64Url(await pipeThrough(json, new CompressionStream('gzip')))}`
    : `1j${toBase64Url(json)}`
  if (payload.length > maxSnapshotLength) throw new SnapshotTooLargeError('Snapshot link is too large.')
  return payload
}

export async function decodeSnapshot(payload: string): Promise<Snapshot> {
  if (payload.length > maxSnapshotLength) throw new SnapshotTooLargeError('Snapshot link is too large.')
  const [version, encoding, ...rest] = payload
  if (version !== '1' || (encoding !== 'z' && encoding !== 'j')) {
    throw new Error('Snapshot link is not recognized.')
  }
  let bytes = fromBase64Url(rest.join(''))
  if (bytes.length > maxDecodedBytes) throw new SnapshotTooLargeError()
  if (encoding === 'z') {
    if (typeof DecompressionStream === 'undefined') throw new Error('This browser cannot open compressed snapshot links.')
    bytes = await pipeThrough(bytes, new DecompressionStream('gzip'))
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(new TextDecoder().decode(bytes))
  } catch {
    throw new Error('Snapshot link does not contain valid JSON.')
  }
  const document = exportSchema.safeParse(parsed)
  if (!document.success) throw new Error('Snapshot link contains an invalid workspace.')
  return { resources: document.data.resources, currency: document.data.currency }
}

/** The `#snapshot=...` payload from a location hash, or null when absent. */
export function snapshotFromHash(hash: string): string | null {
  const match = /^#snapshot=([A-Za-z0-9_-]+)$/.exec(hash)
  return match ? match[1] : null
}

export function snapshotUrl(payload: string, location: Pick<Location, 'origin' | 'pathname'> = window.location) {
  return `${location.origin}${location.pathname}#snapshot=${payload}`
}
