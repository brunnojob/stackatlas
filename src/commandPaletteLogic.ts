export type SearchableItem = {
  name: string
  type: string
  domain: string
  keywords: string[]
  category?: string
}

const FIELD_PENALTY = 40

function normalizeValue(value: string): string {
  return value.trim().toLocaleLowerCase().normalize('NFC')
}

export function fuzzyScore(value: string, query: string): number | null {
  const text = normalizeValue(value)
  if (!text) return null
  const normalizedQuery = normalizeValue(query)
  if (!normalizedQuery) return 0
  if (text === normalizedQuery) return 0

  const direct = text.indexOf(normalizedQuery)
  if (direct === 0) return 10
  if (direct > 0) return 20 + direct

  let cursor = 0
  let gaps = 0
  for (const char of normalizedQuery) {
    const found = text.indexOf(char, cursor)
    if (found < 0) return null
    gaps += found - cursor
    cursor = found + 1
  }
  return 100 + gaps
}

export function bestScore(item: SearchableItem, query: string): number | null {
  const fields: [string, number][] = [
    [item.name, 0],
    [item.type, FIELD_PENALTY],
    [item.domain, FIELD_PENALTY],
    ...item.keywords.map((keyword): [string, number] => [keyword, FIELD_PENALTY]),
  ]
  let best: number | null = null
  for (const [field, penalty] of fields) {
    const score = fuzzyScore(field, query)
    if (score !== null) {
      const total = score + penalty
      if (best === null || total < best) best = total
    }
  }
  return best
}

function matchTier(item: SearchableItem, query: string): number {
  const name = normalizeValue(item.name)
  if (name === query) return item.category === 'Actions' ? 1 : 0
  if (name.includes(query)) return 2
  const otherFields = [item.type, item.domain, ...item.keywords]
  if (otherFields.some((field) => normalizeValue(field).includes(query))) return 3
  return 4
}

export function rankItems<T extends SearchableItem>(items: T[], query: string): T[] {
  const normalized = normalizeValue(query)
  if (!normalized) return items

  const matches: { item: T; score: number; tier: number; order: number }[] = []
  items.forEach((item, order) => {
    const score = bestScore(item, normalized)
    if (score !== null) matches.push({ item, score, tier: matchTier(item, normalized), order })
  })
  return matches
    .sort((a, b) => a.tier - b.tier || a.score - b.score || a.order - b.order)
    .map(({ item }) => item)
}

export type PaletteKeyAction<T> =
  | { type: 'close' }
  | { type: 'move'; index: number }
  | { type: 'select'; item: T }

export function resolvePaletteKey<T>(key: string, options: {
  isComposing?: boolean
  items: T[]
  activeIndex: number
}): PaletteKeyAction<T> | null {
  if (options.isComposing) return null
  if (key === 'Escape') return { type: 'close' }
  if (!options.items.length) return null

  const index = Math.min(options.activeIndex, options.items.length - 1)
  if (key === 'ArrowDown') return { type: 'move', index: (index + 1) % options.items.length }
  if (key === 'ArrowUp') return { type: 'move', index: (index - 1 + options.items.length) % options.items.length }
  if (key === 'Enter') return { type: 'select', item: options.items[index] }
  return null
}
