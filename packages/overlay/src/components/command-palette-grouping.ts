export interface PaletteCommandEntry {
  id: string
  group: string
  shortcut?: string
}

export type PresentedPaletteCommand<T extends PaletteCommandEntry> = T & {
  groupStart: boolean
  shortcut?: string
}

/**
 * Coalesces visible command palette entries by group while preserving the
 * requested section order (plus first-seen order for any extra group) and
 * relative entry order inside each group. Marks only the first entry of each
 * emitted group with `groupStart: true` and assigns sequential `Ctrl+1..N`
 * shortcuts to `ledger:` entries.
 */
export function presentCommandPaletteEntries<T extends PaletteCommandEntry>(
  entries: readonly T[],
  options: {
    groupOrder?: readonly string[]
    recentLimit: number
  },
): PresentedPaletteCommand<T>[] {
  const buckets = new Map<string, T[]>()
  for (const group of options.groupOrder ?? []) {
    if (!buckets.has(group)) buckets.set(group, [])
  }
  for (const entry of entries) {
    const bucket = buckets.get(entry.group)
    if (bucket) {
      bucket.push(entry)
    } else {
      buckets.set(entry.group, [entry])
    }
  }
  const presented: PresentedPaletteCommand<T>[] = []
  let shortcutIndex = 0
  for (const bucket of buckets.values()) {
    for (let i = 0; i < bucket.length; i++) {
      const entry = bucket[i]!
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
