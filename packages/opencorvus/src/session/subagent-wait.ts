import { SubagentRuntime } from "@/runtime/subagent-runtime"
import { BackgroundWakeup } from "./background-wakeup"
import { assertOwnedChildSession, inspectSubagentWorktree, type SubagentWorktreeSummary } from "./subagent-worktree"

/** Both the session protocol and the model collect the same child results. */
export async function waitManagedSubagents(input: Parameters<typeof SubagentRuntime.waitManagedRuns>[0]) {
  const sessionIDs = [...new Set(input.sessionIDs)]
  const children = await Promise.all(sessionIDs.map(id => assertOwnedChildSession(input.parentSessionID, id)))
  const worktrees: Record<string, SubagentWorktreeSummary> = {}
  const waited = await SubagentRuntime.waitManagedRuns({ ...input, sessionIDs }, async snapshots => {
    await Promise.all(snapshots.map(async (run, index) => {
      if (run.status === "running") return
      const summary = await inspectSubagentWorktree(children[index]!.delegation)
      if (summary) worktrees[run.sessionID] = summary
    }))
    input.signal?.throwIfAborted()
    BackgroundWakeup.retireCollectedSubagentWakes(input.parentSessionID, snapshots)
  })
  return { ...waited, worktrees }
}
