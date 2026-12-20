import assert from "node:assert/strict"

const SETTLEMENT_RESERVE_MS = 300_000

export function ownedShutdownBudgetWindow(input: { registeredAt: number; deadlineAt: number }) {
  if (![input.registeredAt, input.deadlineAt].every(Number.isSafeInteger)) {
    throw new RangeError("Diagnostic shutdown timestamps must be safe integer milliseconds")
  }
  const dueAt = input.deadlineAt - SETTLEMENT_RESERVE_MS
  const delayMs = dueAt - input.registeredAt
  if (delayMs <= 0 || delayMs > 2_147_483_647) {
    throw new RangeError("Diagnostic admission must retain its shutdown and settlement window")
  }
  return { dueAt, delayMs, physicalDeadlineAt: input.deadlineAt, settlementReserveMs: SETTLEMENT_RESERVE_MS }
}

export function qualifyOwnedShutdownReaderAbort(input: {
  occurrence: string
  shutdownOccurrence: string
  settledOccurrence: string
  arrivedAt: number
  terminalAt: number
  settledAt: number
}) {
  assert(input.occurrence.length > 0)
  assert.equal(input.shutdownOccurrence, input.occurrence)
  assert.equal(input.settledOccurrence, input.occurrence)
  if (![input.arrivedAt, input.terminalAt, input.settledAt].every(Number.isSafeInteger) ||
    input.terminalAt < input.arrivedAt || input.terminalAt > input.settledAt) {
    throw new RangeError("Reader cancellation must settle within the exact owned shutdown occurrence")
  }
  return {
    kind: "owned_shutdown_abort" as const,
    occurrence: input.occurrence,
    millisecondsAfterArrival: input.terminalAt - input.arrivedAt,
    millisecondsBeforeSettlement: input.settledAt - input.terminalAt,
  }
}
