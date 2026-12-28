export interface TaskTitleIdentity {
  readonly id: string
  readonly title: string
}

export interface DisambiguatedTitleParts {
  readonly base: string
  readonly suffix?: string
  readonly full: string
}

/**
 * Compute collision-safe structured display titles (`base`, optional non-shrinking
 * `suffix`, and composed `full`) for items that share the same trimmed title
 * within an unfiltered collection (Tasks, Missions, Scheduled Automations, etc.).
 * Uses a stable `(#short4)` suffix, widening to `(#short8)` when two siblings
 * share the same last 4 characters.
 */
export function buildDisambiguatedTitleParts(
  items: readonly TaskTitleIdentity[],
): ReadonlyMap<string, DisambiguatedTitleParts> {
  const byTitle = new Map<string, TaskTitleIdentity[]>()
  for (const item of items) {
    const key = item.title.trim()
    const group = byTitle.get(key) ?? []
    group.push(item)
    byTitle.set(key, group)
  }

  const resolved = new Map<string, DisambiguatedTitleParts>()
  for (const group of byTitle.values()) {
    if (group.length <= 1) {
      const only = group[0]
      if (only) {
        const base = only.title || only.id
        resolved.set(only.id, { base, full: base })
      }
      continue
    }
    const short4Counts = new Map<string, number>()
    for (const item of group) {
      const short4 = item.id.slice(-4)
      short4Counts.set(short4, (short4Counts.get(short4) ?? 0) + 1)
    }
    for (const item of group) {
      const base = item.title || item.id
      const short4 = item.id.slice(-4)
      const shortID = (short4Counts.get(short4) ?? 0) > 1 ? item.id.slice(-8) : short4
      const suffix = `(#${shortID})`
      resolved.set(item.id, { base, suffix, full: `${base} ${suffix}` })
    }
  }
  return resolved
}

export function buildDisambiguatedTaskTitles(
  tasks: readonly TaskTitleIdentity[],
): ReadonlyMap<string, string> {
  const parts = buildDisambiguatedTitleParts(tasks)
  const resolved = new Map<string, string>()
  for (const [id, entry] of parts) resolved.set(id, entry.full)
  return resolved
}

export function disambiguatedTaskTitle(
  task: TaskTitleIdentity,
  siblings: readonly TaskTitleIdentity[],
): string {
  return buildDisambiguatedTitleParts(siblings).get(task.id)?.full ?? (task.title || task.id)
}
