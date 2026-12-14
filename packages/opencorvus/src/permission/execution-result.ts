export type DurableExecutionResult = { kind: "json"; value: unknown } | { kind: "undefined" }

export function durableExecutionResult(result: unknown): { payload: DurableExecutionResult } {
  const payload: DurableExecutionResult = result === undefined ? { kind: "undefined" } : { kind: "json", value: result }
  const stored = JSON.parse(JSON.stringify(payload)) as DurableExecutionResult
  // Serialization can omit the entire value while leaving its envelope intact.
  resultFromDurable(stored)
  return { payload: stored }
}

export function resultFromDurable<T = unknown>(stored: unknown): T {
  if (!stored || typeof stored !== "object" || Array.isArray(stored)) {
    throw new Error("Durable Tool result has an invalid envelope")
  }
  const payload = stored as Partial<DurableExecutionResult>
  if (payload.kind === "undefined") return undefined as T
  if (payload.kind === "json") {
    if (!Object.hasOwn(payload, "value")) throw new TypeError("Durable Tool result is missing its JSON value")
    return payload.value as T
  }
  throw new Error("Durable Tool result has an unknown envelope")
}
