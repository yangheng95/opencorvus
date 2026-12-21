import { afterAll, expect, test } from "bun:test"
import { Bus } from "@/bus"
import { installBeforeDurableDeliveryLease } from "@/bus/bus-durable-targets"
import {
  assertOperatorSteerCoordinationRequestReplay,
  findAgentCoordinationActionsByIDs,
} from "@/engine/agent-coordination"
import * as queries from "@/engine/agent-coordination-queries"
import * as replay from "@/engine/agent-coordination-replay"
import { describeTask } from "@/engine/describe"
import { EngineGit } from "@/engine/git"
import { EngineGitProcess, type EngineGitRepository } from "@/engine/git-process"
import { checkpointRepositoryTree } from "@/engine/git-repository-checkpoint"
import { withRepositoryTreeLock } from "@/engine/repository-tree"
import { recordTaskInfrastructureError } from "@/engine/persist"
import { requireTask } from "@/engine/store"
import {
  requireTaskCreationIngressID,
  shutdownFrontierInTransaction,
  TestHooks as ingressHooks,
} from "@/engine/task-root-ingress-delivery"
import { replaceOperatorGateWriter } from "@/engine/task-root-disposition"
import { Identifier } from "@/id/id"
import { applyTaskProjectionDelta, renderTaskProjectionContext } from "@/orchestrator/agent"
import { Instance, runAsInstanceActivity } from "@/project/instance"
import { Message as SessionMessage, Session } from "@/session"
import { SessionLoop } from "@/session/loop"
import { fireStepHook } from "@/session/loop-step-hooks"
import { Message } from "@/session/message"
import { ImmutableContentError } from "@/session/message-mutations"
import { SessionProcessor } from "@/session/processor"
import { ProcessorUnsafeRetryError } from "@/session/processor-parts"
import { ProcessSupervisor } from "@/shell/process-supervisor"
import { Database } from "@/storage/db"
import { createEngineGitCheckpointTask } from "./fixture/engine-git"
import { memoryProject, resetMemoryDatabase } from "./fixture/memory"

afterAll(resetMemoryDatabase)

test("public hooks, errors and coordination readers share their implementation identities", () => {
  expect(SessionMessage).toBe(Message)
  expect(Session.ImmutableContentError).toBe(ImmutableContentError)
  expect(SessionProcessor.ProcessorUnsafeRetryError).toBe(ProcessorUnsafeRetryError)
  expect(Bus.TestHooks.installBeforeDurableDeliveryLease).toBe(installBeforeDurableDeliveryLease)
  expect(ingressHooks.replaceOperatorGateWriter).toBe(replaceOperatorGateWriter)
  expect(findAgentCoordinationActionsByIDs).toBe(queries.findAgentCoordinationActionsByIDs)
  expect(assertOperatorSteerCoordinationRequestReplay).toBe(replay.assertOperatorSteerCoordinationRequestReplay)
  const page = Array.from({ length: 65 }, () => Identifier.ascending("artifact"))
  expect(() => findAgentCoordinationActionsByIDs(page)).toThrow("Agent coordination recovery page exceeds 64 actions")
})

test("one processor continuation and both nested step registrations observe the same turn", async () => {
  const sessionID = Identifier.ascending("session")
  const state = SessionProcessor.createToolLoopState(sessionID)
  const decision = SessionProcessor.ContinuationTestHooks.continuationRetention({
    continuationIsSafe: true,
    retainAssistantOnToolContinuation: true,
    finishIncludesTool: true,
    ownedContinuationDecision: undefined,
  })
  expect(decision).toEqual({ toolContinuation: true, ownedContinuation: false, retainAssistant: true })
  const steps: string[] = []
  await SessionLoop.withStepHook(state.sessionID, ({ step }) => { steps.push("outer-" + step) }, async () => {
    await SessionLoop.withStepHook(sessionID, ({ step }) => { steps.push("inner-" + step) }, async () => {
      await fireStepHook(sessionID, { step: 1, turn: "continue" })
    })
    await SessionLoop.TestHooks.fireStepHook(sessionID, { step: 2, turn: "continue" })
  })
  expect(steps).toEqual(["outer-1", "inner-1", "outer-2"])
})

test("a pending input survives chronological history projection and aborts use the public error schema", async () => {
  const sessionID = Identifier.ascending("session")
  const input = (created: number, pendingDelivery: boolean) => Message.WithParts.parse({
    info: {
      id: Identifier.ascending("message"), sessionID, role: "user", author: "user", agent: "assistant",
      model: { providerID: "local", modelID: "test" }, time: { created }, pendingDelivery,
    },
    parts: [],
  })
  const first = input(1, false)
  const pending = input(2, true)
  const projected = await Message.filterCompacted([pending, first])
  expect(projected).toEqual([first, pending])
  expect(projected.filter(Message.isPendingInput)).toEqual([pending])
  const error = Message.fromError(new DOMException("Turn stopped", "AbortError"), { providerID: "local" })
  expect(Message.AbortedError.Schema.parse(error)).toEqual({
    name: "MessageAbortedError", data: { message: "Turn stopped" },
  })
})

test("project activity reads the same root and child that own a committed metadata event", async () => {
  await using project = await memoryProject()
  await Instance.provide({
    directory: project.path,
    fn: async () => {
      const root = await Session.create({ kind: "root", title: "Parent" })
      const child = await Session.create({ kind: "assistant", parentID: root.id, title: "Delegate" })
      const published = Promise.withResolvers<Session.Info>()
      const unsubscribe = Bus.subscribe(Session.Event.Updated, ({ properties: { info } }) => {
        if (info.id === root.id && info.metadata?.review === "ready") published.resolve(info)
      })
      try {
        const saved = await Session.mergeMetadata({ sessionID: root.id, patch: { review: "ready" } })
        expect(await published.promise).toMatchObject({ id: saved.id, metadata: { review: "ready" } })
        const tree = await runAsInstanceActivity(async () =>
          Session.promptTreeInProject({ sessionID: root.id, projectID: Instance.project.id }),
        )
        expect(tree.sessionIDs).toEqual([root.id, child.id])
        expect(tree.promptSessions.map(session => session.id)).toEqual(tree.sessionIDs)
        expect(() => Session.assertConfigurableRoot(child)).toThrow(Session.ChildSessionConfigError)
      } finally {
        unsubscribe()
      }
    },
  })
}, 30_000)

test("checkpoint replay and a single infrastructure fact survive a task projection round trip", async () => {
  await using project = await memoryProject()
  await Instance.provide({
    directory: project.path,
    fn: async () => {
      const taskID = await createEngineGitCheckpointTask({ projectPath: project.path, title: "Projection replay" })
      const task = requireTask(taskID)
      const prepared = await EngineGit.prepare(task)
      expect(EngineGit.hasBaseline(taskID)).toBe(true)
      expect((await EngineGit.prepare(task)).task.metadata).toEqual(prepared.task.metadata)
      const frontier = Database.use(db => shutdownFrontierInTransaction(db, taskID))
      expect(frontier).toBe(requireTaskCreationIngressID(taskID))

      const prior = await describeTask(taskID)
      const failure = {
        id: Identifier.ascending("artifact"), taskID, component: "executor", operation: "open",
        reason: "Project directory unavailable", now: Date.now(),
      }
      expect(recordTaskInfrastructureError(failure)).toBe(failure.id)
      expect(recordTaskInfrastructureError(failure)).toBe(failure.id)
      const current = await describeTask(taskID)
      const { parts } = renderTaskProjectionContext(prior, current)
      const restored = applyTaskProjectionDelta(prior, parts[1]!)
      expect(restored).toEqual(JSON.parse(JSON.stringify(current)))
      expect(restored.recent_infrastructure_failures).toEqual([
        expect.objectContaining({ artifact_id: failure.id, reason: failure.reason }),
      ])
    },
  })
}, 60_000)

test("rollback releases the exact checkpoint ref for retry and preserves a competing writer", async () => {
  await using project = await memoryProject()
  await Instance.provide({
    directory: project.path,
    fn: async () => {
      const taskID = await createEngineGitCheckpointTask({ projectPath: project.path, title: "Checkpoint recovery" })
      const requestID = Identifier.ascending("artifact")
      let winner: { repository: EngineGitRepository; ref: string; commit: string } | undefined
      const interrupted = (competing: boolean) => ProcessSupervisor.withTaskCheckpointLease(taskID, () =>
        withRepositoryTreeLock(async (gitLease, registerFinalizedTransaction) => {
          const checkpoint = await checkpointRepositoryTree({
            taskID, requestID, root: project.path, subject: "Checkpoint", body: "Recover publication",
            allowEmptyRoot: true, gitLease, registerFinalizedTransaction,
          })
          if ("error" in checkpoint) throw new Error(checkpoint.error)
          const { authority, commit, checkpoint_ref: ref, head_before: previous } = checkpoint
          if (!authority || !commit || !ref || !previous) throw new Error("Incomplete private checkpoint")
          const repository = { workTree: authority.workspace, gitDir: authority.git_dir }
          expect((await EngineGitProcess.resolveRef(repository, ref)).text().trim()).toBe(commit)
          if (competing) {
            const moved = await EngineGitProcess.compareAndSwapRef(repository, ref, previous, commit, { noDeref: true })
            expect(moved.exitCode).toBe(0)
            winner = { repository, ref, commit: previous }
          }
          throw new Error("Interrupted after checkpoint publication")
        }),
      )

      await expect(interrupted(false)).rejects.toThrow("Interrupted after checkpoint publication")
      // The same request can publish again only after the original lease rolled back its own ref.
      await expect(interrupted(true)).rejects.toThrow("recovery conflict: checkpoint ref")
      if (!winner) throw new Error("Expected a competing ref update")
      expect((await EngineGitProcess.resolveRef(winner.repository, winner.ref)).text().trim()).toBe(winner.commit)
    },
  })
}, 60_000)
