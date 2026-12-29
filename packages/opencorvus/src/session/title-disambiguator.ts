import { unicodeCaseInsensitiveIncludes } from "@opencorvus-ai/util/unicode-search"

export type DisambiguatableTitleItem = {
  id: string
  title: string
}

export function computeTitleDisambiguators(
  items: readonly DisambiguatableTitleItem[],
): Map<string, string> {
  const byTitle = new Map<string, DisambiguatableTitleItem[]>()
  for (const item of items) {
    const key = item.title.trim()
    const group = byTitle.get(key) ?? []
    group.push(item)
    byTitle.set(key, group)
  }
  const resolved = new Map<string, string>()
  for (const group of byTitle.values()) {
    if (group.length <= 1) continue
    const short4Counts = new Map<string, number>()
    for (const item of group) {
      const short4 = item.id.slice(-4)
      short4Counts.set(short4, (short4Counts.get(short4) ?? 0) + 1)
    }
    for (const item of group) {
      const short4 = item.id.slice(-4)
      const shortID = (short4Counts.get(short4) ?? 0) > 1 ? item.id.slice(-8) : short4
      resolved.set(item.id, `(#${shortID})`)
    }
  }
  return resolved
}

export function matchTitleDisambiguatorIDs(
  items: readonly DisambiguatableTitleItem[],
  disambiguators: ReadonlyMap<string, string>,
  rawSearch: string | undefined,
): string[] {
  const term = rawSearch?.trim()
  if (!term) return []
  const matched: string[] = []
  for (const item of items) {
    const disambiguator = disambiguators.get(item.id)
    if (!disambiguator) continue
    const display = item.title ? `${item.title} ${disambiguator}` : disambiguator
    if (unicodeCaseInsensitiveIncludes(disambiguator, term) || unicodeCaseInsensitiveIncludes(display, term)) {
      matched.push(item.id)
    }
  }
  return matched
}
