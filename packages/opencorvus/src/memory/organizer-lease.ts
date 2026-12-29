import {
  joinProcessLiveness,
  observeProcessLiveness,
  ProcessLivenessOwnerUnavailableError,
} from "@/engine/process-liveness"
import {
  currentRuntimeOccurrenceID,
  observeRuntimeProcessOccurrence,
  type RuntimeProcessOccurrenceObserver,
} from "@/runtime/process-occurrence"

/**
 * Bind a memory organizer lease to the current physical runtime process
 * occurrence using the shared `runtime_process` receipt, without retaining a
 * process-local reference across project disposal or test DB switches.
 */
export function currentOrganizerOwnerOccurrenceID(): string {
  const occurrenceID = currentRuntimeOccurrenceID()
  const ref = joinProcessLiveness(occurrenceID)
  ref.release()
  return occurrenceID
}

/**
 * Observe outside any SQLite transaction whether a memory organizer lease
 * belongs to a proven-dead runtime process occurrence. Never converts missing
 * legacy receipts or live processes into dead-owner reclamation.
 */
export function isOrganizerLeaseOwnerDead(
  ownerOccurrenceID: string | undefined,
  observe: RuntimeProcessOccurrenceObserver = observeRuntimeProcessOccurrence,
): boolean {
  if (!ownerOccurrenceID) return false
  if (ownerOccurrenceID === currentRuntimeOccurrenceID()) return false
  try {
    return observeProcessLiveness(ownerOccurrenceID, observe) === "dead_or_reused"
  } catch (error) {
    if (error instanceof ProcessLivenessOwnerUnavailableError) return false
    throw error
  }
}
