function compareCodePoints(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0
}

function serializeMetricJSON(value: unknown, active: Set<object>): string {
  if (value === null || typeof value === "boolean" || typeof value === "string") return JSON.stringify(value)
  if (typeof value === "number" && Number.isFinite(value)) return JSON.stringify(value)
  if (Array.isArray(value)) {
    if (active.has(value)) throw new Error("Metric evidence contains a non-canonical circular value")
    active.add(value)
    try {
      const items: string[] = []
      for (let index = 0; index < value.length; index++) {
        if (!Object.hasOwn(value, index)) {
          throw new Error("Metric evidence contains a sparse array hole")
        }
        items.push(serializeMetricJSON(value[index], active))
      }
      return `[${items.join(",")}]`
    } finally {
      active.delete(value)
    }
  }
  if (value && typeof value === "object") {
    const record = value as Record<string, unknown>
    const proto = Object.getPrototypeOf(record)
    if (proto !== Object.prototype && proto !== null) {
      throw new Error("Metric evidence contains a non-canonical value")
    }
    if (active.has(record)) throw new Error("Metric evidence contains a non-canonical circular value")
    active.add(record)
    try {
      return `{${Object.keys(record)
        .filter((key) => record[key] !== undefined)
        .sort(compareCodePoints)
        .map((key) => `${JSON.stringify(key)}:${serializeMetricJSON(record[key], active)}`)
        .join(",")}}`
    } finally {
      active.delete(record)
    }
  }
  throw new Error("Metric evidence contains a non-canonical value")
}

/** Serialize metric evidence deterministically so hashes and persisted refs have one representation. */
export function canonicalMetricJSON(value: unknown): string {
  return serializeMetricJSON(value, new Set<object>())
}
