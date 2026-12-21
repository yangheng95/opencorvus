import { processSettlementDeadline } from "@opencorvus-ai/util/process"
import { Filesystem } from "@/util/filesystem"
import { type RuntimeProcessOccurrenceInfo } from "@/runtime/process-occurrence"
import { type DetachedCommandContext, type TaskCancellationRole, type Handle } from "./contracts"
import { combineFailures } from "./errors"
import {
  waitForOwnedPhysicalSettlement,
  disposeAndWaitForExit,
  requestDisposeAndWaitForPhysicalExit,
} from "./settlement"
import { normalizeCwd } from "./windows-transfer"

type LiveHandle = {
  id: number
  pid: number
  cwd?: string
  owner: string
  taskID?: string
  taskCancellationRole: TaskCancellationRole
  physicalExitProven: boolean
  handle: Handle
}

let nextLiveHandleID = 1
const liveHandles = new Map<number, LiveHandle>()
export async function disposeLiveProcessesUnder(directory: string): Promise<{ disposed: number; pids: number[] }> {
  const deadlineAt = processSettlementDeadline()
  const target = normalizeCwd(directory)
  const matches = Array.from(liveHandles.values()).filter(
    (entry) => entry.cwd !== undefined && Filesystem.contains(target, entry.cwd),
  )
  const results = await Promise.allSettled(
    matches.map((entry) => disposeAndWaitForExit(entry.handle, `supervised process ${entry.pid}`, { deadlineAt })),
  )
  const failures = results.filter((result): result is PromiseRejectedResult => result.status === "rejected")
  if (failures.length > 0) {
    throw combineFailures(
      `Failed to dispose ${failures.length}/${matches.length} live supervised process(es) under ${directory}`,
      failures.map((failure) => failure.reason),
    )
  }
  return { disposed: matches.length, pids: matches.map((entry) => entry.pid) }
}

export async function disposeLiveProcessesForTask(
  taskID: string,
  role?: TaskCancellationRole,
  physicalExitOnly = false,
  deadlineAt = processSettlementDeadline(),
): Promise<void> {
  const matches = Array.from(liveHandles.values()).filter(
    (entry) =>
      entry.taskID === taskID &&
      (!physicalExitOnly || !entry.physicalExitProven) &&
      (role === undefined || entry.taskCancellationRole === role),
  )
  const results = await Promise.allSettled(
    matches.map((entry) =>
      physicalExitOnly
        ? requestDisposeAndWaitForPhysicalExit(entry.handle, `Task ${taskID} supervised process ${entry.pid}`, {
            deadlineAt,
          })
        : disposeAndWaitForExit(entry.handle, `Task ${taskID} supervised process ${entry.pid}`, { deadlineAt }),
    ),
  )
  const failures = results.filter((result): result is PromiseRejectedResult => result.status === "rejected")
  if (failures.length > 0) {
    throw combineFailures(
      `Failed to dispose ${failures.length}/${matches.length} Task ${taskID} process(es)`,
      failures.map((failure) => failure.reason),
    )
  }
}

export function metricsSnapshot() {
  const owners: Record<string, { count: number; pids: number[] }> = {}
  for (const entry of liveHandles.values()) {
    const current = owners[entry.owner] ?? { count: 0, pids: [] }
    current.count++
    current.pids.push(entry.pid)
    owners[entry.owner] = current
  }
  for (const value of Object.values(owners)) value.pids.sort((a, b) => a - b)
  return { live: liveHandles.size, owners }
}

export function taskMetricsSnapshot(taskID: string) {
  const owners: Record<string, { count: number; pids: number[] }> = {}
  for (const entry of liveHandles.values()) {
    if (entry.taskID !== taskID) continue
    const current = owners[entry.owner] ?? { count: 0, pids: [] }
    current.count++
    current.pids.push(entry.pid)
    owners[entry.owner] = current
  }
  for (const value of Object.values(owners)) value.pids.sort((a, b) => a - b)
  return {
    live: Object.values(owners).reduce((total, owner) => total + owner.count, 0),
    owners,
  }
}

export function trackLiveHandle(
  opts: {
    cwd?: string
    owner?: string
    detached?: DetachedCommandContext
    taskCancellationRole?: TaskCancellationRole
  },
  handle: Handle,
  taskID?: string,
): Handle {
  const id = nextLiveHandleID++
  const cwd = opts.cwd ? normalizeCwd(opts.cwd) : undefined
  const owner = opts.owner?.trim() || "unclassified"
  let unregistered = false
  let ownershipReleased = false
  const unregister = () => {
    if (unregistered) return
    unregistered = true
    liveHandles.delete(id)
  }
  const settled = handle.settled
  void settled.catch(() => undefined)
  const tracked: Handle = {
    pid: handle.pid,
    stdin: handle.stdin,
    stdout: handle.stdout,
    stderr: handle.stderr,
    cleanupFailures: handle.cleanupFailures,
    exited: handle.exited,
    terminalFact: handle.terminalFact,
    outputSettled: handle.outputSettled,
    settled,
    terminate: (deadlineAt) => handle.terminate(deadlineAt),
    dispose: (deadlineAt) => handle.dispose(deadlineAt),
    unref: () => {
      if (opts.detached && !ownershipReleased)
        throw new Error("Detached ownership must be explicitly transferred before unref")
      handle.unref()
    },
    ...(handle.transferOwnership
      ? {
          transferOwnership: async (successor: RuntimeProcessOccurrenceInfo) => {
            const release = await handle.transferOwnership!(successor)
            ownershipReleased = true
            unregister()
            return release
          },
        }
      : {}),
  }
  const entry: LiveHandle = {
    physicalExitProven: false,
    id,
    pid: handle.pid,
    cwd,
    owner,
    taskID,
    taskCancellationRole: opts.taskCancellationRole ?? "mandatory",
    handle: tracked,
  }
  liveHandles.set(id, entry)
  void waitForOwnedPhysicalSettlement(tracked)
    .then(async () => {
      entry.physicalExitProven = true
      await Promise.allSettled([settled])
      unregister()
    })
    .catch(() => undefined)
  return tracked
}

export function mandatoryTaskIDs() {
  return [
    ...new Set(
      [...liveHandles.values()].flatMap((entry) =>
        entry.taskID && !entry.physicalExitProven && entry.taskCancellationRole === "mandatory" ? [entry.taskID] : [],
      ),
    ),
  ]
}
