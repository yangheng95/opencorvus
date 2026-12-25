import {
  currentRuntimeProcessOccurrence,
  observeRuntimeProcessOccurrence,
  type RuntimeProcessOccurrenceInfo,
} from "../../../src/runtime/process-occurrence"

export const currentLeaseOwner = currentRuntimeProcessOccurrence

export function observeLeaseOwner(owner: RuntimeProcessOccurrenceInfo | undefined) {
  if (
    !owner ||
    !Number.isSafeInteger(owner.pid) ||
    owner.pid <= 0 ||
    typeof owner.processInstanceID !== "string" ||
    !owner.processInstanceID.trim() ||
    typeof owner.occurrenceID !== "string" ||
    !owner.occurrenceID.trim()
  )
    return "unknown_live"
  return observeRuntimeProcessOccurrence(owner)
}
