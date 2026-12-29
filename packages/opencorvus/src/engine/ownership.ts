/** Filesystem ownership evidence for task worktrees. */

import fs from "fs/promises"
import { lstatSync, readdirSync, readFileSync } from "node:fs"
import { ProjectGitLock } from "@/worktree/git-lock"
import { currentRuntimeProcessOccurrence, observedProcessOccurrence } from "@/runtime/process-occurrence"
import path from "path"
import { ProjectRuntimePaths } from "@/project/runtime-paths"
import { Filesystem } from "@/util/filesystem"
import { Identifier } from "@/id/id"

import * as observation from "./ownership-observation"
const { MARKER_SUFFIX, errno, observationError, unobservableIntegrity, worktreeMarkerDir, workerMarkerFilename, writeMarker, deleteMarker, snapshotIntegrity, parseMarker, ownershipSnapshot } = observation

export namespace Ownership {
  export type Marker = observation.Marker
  export type ObservationIssue = observation.ObservationIssue
  export type SnapshotIntegrity = observation.SnapshotIntegrity
  export type SnapshotEntry = observation.SnapshotEntry
  export type Snapshot = observation.Snapshot
  export type OrphanEntry = observation.OrphanEntry
  export type ReleaseReceipt = observation.ReleaseReceipt
  export type PidObservation = observation.PidObservation
  export type ObservationDiagnostic = observation.ObservationDiagnostic
  export type ObservationFailure = observation.ObservationFailure
  export const { observeOwner, observePid, observationFailure } = observation

  export type StrictIdentity = { status: "present" | "missing"; key: string; requested: string }

  async function strictIdentity(target: string, operation: string): Promise<StrictIdentity> {
    const requested = path.resolve(target)
    let present = true
    try {
      await fs.lstat(requested)
    } catch (error) {
      if (errno(error) !== "ENOENT") {
        throw observationError({ operation, code: errno(error), diagnosticPath: requested, cause: error })
      }
      present = false
    }
    if (present) {
      try {
        const real = path.normalize(await fs.realpath(requested))
        return { status: "present", key: process.platform === "win32" ? real.toLowerCase() : real, requested }
      } catch (error) {
        throw observationError({ operation, code: errno(error), diagnosticPath: requested, cause: error })
      }
    }
    const missingSegments: string[] = [path.basename(requested)]
    let cursor = path.dirname(requested)
    while (true) {
      try {
        const realAncestor = path.normalize(await fs.realpath(cursor))
        const key = path.join(realAncestor, ...missingSegments)
        return { status: "missing", key: process.platform === "win32" ? key.toLowerCase() : key, requested }
      } catch (error) {
        if (errno(error) === "ENOENT") {
          const parent = path.dirname(cursor)
          if (parent !== cursor) {
            missingSegments.unshift(path.basename(cursor))
            cursor = parent
            continue
          }
        }
        throw observationError({ operation, code: errno(error), diagnosticPath: requested, cause: error })
      }
    }
  }

  async function sameWorktree(left: string, right: string, operation: string): Promise<boolean> {
    const [a, b] = await Promise.all([strictIdentity(left, operation), strictIdentity(right, operation)])
    // A present directory and an absent path cannot be the same physical
    // worktree at observation time, so status divergence answers the
    // comparison; treating it as an observation failure would let one stale
    // owner marker fail every release and proof in the project.
    if (a.status !== b.status) return false
    return a.key === b.key
  }

  async function releaseFromSnapshot(
    snapshot: Snapshot,
    predicate: (marker: Marker) => boolean | Promise<boolean>,
  ): Promise<ReleaseReceipt> {
    const released: ReleaseReceipt["released"] = []
    const failures: ObservationIssue[] = []
    for (const entry of snapshot.entries) {
      if (entry.status !== "valid") continue
      let matches = false
      try {
        matches = await predicate(entry.marker)
      } catch (error) {
        if (Worktree.ObservationError.isInstance(error)) {
          snapshot.issues.push({ status: "unobservable", error })
          snapshot.integrity = snapshotIntegrity(snapshot.issues)
          continue
        }
        throw error
      }
      if (!matches) continue
      try {
        await deleteMarker(entry.markerPath)
        released.push({
          taskID: entry.marker.taskID,
          sessionID: entry.marker.sessionID,
          worktreeDir: entry.marker.cwd,
        })
      } catch (error) {
        failures.push(
          unobservableIntegrity({ operation: "release-observed-owner", diagnosticPath: entry.markerPath, cause: error }),
        )
      }
    }
    return { released, integrity: snapshotIntegrity([...snapshot.issues, ...failures]) }
  }

  export namespace Worktree {
    export const ObservationError = observation.ObservationError

    export interface RecordInput {
      primaryWorktreeDir: string
      worktreeDir: string
      taskID: string
      sessionID: string
      ownerPid?: number
      ownerProcessInstanceID?: string
      now?: number
    }

    export async function record(input: RecordInput): Promise<string> {
      const marker: Marker = {
        taskID: input.taskID,
        sessionID: input.sessionID,
        cwd: path.resolve(input.worktreeDir),
        ownerPid: input.ownerPid ?? process.pid,
        ownerProcessInstanceID:
          input.ownerProcessInstanceID ??
          (input.ownerPid === undefined || input.ownerPid === process.pid
            ? currentRuntimeProcessOccurrence().processInstanceID
            : observedProcessOccurrence(input.ownerPid)?.processInstanceID),
        createdAt: input.now ?? Date.now(),
        kind: "worktree",
      }
      const parsed = parseMarker(JSON.stringify(marker), "record", marker.taskID, marker.sessionID)
      if (!parsed.marker) throw new Error(`Invalid worktree ownership marker: ${parsed.reason}`)
      const filePath = path.join(
        worktreeMarkerDir(input.primaryWorktreeDir, marker),
        workerMarkerFilename(marker.cwd, input.sessionID),
      )
      await writeMarker(filePath, marker)
      return filePath
    }

    export async function snapshot(primaryWorktreeDir: string): Promise<Snapshot> {
      return ownershipSnapshot(primaryWorktreeDir)
    }

    export async function observeIdentity(target: string, operation: string): Promise<StrictIdentity> {
      return strictIdentity(target, operation)
    }

    export async function compareIdentity(
      left: StrictIdentity,
      rightPath: string,
      operation: string,
    ): Promise<"same" | "different"> {
      const right = await strictIdentity(rightPath, operation)
      // Status divergence is a difference, not an uncertainty: a candidate
      // path that vanished (or appeared) since the left identity was captured
      // is not the same living worktree, and a fatal error here would block
      // an unrelated removal on any stale registration.
      if (left.status !== right.status) return "different"
      return left.key === right.key ? "same" : "different"
    }

    export async function list(primaryWorktreeDir: string): Promise<Snapshot> {
      return ownershipSnapshot(primaryWorktreeDir)
    }

    export function requireCompleteRelease(receipt: ReleaseReceipt): ReleaseReceipt {
      if (receipt.integrity.status === "complete") return receipt
      if (receipt.integrity.errors.length === 1) throw receipt.integrity.errors[0]
      throw new AggregateError(receipt.integrity.errors, "Worktree ownership release was only partially observed")
    }

    export async function releaseOwner(input: {
      primaryWorktreeDir: string
      worktreeDir: string
      taskID: string
      sessionID: string
    }): Promise<ReleaseReceipt> {
      const snapshot = await ownershipSnapshot(input.primaryWorktreeDir)
      return releaseFromSnapshot(
        snapshot,
        async (marker) =>
          marker.taskID === input.taskID &&
          marker.sessionID === input.sessionID &&
          (await sameWorktree(marker.cwd, input.worktreeDir, "compare-release-owner")),
      )
    }

    export async function releaseSessionOwner(input: {
      primaryWorktreeDir: string
      worktreeDir: string
      sessionID: string
    }): Promise<ReleaseReceipt> {
      const snapshot = await ownershipSnapshot(input.primaryWorktreeDir)
      return releaseFromSnapshot(
        snapshot,
        async (marker) =>
          marker.sessionID === input.sessionID &&
          (await sameWorktree(marker.cwd, input.worktreeDir, "compare-release-session-owner")),
      )
    }

    // Capture under the settlement writer, before a later input can reuse the
    // same Session and path. Atomic marker replacement changes file identity
    // even when both owners have the same PID and millisecond timestamp.
    export function captureTaskRelease(input: { taskID: string; primaryWorktreeDir: string; projectID: string }) {
      const captured = new Map<string, {
        dev: bigint; ino: bigint; birthtimeNs: bigint; contents: string; directories: string[]
      }>()
      const directory = (name: string) => {
        const stat = lstatSync(name, { throwIfNoEntry: false })
        if (!stat) return false
        if (!stat.isDirectory() || stat.isSymbolicLink()) throw new Error(`Invalid ownership directory ${name}`)
        return true
      }
      try {
        const root = ProjectRuntimePaths.taskRoot(input.primaryWorktreeDir, input.taskID)
        const sessions = path.join(root, "sessions")
        if (directory(root) && directory(sessions)) {
          for (const sessionID of readdirSync(sessions)) {
            if (!Identifier.isCanonical("session", sessionID)) continue
            const session = path.join(sessions, sessionID)
            const markers = worktreeMarkerDir(input.primaryWorktreeDir, { taskID: input.taskID, sessionID })
            if (!directory(session) || !directory(path.dirname(markers)) || !directory(markers)) continue
            for (const name of readdirSync(markers)) {
              if (!name.endsWith(MARKER_SUFFIX)) continue
              const file = path.join(markers, name)
              const stat = lstatSync(file, { bigint: true })
              if (!stat.isFile()) throw new Error(`Invalid ownership file ${file}`)
              const contents = readFileSync(file, "utf8")
              const parsed = parseMarker(contents, file, input.taskID, sessionID)
              if (!parsed.marker) throw new Error(`Invalid owner ${file}: ${parsed.reason}`)
              captured.set(file, {
                dev: stat.dev, ino: stat.ino, birthtimeNs: stat.birthtimeNs, contents,
                directories: [root, sessions, session, path.dirname(markers), markers],
              })
            }
          }
        }
      } catch (error) {
        // A release failure must be visible without rolling back a settled stop.
        return async () => { throw error }
      }
      return async () => {
        if (!captured.size) return
        await ProjectGitLock.withLease(input, async (lease) => {
          const failures: unknown[] = []
          for (const [file, expected] of captured) {
            try {
              lease.assertOwned()
              if (!expected.directories.every(directory)) continue
              const current = lstatSync(file, { bigint: true, throwIfNoEntry: false })
              if (!current || current.dev !== expected.dev || current.ino !== expected.ino ||
                  current.birthtimeNs !== expected.birthtimeNs || !current.isFile()) continue
              if (readFileSync(file, "utf8") !== expected.contents) continue
              await deleteMarker(file)
            } catch (error) {
              failures.push(error)
            }
          }
          if (failures.length) throw new AggregateError(failures, `Failed to release Task ${input.taskID} worktree owners`)
        })
      }
    }

    export async function releaseTaskOwners(input: {
      primaryWorktreeDir: string
      taskID: string
    }): Promise<ReleaseReceipt> {
      const snapshot = await ownershipSnapshot(input.primaryWorktreeDir)
      return releaseFromSnapshot(snapshot, (marker) => marker.taskID === input.taskID)
    }

    export type OwnerProof =
      | { status: "owned"; marker: Pick<Marker, "taskID" | "sessionID" | "cwd"> }
      | {
          status: "ownerless"
          snapshot: Snapshot & { integrity: { status: "complete" } }
          releasableMarkers: Array<{
            markerPath: string
            taskID: string
            sessionID: string
            worktreeDir: string
          }>
        }

    export async function proveOwnerless(input: {
      primaryWorktreeDir: string
      worktreeDir: string
      observeOwnerPid?: (pid: number) => PidObservation
      canReleaseDeadOwner?: (taskID: string) => boolean
    }): Promise<OwnerProof> {
      const snapshot = await ownershipSnapshot(input.primaryWorktreeDir)
      if (snapshot.integrity.status !== "complete") throw snapshot.integrity.errors[0]
      const releasableMarkers: Extract<OwnerProof, { status: "ownerless" }>["releasableMarkers"] = []
      for (const entry of snapshot.entries) {
        if (
          entry.status !== "valid" ||
          !(await sameWorktree(entry.marker.cwd, input.worktreeDir, "compare-owner-proof"))
        )
          continue
        const pid = (input.observeOwnerPid ? input.observeOwnerPid(entry.marker.ownerPid) : observeOwner(entry.marker))
        if (pid.status === "unobservable") {
          throw observationError({
            operation: "observe-owner-process",
            code: errno(pid.cause),
            diagnosticPath: entry.markerPath,
            cause: pid.cause,
          })
        }
        if (pid.status === "alive" || !(input.canReleaseDeadOwner?.(entry.marker.taskID) ?? false)) {
          return {
            status: "owned",
            marker: { taskID: entry.marker.taskID, sessionID: entry.marker.sessionID, cwd: entry.marker.cwd },
          }
        }
        releasableMarkers.push({
          markerPath: entry.markerPath,
          taskID: entry.marker.taskID,
          sessionID: entry.marker.sessionID,
          worktreeDir: entry.marker.cwd,
        })
      }
      return {
        status: "ownerless",
        snapshot: snapshot as Snapshot & { integrity: { status: "complete" } },
        releasableMarkers,
      }
    }

    export async function settleOwnerlessProof(
      proof: Extract<OwnerProof, { status: "ownerless" }>,
    ): Promise<ReleaseReceipt> {
      const released: ReleaseReceipt["released"] = []
      const failures: ObservationIssue[] = []
      for (const marker of proof.releasableMarkers) {
        try {
          await deleteMarker(marker.markerPath)
          released.push({
            taskID: marker.taskID,
            sessionID: marker.sessionID,
            worktreeDir: marker.worktreeDir,
          })
        } catch (error) {
          failures.push(
            unobservableIntegrity({ operation: "release-proven-owner", diagnosticPath: marker.markerPath, cause: error }),
          )
        }
      }
      return { released, integrity: snapshotIntegrity(failures) }
    }

    async function targetStatus(target: string): Promise<"present" | "missing"> {
      try {
        const namespace = await fs.lstat(target)
        if (namespace.isSymbolicLink()) {
          try {
            await fs.realpath(target)
          } catch (error) {
            throw observationError({
              operation: "resolve-owner-target",
              code: errno(error),
              diagnosticPath: target,
              cause: error,
            })
          }
        }
        return "present"
      } catch (error) {
        if (Worktree.ObservationError.isInstance(error)) throw error
        if (errno(error) === "ENOENT") return "missing"
        throw observationError({ operation: "stat-owner-target", code: errno(error), diagnosticPath: target, cause: error })
      }
    }

    export async function orphans(input: {
      primaryWorktreeDir: string
      observeOwnerPid?: (pid: number) => PidObservation
    }): Promise<OrphanEntry[]> {
      const snapshot = await ownershipSnapshot(input.primaryWorktreeDir)
      if (snapshot.integrity.status === "unobservable") throw snapshot.integrity.errors[0]
      const out: OrphanEntry[] = snapshot.entries
        .filter((entry): entry is Extract<SnapshotEntry, { status: "invalid" }> => entry.status === "invalid")
        .map((entry) => ({ taskID: entry.taskID, sessionID: entry.sessionID, reason: "marker-invalid" as const }))
      for (const entry of snapshot.entries) {
        if (entry.status !== "valid") continue
        if ((await targetStatus(entry.marker.cwd)) === "missing") {
          out.push({
            taskID: entry.marker.taskID,
            sessionID: entry.marker.sessionID,
            worktreeDir: entry.marker.cwd,
            reason: "target-missing",
          })
          continue
        }
        const pid = (input.observeOwnerPid ? input.observeOwnerPid(entry.marker.ownerPid) : observeOwner(entry.marker))
        if (pid.status === "unobservable") {
          throw observationError({
            operation: "observe-owner-process",
            code: errno(pid.cause),
            diagnosticPath: entry.markerPath,
            cause: pid.cause,
          })
        }
        if (pid.status === "dead") {
          out.push({
            taskID: entry.marker.taskID,
            sessionID: entry.marker.sessionID,
            worktreeDir: entry.marker.cwd,
            reason: "owner-process-dead",
          })
        }
      }
      return out
    }

    export type ReconcileReceipt = { released: number; preserved: number; integrity: SnapshotIntegrity }

    export async function reconcileOrphans(input: {
      primaryWorktreeDir: string
      observeOwnerPid?: (pid: number) => PidObservation
      canReleaseDeadOwner(taskID: string): boolean
    }): Promise<ReconcileReceipt> {
      const snapshot = await ownershipSnapshot(input.primaryWorktreeDir)
      if (snapshot.integrity.status === "unobservable") {
        return { released: 0, preserved: snapshot.entries.length, integrity: snapshot.integrity }
      }
      let released = 0
      let preserved = snapshot.entries.filter((entry) => entry.status === "invalid").length
      for (const entry of snapshot.entries) {
        if (entry.status !== "valid") continue
        let releasable = (await targetStatus(entry.marker.cwd)) === "missing"
        if (!releasable) {
          const pid = (input.observeOwnerPid ? input.observeOwnerPid(entry.marker.ownerPid) : observeOwner(entry.marker))
          if (pid.status === "unobservable") {
            const issue = unobservableIntegrity({
              operation: "observe-owner-process",
              diagnosticPath: entry.markerPath,
              cause: pid.cause,
            })
            return {
              released,
              preserved: preserved + 1,
              integrity: snapshotIntegrity([...snapshot.issues, issue]),
            }
          }
          releasable = pid.status === "dead" && input.canReleaseDeadOwner(entry.marker.taskID)
        }
        if (!releasable) {
          preserved++
          continue
        }
        try {
          await deleteMarker(entry.markerPath)
          released++
        } catch (error) {
          const issue = unobservableIntegrity({
            operation: "release-reconciled-owner",
            diagnosticPath: entry.markerPath,
            cause: error,
          })
          return {
            released,
            preserved: preserved + 1,
            integrity: snapshotIntegrity([...snapshot.issues, issue]),
          }
        }
      }
      return { released, preserved, integrity: snapshot.integrity }
    }
  }
}
