import type { Resource } from './model'

/**
 * Local, dependency-free scan for credentials pasted into free-text node
 * fields. Everything runs in the browser on strings that are already in
 * memory, so nothing is sent anywhere and the app stays fully offline.
 */

export const redactionPlaceholder = '[redacted]'

export type SecretKind = 'GitHub token' | 'AWS access key' | 'API key' | 'Bearer token'

interface SecretPattern {
  kind: SecretKind
  pattern: RegExp
}

// Kept deliberately narrow: one extra click for a false positive is cheaper
// than leaking a live credential into an exported or shared snapshot.
const secretPatterns: readonly SecretPattern[] = [
  { kind: 'GitHub token', pattern: /\bgh[pousr]_[A-Za-z0-9]{16,}\b/g },
  { kind: 'AWS access key', pattern: /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g },
  { kind: 'API key', pattern: /\bsk-[A-Za-z0-9_-]{16,}\b/g },
  { kind: 'Bearer token', pattern: /\bBearer\s+[A-Za-z0-9._~+/=-]{12,}/gi },
]

/** Kinds of secret found in a text, in pattern order and without repeats. */
export function findSecrets(text: string | undefined | null): SecretKind[] {
  if (!text) return []
  const kinds: SecretKind[] = []
  for (const { kind, pattern } of secretPatterns) {
    pattern.lastIndex = 0
    if (pattern.test(text) && !kinds.includes(kind)) kinds.push(kind)
  }
  return kinds
}

/** Replace every detected credential in a text with a readable placeholder. */
export function redactSecrets(text: string): string {
  if (!text) return text
  return secretPatterns.reduce((result, { pattern }) => {
    pattern.lastIndex = 0
    return result.replace(pattern, redactionPlaceholder)
  }, text)
}

export interface SecretFinding {
  id: string
  name: string
  kinds: SecretKind[]
}

/** Resources whose notes look like they contain a real credential. */
export function scanResources(resources: readonly Resource[]): SecretFinding[] {
  return resources.flatMap((resource) => {
    const kinds = findSecrets(resource.notes)
    return kinds.length ? [{ id: resource.id, name: resource.name, kinds }] : []
  })
}

/** The same resource with every credential in its notes replaced. */
export function redactResource<T extends Resource>(resource: T): T {
  return { ...resource, notes: redactSecrets(resource.notes) }
}
