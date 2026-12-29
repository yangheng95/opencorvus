import type { Path } from "@opencorvus-ai/sdk"
import type { conflictStageRequest } from "../utils/git-review"
// ── Meta Service ──
// TypeScript port of metadata and diff-normalization functions.

import type {
  VcsBranch, VcsCommitData, VcsCommitMessageStreamData, VcsCommitResult, VcsPushData, VcsPushResult, VcsInfo,
  VcsFileStatusEntry, VcsCommitLogEntry, VcsStashEntry, VcsStageData, VcsDiscardData, VcsReviewConflictError,
  VcsCreateBranchData, VcsStashPushData, VcsStashApplyData, VcsStashDropData,
} from "@opencorvus-ai/sdk"
import { boardStore, setBoardStore } from "../store/board"
import { settingsStore } from "../store/settings"
import { AppLog } from "../utils/log"
import { formatErrorDetails } from "../utils/error-details"
import { projectDirectoryKey } from "../utils/project-directory"
import {
  apiJson,
  ApiError,
  ApiAuthorityChangedError,
  isRequestInterruption,
  captureApiAuthority,
  isApiAuthorityCurrent,
  assertApiAuthorityCurrent,
  type ApiAuthority,
} from "./api"
import { getHostTransport } from "./host-transport-runtime"
import type { StreamHandle } from "./host-transport"
import {
  VcsCommitMessageStreamEvent,
  type VcsCommitMessageStreamEvent as VcsCommitMessageEvent,
} from "@opencorvus-ai/transport-protocol"
import { activeProjectDirectory, projectScopedPath } from "./project-directory"
import { resourceAbortReason, shareResourceRead, type SharedResourceRead } from "./shared-resource-read"

// ── Types ──

export type { VcsBranch } from "@opencorvus-ai/sdk"
export type VcsCommitMessageStreamOptions = NonNullable<VcsCommitMessageStreamData["body"]> & {
  authority?: ApiAuthority
  signal?: AbortSignal
  onDelta: (delta: string) => void
  onDone: (message: string) => void
  onError: (error: Error) => void
}

// ── loadMeta ──

/**
 * Fetches the current working path and VCS info from the server and updates
 * the app store. Work Ledger project groups manage already-opened projects,
 * while the compact VCS badge renders through the chat-header runtime actions
 * ProjectRuntimeToolbarActions component (TaskDirBar.tsx). Both react to
 * settingsStore.directory / boardStore.path automatically; loadMeta only
 * pushes data into the stores. Worktrees remain Task dispatch resources and
 * are not projected as Goal fields.
 */
type MetadataRead = {
  directory: string
  authorityRevision: number
  selectionEpoch: number
  directoryEpoch: number
  abort: AbortController
  pathCompletion?: Promise<void>
  completion?: Promise<void>
}

let currentMetadataRead: MetadataRead | undefined

export function retireMetaProjection(clear = true): void {
  currentMetadataRead?.abort.abort()
  currentMetadataRead = undefined
  setBoardStore({
    metadataAuthorityRevision: null,
    pathLoading: false,
    pathError: null,
    vcsLoading: false,
    vcsError: null,
    ...(clear ? { path: null, vcs: null, vcsDirectory: "" } : {}),
  })
}

export async function loadMeta(
  directory = activeProjectDirectory(),
  authority = captureApiAuthority(),
  { joinPending = false, awaitVcs = true } = {},
): Promise<void> {
  assertApiAuthorityCurrent(authority)
  if (directory !== activeProjectDirectory()) return
  if (!directory) {
    retireMetaProjection()
    return
  }
  const selectionEpoch = boardStore.selectEpoch
  const directoryEpoch = settingsStore.directoryEpoch
  const pending = currentMetadataRead
  if (
    joinPending && pending?.completion && pending.directory === directory &&
    pending.authorityRevision === authority.revision && pending.selectionEpoch === selectionEpoch &&
    pending.directoryEpoch === directoryEpoch
  ) return awaitVcs ? pending.completion : (pending.pathCompletion ?? pending.completion)

  pending?.abort.abort()
  const abort = new AbortController()
  const read: MetadataRead = {
    directory,
    authorityRevision: authority.revision,
    selectionEpoch,
    directoryEpoch,
    abort,
  }
  currentMetadataRead = read
  const isCurrent = () =>
    isApiAuthorityCurrent(authority) &&
    currentMetadataRead === read &&
    selectionEpoch === boardStore.selectEpoch &&
    directoryEpoch === settingsStore.directoryEpoch &&
    directory === activeProjectDirectory()
  const sameScope = boardStore.vcsDirectory === directory && boardStore.metadataAuthorityRevision === authority.revision
  setBoardStore({
    vcsDirectory: directory,
    metadataAuthorityRevision: authority.revision,
    pathLoading: true,
    vcsLoading: true,
    ...(!sameScope ? { path: null, vcs: null, pathError: null, vcsError: null } : {}),
  })
  const pathRead = apiJson<Path>(projectScopedPath("path", directory), { authority, signal: abort.signal }).then(
    (path) => {
      if (!isCurrent()) return
      const resolved = path && typeof path.directory === "string" ? path.directory.trim() : ""
      setBoardStore({ path: resolved ? { directory: resolved } : null, pathLoading: false, pathError: null })
    },
    (cause: unknown) => {
      if (isCurrent()) setBoardStore({ pathLoading: false, pathError: { cause } })
      throw cause
    },
  )
  const vcsRead = fetchVcsInfo(directory, authority, abort.signal).then(
    (vcs) => {
      if (isCurrent()) setBoardStore({ vcs: vcs ?? null, vcsLoading: false, vcsError: null })
    },
    (cause: unknown) => {
      if (isCurrent()) setBoardStore({ vcsLoading: false, vcsError: { cause } })
      throw cause
    },
  )
  read.pathCompletion = pathRead.catch((cause: unknown) => {
    if (!isCurrent()) return
    throw cause
  })
  read.completion = Promise.allSettled([pathRead, vcsRead]).then((results) => {
    if (!isCurrent()) {
      if (currentMetadataRead === read) setBoardStore({ pathLoading: false, vcsLoading: false })
      return
    }
    const failures = results.flatMap((result) => result.status === "rejected" ? [result.reason as unknown] : [])
    if (!failures.length) return
    AppLog.debug("meta", "loadMeta failed", { errors: failures.map(String) })
    if (failures.length === 1) throw failures[0]
    throw new AggregateError(failures, failures.map(String).join("; "))
  }).finally(() => {
    if (currentMetadataRead === read) currentMetadataRead = undefined
  })
  if (!awaitVcs) {
    // Allow slow or hung Git status scans to settle asynchronously into boardStore.vcs
    // without blocking conversation hydration or surfacing unhandled rejections.
    void read.completion.catch(() => undefined)
    return read.pathCompletion
  }
  // Suppress unhandled rejection on the path-only view when callers await full completion.
  void read.pathCompletion.catch(() => undefined)
  return read.completion
}

export async function refreshActiveProjectMetadata(changedDirectory?: string): Promise<void> {
  const directory = activeProjectDirectory()
  if (!directory) return
  if (changedDirectory !== undefined && projectDirectoryKey(changedDirectory) !== projectDirectoryKey(directory)) return
  await loadMeta(directory)
}

/** An accepted write remains accepted when only its current metadata refresh fails. */
async function refreshMetaAfterAcceptedMutation(
  action: "switch-branch" | "commit" | "push" | "git",
  directory: string,
  authority: ApiAuthority,
  selectionEpoch: number,
): Promise<void> {
  const owns = () =>
    isApiAuthorityCurrent(authority) &&
    selectionEpoch === boardStore.selectEpoch &&
    directory === activeProjectDirectory()
  if (!owns()) return
  try {
    await loadMeta(directory, authority)
  } catch (cause) {
    if (!owns()) return
    // loadMeta retains the current scoped vcsError for the existing runtime-panel alert.
    AppLog.warn("meta", "VCS mutation accepted; metadata refresh failed", {
      action,
      directory,
      accepted: true,
      cause,
      details: formatErrorDetails(cause),
    })
  }
}

// ── Diff helpers ──

// VCS means Version Control System; these functions own its project-scoped branch request boundary.
export type ReviewedFile = VcsFileStatusEntry & { revision: string; entryIdentity: string }
type DiscardRequest = Pick<VcsDiscardData["body"], "includeUntracked"> & {
  entries: { path: string; expectedRevision: string; expectedEntryIdentity: string }[]
}

type ReviewConflictData = VcsReviewConflictError["data"]
type DiscardRecovery = NonNullable<ReviewConflictData["recovery"]>

function isDiscardRecovery(value: unknown): value is DiscardRecovery {
  if (!value || typeof value !== "object") return false
  const lists = value as Partial<Record<keyof DiscardRecovery, unknown>>
  return [lists.completed, lists.restored, lists.conflicted, lists.uncertain, lists.pending].every(
    paths => Array.isArray(paths) && paths.every(path => typeof path === "string"),
  )
}

/** Decode the server's conflict envelope without replacing the original ApiError. */
export function decodeVcsReviewConflictError(error: unknown): VcsReviewConflictError | undefined {
  if (!(error instanceof ApiError) || error.status !== 409) return
  const body = error.body
  if (!body || typeof body !== "object" || !("name" in body) || body.name !== "VcsReviewConflictError" ||
    !("data" in body) || !body.data || typeof body.data !== "object") return
  const { reason, target, expected, current, message, recovery } = body.data as Partial<Record<keyof ReviewConflictData, unknown>>
  if (reason !== "file_changed" && reason !== "stash_changed" && reason !== "discard_partial") return
  if (typeof target !== "string" || typeof expected !== "string" || typeof message !== "string" ||
    (current !== null && typeof current !== "string")) return
  if ((reason === "discard_partial" || recovery !== undefined) && !isDiscardRecovery(recovery)) return
  return body as VcsReviewConflictError
}

const VCS_REVIEW_READ_TIMEOUT_MS = 60_000
const inFlightVcsReads = new Map<string, SharedResourceRead<unknown>>()

function invalidateInFlightVcsReads(directory: string): void {
  const targetKey = projectDirectoryKey(directory)
  for (const key of inFlightVcsReads.keys()) {
    try {
      const parsed = JSON.parse(key) as [string, number, string]
      if (parsed[2] === targetKey) inFlightVcsReads.delete(key)
    } catch {
      inFlightVcsReads.delete(key)
    }
  }
}

function coalescedVcsRead<T>(
  endpoint: "vcs/status" | "vcs/log" | "vcs/stash",
  directory: string,
  signal?: AbortSignal,
  authority = captureApiAuthority(),
): Promise<T> {
  if (signal?.aborted) return Promise.reject(resourceAbortReason(signal))
  const key = JSON.stringify([endpoint, authority.revision, projectDirectoryKey(directory)])
  let active = inFlightVcsReads.get(key) as SharedResourceRead<T> | undefined
  if (!active || active.signal.aborted) {
    const shared = shareResourceRead<T>((sharedSignal) =>
      apiJson<T>(projectScopedPath(endpoint, directory), {
        authority,
        signal: sharedSignal,
        timeoutMilliseconds: VCS_REVIEW_READ_TIMEOUT_MS,
      }),
    )
    const release = () => {
      if (inFlightVcsReads.get(key) === shared) inFlightVcsReads.delete(key)
    }
    void shared.promise.then(release, release)
    shared.signal.addEventListener("abort", release, { once: true })
    inFlightVcsReads.set(key, shared as SharedResourceRead<unknown>)
    active = shared
  }
  return active.read(signal)
}

export const loadVcsStatus = (
  directory: string,
  signal?: AbortSignal,
  authority = captureApiAuthority(),
) => coalescedVcsRead<ReviewedFile[]>("vcs/status", directory, signal, authority)
export const loadVcsLog = (
  directory: string,
  signal?: AbortSignal,
  authority = captureApiAuthority(),
) => coalescedVcsRead<VcsCommitLogEntry[]>("vcs/log", directory, signal, authority)
export const loadVcsStashes = (
  directory: string,
  signal?: AbortSignal,
  authority = captureApiAuthority(),
) => coalescedVcsRead<(VcsStashEntry & { oid: string })[]>("vcs/stash", directory, signal, authority)

async function gitWrite(directory: string, operation: string, input: object) {
  const authority = captureApiAuthority()
  const epoch = boardStore.selectEpoch
  const result = await apiJson<VcsInfo>(projectScopedPath("vcs/" + operation, directory), {
    method: "POST", authority, headers: { "Content-Type": "application/json" },
    body: JSON.stringify(input), timeoutMilliseconds: null,
  })
  invalidateInFlightVcsReads(directory)
  if (operation === "branch/create") invalidateVcsBranches()
  await refreshMetaAfterAcceptedMutation("git", directory, authority, epoch)
  return result
}

export const stageVcs = (directory: string, input: VcsStageData["body"] | ReturnType<typeof conflictStageRequest>) =>
  gitWrite(directory, "stage", input)
export const unstageVcs = (directory: string, input: VcsStageData["body"]) => gitWrite(directory, "unstage", input)
export const discardVcs = (directory: string, input: DiscardRequest) => gitWrite(directory, "discard", input)
export const createVcsBranch = (directory: string, input: VcsCreateBranchData["body"]) => gitWrite(directory, "branch/create", input)
export const pushVcsStash = (directory: string, input: VcsStashPushData["body"]) => gitWrite(directory, "stash", input)
export const applyVcsStash = (directory: string, input: VcsStashApplyData["body"] & { expectedOid: string }) => gitWrite(directory, "stash/apply", input)
export const dropVcsStash = (directory: string, input: VcsStashDropData["body"] & { expectedOid: string }) => gitWrite(directory, "stash/drop", input)

// Git has no branch-inventory version in status. Share pending observations only.
// Every new menu read after settlement sees external changes to sibling refs.
let branchRevision = 0
let branchRead: { key: string; result: Promise<VcsBranch[]> } | undefined
export function invalidateVcsBranches() {
  branchRevision++
  branchRead = undefined
}

export function loadVcsBranches(
  directory = activeProjectDirectory(),
  authority = captureApiAuthority(),
  signal?: AbortSignal,
): Promise<VcsBranch[]> {
  const selection = boardStore.selectEpoch
  const identity = () => JSON.stringify([authority.revision, selection, projectDirectoryKey(directory),
    boardStore.vcs?.branch, boardStore.vcs?.commit, branchRevision])
  const key = identity()
  if (!branchRead || branchRead.key !== key) {
    const read = { key, result: readBranches(directory, authority) }
    branchRead = read
    const release = () => { if (branchRead === read) branchRead = undefined }
    void read.result.then(release, release)
  }
  const observation = branchRead
  return observation.result.then(branches => {
    signal?.throwIfAborted()
    assertApiAuthorityCurrent(authority)
    if (selection !== boardStore.selectEpoch) throw new DOMException("Branch selection retired", "AbortError")
    if (key !== identity()) return loadVcsBranches(directory, authority, signal)
    return branches
  })
}

async function readBranches(
  directory = activeProjectDirectory(),
  authority = captureApiAuthority(),
  signal?: AbortSignal,
): Promise<VcsBranch[]> {
  const result = await apiJson(projectScopedPath("vcs/branches", directory), { authority, signal })
  if (!Array.isArray(result)) throw new Error("vcs/branches returned a non-array payload")
  return result.map((item, index) => {
    if (
      !item ||
      typeof item !== "object" ||
      typeof item.name !== "string" ||
      !item.name ||
      item.name.trim() !== item.name ||
      typeof item.current !== "boolean" ||
      (item.worktreeDirectory !== undefined && typeof item.worktreeDirectory !== "string")
    ) {
      throw new Error(`vcs/branches returned an invalid branch at index ${index}`)
    }
    const worktreeDirectory = typeof item.worktreeDirectory === "string" && item.worktreeDirectory.trim()
      ? item.worktreeDirectory
      : undefined
    return worktreeDirectory
      ? { name: item.name, current: item.current, worktreeDirectory }
      : { name: item.name, current: item.current }
  })
}

function fetchVcsInfo(directory: string, authority: ApiAuthority, signal?: AbortSignal) {
  return apiJson<VcsInfo>(projectScopedPath("vcs", directory), { authority, signal })
}

async function reconcileInterruptedBranchSwitch(branch: string, directory: string, authority: ApiAuthority) {
  const info = await fetchVcsInfo(directory, authority)
  return info.branch === branch
}

export async function switchVcsBranch(
  branch: string,
  directory = activeProjectDirectory(),
  authority = captureApiAuthority(),
): Promise<void> {
  const selectionEpoch = boardStore.selectEpoch
  const requested = branch.trim()
  if (!requested) throw new Error("switchVcsBranch requires a branch")
  try {
    await apiJson(projectScopedPath("vcs/branch", directory), {
      authority,
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ branch: requested }),
    })
  } catch (error) {
    if (!isRequestInterruption(error) || !isApiAuthorityCurrent(authority)) throw error
    // The POST may already have committed. Observe its result without replaying it.
    const switched = await reconcileInterruptedBranchSwitch(requested, directory, authority).catch(() => false)
    if (!switched) throw error
  }
  invalidateInFlightVcsReads(directory)
  invalidateVcsBranches()
  await refreshMetaAfterAcceptedMutation("switch-branch", directory, authority, selectionEpoch)
}

export class VcsCommitMessageError extends Error {
  constructor(
    readonly code: Extract<VcsCommitMessageEvent, { type: "error" }>["code"],
    message: string,
  ) {
    super(message)
    this.name = "VcsCommitMessageError"
  }
}

export function streamVcsCommitMessage(options: VcsCommitMessageStreamOptions): StreamHandle {
  const authority = options.authority ?? captureApiAuthority()
  assertApiAuthorityCurrent(authority)
  let terminal = false
  return getHostTransport().openStream(
    {
      authority,
      path: "vcs/commit-message/stream",
      method: "POST",
      body: {
        kind: "json",
        value: {
          ...(options.taskID ? { taskID: options.taskID } : {}),
          ...(options.sessionID ? { sessionID: options.sessionID } : {}),
        },
      },
      headers: { "Content-Type": "application/json" },
      signal: options.signal,
    },
    {
      onEvent: (data) => {
        if (terminal || !isApiAuthorityCurrent(authority)) return
        let event: unknown
        try {
          event = JSON.parse(data)
        } catch (error) {
          terminal = true
          options.onError(
            new Error("Malformed VCS commit-message stream event", {
              cause: error instanceof Error ? error : undefined,
            }),
          )
          return
        }
        const parsed = VcsCommitMessageStreamEvent.safeParse(event)
        if (!parsed.success) {
          terminal = true
          options.onError(new Error("Invalid VCS commit-message stream event", { cause: parsed.error }))
          return
        }
        const payload: VcsCommitMessageEvent = parsed.data
        if (payload.type === "delta" && typeof payload.delta === "string") {
          options.onDelta(payload.delta)
          return
        }
        if (payload.type === "done" && typeof payload.message === "string") {
          terminal = true
          options.onDone(payload.message)
          return
        }
        if (payload.type === "error" && typeof payload.message === "string") {
          terminal = true
          options.onError(new VcsCommitMessageError(payload.code, payload.message))
          return
        }
        terminal = true
        options.onError(new Error("Unknown VCS commit-message stream event"))
      },
      onError: (error) => {
        if (terminal || !isApiAuthorityCurrent(authority)) return
        terminal = true
        options.onError(error)
      },
      onClose: (reason, info) => {
        if (terminal || options.signal?.aborted) return
        terminal = true
        if (info?.current === false || !isApiAuthorityCurrent(authority)) {
          options.onError(
            info
              ? new ApiAuthorityChangedError(authority, { phase: "stream_closed", reason, info })
              : new Error("Retired VCS stream closed without its transport authority receipt"),
          )
          return
        }
        options.onError(new Error(`VCS commit-message stream closed before completion: ${reason}`))
      },
    },
  )
}

export async function commitVcsChanges(
  input: Required<VcsCommitData["body"]>,
  directory: string,
  authority: ApiAuthority,
): Promise<VcsCommitResult> {
  const selectionEpoch = boardStore.selectEpoch
  if (typeof input.stageAll !== "boolean") throw new TypeError("commitVcsChanges requires an explicit stageAll")
  const requested = input.message.trim()
  if (!requested) throw new Error("commitVcsChanges requires a message")
  const result = await apiJson<VcsCommitResult>(projectScopedPath("vcs/commit", directory), {
    authority,
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ ...input, message: requested }),
    timeoutMilliseconds: null,
  })
  invalidateInFlightVcsReads(directory)
  await refreshMetaAfterAcceptedMutation("commit", directory, authority, selectionEpoch)
  return result
}

export async function pushVcsBranch(
  directory: string,
  input: VcsPushData["body"],
  authority: ApiAuthority,
): Promise<void> {
  const selectionEpoch = boardStore.selectEpoch
  await apiJson<VcsPushResult>(projectScopedPath("vcs/push", directory), {
    authority,
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(input),
    timeoutMilliseconds: null,
  })
  invalidateInFlightVcsReads(directory)
  await refreshMetaAfterAcceptedMutation("push", directory, authority, selectionEpoch)
}

export function isVcsBranchChange(error: unknown): boolean {
  if (!(error instanceof ApiError) || error.status !== 412) return false
  const body = error.body as { name?: unknown; data?: { reason?: unknown } } | null
  return body?.name === "VcsPrerequisiteError" && body.data?.reason === "branch_changed"
}
