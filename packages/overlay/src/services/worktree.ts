import { createSignal, untrack } from "solid-js"
import { projectDirectoryKey } from "../utils/project-directory"
import { apiPrincipal, getServerUrl } from "./api-state"
import { localeTag, t } from "../utils/i18n"
import {
  ProjectWorktreeDeleteReceipt,
  ProjectWorktreeList,
  type ProjectWorktreeInfo,
} from "@opencorvus-ai/transport-protocol"
import { apiJson, ApiError, ApiAuthorityChangedError, captureApiAuthority, type ApiAuthority } from "./api"

const PROJECT_WORKTREE_DELETE_TIMEOUT_MILLISECONDS = 15 * 60 * 1000

export type { ProjectWorktreeInfo }
type Target = Pick<ProjectWorktreeInfo, "directory" | "occurrenceID">
export type WorktreeRemoval = Target & { receipt: ProjectWorktreeDeleteReceipt }

export function managedWorktreeInventory(items: readonly ProjectWorktreeInfo[]) {
  const visible = items.filter(item => item.status === "managed")
  return {
    visible,
    removable: visible.filter(item => item.removable),
    lockedCount: visible.filter(item => !item.removable).length,
  }
}

export function confirmedWorktreeTargets(targets: readonly Target[], current: readonly ProjectWorktreeInfo[]) {
  const byID = new Map(current.map(item => [item.occurrenceID, item]))
  for (const target of targets) {
    const item = byID.get(target.occurrenceID)
    if (!item || item.directory !== target.directory || item.status !== "managed") return "changed"
    if (!item.removable) return "locked"
  }
  return "ready"
}

export function worktreeFailureSummary(cause: unknown, directory?: string): string {
  if (cause instanceof ProjectWorktreeBulkDeleteError) return cause.message
  const body = cause instanceof ApiError ? cause.body : undefined
  const name = body && typeof body === "object" && "name" in body ? body.name : undefined
  const reason = name === "WorktreeDirtyError" ? t("vcs.dirty")
    : name === "WorktreeOccurrenceChangedError" ? t("worktree.refresh")
    : cause instanceof ApiError ? `${t("common.error")} HTTP ${cause.status}`
    : t("project_runtime.git_unavailable")
  return directory ? `${worktreeLabel(directory)} · ${reason}` : reason
}

function worktreeLabel(directory: string) {
  const base = directory.split(/[\\/]/).filter(Boolean).at(-1) ?? t("worktree.title")
  return base.length > 48 ? `${base.slice(0, 22)}…${base.slice(-22)}` : base
}

interface ProjectWorktreeDeleteFailure {
  directory: string
  error: string
  cause?: unknown
}

class ProjectWorktreeBulkDeleteError extends AggregateError {
  readonly receipts: WorktreeRemoval[]
  get deleted() {
    return this.receipts.length
  }
  readonly failures: ProjectWorktreeDeleteFailure[]

  constructor(input: { receipts: WorktreeRemoval[]; failures: ProjectWorktreeDeleteFailure[] }) {
    const first = input.failures[0]
    super(
      input.failures.map(failure => new Error(failure.directory, { cause: failure.cause ?? failure.error })),
      t("worktree.batch_error", {
        deleted: input.receipts.length.toLocaleString(localeTag()),
        failed: input.failures.length.toLocaleString(localeTag()),
        details: first ? worktreeFailureSummary(first.cause, first.directory) : "",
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

export interface WorktreeDirtyConflict {
  directory: string
  dirtyDigest: string
  dirtyPaths: string[]
  truncated: boolean
  message: string
}

export interface WorktreeUnmergedConflict {
  directory: string
  branch: string
  commit: string
  primaryBranch: string
  forceUnmergedDigest: string
  message: string
}

export interface WorktreeRemovalConfirmation {
  forceDirtyDigest?: string
  forceUnmergedDigest?: string
}

export function parseWorktreeDirtyConflict(error: unknown): WorktreeDirtyConflict | null {
  if (!(error instanceof ApiError) || error.status !== 409) return null
  const body = error.body && typeof error.body === "object" ? (error.body as Record<string, unknown>) : null
  if (body?.name !== "WorktreeDirtyError") return null
  const data = body.data && typeof body.data === "object" ? (body.data as Record<string, unknown>) : null
  if (!data || typeof data.directory !== "string" || typeof data.dirtyDigest !== "string") return null
  const dirtyPaths = Array.isArray(data.dirtyPaths)
    ? data.dirtyPaths.filter((item): item is string => typeof item === "string")
    : []
  return {
    directory: data.directory,
    dirtyDigest: data.dirtyDigest,
    dirtyPaths,
    truncated: Boolean(data.truncated),
    message: typeof data.message === "string" ? data.message : "",
  }
}

export function parseWorktreeUnmergedConflict(error: unknown): WorktreeUnmergedConflict | null {
  if (!(error instanceof ApiError) || error.status !== 409) return null
  const body = error.body && typeof error.body === "object" ? (error.body as Record<string, unknown>) : null
  if (body?.name !== "WorktreeUnmergedError") return null
  const data = body.data && typeof body.data === "object" ? (body.data as Record<string, unknown>) : null
  if (
    !data ||
    typeof data.directory !== "string" ||
    typeof data.branch !== "string" ||
    typeof data.commit !== "string" ||
    typeof data.primaryBranch !== "string" ||
    typeof data.forceUnmergedDigest !== "string"
  ) {
    return null
  }
  return {
    directory: data.directory,
    branch: data.branch,
    commit: data.commit,
    primaryBranch: data.primaryBranch,
    forceUnmergedDigest: data.forceUnmergedDigest,
    message: typeof data.message === "string" ? data.message : "",
  }
}

export async function deleteProjectWorktree(
  projectDirectory: string,
  { directory, occurrenceID }: Target,
  authority: ApiAuthority = captureApiAuthority(),
  confirmation?: WorktreeRemovalConfirmation,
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
      body: JSON.stringify({
        directory,
        occurrenceID,
        ...(confirmation?.forceDirtyDigest ? { forceDirtyDigest: confirmation.forceDirtyDigest } : {}),
        ...(confirmation?.forceUnmergedDigest ? { forceUnmergedDigest: confirmation.forceUnmergedDigest } : {}),
      }),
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
        cause: error,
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
  async function remove(
    directory: string,
    target: Target | Target[],
    authority: ApiAuthority,
    owns?: () => boolean,
    confirmation?: WorktreeRemovalConfirmation,
  ) {
    const owner = cleanupOwner(directory)
    const targets = Array.isArray(target) ? target : [target]
    function record(accepted: WorktreeRemoval[]) {
      const pending = updateWarnings(owner, current => reconcileWorktreeWarnings(current, { targets, accepted }))
      return targets.some(item => pending.has(item.occurrenceID))
    }
    try {
      if (Array.isArray(target)) return record(await deleteProjectWorktrees(directory, target, authority, owns))
      const receipt = await deleteProjectWorktree(directory, target, authority, confirmation)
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

  function warningFeedback(directory: string) {
    const pending = warnings().get(cleanupOwner(directory))
    const first = pending?.values().next().value
    if (!first) return
    const label = worktreeLabel(first.directory)
    const message = first.kind === "partial"
      ? t("worktree.cleanup_partial", { accepted: first.accepted.length.toLocaleString(localeTag()), remaining: label })
      : t("worktree.preserved", {
          directory: label, operation: first.receipt.preservations[0].operation,
          code: first.receipt.preservations[0].code, message: t("common.details"),
        })
    return { message, details: warning(directory) }
  }

  return { remove, warning, warningFeedback }
}
