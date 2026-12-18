import { SubagentRuntime } from "@/runtime/subagent-runtime"
import type { Tool } from "@/tool/tool"
import { joinAll } from "@/util/queue"
import { BackgroundWakeup } from "./background-wakeup"
import { readOwnedWaitTargets, readSessionDelegationMetadata, inspectSubagentWorktree, type SubagentWorktreeSummary } from "./subagent-worktree"

/** Both the session protocol and the model collect the same child results. */
export async function waitManagedSubagents(
  input: Parameters<typeof SubagentRuntime.waitManagedRuns>[0] & Pick<Tool.Context, "delivery">,
) {
  input.signal?.throwIfAborted()
  const targets = readOwnedWaitTargets(input.parentSessionID, input.sessionIDs, "validate")
  const worktrees: Record<string, SubagentWorktreeSummary> = {}
  const waited = await SubagentRuntime.waitManagedRuns(input, async (snapshots, markConsumed) => {
    // A sibling can be applied or discarded while another child is running.
    const ids = snapshots.filter(run => run.status !== "running" && targets.get(run.sessionID)!.isolated)
      .map(run => run.sessionID)
    if (ids.length) {
      const children = readOwnedWaitTargets(input.parentSessionID, ids, "collect")
      await joinAll(ids.map(async id => {
        const metadata = children.get(id)!.metadata ?? undefined
        const summary = await inspectSubagentWorktree(readSessionDelegationMetadata({ metadata }))
        if (summary) worktrees[id] = summary
      }))
    }
    input.signal?.throwIfAborted()
    BackgroundWakeup.collectSubagentResults(input.parentSessionID, snapshots, markConsumed, input.delivery)
  })
  return { ...waited, worktrees }
}
