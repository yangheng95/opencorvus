import { describe, expect, test } from "bun:test"
import { resolveConcurrentWriteWorktreeUsage } from "../src/orchestrator/dispatch-agent-tool"

describe("concurrent write managed_worktree guard", () => {
  test("upgrades every write-capable member when a dispatch_agents frontier launches multiple write members", () => {
    const decision = resolveConcurrentWriteWorktreeUsage({
      taskID: "tsk_demo",
      dispatchID: "dsp_frontier_1",
      adapterID: "build",
      requestedUseWorktree: false,
      isGitVcs: true,
      frontierWriteMemberCount: 3,
    })
    expect(decision).toEqual({
      useWorktree: true,
      upgradedReason: "concurrent_frontier_writes",
    })
  })

  test("keeps current_project for non-write adapters and non-git workspaces", () => {
    expect(
      resolveConcurrentWriteWorktreeUsage({
        taskID: "tsk_demo",
        dispatchID: "dsp_readonly",
        adapterID: "explore",
        requestedUseWorktree: false,
        isGitVcs: true,
        frontierWriteMemberCount: 3,
      }),
    ).toEqual({ useWorktree: false })

    expect(
      resolveConcurrentWriteWorktreeUsage({
        taskID: "tsk_demo",
        dispatchID: "dsp_nongit",
        adapterID: "build",
        requestedUseWorktree: false,
        isGitVcs: false,
        frontierWriteMemberCount: 3,
      }),
    ).toEqual({ useWorktree: false })
  })

  test("preserves explicit use_worktree=true without overriding reason", () => {
    expect(
      resolveConcurrentWriteWorktreeUsage({
        taskID: "tsk_demo",
        dispatchID: "dsp_explicit",
        adapterID: "build",
        requestedUseWorktree: true,
        isGitVcs: true,
      }),
    ).toEqual({ useWorktree: true })
  })
})
