import { normalizeSearchText, splitSearchTerms } from "../services/text-search"

export interface PaletteCommandEntry {
  id: string
  group: string
  label?: string
  hint?: string
  keywords?: string
  shortcut?: string
}

export type PresentedPaletteCommand<T extends PaletteCommandEntry> = T & {
  groupStart: boolean
  shortcut?: string
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
}

function fieldHasTermWordOrPrefix(field: string, term: string): boolean {
  if (!field || !term) return false
  if (field.startsWith(term)) return true
  const escaped = escapeRegExp(term)
  return new RegExp(`(?:^|[\\s/._:\\-·•(（\\[【])${escaped}`, "u").test(field)
}

export function commandPaletteMatchTier(entry: PaletteCommandEntry, query: string): number {
  const normalizedQuery = normalizeSearchText(query)
  if (!normalizedQuery) return 0
  const terms = splitSearchTerms(normalizedQuery)
  const label = normalizeSearchText(entry.label)
  const hint = normalizeSearchText(entry.hint)
  const keywords = normalizeSearchText(entry.keywords)

  if (label && label === normalizedQuery) return 0
  if (label && terms.every((term) => fieldHasTermWordOrPrefix(label, term))) return 1
  if (label && terms.every((term) => label.includes(term))) return 2
  const visible = [label, hint].filter(Boolean)
  if (visible.length > 0 && terms.every((term) => visible.some((field) => fieldHasTermWordOrPrefix(field, term)))) return 3
  if (visible.length > 0 && terms.every((term) => visible.some((field) => field.includes(term)))) return 4
  const all = [label, hint, keywords].filter(Boolean)
  if (all.length > 0 && terms.every((term) => all.some((field) => fieldHasTermWordOrPrefix(field, term)))) return 5
  return 6
}

/**
 * Coalesces visible command palette entries by group while preserving the
 * requested section order (plus first-seen order for any extra group) and
 * relative entry order inside each group. For non-empty queries, visible
 * label/word/prefix matches outrank metadata-only substring hits both inside
 * each group and when ordering groups. Marks only the first entry of each
 * emitted group with `groupStart: true` and assigns sequential `Ctrl+1..N`
 * shortcuts to `ledger:` entries.
 */
export function presentCommandPaletteEntries<T extends PaletteCommandEntry>(
  entries: readonly T[],
  options: {
    groupOrder?: readonly string[]
    recentLimit: number
    query?: string
  },
): PresentedPaletteCommand<T>[] {
  const normalizedQuery = normalizeSearchText(options.query)
  const buckets = new Map<string, Array<{ entry: T; index: number; tier: number }>>()
  const groupPriority = new Map<string, number>()
  for (const group of options.groupOrder ?? []) {
    if (!buckets.has(group)) {
      groupPriority.set(group, groupPriority.size)
      buckets.set(group, [])
    }
  }
  entries.forEach((entry, index) => {
    const tier = normalizedQuery ? commandPaletteMatchTier(entry, normalizedQuery) : 0
    let bucket = buckets.get(entry.group)
    if (!bucket) {
      groupPriority.set(entry.group, groupPriority.size)
      bucket = []
      buckets.set(entry.group, bucket)
    }
    bucket.push({ entry, index, tier })
  })

  const orderedBuckets = [...buckets.entries()]
    .filter(([, bucket]) => bucket.length > 0)
    .map(([group, bucket]) => {
      if (normalizedQuery) {
        bucket.sort((left, right) => (left.tier !== right.tier ? left.tier - right.tier : left.index - right.index))
      }
      return {
        group,
        bucket,
        bestTier: bucket[0]!.tier,
        order: groupPriority.get(group) ?? Number.MAX_SAFE_INTEGER,
      }
    })

  if (normalizedQuery) {
    orderedBuckets.sort((left, right) => (left.bestTier !== right.bestTier ? left.bestTier - right.bestTier : left.order - right.order))
  }

  const presented: PresentedPaletteCommand<T>[] = []
  let shortcutIndex = 0
  for (const { bucket } of orderedBuckets) {
    for (let i = 0; i < bucket.length; i++) {
      const { entry } = bucket[i]!
      const shortcut = entry.id.startsWith("ledger:")
        ? ++shortcutIndex <= options.recentLimit
          ? `Ctrl+${shortcutIndex}`
          : undefined
        : entry.shortcut
      presented.push({
        ...entry,
        groupStart: i === 0,
        shortcut,
      })
    }
  }
  return presented
}
