export interface TaskTitleIdentity {
  readonly id: string
  readonly title: string
}

/**
 * Compute collision-safe display titles for tasks that share the same trimmed
 * title within a list (Board, List, Command Palette Search, and Sidebar).
 * Uses a stable `#short4` suffix, widening to `#short8` when two siblings share
 * the same last 4 characters.
 */
export function buildDisambiguatedTaskTitles(
  tasks: readonly TaskTitleIdentity[],
): ReadonlyMap<string, string> {
  const byTitle = new Map<string, TaskTitleIdentity[]>()
  for (const task of tasks) {
    const key = task.title.trim()
    const group = byTitle.get(key) ?? []
    group.push(task)
    byTitle.set(key, group)
  }

  const resolved = new Map<string, string>()
  for (const group of byTitle.values()) {
    if (group.length <= 1) {
      const only = group[0]
      if (only) resolved.set(only.id, only.title || only.id)
      continue
    }
    const short4Counts = new Map<string, number>()
    for (const task of group) {
      const short4 = task.id.slice(-4)
      short4Counts.set(short4, (short4Counts.get(short4) ?? 0) + 1)
    }
    for (const task of group) {
      const base = task.title || task.id
      const short4 = task.id.slice(-4)
      const suffix = (short4Counts.get(short4) ?? 0) > 1 ? task.id.slice(-8) : short4
      resolved.set(task.id, `${base} (#${suffix})`)
    }
  }
  return resolved
}

export function disambiguatedTaskTitle(
  task: TaskTitleIdentity,
  siblings: readonly TaskTitleIdentity[],
): string {
  return buildDisambiguatedTaskTitles(siblings).get(task.id) ?? (task.title || task.id)
}
