import { afterEach, describe, expect, spyOn, test } from "bun:test"
import { Bus } from "@/bus"
import { CapabilityRules } from "@/capability/rules"
import { Identifier } from "@/id/id"
import { Instance } from "@/project/instance"
import { SubagentRuntime } from "@/runtime/subagent-runtime"
import { Session } from "@/session"
import { Message } from "@/session/message"
import { SessionPrompt } from "@/session/prompt"
import { createExecutionCancellationOrigin, ExecutionCancellationError } from "@/session/prompt/cancellation"
import { SessionStatus } from "@/session/status"
import { timelineOrderKey } from "@/timeline/order"
import { configurePermissionProject, startControlledStreamingProvider } from "../fixture/controlled-streaming-provider"
import { memoryDirectory, memoryProject, resetMemoryDatabase } from "../fixture/memory"

afterEach(async () => {
  await Instance.disposeAll()
  await resetMemoryDatabase()
})

function fakeAssistantReply(input: {
  sessionID: string
  parentMessageID: string
  text: string
}): Message.WithParts {
  const messageID = Identifier.ascending("message")
  const now = Date.now()
  return {
    info: {
      id: messageID,
      sessionID: input.sessionID,
      role: "assistant",
      parentID: input.parentMessageID,
      agent: "coding",
      author: "coding",
      providerID: "test-provider",
      modelID: "test-model",
      mode: "coding",
      path: { cwd: "/tmp", root: "/tmp" },
      cost: 0,
      tokens: { input: 10, output: 5, reasoning: 0, cache: { read: 0, write: 0 } },
      finish: "stop",
      time: { created: now, completed: now },
    },
    parts: [
      {
        id: Identifier.ascending("part"),
        sessionID: input.sessionID,
        messageID,
        type: "text",
        text: input.text,
      },
    ],
  }
}

describe("SubagentRuntime unified seam", () => {
  test.each(["context", "input commit"] as const)("cancellation during %s preserves the successor's reply across restart", async phase => {
    await using project = await memoryDirectory()
    const directory = project.path
    const model = { providerID: "local-review", modelID: "session-prompt-owner-model" }
    const provider = startControlledStreamingProvider({ autoRelease: true, promptDeltas: [{ content: "Replacement accepted." }] })
    const entered = Promise.withResolvers<void>()
    const release = Promise.withResolvers<void>()
    try {
      await configurePermissionProject(directory, model, provider.apiURL)
      const expected = await Instance.provide({ directory, fn: async () => {
        const { id: parentSessionID } = await Session.create({ kind: "assistant", title: "Review owner" })
        const turn = {
          parentSessionID, agent: "coding", model,
          fallbackCancellation: {
            actor: "runtime", source: "delegate_agent.parent_signal", surface: "agent", reason: "Stop the review",
          },
        } as const
        async function delay<T>(run: () => Promise<T>) {
          entered.resolve()
          await release.promise
          return run()
        }
        const persist = Session.persistMessageWithCommit
        using write = phase === "input commit"
          ? spyOn(Session, "persistMessageWithCommit").mockImplementationOnce((...args) => delay(() => persist(...args)))
          : undefined
        const original = await SubagentRuntime.spawn({
          ...turn, directory, parentID: parentSessionID, title: "Review",
          metadata: { delegation: { kind: "session-local", parentAgent: "coding" } },
          promptText: "Review the original.",
          withExecutionContext: phase === "context" ? delay : undefined,
        })
        const sessionID = original.session.id
        SubagentRuntime.registerManagedRun({ ...turn, handle: original })
        await entered.promise
        const stopped = await SubagentRuntime.cancelManagedRun({ parentSessionID, sessionID, reason: "Review superseded" })
        expect(stopped).toMatchObject({ sessionID, status: "aborted", error: "Review superseded" })

        const next = await SubagentRuntime.resume({ ...turn, sessionID, promptText: "Review the replacement." })
        SubagentRuntime.registerManagedRun({ ...turn, handle: next })
        const current = await next.completion
        release.resolve()
        await expect(original.completion).rejects.toMatchObject({
          name: "ExecutionCancellationError", origin: { reason: "Review superseded", targetSessionID: sessionID },
        })
        const snapshot = { sessionID, parentSessionID, status: "completed", finalMessageID: current.finalMessageID }
        expect(SubagentRuntime.getManagedRun(parentSessionID, sessionID)).toMatchObject(snapshot)
        return { snapshot, inputID: next.inputMessageID }
      } })
      await Instance.disposeAll()
      await Instance.provide({ directory, fn: async () => {
        const { sessionID, parentSessionID } = expected.snapshot
        const restored = SubagentRuntime.getManagedRun(parentSessionID, sessionID)
        expect(restored).toMatchObject({ ...expected.snapshot, handoff: "Replacement accepted." })
        const history = await Session.messages({ sessionID })
        expect(history.map(row => row.info.id)).toEqual([expected.inputID, expected.snapshot.finalMessageID])
      } })
    } finally {
      release.resolve()
      await provider.server.stop(true)
    }
  }, 90_000)

  test.each([
    ["stop", "stop", "completed"],
    ["content_filter", "content-filter", "error"],
    ["interrupted", "other", "error"],
    ["missing", "error", "error"],
  ] as const)("a streamed child ending with %s has the same outcome after restart", async (raw, finish, expected) => {
    await using project = await memoryDirectory()
    const directory = project.path
    const text = "Reviewed the first receipt."
    const provider = startControlledStreamingProvider({
      autoRelease: true, finishReasons: [raw === "missing" ? null : raw], promptDeltas: [{ content: text }],
    })
    try {
      const model = { providerID: "local-review", modelID: "session-prompt-owner-model" }
      await configurePermissionProject(directory, model, provider.apiURL)
      const result = await Instance.provide({ directory, fn: async () => {
        const parent = await Session.create({ kind: "assistant", title: "Review owner" })
        const child = await SubagentRuntime.spawn({
          directory, parentID: parent.id, parentSessionID: parent.id, title: "Review receipts",
          metadata: { delegation: { kind: "session-local", parentAgent: "coding" } },
          agent: "coding", model, promptText: "Review the receipts.", dispatchStopHook: false,
          fallbackCancellation: { actor: "runtime", source: "delegate_agent.parent_signal", surface: "agent", reason: "cancelled" },
        })
        const outcome = await SubagentRuntime.awaitResult(child).then(
          run => ({ status: "completed", handoff: run.handoff }),
          error => ({ status: "error", error: error.message }),
        )
        const sessionID = child.session.id
        const reply = (await Session.messages({ sessionID })).findLast(({ info }) => info.role === "assistant")!
        expect(reply.info).toMatchObject({ parentID: child.inputMessageID, finish, time: { completed: expect.any(Number) } })
        expect(reply.parts.filter(part => part.type === "text").map(part => part.text)).toEqual([text])
        return { parentSessionID: parent.id, sessionID, finalMessageID: reply.info.id, outcome, live: SessionStatus.get(sessionID) }
      } })
      await Instance.disposeAll()
      const restored = await Instance.provide({ directory, fn: async () => {
        const runs = await SubagentRuntime.waitManagedRuns({
          parentSessionID: result.parentSessionID, sessionIDs: [result.sessionID], waitMs: 0,
        })
        return runs.snapshots[0]
      } })
      expect({ live: result.live, direct: result.outcome, restored }).toMatchObject({
        live: { type: "terminal", reason: expected, final_message_id: result.finalMessageID },
        direct: { status: expected },
        restored: { status: expected, sessionID: result.sessionID, finalMessageID: result.finalMessageID },
      })
      if (expected === "completed") {
        expect(result.outcome).toEqual({ status: expected, handoff: text })
        expect(restored?.handoff).toBe(text)
      } else {
        expect(result.outcome).toMatchObject({ error: restored?.error })
        expect(restored?.error).toContain(finish === "error" ? "LLM error" : `incomplete response (${finish})`)
      }
    } finally {
      await provider.server.stop(true)
    }
  }, 90_000)

  test("spawn, resume, and fork execute child turns and settle terminal status cleanly", async () => {
    await using project = await memoryProject()
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const parent = await Session.createNext({
          kind: "assistant",
          directory: project.path,
          title: "Parent session",
        })
        const calls: Array<{ sessionID: string; promptText: string }> = []
        const promptSpy = spyOn(SessionPrompt, "prompt").mockImplementation(async (args) => {
          const textPart = args.parts.find((part) => part.type === "text") as { text: string } | undefined
          calls.push({ sessionID: args.sessionID, promptText: textPart?.text ?? "" })
          const userMsgID = Identifier.ascending("message")
          await Session.updateMessage({
            id: userMsgID,
            sessionID: args.sessionID,
            role: "user",
            author: "user",
            agent: "coding",
            model: { providerID: "test-provider", modelID: "test-model" },
            time: { created: Date.now() },
          })
          return fakeAssistantReply({
            sessionID: args.sessionID,
            parentMessageID: userMsgID,
            text: `handoff for ${textPart?.text ?? ""}`,
          })
        })
        try {
          // 1. spawn fresh child session
          const spawned = await SubagentRuntime.spawn({
            parentID: parent.id,
            parentSessionID: parent.id,
            directory: project.path,
            title: "Spawned child",
            agent: "coding",
            model: { providerID: "test-provider", modelID: "test-model" },
            promptText: "first brief",
            dispatchStopHook: false,
            fallbackCancellation: {
              actor: "runtime",
              source: "delegate_agent.parent_signal",
              surface: "agent",
              reason: "spawn cancelled",
            },
          })
          const spawnOutcome = await SubagentRuntime.awaitResult(spawned)
          expect(spawnOutcome.session.parentID).toBe(parent.id)
          expect(spawnOutcome.handoff).toBe("handoff for first brief")
          expect(SessionStatus.get(spawnOutcome.session.id)).toMatchObject({
            type: "terminal",
            reason: "completed",
            final_message_id: spawnOutcome.finalMessageID,
          })

          // 2. resume the same child session
          const resumed = await SubagentRuntime.resume({
            sessionID: spawnOutcome.session.id,
            parentSessionID: parent.id,
            agent: "coding",
            model: { providerID: "test-provider", modelID: "test-model" },
            promptText: "follow-up brief",
            dispatchStopHook: false,
            fallbackCancellation: {
              actor: "runtime",
              source: "delegate_agent.parent_signal",
              surface: "agent",
              reason: "resume cancelled",
            },
          })
          const resumeOutcome = await SubagentRuntime.awaitResult(resumed)
          expect(resumeOutcome.session.id).toBe(spawnOutcome.session.id)
          expect(resumeOutcome.handoff).toBe("handoff for follow-up brief")

          // 3. fork parent session with read-only permission overlay
          const readOnlyRules = CapabilityRules.fromConfig({ edit: "deny", write: "deny", bash: "deny" })
          const forked = await SubagentRuntime.fork({
            sourceSessionID: parent.id,
            parentSessionID: parent.id,
            agent: "coding",
            model: { providerID: "test-provider", modelID: "test-model" },
            promptText: "forked investigation",
            permission: readOnlyRules,
            dispatchStopHook: false,
            fallbackCancellation: {
              actor: "runtime",
              source: "delegate_agent.parent_signal",
              surface: "agent",
              reason: "fork cancelled",
            },
          })
          const forkOutcome = await SubagentRuntime.awaitResult(forked)
          expect(forkOutcome.handoff).toBe("handoff for forked investigation")
          const reloadedFork = await Session.get(forkOutcome.session.id)
          expect(reloadedFork).toMatchObject({
            id: forkOutcome.session.id, parentID: parent.id, title: "Parent session (fork #1)",
          })
          expect(CapabilityRules.evaluate("edit", "*", reloadedFork.permission).action).toBe("deny")
          expect(calls.map((entry) => entry.promptText)).toEqual([
            "first brief",
            "follow-up brief",
            "forked investigation",
          ])
        } finally {
          promptSpy.mockRestore()
        }
      },
    })
  })

  test("bridgeAbortSignal isolates transient wake aborts and cascades task-wide cancellations bottom-up", async () => {
    await using project = await memoryProject()
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const root = await Session.createNext({
          kind: "assistant",
          directory: project.path,
          title: "Root session",
        })
        const child = await Session.createNext({
          kind: "assistant",
          parentID: root.id,
          directory: project.path,
          title: "Detached worker child",
        })

        // Case 1: Transient wake abort (non-task-wide reason) cancels ONLY root, preserving detached child
        const transientController = new AbortController()
        transientController.signal.addEventListener("abort", event => event.stopImmediatePropagation(), { once: true })
        const transientCancelled: Array<{ sessionID: string; cascaded: boolean; source: string }> = []
        const transientOrigin = SubagentRuntime.createCancellationOriginResolver({
          signal: transientController.signal,
          targetSessionID: root.id,
          fallback: {
            actor: "orchestrator",
            source: "orchestrator.abort_cascade",
            surface: "orchestrator",
            reason: "transient wake preemption",
          },
        })
        using _transientBridge = SubagentRuntime.bridgeAbortSignal({
          signal: transientController.signal,
          session: root,
          projectID: Instance.project.id,
          cascadePolicy: "task-wide-only",
          resolveOrigin: transientOrigin,
          cancelSession: ({ session, origin, cascaded }) => {
            transientCancelled.push({ sessionID: session.id, cascaded, source: origin.source })
          },
        })
        transientController.abort(new Error("wake preemption"))
        expect(transientCancelled).toEqual([
          { sessionID: root.id, cascaded: false, source: "orchestrator.abort_cascade" },
        ])

        // Case 2: Task-wide cancellation (`task.cancel`) cascades bottom-up (child first, then root)
        const taskWideController = new AbortController()
        taskWideController.signal.addEventListener("abort", event => event.stopImmediatePropagation(), { once: true })
        const rootCancelled = Promise.withResolvers<void>()
        const cascadeCancelled: Array<{ sessionID: string; cascaded: boolean; source: string }> = []
        const taskWideOrigin = SubagentRuntime.createCancellationOriginResolver({
          signal: taskWideController.signal,
          targetSessionID: root.id,
          fallback: {
            actor: "orchestrator",
            source: "orchestrator.abort_cascade",
            surface: "orchestrator",
            reason: "fallback",
          },
        })
        using _cascadeBridge = SubagentRuntime.bridgeAbortSignal({
          signal: taskWideController.signal,
          session: root,
          projectID: Instance.project.id,
          cascadePolicy: "task-wide-only",
          resolveOrigin: taskWideOrigin,
          cancelSession: ({ session, origin, cascaded }) => {
            cascadeCancelled.push({ sessionID: session.id, cascaded, source: origin.source })
            if (session.id === root.id) rootCancelled.resolve()
          },
        })
        taskWideController.abort(
          new ExecutionCancellationError({
            source: "session_prompt",
            message: "operator cancelled task",
            sessionID: root.id,
            origin: createExecutionCancellationOrigin({
              actor: "user",
              source: "task.cancel",
              surface: "panel",
              reason: "operator cancelled task",
              targetSessionID: root.id,
            }),
          }),
        )
        await rootCancelled.promise
        expect(cascadeCancelled).toEqual([
          { sessionID: child.id, cascaded: true, source: "task.cancel" },
          { sessionID: root.id, cascaded: true, source: "task.cancel" },
        ])
      },
    })
  })

  test("subscribeSessionStreamErrors unwraps NamedError payloads and verifyPromptGenerationOwner enforces receipts", async () => {
    await using project = await memoryProject()
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const target = await Session.create({ kind: "assistant", title: "Stream owner" })
        const other = await Session.create({ kind: "assistant", title: "Independent stream" })
        const captured: Array<{ reason: string; name?: string }> = []
        const unsub = SubagentRuntime.subscribeSessionStreamErrors({
          sessionID: target.id,
          agentID: "build",
          onError: (err) => captured.push(err),
        })
        try {
          const now = Date.now()
          await Bus.publish(Session.Event.Error, {
            sessionID: other.id,
            orderKey: timelineOrderKey({ domain: "session", time: now, id: other.id }),
            error: new Message.APIError({ message: "ignored other session", isRetryable: false }).toObject(),
          })
          await Bus.publish(Session.Event.Error, {
            sessionID: target.id,
            orderKey: timelineOrderKey({ domain: "session", time: now + 1, id: target.id }),
            streamRequest: {
              requestID: "req_1",
              agentID: "build",
              providerID: "test-provider",
              modelID: "test-model",
              apiModelID: "test-model",
            },
            error: new Message.APIError({ message: "HTTP 429 rate limited", isRetryable: true }).toObject(),
          })
        } finally {
          unsub()
        }
        expect(captured).toEqual([{ reason: "HTTP 429 rate limited", name: "APIError" }])

        const ownerSignal = new AbortController().signal
        expect(
          SubagentRuntime.verifyPromptGenerationOwner({
            sessionID: target.id,
            finalMessageID: "msg_1",
            authority: {
              messageOwner: () => ownerSignal,
              hasGeneration: () => true,
            },
          }),
        ).toBe(ownerSignal)

        expect(() =>
          SubagentRuntime.verifyPromptGenerationOwner({
            sessionID: target.id,
            finalMessageID: "msg_2",
            authority: {
              messageOwner: () => undefined,
              hasGeneration: () => true,
            },
          }),
        ).toThrow(`Session ${target.id} final message msg_2 has no prompt generation receipt`)
      },
    })
  })
})
