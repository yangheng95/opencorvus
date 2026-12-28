import type { FileChange } from "./file-change"
import type { ReviewedFile } from "../services/meta"
import { summarizeFileChanges, vcsDiffToChangeGroups, type ChangeGroup, type GitScope } from "../services/diff"
import { reviewedGitChanges } from "./git-review"

export interface GitScopeDiffFailure {
  scope: GitScope
  error: unknown
}

export interface SettledGitReviewResult {
  groups: ChangeGroup[]
  scopeErrors: GitScopeDiffFailure[]
  failedScopes: ReadonlySet<GitScope>
}

function statusOnlyFileChange(entry: ReviewedFile): FileChange {
  const status: FileChange["status"] = entry.conflicted
    ? "conflicted"
    : entry.untracked || entry.indexStatus === "A" || entry.worktreeStatus === "A"
      ? "added"
      : entry.indexStatus === "D" || entry.worktreeStatus === "D"
        ? "deleted"
        : "modified"
  return {
    file: entry.path,
    openPath: entry.path,
    status,
    additions: null,
    deletions: null,
    evidence: { kind: "incomplete", reason: "vcs_diff_unavailable", receipts: [] },
  }
}

function buildUnverifiedGitScopeGroup(
  scope: GitScope,
  directory: string,
  selected: ReadonlyMap<string, ReviewedFile>,
): ChangeGroup {
  const changes = [...selected.values()].map(statusOnlyFileChange)
  return {
    id: `vcs:${scope}:${directory}`,
    observationKind: "vcs_working_tree",
    gitScope: scope,
    reviewedFiles: selected,
    ...summarizeFileChanges(changes),
    changes,
  }
}

/**
 * Settle independent staged and unstaged diff fetches so a single timeout or
 * backend error never wipes out the other group or the already-verified status
 * file inventory. Mutations are blocked only for the failed scope(s).
 */
export function settleGitDiffScopes(input: {
  directory: string
  status: readonly ReviewedFile[]
  results: ReadonlyArray<{
    scope: GitScope
    selected: ReadonlyMap<string, ReviewedFile>
    outcome: PromiseSettledResult<ChangeGroup[]>
  }>
}): SettledGitReviewResult {
  const groups: ChangeGroup[] = []
  const scopeErrors: GitScopeDiffFailure[] = []
  const failedScopes = new Set<GitScope>()

  for (const { scope, selected, outcome } of input.results) {
    if (!selected.size) {
      groups.push(...vcsDiffToChangeGroups([], scope, input.directory))
      continue
    }
    if (outcome.status === "fulfilled") {
      groups.push(
        ...outcome.value.map((group) => {
          const changes = reviewedGitChanges(group.changes, selected)
          return { ...group, ...summarizeFileChanges(changes), reviewedFiles: selected, changes }
        }),
      )
      continue
    }
    failedScopes.add(scope)
    scopeErrors.push({ scope, error: outcome.reason })
    groups.push(buildUnverifiedGitScopeGroup(scope, input.directory, selected))
  }

  return { groups, scopeErrors, failedScopes }
}
