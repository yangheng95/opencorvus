import { afterEach, expect, spyOn, test } from "bun:test"
import { Instance } from "@/project/instance"
import { Session } from "@/session"
import { Database } from "@/storage/db"
import { SessionEventLog } from "@/session/event-log"
import { SessionInbox } from "@/session/inbox"
import { SessionLoop } from "@/session/loop"
import { SessionPromptOwner } from "@/session/prompt/owner"
import { SessionPromptState } from "@/session/prompt/state"
import { SessionStatus } from "@/session/status"
import { NamedError } from "@opencorvus-ai/util/error"
import z from "zod"
import { toolFailureCauseFromUnknown } from "@/session/tool-failure-cause"
import { ProjectGitLock } from "@/worktree/git-lock"
import { memoryProject, resetMemoryDatabase } from "../fixture/memory"

afterEach(resetMemoryDatabase)

test("normal worktree failure settles both the closing generation and its successor waiter", async () => {
  await using project = await memoryProject()
  await Instance.provide({ directory: project.path, fn: async () => {
    const { id, directory } = await Session.create({ kind: "assistant", title: "Release" })
    const signal = SessionPromptState.start(id, directory)!
    const failure = new Error("worktree release rejected")
    using release = spyOn(ProjectGitLock, "withLease").mockRejectedValueOnce(failure)
    expect(SessionPromptState.beginTermination(id, signal, directory)).toBe(true)
    const waiter = SessionPromptState.startExclusive(id, directory, AbortSignal.timeout(5000))
    const result = await Promise.allSettled([waiter, SessionPromptState.finish(id, signal, directory)])
    expect(result).toEqual([
      { status: "rejected", reason: failure },
      { status: "rejected", reason: failure },
    ])
    const successor = await SessionPromptState.startExclusive(id, directory)
    expect(SessionPromptState.promptOwner(id)).toBe(successor!)
    await SessionPromptState.finish(id, successor, directory)
  } })
})

test("rejected standby status releases both event-log and external database subscriptions", async () => {
  await using project = await memoryProject()
  await Instance.provide({ directory: project.path, fn: async () => {
    const { id, directory } = await Session.create({ kind: "assistant", title: "Standby" })
    const abort = SessionPromptState.start(id, directory)!
    const failure = new Error("idle publication rejected")
    const closed: string[] = []
    const local = SessionEventLog.subscribeWake
    const external = SessionEventLog.subscribeExternalDatabaseWake
    using observed = spyOn(SessionEventLog, "subscribeWake").mockImplementation((id, fn) => {
      const dispose = local(id, fn)
      return () => { dispose(); closed.push("session") }
    })
    using watched = spyOn(SessionEventLog, "subscribeExternalDatabaseWake").mockImplementation(fn => {
      const dispose = external(fn)
      return () => { dispose(); closed.push("external") }
    })
    using status = spyOn(SessionStatus, "set").mockRejectedValueOnce(failure)
    try {
      await expect(SessionLoop.TestHooks.beginStandby({
        sessionID: id, afterOrderKey: "", ordinaryChat: true, abort,
      })).rejects.toBe(failure)
      expect(closed.sort()).toEqual(["external", "session"])
    } finally {
      await SessionPromptState.finish(id, abort, directory)
    }
  } })
})

test("inbox release survives failed acquisition and transfers only the outstanding wake through stop", async () => {
  await using project = await memoryProject()
  await Instance.provide({ directory: project.path, fn: async () => {
    const { id: sessionID, projectID, directory } = await Session.create({ kind: "assistant", title: "Transfer" })
    const target = { sessionID, projectID, directory }
    const first = SessionPromptOwner.acquire(target).authority
    SessionPromptOwner.beginInboxClose(sessionID, first.generation, "finish")
    const queued = SessionInbox.enqueue({ sessionID, parts: [{ type: "text", text: "Wake" }] })
    const revision = queued.view.revision
    expect(SessionPromptOwner.releaseWithInboxWake(first)).toBe(revision)
    const failure = new Error("admission failed")
    expect(() => SessionPromptOwner.acquire({ ...target, preflight() { throw failure } })).toThrow(failure)
    await Database.awaitEffectIdle(10_000)
    Database.close()
    expect(SessionPromptOwner.pendingHandoff(sessionID)).toBe(revision)
    const changed = await Session.mergeMetadata({ sessionID, patch: { purpose: "transfer", inboxHandoff: null } })
    expect(changed.metadata).toEqual({ purpose: "transfer" })
    const second = SessionPromptOwner.acquire(target).authority
    expect(second.inbox_wake_seq).toBe(revision)
    const claim = SessionInbox.claim({ sessionID, target: "next_turn", ownerGeneration: second.generation })!.claim
    expect(claim.items.map(item => item.id)).toEqual([queued.item.id])
    SessionInbox.returnClaim({ sessionID, claimID: claim.claimID, reason: "interrupted" })
    SessionPromptOwner.beginInboxClose(sessionID, second.generation, "stop")
    expect(SessionPromptOwner.releaseWithInboxWake(second)).toBe(0)
    const next = SessionPromptOwner.acquire(target).authority
    expect(next.inbox_wake_seq).toBe(0)
    expect(SessionPromptOwner.release(next)).toBe(true)
    const resumed = SessionInbox.requestResume(sessionID)
    expect(SessionPromptOwner.pendingHandoff(sessionID)).toBe(resumed.view.revision)
    SessionPromptOwner.stopHandoff(sessionID)
    expect(SessionPromptOwner.pendingHandoff(sessionID)).toBe(0)
  } })
})

test("structured tool failures keep the canonical metadata alongside the diagnostic", () => {
  const ToolError = NamedError.create("ToolError", z.object({ message: z.string(), retry: z.number() }))
  expect(toolFailureCauseFromUnknown({
    error: new ToolError({ message: "write conflict", retry: 2 }),
    originSite: "test", classification: "tool-execution",
  })).toMatchObject({ name: "ToolError", data: { canonical_error_metadata: { retry: 2 } } })
})
