// Preserve JSON-safe ranks as numbers and larger ranks as exact decimals.
export function windowZIndex(value: unknown): number | string | null {
  if (typeof value === "bigint") {
    return value >= BigInt(Number.MIN_SAFE_INTEGER) && value <= BigInt(Number.MAX_SAFE_INTEGER)
      ? Number(value) : value.toString()
  }
  return typeof value === "number" && Number.isSafeInteger(value) ? value : null
}

/** An unranked window can be in front of every ranked window. */
export function frontmostCandidates<T>(windows: readonly T[], rank: (window: T) => number | string | bigint | null): T[] {
  let highest: bigint | undefined
  for (const window of windows) {
    const value = rank(window)
    if (value !== null && (highest === undefined || BigInt(value) > highest)) highest = BigInt(value)
  }
  return windows.filter(window => {
    const value = rank(window)
    return value === null || BigInt(value) === highest
  })
}
