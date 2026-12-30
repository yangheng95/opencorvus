import { projectDirectoryKey } from "./project-directory"

export type ChangesPanelBodyState = "prerequisite" | "loading_empty" | "error_empty" | "ready"

/**
 * Return true when board VCS metadata has already confirmed that the active
 * project directory is not initialized as a Git repository, allowing Review
 * Git/Branch tabs to present the prerequisite state without issuing a doomed
 * `GET /vcs/status` or `GET /vcs/diff` request (HTTP 412).
 */
export function isKnownUninitializedGitWorkspace(
  directory: string,
  vcsDirectory: string,
  vcs: { initialized?: boolean } | null | undefined,
): boolean {
  const dirKey = projectDirectoryKey(directory)
  if (!dirKey) return false
  return projectDirectoryKey(vcsDirectory) === dirKey && vcs?.initialized === false
}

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
