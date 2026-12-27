// Observed comparison evidence and immutable content authority.
import type { VcsDiffData, VcsDiffResponse, VcsReviewResponse, VcsStageData } from "@opencorvus-ai/sdk"
import { boardStore, type TaskBoard } from "../store/board"
import type { ReviewedFile } from "./meta"
import type { FileChange, FileChangeReceipt } from "../utils/file-change"
import { apiJson, apiRequest, ApiError, captureApiAuthority, assertApiAuthorityCurrent, type ApiAuthority } from "./api"
import { projectScopedPath } from "./project-directory"
import { taskScopedPath } from "./task-path"
import { taskOwningDirectory } from "./task-directory"
import { isChangeCount, record, toolFileChangesFromState } from "../utils/tool-file-changes"
import { readToolPart } from "./tool-part"
const BUILD_OBSERVATION_CONTENT_CHUNK_BYTES = 256 * 1024
export interface DiffTarget {
  filePath: string
  groupID?: string
  sessionID?: string
  agentID?: string
}
export interface ChangeGroup {
  reviewedFiles?: ReadonlyMap<string, ReviewedFile>
  id: string
  gitScope?: GitScope
  observationKind:
    | "tool_interval"
    | "saved_session_interval"
    | "immutable_build_interval"
    | "path_coverage"
    | "vcs_working_tree"
    | "vcs_branch"
  taskID?: string
  artifactID?: string
  sessionID?: string
  agentID?: string
  commitRef?: string
  publishedCommitRef?: string
  diffBaseRef?: string
  diffHeadRef?: string
  additions: number | null
  deletions: number | null
  changes: FileChange[]
  unavailableReceipts?: readonly FileChangeReceipt[]
}
export interface ChangeSummary {
  files: number
  /** Only set when the entire inventory is known to be non-text. */
  isText?: false
  additions: number | null
  deletions: number | null
  hasUnresolvedChanges: boolean
}
export function changeGroupIdentity(group: ChangeGroup): string {
  return JSON.stringify([
    group.observationKind,
    group.id,
    group.taskID,
    group.artifactID,
    group.sessionID,
    group.agentID,
    group.diffBaseRef,
    group.diffHeadRef,
    group.commitRef,
    group.publishedCommitRef,
  ])
}
export function summarizeFileChanges(changes: readonly FileChange[]): ChangeSummary {
  const overlapping = new Set(changes.map((change) => change.file)).size !== changes.length
  const known =
    !overlapping &&
    changes.every(
      (change) => change.evidence.kind === "complete" && change.additions !== null && change.deletions !== null,
    )
  return {
    files: new Set(changes.map((change) => change.file)).size,
    ...(changes.length && changes.every(change => change.isText === false) ? { isText: false as const } : {}),
    hasUnresolvedChanges: changes.some((change) => change.evidence.kind === "incomplete"),
    additions: known ? changes.reduce((sum, change) => sum + change.additions!, 0) : null,
    deletions: known ? changes.reduce((sum, change) => sum + change.deletions!, 0) : null,
  }
}
export function summarizeChangeGroups(groups: readonly ChangeGroup[]): ChangeSummary {
  const summary = summarizeFileChanges(groups.flatMap((group) => group.changes))
  return groups.some((group) => (group.unavailableReceipts?.length ?? 0) > 0)
    ? { ...summary, isText: undefined, additions: null, deletions: null, hasUnresolvedChanges: true }
    : summary
}
export function changeGroupsRevisionKey(groups: readonly ChangeGroup[]): string {
  return JSON.stringify(groups)
}
function text(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value.trim() : undefined
}
function status(value: unknown): FileChange["status"] {
  return value === "added" || value === "deleted" || value === "modified" ? value : undefined
}
function incomplete(
  file: string,
  receipts: readonly FileChangeReceipt[],
  reason: "saved_session_flags_missing" | "unknown_resource",
): FileChange {
  return { file, openPath: file, additions: null, deletions: null, evidence: { kind: "incomplete", reason, receipts } }
}
export function savedSessionChangeGroups(raw: unknown, sessionID: string): ChangeGroup[] {
  if (!Array.isArray(raw)) return []
  const changes = raw.flatMap((item, fileIndex): FileChange[] => {
    if (!record(item) || typeof item.file !== "string" || !text(item.file)) return []
    const file = item.file
    const physicalStatus = status(item.status)
    const receipts = [{ sessionID, fileIndex }]
    const identity = { file, openPath: file, status: physicalStatus }
    if (item.comparisonKind === "binary") {
      return [{ ...identity, isText: false, additions: null, deletions: null, evidence: { kind: "complete", receipts } }]
    }
    if (
      item.comparisonKind === "text" && physicalStatus &&
      typeof item.before === "string" && typeof item.after === "string" &&
      (physicalStatus !== "added" || item.before === "") && (physicalStatus !== "deleted" || item.after === "") &&
      isChangeCount(item.additions) && isChangeCount(item.deletions)
    ) {
      return [{
        ...identity,
        isText: true,
        before: item.before,
        after: item.after,
        additions: item.additions,
        deletions: item.deletions,
        evidence: { kind: "complete", receipts },
      }]
    }
    return [{ ...incomplete(file, receipts, "saved_session_flags_missing"), status: physicalStatus }]
  })
  return changes.length
    ? [
        {
          id: `session:${sessionID}:saved`,
          sessionID,
          observationKind: "saved_session_interval",
          ...summarizeFileChanges(changes),
          changes,
        },
      ]
    : []
}
function object(value: unknown): { oid: string; bytes: number } | null | undefined {
  if (value === null) return null
  if (
    record(value) &&
    typeof value.oid === "string" &&
    /^[a-f0-9]{40,64}$/.test(value.oid) &&
    typeof value.bytes === "number" &&
    Number.isSafeInteger(value.bytes) &&
    value.bytes >= 0
  )
    return { oid: value.oid, bytes: value.bytes }
  return undefined
}
function immutableBuildIntervalSignature(group: ChangeGroup): string | undefined {
  if (!group.diffBaseRef || !group.diffHeadRef) return undefined
  const files = group.changes.map((change) => [
    change.file,
    change.status ?? null,
    change.isText ?? null,
    change.beforeObject ?? null,
    change.afterObject ?? null,
    change.additions,
    change.deletions,
    change.evidence.kind === "incomplete" ? change.evidence.reason : "complete",
  ])
  return JSON.stringify([
    group.taskID ?? null,
    group.diffBaseRef,
    group.diffHeadRef,
    group.commitRef ?? null,
    group.publishedCommitRef ?? null,
    files,
  ])
}

export function immutableBuildChangeGroups(board: Pick<TaskBoard, "buildObservations" | "sessionInvocationTopology">): ChangeGroup[] {
  if (!board || !Array.isArray(board.buildObservations))
    throw new TypeError("Invalid buildObservations collection")
  const topology = board.sessionInvocationTopology
  if (!topology || !Array.isArray(topology.nodes))
    throw new TypeError("Invalid sessionInvocationTopology.nodes")
  for (const observation of board.buildObservations) {
    if (!observation || !text(observation.id) || !text(observation.task_id) ||
        (observation.session_id !== null && !text(observation.session_id)) ||
        !Array.isArray(observation.diffs)) throw new TypeError("Invalid build observation identity or diffs")
  }
  const nodes = new Map<string, TaskBoard["sessionInvocationTopology"]["nodes"][number]>()
  for (const node of topology.nodes) {
    if (!node || !text(node.sessionID) || node.sessionID.trim() !== node.sessionID ||
        !text(node.agent) || nodes.has(node.sessionID))
      throw new TypeError("Invalid sessionInvocationTopology node identity")
    nodes.set(node.sessionID, node)
  }
  const rawGroups = board.buildObservations.flatMap((payload): ChangeGroup[] => {
    const sessionID = text(payload.session_id)
    const node = sessionID ? nodes.get(sessionID) : undefined
    const changes: FileChange[] = payload.diffs.flatMap(
      (item, fileIndex): FileChange[] => {
        if (!record(item) || !text(item.file)) throw new TypeError("Invalid build observation file")
        const file = item.file
        const receipts = [{ artifactID: payload.id, fileIndex }]
        const beforeObject = object(item.before),
          afterObject = object(item.after),
          physical = status(item.status)
        const validSides =
          physical === "added"
            ? beforeObject === null && !!afterObject
            : physical === "deleted"
              ? !!beforeObject && afterObject === null
              : physical === "modified" && !!beforeObject && !!afterObject
        if (!validSides || typeof item.is_binary !== "boolean")
          return [{ ...incomplete(file, receipts, "unknown_resource"), status: physical }]
        const isText = !item.is_binary
        if (isText && ![item.additions, item.deletions].every((count) => Number.isSafeInteger(count) && count >= 0))
          return [{ ...incomplete(file, receipts, "unknown_resource"), status: physical }]
        return [
          {
            file,
            openPath: file,
            status: physical,
            isText,
            beforeObject,
            afterObject,
            additions: isText ? item.additions : null,
            deletions: isText ? item.deletions : null,
            evidence: { kind: "complete", receipts },
          },
        ]
      },
    )
    return changes.length
      ? [
          {
            id: `artifact:${payload.id}`,
            observationKind: "immutable_build_interval",
            taskID: payload.task_id,
            artifactID: payload.id,
            sessionID,
            agentID: text(node?.agent),
            commitRef: text(payload.contribution_commit_ref),
            publishedCommitRef: text(payload.published_commit_ref),
            diffBaseRef: text(payload.diff_base_ref),
            diffHeadRef: text(payload.diff_head_ref),
            ...summarizeFileChanges(changes),
            changes,
          },
        ]
      : []
  })
  // Concurrent current_project build workers can observe the exact same immutable
  // git commit interval with byte-identical diffs. Deduplicate those exact interval
  // observations while retaining every contributing artifact receipt.
  const deduplicated: ChangeGroup[] = []
  const bySignature = new Map<string, ChangeGroup>()
  for (const group of rawGroups) {
    const signature = immutableBuildIntervalSignature(group)
    const existing = signature ? bySignature.get(signature) : undefined
    if (!existing) {
      deduplicated.push(group)
      if (signature) bySignature.set(signature, group)
      continue
    }
    for (let index = 0; index < existing.changes.length; index += 1) {
      const target = existing.changes[index]
      const incoming = group.changes[index]
      if (!target || !incoming) continue
      const receipts = [...target.evidence.receipts, ...incoming.evidence.receipts]
      const uniqueReceipts = [...new Map(receipts.map((receipt) => [JSON.stringify(receipt), receipt])).values()]
      target.evidence =
        target.evidence.kind === "complete"
          ? { kind: "complete", receipts: uniqueReceipts }
          : { kind: "incomplete", reason: target.evidence.reason, receipts: uniqueReceipts }
    }
  }
  return deduplicated
}
export function currentChangeGroups(): ChangeGroup[] {
  const board = boardStore.board
  if (!board) return []
  return board.kind === "session"
    ? savedSessionChangeGroups(board.changes, board.sessionID)
    : immutableBuildChangeGroups(board)
}
export function hasDiffBody(change: FileChange | null | undefined): boolean {
  return (
    !!change &&
    change.evidence.kind === "complete" &&
    typeof change.before === "string" &&
    typeof change.after === "string"
  )
}
export function isKnownTextDiff(change: FileChange | null | undefined): boolean {
  return change?.evidence.kind === "complete" && change.isText === true
}
class DiffSelectionError extends Error {
  constructor(readonly reason: "ambiguous_group" | "ambiguous_path") {
    super(`Observed diff selection is ambiguous: ${reason}`)
    this.name = "DiffSelectionError"
  }
}
export async function resolveDiff(
  target: DiffTarget,
  groups: readonly ChangeGroup[] = currentChangeGroups(),
  options?: { authority?: ApiAuthority; signal?: AbortSignal },
): Promise<FileChange | null> {
  options?.signal?.throwIfAborted()
  const matching = groups.filter((group) =>
    target.groupID
      ? group.id === target.groupID
      : target.sessionID
        ? group.sessionID === target.sessionID
        : target.agentID
          ? group.agentID === target.agentID
          : group.changes.some((change) => change.file === target.filePath),
  )
  if (matching.length > 1) throw new DiffSelectionError("ambiguous_group")
  const group = matching[0]
  const matches = group?.changes.filter((change) => change.file === target.filePath) ?? []
  if (matches.length > 1) throw new DiffSelectionError("ambiguous_path")
  const change = matches[0] ?? null
  if (!change || change.evidence.kind === "incomplete" || hasDiffBody(change) || change.afterAttachment || change.excerpt) return change
  if (group?.observationKind === "tool_interval" && change.evidence.receipts.length === 1) {
    const receipt = change.evidence.receipts[0]
    if ("partID" in receipt && receipt.directory && receipt.deferredState) {
      const authority = options?.authority ?? captureApiAuthority()
      assertApiAuthorityCurrent(authority)
      const loaded = await readToolPart({
        ...receipt,
        integrity: receipt.deferredState,
        signal: options?.signal,
        directory: receipt.directory,
        authority,
      })
      options?.signal?.throwIfAborted()
      assertApiAuthorityCurrent(authority)
      const original = toolFileChangesFromState(loaded.state, receipt.directory, {
        sessionID: receipt.sessionID,
        messageID: receipt.messageID,
        partID: receipt.partID,
      }).find((candidate) =>
        candidate.evidence.receipts.some((source) => "partID" in source && source.fileIndex === receipt.fileIndex),
      )
      if (
        !original ||
        original.file !== change.file ||
        original.status !== change.status ||
        original.isText !== change.isText ||
        original.additions !== change.additions ||
        original.deletions !== change.deletions
      ) {
        throw new Error(`Tool comparison ${receipt.partID} differs from its recorded observation`)
      }
      return original
    }
  }
  if (change.isText !== true) return change
  if (
    group?.observationKind !== "immutable_build_interval" ||
    !group.artifactID ||
    !group.taskID ||
    change.beforeObject === undefined ||
    change.afterObject === undefined
  )
    return {
      file: change.file,
      openPath: change.openPath,
      previousPath: change.previousPath,
      status: change.status,
      additions: null,
      deletions: null,
      evidence: { kind: "incomplete", reason: "unknown_resource", receipts: change.evidence.receipts },
    }
  const authority = options?.authority ?? captureApiAuthority()
  assertApiAuthorityCurrent(authority)
  const directory = taskOwningDirectory(group.taskID)
  const [before, after] = await Promise.all(
    ["before", "after"].map((side) =>
      readObservedTextSide({
        taskID: group.taskID!,
        artifactID: group.artifactID!,
        file: change.file,
        side: side as "before" | "after",
        object: (side === "before" ? change.beforeObject : change.afterObject)!,
        authority,
        directory,
        signal: options?.signal,
      }),
    ),
  )
  options?.signal?.throwIfAborted()
  assertApiAuthorityCurrent(authority)
  return { ...change, before, after }
}
/** One original producer comparison, independent of any combined interval. */
export async function readRecordedToolComparison(
  receipt: Extract<FileChangeReceipt, { partID: string }> & { directory: string; fileIndex: number; signal?: AbortSignal },
): Promise<FileChange> {
  const authority = captureApiAuthority()
  const loaded = await readToolPart({ ...receipt, authority, integrity: receipt.deferredState })
  const original = toolFileChangesFromState(loaded.state, receipt.directory, receipt).find((candidate) =>
    candidate.evidence.receipts.some((source) => "partID" in source && source.fileIndex === receipt.fileIndex),
  )
  if (!original) throw new Error(`Recorded Tool comparison ${receipt.partID}:${receipt.fileIndex} is unavailable`)
  return original
}
async function readObservedTextSide(input: {
  taskID: string
  artifactID: string
  file: string
  side: "before" | "after"
  object: { oid: string; bytes: number } | null
  authority: ApiAuthority
  directory: string
  signal?: AbortSignal
}): Promise<string> {
  if (input.object === null) return ""
  const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true })
  const textChunks: string[] = []
  let offset = 0
  while (offset < input.object.bytes) {
    input.signal?.throwIfAborted()
    const length = Math.min(BUILD_OBSERVATION_CONTENT_CHUNK_BYTES, input.object.bytes - offset)
    const query = new URLSearchParams({
      file: input.file,
      side: input.side,
      offset: String(offset),
      length: String(length),
    })
    const path = taskScopedPath(
      input.taskID,
      input.directory,
      `/build-observation/${encodeURIComponent(input.artifactID)}/content?${query.toString()}`,
    )
    const method = "GET" as const
    const response = await apiRequest<Uint8Array>(path, {
      method,
      responseKind: "binary",
      authority: input.authority,
      signal: input.signal,
    })
    if (!response.ok) throw new ApiError(response.status, path, response.body, response.headers, method)
    const bytes = response.body
    textChunks.push(decoder.decode(bytes, { stream: offset + bytes.byteLength < input.object.bytes }))
    offset += bytes.byteLength
    if (bytes.byteLength !== length) {
      throw new Error(
        `Build observation ${input.artifactID} returned ${bytes.byteLength} bytes for requested ${length}-byte range`,
      )
    }
  }
  return textChunks.join("")
}

export type VcsDiffMode = NonNullable<NonNullable<VcsDiffData["query"]>["mode"]>
export type GitScope = Extract<VcsDiffMode, "staged" | "unstaged">
export interface GitReviewActions {
  busy: boolean
  index: (scope: GitScope, input: VcsStageData["body"]) => void
  discard: (file: ReviewedFile) => void
  resolveConflict: (file: ReviewedFile) => void
}

export type VcsFileDiffEntry = VcsDiffResponse[number]

const combinedHeader = /^@@@ -\d+(?:,\d+)? -\d+(?:,\d+)? \+\d+(?:,\d+)? @@@/m

/** Compare the first parent (ours) to the result for two-parent Git conflicts. */
export function reconstructUnifiedPatchSides(patch: string): { before: string; after: string } | null {
  if (!patch) return null
  const rawLines = patch.split(/\r?\n/)
  const beforeLines: string[] = []
  const afterLines: string[] = []
  let columns = 0
  let beforeNoNewline = false
  let afterNoNewline = false
  let lastSide: "context" | "del" | "add" | null = null

  for (let i = 0; i < rawLines.length; i++) {
    const line = rawLines[i]!
    if (line.startsWith("@@ ") || combinedHeader.test(line)) {
      columns = line.startsWith("@@@") ? 2 : 1
      lastSide = null
      continue
    }
    if (!columns) continue
    if (line === "\\ No newline at end of file") {
      if (lastSide === "del") beforeNoNewline = true
      else if (lastSide === "add") afterNoNewline = true
      else if (lastSide === "context") {
        beforeNoNewline = true
        afterNoNewline = true
      }
      continue
    }
    if (line === "" && i === rawLines.length - 1) continue
    const prefix = line.slice(0, columns)
    // A deletion has no result line. A space beside '-' belongs only to the other parent.
    if (columns === 2 && prefix === " -") {
      lastSide = null
      continue
    }
    const marker = prefix[0]
    const body = line.slice(columns)
    if (marker === " ") {
      beforeLines.push(body)
      afterLines.push(body)
      lastSide = "context"
    } else if (marker === "-") {
      beforeLines.push(body)
      lastSide = "del"
    } else if (marker === "+") {
      afterLines.push(body)
      lastSide = "add"
    }
  }
  if (!columns) return null
  const format = (lines: string[], noNewline: boolean) =>
    lines.length === 0 ? "" : lines.join("\n") + (noNewline ? "" : "\n")
  return {
    before: format(beforeLines, beforeNoNewline),
    after: format(afterLines, afterNoNewline),
  }
}

export function vcsDiffToChangeGroups(
  entries: readonly VcsFileDiffEntry[],
  mode: VcsDiffMode,
  directory: string,
): ChangeGroup[] {
  const gitScope = mode === "staged" || mode === "unstaged" ? mode : undefined
  if (!entries.length && !gitScope) return []
  const observationKind = mode === "branch" ? "vcs_branch" : "vcs_working_tree"
  const changes: FileChange[] = entries.map((entry, index) => {
    const receipts: readonly FileChangeReceipt[] = [{ sessionID: `vcs:${mode}:${directory}`, fileIndex: index }]
    const resolvedStatus = entry.status ?? "modified"
    if (entry.patchTruncated) {
      return {
        file: entry.file,
        openPath: entry.file,
        status: entry.status,
        additions: entry.additions,
        deletions: entry.deletions,
        isText: true,
        evidence: { kind: "incomplete", reason: "excerpt", receipts },
      }
    }
    const sides = entry.patch ? reconstructUnifiedPatchSides(entry.patch) : null
    if (sides) {
      return {
        file: entry.file,
        // Combined patches are readable comparisons, not stageable unified hunks.
        gitPatch: gitScope && entry.patch && !combinedHeader.test(entry.patch) ? entry.patch : undefined,
        openPath: entry.file,
        status: resolvedStatus,
        isText: true,
        before: sides.before,
        after: sides.after,
        additions: entry.additions,
        deletions: entry.deletions,
        evidence: { kind: "complete", receipts },
      }
    }
    // 0-byte empty added/deleted text files emit a non-binary diff header with no @@ hunk.
    if (entry.patch !== undefined && entry.additions === 0 && entry.deletions === 0) {
      return {
        file: entry.file,
        openPath: entry.file,
        status: resolvedStatus,
        isText: true,
        before: "",
        after: "",
        additions: 0,
        deletions: 0,
        evidence: { kind: "complete", receipts },
      }
    }
    return {
      file: entry.file,
      openPath: entry.file,
      status: entry.status,
      isText: false,
      additions: null,
      deletions: null,
      evidence: { kind: "complete", receipts },
    }
  })

  return [
    {
      id: `vcs:${mode}:${directory}`,
      observationKind,
      gitScope,
      ...summarizeFileChanges(changes),
      changes,
    },
  ]
}

interface VcsDiffRead {
  directory: string
  mode: VcsDiffMode
  authority?: ApiAuthority
  signal?: AbortSignal
}

/** The immutable comparison endpoint exposes first-parent statistics, not working-tree patches. */
export async function loadCommitReview(directory: string, revision: string, signal: AbortSignal) {
  const authority = captureApiAuthority()
  const query = new URLSearchParams({ kind: "commit", revision })
  const comparison = await apiJson<VcsReviewResponse>(projectScopedPath(`vcs/review?${query}`, directory), {
    authority, signal,
  })
  signal.throwIfAborted()
  assertApiAuthorityCurrent(authority)
  if (comparison.head !== revision) throw new Error("Git returned a different commit than the selected revision")
  return comparison
}

async function readVcsDiff(input: VcsDiffRead, context?: number): Promise<VcsDiffResponse> {
  const directory = input.directory.trim()
  if (!directory) return []
  const basePath = projectScopedPath("vcs/diff", directory)
  const params = new URLSearchParams({ mode: input.mode })
  if (context !== undefined) params.set("context", String(context))
  return apiJson<VcsDiffResponse>(`${basePath}${basePath.includes("?") ? "&" : "?"}${params}`, {
    authority: input.authority ?? captureApiAuthority(),
    signal: input.signal,
  })
}

export async function loadHistoricalFileSides(input: VcsDiffRead & { mode: GitScope; file: string }) {
  const entries = await readVcsDiff(input, 100_000_000)
  const entry = entries.find(item => item.file === input.file)
  return entry?.patch && !entry.patchTruncated ? reconstructUnifiedPatchSides(entry.patch) : null
}

export async function loadVcsDiffChangeGroups(input: VcsDiffRead): Promise<ChangeGroup[]> {
  const directory = input.directory.trim()
  if (!directory) return []
  return vcsDiffToChangeGroups(await readVcsDiff(input), input.mode, directory)
}
