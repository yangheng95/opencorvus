/**
 * Single source of truth for authored dispatch-objective headings shared by
 * backend conversation input-preview slicing and overlay subagent presentation.
 */
export const CANONICAL_DISPATCH_OBJECTIVE_HEADINGS: readonly RegExp[] = [
  /^#{1,3}\s+Current(?:\s+\w+)*\s+guidance\s*$/i,
  /^#{1,3}\s+Delegated instruction\s*$/i,
  /^#{1,3}\s+Question\s*$/i,
  /^#{1,3}\s+Why this was dispatched\s*$/i,
  /^#{1,3}\s+Request\s*$/i,
]
