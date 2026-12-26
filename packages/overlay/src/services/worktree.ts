import { createSignal, untrack } from "solid-js"
import { projectDirectoryKey } from "../utils/project-directory"
import { apiPrincipal, getServerUrl } from "./api-state"
import { localeTag, t } from "../utils/i18n"
import {
  ProjectWorktreeDeleteReceipt,
  ProjectWorktreeList,
  type ProjectWorktreeInfo,
} from "@opencorvus-ai/transport-protocol"
import { apiJson, ApiAuthorityChangedError, captureApiAuthority, type ApiAuthority } from "./api"

export const PROJECT_WORKTREE_DELETE_TIMEOUT_MILLISECONDS = 15 * 60 * 1000

export type { ProjectWorktreeInfo }
type Target = Pick<ProjectWorktreeInfo, "directory" | "occurrenceID">
export type WorktreeRemoval = Target & { receipt: ProjectWorktreeDeleteReceipt }

export interface ProjectWorktreeDeleteFailure {
  directory: string
  error: string
}

export class ProjectWorktreeBulkDeleteError extends Error {
  readonly receipts: WorktreeRemoval[]
  get deleted() {
    return this.receipts.length
  }
  readonly failures: ProjectWorktreeDeleteFailure[]

  constructor(input: { receipts: WorktreeRemoval[]; failures: ProjectWorktreeDeleteFailure[] }) {
    const failureDetails = input.failures.map((failure) => `${failure.directory}: ${failure.error}`).join("\n")
    super(
      t("worktree.batch_error", {
        deleted: input.receipts.length.toLocaleString(localeTag()),
        failed: input.failures.length.toLocaleString(localeTag()),
        details: failureDetails,
      }),
    )
    this.name = "ProjectWorktreeBulkDeleteError"
    this.receipts = input.receipts
    this.failures = input.failures
  }
}

function projectWorktreesPath(projectDirectory: string): string {
  const directory = String(projectDirectory || "").trim()
  if (!directory) throw new Error("project/current/worktrees requires a project directory")
  return `project/current/worktrees?directory=${encodeURIComponent(directory)}`
}

export async function loadProjectWorktrees(
  projectDirectory: string,
  authority: ApiAuthority = captureApiAuthority(),
  signal?: AbortSignal,
): Promise<ProjectWorktreeInfo[]> {
  const owner = cleanupOwner(projectDirectory)
  const snapshot = untrack(warnings).get(owner)
  const items = ProjectWorktreeList.parse(await apiJson<unknown>(projectWorktreesPath(projectDirectory), { authority, signal }))
  if (!signal?.aborted && snapshot) {
    // A read started before a removal cannot retire its new receipt.
    updateWarnings(owner, current => reconcileWorktreeWarnings(current, { inventory: items, snapshot }))
  }
  return items
}

export async function deleteProjectWorktree(
  projectDirectory: string,
  { directory, occurrenceID }: Target,
  authority: ApiAuthority = captureApiAuthority(),
): Promise<ProjectWorktreeDeleteReceipt> {
  if (!projectDirectory.trim() || !directory.trim() || !occurrenceID) {
    throw new Error("Worktree removal requires a project directory and a selected occurrence")
  }
  const result = await apiJson<unknown>(
    `project/worktree/remove?directory=${encodeURIComponent(projectDirectory.trim())}`,
    {
      authority,
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ directory, occurrenceID }),
      timeoutMilliseconds: PROJECT_WORKTREE_DELETE_TIMEOUT_MILLISECONDS,
    },
  )
  return ProjectWorktreeDeleteReceipt.parse(result)
}

export async function deleteProjectWorktrees(
  projectDirectory: string,
  targets: readonly Target[],
  authority: ApiAuthority = captureApiAuthority(),
  ownsSelection: () => boolean = () => true,
): Promise<WorktreeRemoval[]> {
  const failures: ProjectWorktreeDeleteFailure[] = []
  const receipts: WorktreeRemoval[] = []
  for (const { directory, occurrenceID } of targets) {
    if (!ownsSelection()) throw new ProjectWorktreeBulkDeleteError({ receipts, failures })
    try {
      const receipt = await deleteProjectWorktree(projectDirectory, { directory, occurrenceID }, authority)
      receipts.push({ directory, occurrenceID, receipt })
    } catch (error) {
      if (error instanceof ApiAuthorityChangedError) {
        const accepted = retiredRemoval(error, { directory, occurrenceID })
        if (accepted) receipts.push(accepted)
        throw Object.assign(error, { receipts, failures })
      }
      failures.push({
        directory,
        error: error instanceof Error ? error.message : String(error),
      })
    }
  }
  if (failures.length > 0) throw new ProjectWorktreeBulkDeleteError({ receipts, failures })
  return receipts
}

function retiredRemoval(error: ApiAuthorityChangedError, target: Target): WorktreeRemoval | undefined {
  const outcome = error.outcome
  if (outcome.phase === "response" && outcome.response.ok) {
    return { ...target, receipt: ProjectWorktreeDeleteReceipt.parse(outcome.response.body) }
  }
}

type CleanupWarning =
  | { kind: "partial"; directory: string; accepted: string[] }
  | { kind: "preserved"; directory: string; receipt: Extract<ProjectWorktreeDeleteReceipt, { status: "removed_with_preservation" }> }
type OccurrenceWarnings = ReadonlyMap<string, CleanupWarning>

export function reconcileWorktreeWarnings(
  current: OccurrenceWarnings,
  event: { targets: readonly Target[]; accepted: readonly WorktreeRemoval[] } |
    { inventory: readonly Target[]; snapshot?: OccurrenceWarnings },
): OccurrenceWarnings {
  const next = new Map(current)
  if ("inventory" in event) {
    const active = new Set(event.inventory.map(item => item.occurrenceID))
    for (const [id, warning] of current) {
      if (event.snapshot && event.snapshot.get(id) !== warning) continue
      if (!active.has(id)) next.delete(id)
    }
    return next
  }
  const completed = new Set<string>()
  for (const { occurrenceID, directory, receipt } of event.accepted) {
    completed.add(occurrenceID)
    if (receipt.status === "removed_with_preservation") {
      next.set(occurrenceID, { kind: "preserved", directory, receipt })
    } else next.delete(occurrenceID)
  }
  if (completed.size) {
    const accepted = event.accepted.map(item => item.directory)
    for (const { occurrenceID, directory } of event.targets) {
      if (!completed.has(occurrenceID)) next.set(occurrenceID, { kind: "partial", directory, accepted })
    }
  }
  return next
}

const [warnings, setWarnings] = createSignal(new Map<string, OccurrenceWarnings>())

function cleanupOwner(directory: string) {
  captureApiAuthority()
  const server = new URL(getServerUrl())
  return JSON.stringify([server.origin, server.pathname, apiPrincipal(), projectDirectoryKey(directory)])
}

function updateWarnings(owner: string, update: (current: OccurrenceWarnings) => OccurrenceWarnings) {
  const next = update(untrack(warnings).get(owner) ?? new Map())
  setWarnings(previous => {
    const result = new Map(previous)
    if (next.size) result.set(owner, next)
    else result.delete(owner)
    return result
  })
  return next
}

/** Receipt ownership is fixed at dispatch. Selection only owns presentation. */
export function createWorktreeCleanupHistory() {
  async function remove(directory: string, target: Target | Target[], authority: ApiAuthority, owns?: () => boolean) {
    const owner = cleanupOwner(directory)
    const targets = Array.isArray(target) ? target : [target]
    function record(accepted: WorktreeRemoval[]) {
      const pending = updateWarnings(owner, current => reconcileWorktreeWarnings(current, { targets, accepted }))
      return targets.some(item => pending.has(item.occurrenceID))
    }
    try {
      if (Array.isArray(target)) return record(await deleteProjectWorktrees(directory, target, authority, owns))
      const receipt = await deleteProjectWorktree(directory, target, authority)
      return record([{ directory: target.directory, occurrenceID: target.occurrenceID, receipt }])
    } catch (error) {
      if (error instanceof ProjectWorktreeBulkDeleteError) record(error.receipts)
      if (error instanceof ApiAuthorityChangedError) {
        if (Array.isArray(target)) {
          if ("receipts" in error) record(error.receipts as WorktreeRemoval[])
        } else {
          const accepted = retiredRemoval(error, target)
          if (accepted) record([accepted])
        }
      }
      throw error
    }
  }

  function warning(directory: string) {
    const owner = cleanupOwner(directory)
    const pending = warnings().get(owner)
    if (!pending) return ""
    return Array.from(pending.values()).flatMap(item => item.kind === "partial"
      ? [t("worktree.cleanup_partial", { accepted: item.accepted.join(", "), remaining: item.directory })]
      : item.receipt.preservations.map(({ operation, code, message }) =>
        t("worktree.preserved", { directory: item.directory, operation, code, message }))).join("\n")
  }

  return { remove, warning }
}
