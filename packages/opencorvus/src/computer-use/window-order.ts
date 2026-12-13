/** Cua normalizes higher values to the foreground. Wayland can report
 * unknown order even for a visible window with valid geometry. */
export function windowZIndex(value: unknown): number | null {
  return typeof value === "number" && Number.isSafeInteger(value) ? value : null
}

/** An unranked window can be in front of every ranked window. */
export function frontmostCandidates<T>(windows: readonly T[], rank: (window: T) => number | null): T[] {
  let highest = -Infinity
  for (const window of windows) highest = Math.max(highest, rank(window) ?? -Infinity)
  return windows.filter((window) => (rank(window) ?? highest) === highest)
}
