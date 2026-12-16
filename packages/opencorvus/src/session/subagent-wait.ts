import { SubagentRuntime } from "@/runtime/subagent-runtime"
import { joinAll } from "@/util/queue"
import { BackgroundWakeup } from "./background-wakeup"
import { readOwnedChildDelegations, inspectSubagentWorktree, type SubagentWorktreeSummary } from "./subagent-worktree"

/** Both the session protocol and the model collect the same child results. */
export async function waitManagedSubagents(input: Parameters<typeof SubagentRuntime.waitManagedRuns>[0]) {
  input.signal?.throwIfAborted()
  const delegations = readOwnedChildDelegations(input.parentSessionID, input.sessionIDs)
  const worktrees: Record<string, SubagentWorktreeSummary> = {}
  const waited = await SubagentRuntime.waitManagedRuns(input, async snapshots => {
    await joinAll(snapshots.map(async run => {
      if (run.status === "running") return
      const summary = await inspectSubagentWorktree(delegations.get(run.sessionID)!)
      if (summary) worktrees[run.sessionID] = summary
    }))
    input.signal?.throwIfAborted()
    BackgroundWakeup.retireCollectedSubagentWakes(input.parentSessionID, snapshots)
  })
  return { ...waited, worktrees }
}
