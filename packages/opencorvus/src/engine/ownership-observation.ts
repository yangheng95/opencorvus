/** Filesystem ownership evidence for task worktrees. */

import fs from "fs/promises"
import { observeRuntimeProcessOccurrence } from "@/runtime/process-occurrence"
import path from "path"
import z from "zod"
import { NamedError } from "@opencorvus-ai/util/error"
import { ProjectRuntimePaths } from "@/project/runtime-paths"
import { Filesystem } from "@/util/filesystem"
import { Identifier } from "@/id/id"

export const MARKER_SUFFIX = ".ownership.json"

export const ObservationError = NamedError.create(
  "WorktreeOwnershipObservationError",
  z.object({
    operation: z.string(),
    code: z.string(),
    scope: z.string(),
    message: z.string(),
  }),
)

export interface Marker {
  taskID: string
  sessionID: string
  cwd: string
  ownerPid: number
  /** The owner's process-instance fingerprint. A PID alone is reused by the
   *  operating system, so a marker identified only by its number keeps a
   *  dead owner "alive" and its worktree unreleasable forever. Absent only
   *  for markers written before this fact existed, or on a platform that
   *  cannot fingerprint a process. */
  ownerProcessInstanceID?: string
  createdAt: number
  kind: "worktree"
}

export type ObservationIssue = {
  status: "invalid" | "unobservable"
  error: InstanceType<typeof ObservationError>
}

export type SnapshotIntegrity =
  | { status: "complete" }
  | { status: "invalid" | "unobservable"; errors: InstanceType<typeof ObservationError>[] }

export type SnapshotEntry =
  | { status: "valid"; markerPath: string; marker: Marker }
  | {
      status: "invalid"
      markerPath: string
      taskID?: string
      sessionID?: string
      reason: string
    }

export type Snapshot = { entries: SnapshotEntry[]; issues: ObservationIssue[]; integrity: SnapshotIntegrity }

export interface OrphanEntry {
  taskID?: string
  sessionID?: string
  worktreeDir?: string
  reason: "owner-process-dead" | "target-missing" | "marker-invalid"
}

export type ReleaseReceipt = {
  released: Array<{ taskID: string; sessionID: string; worktreeDir: string }>
  integrity: SnapshotIntegrity
}

export type PidObservation =
  | { status: "alive" }
  | { status: "dead" }
  | { status: "unobservable"; cause: unknown }

export type ObservationDiagnostic = {
  diagnosticPath: string
}

export type ObservationFailure = InstanceType<typeof ObservationError> & ObservationDiagnostic

export function errno(error: unknown): string {
  if (error && typeof error === "object" && "code" in error && typeof error.code === "string") return error.code
  return "UNKNOWN"
}

export function observationError(input: {
  operation: string
  code: string
  scope?: string
  diagnosticPath: string
  cause?: unknown
  message?: string
}): ObservationFailure {
  const error = new ObservationError(
    {
      operation: input.operation,
      code: input.code,
      scope: input.scope ?? "worktree-ownership",
      message: input.message ?? "Worktree ownership could not be observed safely",
    },
    input.cause === undefined ? undefined : { cause: input.cause },
  ) as ObservationFailure
  error.diagnosticPath = path.resolve(input.diagnosticPath)
  return error
}

export function observationFailure(input: {
  operation: string
  code: string
  scope?: string
  diagnosticPath: string
  cause?: unknown
  message?: string
}): ObservationFailure {
  return observationError(input)
}

function invalidIntegrity(input: {
  operation: string
  diagnosticPath: string
  reason: string
}): ObservationIssue {
  return {
    status: "invalid",
    error: observationError({
      operation: input.operation,
      code: "INVALID_AUTHORITY",
      diagnosticPath: input.diagnosticPath,
      message: "Worktree ownership authority is invalid",
      cause: new Error(input.reason),
    }),
  }
}

export function unobservableIntegrity(input: {
  operation: string
  diagnosticPath: string
  cause: unknown
}): ObservationIssue {
  return {
    status: "unobservable",
    error: observationError({
      operation: input.operation,
      code: errno(input.cause),
      diagnosticPath: input.diagnosticPath,
      cause: input.cause,
    }),
  }
}

export function worktreeMarkerDir(primaryWorktreeDir: string, marker: Pick<Marker, "taskID" | "sessionID">): string {
  return ProjectRuntimePaths.ownershipPaths(primaryWorktreeDir, marker.taskID, marker.sessionID).worktreeMarkerDir
}

function sanitizeFilename(input: string): string {
  return input
    .replace(/[^a-zA-Z0-9_-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 120)
}

export function workerMarkerFilename(worktreeDir: string, sessionID: string): string {
  const base = sanitizeFilename(path.basename(worktreeDir))
  let hash = 0
  for (let i = 0; i < worktreeDir.length; i++) hash = (hash * 31 + worktreeDir.charCodeAt(i)) | 0
  const suffix = (hash >>> 0).toString(16).padStart(8, "0").slice(-8)
  return `${base || "worktree"}-${suffix}-${Identifier.directoryKey(sessionID)}${MARKER_SUFFIX}`
}

export function observePid(pid: number, probe: (pid: number) => void = (value) => process.kill(value, 0)): PidObservation {
  if (!Number.isInteger(pid) || pid <= 0) {
    return { status: "unobservable", cause: new Error(`Invalid ownership PID: ${pid}`) }
  }
  try {
    probe(pid)
    return { status: "alive" }
  } catch (error) {
    const code = errno(error)
    if (code === "EPERM") return { status: "alive" }
    if (code === "ESRCH") return { status: "dead" }
    return { status: "unobservable", cause: error }
  }
}

/**
 * Observe the owner OCCURRENCE a marker names.
 *
 * A process number is not an identity: once the owner dies and the operating
 * system hands its number to something unrelated, a number-only probe answers
 * "alive" forever and the worktree it guards can never be released. When the
 * marker carries the owner's fingerprint, a mismatch is as terminal as an
 * exit. A marker without one — written before this fact existed, or on a
 * platform that cannot fingerprint — keeps the weaker number-only answer
 * rather than a fabricated identity.
 */
export function observeOwner(
  marker: { ownerPid: number; ownerProcessInstanceID?: string },
  probe?: (pid: number) => void,
): PidObservation {
  if (!marker.ownerProcessInstanceID) return observePid(marker.ownerPid, probe)
  const observation = observeRuntimeProcessOccurrence({
    pid: marker.ownerPid,
    processInstanceID: marker.ownerProcessInstanceID,
    occurrenceID: "",
  })
  if (observation === "exact_live") return { status: "alive" }
  if (observation === "dead_or_reused") return { status: "dead" }
  return observePid(marker.ownerPid, probe)
}

export async function writeMarker(filePath: string, marker: Marker): Promise<void> {
  await fs.mkdir(path.dirname(filePath), { recursive: true })
  await Filesystem.writeAtomic(filePath, JSON.stringify(marker, null, 2) + "\n", 0o600)
}

export async function deleteMarker(filePath: string): Promise<void> {
  await fs.rm(filePath, { force: true })
}

async function readDirectory(
  directory: string,
  operation: string,
  root: boolean,
): Promise<{ entries?: import("fs").Dirent[]; issue?: ObservationIssue }> {
  try {
    return { entries: await fs.readdir(directory, { withFileTypes: true }) }
  } catch (error) {
    if (root && errno(error) === "ENOENT") return { entries: [] }
    return { issue: unobservableIntegrity({ operation, diagnosticPath: directory, cause: error }) }
  }
}

function exactDirectory(entries: import("fs").Dirent[], name: string, directory: string): ObservationIssue | undefined {
  const entry = entries.find((candidate) => candidate.name === name)
  if (!entry) return
  if (entry.isDirectory() && !entry.isSymbolicLink()) return
  return invalidIntegrity({
    operation: "scan-authority",
    diagnosticPath: path.join(directory, name),
    reason: `${name} is not a canonical directory`,
  })
}

export function snapshotIntegrity(issues: ObservationIssue[]): SnapshotIntegrity {
  if (issues.length === 0) return { status: "complete" }
  const status = issues.some((issue) => issue.status === "unobservable") ? "unobservable" : "invalid"
  return { status, errors: issues.map((issue) => issue.error) }
}

export function parseMarker(
  raw: string,
  markerPath: string,
  taskID: string,
  sessionID: string,
): { marker?: Marker; reason?: string } {
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch (error) {
    return { reason: `invalid JSON: ${error instanceof Error ? error.message : String(error)}` }
  }
  if (!parsed || typeof parsed !== "object") return { reason: "marker is not an object" }
  const marker = parsed as Partial<Marker>
  if (!Identifier.isCanonical("task", marker.taskID ?? "")) return { reason: "invalid task identity" }
  if (!Identifier.isCanonical("session", marker.sessionID ?? "")) return { reason: "invalid session identity" }
  if (marker.taskID !== taskID || marker.sessionID !== sessionID) return { reason: "path/content identity mismatch" }
  if (typeof marker.cwd !== "string" || !path.isAbsolute(marker.cwd)) return { reason: "cwd is not absolute" }
  if (!Number.isInteger(marker.ownerPid) || marker.ownerPid! <= 0) return { reason: "ownerPid is not positive" }
  if (!Number.isFinite(marker.createdAt) || marker.createdAt! < 0) return { reason: "createdAt is invalid" }
  if (marker.kind !== "worktree") return { reason: "kind is invalid" }
  return { marker: marker as Marker }
}

export async function ownershipSnapshot(primaryWorktreeDir: string): Promise<Snapshot> {
  const entries: SnapshotEntry[] = []
  const issues: ObservationIssue[] = []
  const tasksRoot = ProjectRuntimePaths.taskCollectionRoot(primaryWorktreeDir)
  const tasks = await readDirectory(tasksRoot, "list-tasks", true)
  if (tasks.issue) issues.push(tasks.issue)
  if (!tasks.entries) return { entries, issues, integrity: snapshotIntegrity(issues) }
  for (const taskEntry of tasks.entries!) {
    if (!Identifier.isCanonical("task", taskEntry.name)) continue
    if (!taskEntry.isDirectory() || taskEntry.isSymbolicLink()) {
      issues.push(
        invalidIntegrity({
          operation: "scan-task-authority",
          diagnosticPath: path.join(tasksRoot, taskEntry.name),
          reason: "canonical Task authority is not a regular directory",
        }),
      )
      continue
    }
    const taskRoot = path.join(tasksRoot, taskEntry.name)
    const taskChildren = await readDirectory(taskRoot, "list-task", false)
    if (taskChildren.issue) issues.push(taskChildren.issue)
    if (!taskChildren.entries) continue
    const sessionsIntegrity = exactDirectory(taskChildren.entries!, "sessions", taskRoot)
    if (sessionsIntegrity) {
      issues.push(sessionsIntegrity)
      continue
    }
    if (!taskChildren.entries!.some((entry) => entry.name === "sessions")) continue
    const sessionsRoot = path.join(taskRoot, "sessions")
    const sessions = await readDirectory(sessionsRoot, "list-sessions", false)
    if (sessions.issue) issues.push(sessions.issue)
    if (!sessions.entries) continue
    for (const sessionEntry of sessions.entries!) {
      if (!Identifier.isCanonical("session", sessionEntry.name)) continue
      if (!sessionEntry.isDirectory() || sessionEntry.isSymbolicLink()) {
        issues.push(
          invalidIntegrity({
            operation: "scan-session-authority",
            diagnosticPath: path.join(sessionsRoot, sessionEntry.name),
            reason: "canonical Session authority is not a regular directory",
          }),
        )
        continue
      }
      const sessionRoot = path.join(sessionsRoot, sessionEntry.name)
      const sessionChildren = await readDirectory(sessionRoot, "list-session", false)
      if (sessionChildren.issue) issues.push(sessionChildren.issue)
      if (!sessionChildren.entries) continue
      const ownershipIntegrity = exactDirectory(sessionChildren.entries!, "ownership", sessionRoot)
      if (ownershipIntegrity) {
        issues.push(ownershipIntegrity)
        continue
      }
      if (!sessionChildren.entries!.some((entry) => entry.name === "ownership")) continue
      const ownershipDir = path.join(sessionRoot, "ownership")
      const ownershipChildren = await readDirectory(ownershipDir, "list-ownership", false)
      if (ownershipChildren.issue) issues.push(ownershipChildren.issue)
      if (!ownershipChildren.entries) continue
      const worktreesIntegrity = exactDirectory(ownershipChildren.entries!, "worktrees", ownershipDir)
      if (worktreesIntegrity) {
        issues.push(worktreesIntegrity)
        continue
      }
      if (!ownershipChildren.entries!.some((entry) => entry.name === "worktrees")) continue
      const worktreesDir = path.join(ownershipDir, "worktrees")
      const markers = await readDirectory(worktreesDir, "list-worktree-markers", false)
      if (markers.issue) issues.push(markers.issue)
      if (!markers.entries) continue
      for (const markerEntry of markers.entries!) {
        if (!markerEntry.name.endsWith(MARKER_SUFFIX)) continue
        const markerPath = path.join(worktreesDir, markerEntry.name)
        if (!markerEntry.isFile() || markerEntry.isSymbolicLink()) {
          const reason = "ownership marker is not a regular file"
          entries.push({
            status: "invalid",
            markerPath,
            taskID: taskEntry.name,
            sessionID: sessionEntry.name,
            reason,
          })
          issues.push(invalidIntegrity({ operation: "scan-marker-authority", diagnosticPath: markerPath, reason }))
          continue
        }
        let raw: string
        try {
          raw = await fs.readFile(markerPath, "utf8")
        } catch (error) {
          issues.push(unobservableIntegrity({ operation: "read-marker", diagnosticPath: markerPath, cause: error }))
          continue
        }
        const parsed = parseMarker(raw, markerPath, taskEntry.name, sessionEntry.name)
        if (!parsed.marker) {
          entries.push({
            status: "invalid",
            markerPath,
            taskID: taskEntry.name,
            sessionID: sessionEntry.name,
            reason: parsed.reason ?? "invalid marker",
          })
          issues.push(
            invalidIntegrity({
              operation: "parse-marker",
              diagnosticPath: markerPath,
              reason: parsed.reason ?? "invalid marker",
            }),
          )
          continue
        }
        entries.push({ status: "valid", markerPath, marker: parsed.marker })
      }
    }
  }
  return { entries, issues, integrity: snapshotIntegrity(issues) }
}
