export type ChangesPanelBodyState = "prerequisite" | "loading_empty" | "error_empty" | "ready"

/**
 * Single authoritative projection for ChangesPanel body rendering so a failed
 * Git/Branch/Session diff read never falls through into a misleading "clean"
 * empty state beneath the error alert.
 */
export function resolveChangesPanelBodyState(input: {
  loading: boolean
  hasError: boolean
  hasPrerequisite: boolean
  groupCount: number
}): ChangesPanelBodyState {
  if (input.hasPrerequisite) return "prerequisite"
  if (input.loading && input.groupCount === 0) return "loading_empty"
  if (input.hasError && input.groupCount === 0) return "error_empty"
  return "ready"
}
