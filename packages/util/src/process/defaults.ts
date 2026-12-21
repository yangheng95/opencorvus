export const DEFAULT_OUTPUT_LIMIT = Number.POSITIVE_INFINITY

export const PROCESS_SETTLEMENT_TIMEOUT_MS = 5_000

export function processSettlementDeadline(timeoutMs = PROCESS_SETTLEMENT_TIMEOUT_MS) {
  return Date.now() + timeoutMs
}
