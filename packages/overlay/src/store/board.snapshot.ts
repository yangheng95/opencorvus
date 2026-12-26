import { requireTimelineOrderKeyDomain } from "../utils/timeline-order"
import type { TaskBoard } from "./board.types"

function requireBoardSnapshotVersion(board: TaskBoard): string {
  if (board == null || typeof board !== "object") {
    throw new Error("board payload must include snapshotVersion")
  }
  const version = board?.snapshotVersion
  if (typeof version !== "string" || version.length === 0) {
    throw new Error("board.snapshotVersion must be a non-empty string")
  }
  return version
}

// ── Boundary invariants ──
//
// The board snapshot from the server must satisfy a small set of structural
// invariants so that downstream view code can trust its inputs without
// defensive `?? Date.now()` / `?? 0` fallbacks. Any violation is a real bug
// (server payload corruption or schema drift) that must surface, not be
// papered over here. We throw — `loadBoard`'s catch will retry with backoff
// and console.error makes the corruption visible.
function assertBoardInvariants(data: TaskBoard): void {
  if (data == null || typeof data !== "object") {
    throw new Error(`board payload must be object, got ${data === null ? "null" : typeof data}`)
  }
  requireBoardSnapshotVersion(data)
  const task = data.task
  if (task) {
    requireTimelineOrderKeyDomain(task?.orderKey, `task ${String(task?.id || "<unknown>")}`, "task")
    const created = task?.time?.created
    if (!Number.isFinite(created) || created <= 0) {
      throw new Error(`board.task.time.created invalid: ${JSON.stringify(task?.time)}`)
    }
  }
  const interactions = data.interactions
  if (Array.isArray(interactions)) {
    for (const it of interactions) {
      const created = it?.time?.created
      if (!Number.isFinite(created) || created <= 0) {
        throw new Error(`board.interactions[id=${it?.id}].time.created invalid: ${JSON.stringify(it?.time)}`)
      }
      if (it?.status === "answered" || it?.status === "rejected") {
        const resolved = it?.time?.resolved
        if (!Number.isFinite(resolved) || resolved <= 0) {
          throw new Error(
            `board.interactions[id=${it?.id}] resolved/rejected without valid time.resolved: ${JSON.stringify(it?.time)}`,
          )
        }
        requireTimelineOrderKeyDomain(
          it?.responseOrderKey,
          `board.interactions[id=${it?.id}] responseOrderKey`,
          "interaction",
        )
      }
    }
  }
}

export function validateBoardData(data: TaskBoard): string {
  assertBoardInvariants(data)
  return requireBoardSnapshotVersion(data)
}
