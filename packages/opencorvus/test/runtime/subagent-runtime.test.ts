import { afterEach, describe, expect, spyOn, test } from "bun:test"
import path from "node:path"
import { Bus } from "@/bus"
import { CapabilityRules } from "@/capability/rules"
import { Identifier } from "@/id/id"
import { Plugin } from "@/plugin"
import { Instance } from "@/project/instance"
import { ensureTaskMessageProtocolBridge } from "@/orchestrator/protocol/message-bridge"
import { ProtocolStore, type ProtocolEventView } from "@/protocol/store"
import { MessageStore } from "@/session/message-store"
import { PartTable } from "@/session/session.sql"
import { SubagentRuntime } from "@/runtime/subagent-runtime"
import { Session } from "@/session"
import { Database } from "@/storage/db"
import * as PromptParts from "@/session/prompt/parts"
import { BackgroundWakeup } from "@/session/background-wakeup"
import { SessionHarnessDriver } from "@/session/harness-driver"
import { SessionInbox } from "@/session/inbox"
import { Message } from "@/session/message"
import { SessionPrompt } from "@/session/prompt"
import { createExecutionCancellationOrigin, ExecutionCancellationError } from "@/session/prompt/cancellation"
import { SessionPromptState } from "@/session/prompt/state"
import { SessionStatus } from "@/session/status"
import { timelineOrderKey } from "@/timeline/order"
import { configurePermissionProject, startControlledStreamingProvider } from "../fixture/controlled-streaming-provider"
import { recordSubagentStops, resetHookProjects, trustProjectHooks } from "../fixture/hooks"
import { memoryDirectory, memoryProject } from "../fixture/memory"

afterEach(resetHookProjects)

describe("SubagentRuntime unified seam", () => {
  test("persisted run summaries decode a fixed delegation projection regardless of session metadata size", async () => {
    await using project = await memoryProject()
    await Instance.provide({ directory: project.path, fn: async () => {
      const parent = await Session.create({ kind: "assistant" })
      const model = "review-provider/notes/model"
      const child = await Session.create({
        kind: "assistant", parentID: parent.id, title: "Review notes",
        metadata: { delegation: { kind: "session-local", parentAgent: "work", model, forked: true, readOnly: true } },
      })
      const read = () => {
        using decoded = spyOn(JSON, "parse")
        const runs = SubagentRuntime.listManagedRuns(parent.id)
        const sizes = decoded.mock.calls.flatMap(([value]) =>
          typeof value === "string" && value.includes(model) ? [Buffer.byteLength(value)] : [])
        expect(runs).toMatchObject([{
          parentSessionID: parent.id, sessionID: child.id, agent: "work", status: "aborted",
          model: { providerID: "review-provider", modelID: "notes/model" }, forked: true, readOnly: true,
        }])
        return sizes
      }
      const before = read()
      expect(before).toHaveLength(1)
      await Session.mergeMetadata({ sessionID: child.id, patch: { notes: "Review observations. ".repeat(4096) } })
      expect(read()).toEqual(before)
    } })
  })

  test("a reopened mixed wait fetches text for the exact handoff and returns each original failure", async () => {
    await using project = await memoryProject()
    await Instance.provide({ directory: project.path, fn: async () => {
      const parent = await Session.create({ kind: "assistant" })
      const model = { providerID: "summary-provider", modelID: "review" }
      const create = async (finish: "stop" | "content-filter" | "error") => {
        const { id: sessionID } = await Session.create({
          kind: "assistant", parentID: parent.id, metadata: { delegation: { kind: "session-local" } },
        })
        const time = Date.now()
        const input = await Session.updateMessage({
          id: Identifier.ascending("message"), sessionID, role: "user", author: "user",
          agent: "work", model, time: { created: time },
        })
        const reply = await Session.updateMessage({
          id: Identifier.ascending("message"), sessionID, role: "assistant", author: "coding", agent: "coding",
          ...model, parentID: input.id, path: { cwd: project.path, root: project.path }, cost: 0,
          tokens: { total: 2, input: 1, output: 1, reasoning: 0, cache: { read: 0, write: 0 } },
          time: { created: time + 1 },
        })
        if (reply.role !== "assistant") throw new Error("Expected a delegated reply")
        for (const text of finish === "stop" ? ["  First", "Last  "] : ["x".repeat(128 * 1024)]) {
          await Session.updatePart({
            id: Identifier.ascending("part"), sessionID, messageID: reply.id, type: "text", text,
          })
        }
        await Session.updateMessage({
          ...reply, finish, time: { created: time + 1, completed: time + 2 },
          ...(finish === "error" && { error: new Message.AbortedError({ message: "Operator ended review" }).toObject() }),
        })
        return { sessionID, finalMessageID: reply.id }
      }
      const failed = await create("content-filter")
      const ready = await create("stop")
      const cancelled = await create("error")
      await Database.awaitEffectIdle(10_000)
      Database.close()
      using owners = spyOn(PartTable.message_id, "mapFromDriverValue")
      const wait = await SubagentRuntime.waitManagedRuns({
        parentSessionID: parent.id, sessionIDs: [failed.sessionID, ready.sessionID, cancelled.sessionID], waitMs: 0,
      })
      expect(wait.snapshots).toMatchObject([
        { ...failed, status: "error", error: expect.stringContaining("incomplete response (content-filter)") },
        { ...ready, status: "completed", handoff: "  First\n\nLast  " },
        { ...cancelled, status: "aborted", error: "Operator ended review" },
      ])
      expect(owners.mock.calls).toEqual([[ready.finalMessageID], [ready.finalMessageID]])
    } })
  })

  test("recovered run summaries stay the same size with large input extras and structured replies", async () => {
    await using project = await memoryProject()
    await Instance.provide({ directory: project.path, fn: async () => {
      const parent = await Session.create({ kind: "assistant" })
      const child = await Session.create({
        kind: "assistant", parentID: parent.id, metadata: { delegation: { kind: "session-local" } },
      })
      const model = { providerID: "summary-provider", modelID: "review" }
      const observe = async (time: number, size: number) => {
        const input = await Session.updateMessage({
          id: Identifier.ascending("message"), sessionID: child.id, role: "user", author: "user",
          agent: "work", model, extra: { notes: "n".repeat(size) }, time: { created: time },
        })
        expect(SubagentRuntime.getManagedRun(parent.id, child.id)).toMatchObject({ agent: "work", model, startedAt: time })
        const reply = await Session.updateMessage({
          id: Identifier.ascending("message"), sessionID: child.id, role: "assistant", author: "coding",
          agent: "coding", ...model, parentID: input.id, acceptedInputMessageIDs: [input.id],
          path: { cwd: project.path, root: project.path }, cost: 0,
          tokens: { total: 2, input: 1, output: 1, reasoning: 0, cache: { read: 0, write: 0 } },
          time: { created: time + 1 },
        })
        await Session.updatePart({
          id: Identifier.ascending("part"), sessionID: child.id, messageID: reply.id, type: "text", text: "Review ready",
        })
        if (reply.role !== "assistant") throw new Error("Expected a delegated reply")
        await Session.updateMessage({
          ...reply, structured: { records: "r".repeat(2 * size) },
          time: { created: time + 1, completed: time + 2 }, finish: "stop",
        })
        using decoded = spyOn(JSON, "parse")
        expect(SubagentRuntime.listManagedRuns(parent.id)).toMatchObject([{
          sessionID: child.id, agent: "coding", model, startedAt: time, endedAt: time + 2,
          finalMessageID: reply.id, status: "completed", handoff: "Review ready",
        }])
        return decoded.mock.calls.flatMap(([raw]) =>
          typeof raw === "string" && raw.includes(model.providerID) ? [Buffer.byteLength(raw)] : [])
      }
      const before = await observe(100, 0)
      expect(before.length).toBeGreaterThan(0)
      expect(await observe(200, 128 * 1024)).toEqual(before)
    } })
  })

  test.each(["stop", "content_filter"] as const)("a tool-step correction preserves delegated handoff identity on %s", async finish => {
    await using project = await memoryDirectory()
    const directory = project.path
    const model = { providerID: "local-correction", modelID: "session-prompt-owner-model" }
    const filePath = path.join(directory, "review.txt")
    await Bun.write(filePath, "The change affects three entries.")
    const controls = {
      autoRelease: false,
      promptToolCalls: [{ id: "read_changes", name: "read", arguments: { filePath } }],
      finishReasons: ["stop", finish] as const,
    }
    const provider = startControlledStreamingProvider(controls)
    try {
      await configurePermissionProject(directory, model, provider.apiURL)
      const expected = await Instance.provide({ directory, fn: async () => {
        const { id: parentSessionID } = await Session.create({ kind: "assistant", title: "Review owner" })
        const child = await SubagentRuntime.spawn({
          directory, parentID: parentSessionID, title: "Review the file",
          metadata: { delegation: { kind: "session-local", parentAgent: "coding" } },
          agent: "coding", model, promptText: "Review review.txt.",
          permission: CapabilityRules.fromConfig({ read: "allow" }),
          fallbackCancellation: { actor: "runtime", source: "delegate_agent.parent_signal", surface: "agent", reason: "cancelled" },
        })
        const sessionID = child.session.id
        const notification = Promise.withResolvers<{ isConsumed: () => boolean; finalMessageID?: string }>()
        SubagentRuntime.registerManagedRun(child, (run, isConsumed) =>
          notification.resolve({ isConsumed, finalMessageID: run.finalMessageID }))
        const deadline = AbortSignal.timeout(60_000)
        while (!provider.promptRequests()[0]) {
          deadline.throwIfAborted()
          await Bun.sleep(20)
        }
        const sibling = await Session.create({
          kind: "assistant", parentID: parentSessionID, title: "Later delegation", metadata: child.session.metadata,
        })
        const steer = await SessionHarnessDriver.open(sessionID).submit({
          type: "steer", text: "Include the entry count.", model, agent: "coding", wakeup: true,
        })
        controls.autoRelease = true
        for (const request of provider.requests) request.release()
        const outcome = await SubagentRuntime.awaitResult(child).then(
          result => ({ status: "completed" as const, handoff: result.handoff, inputMessageID: result.inputMessageID }),
          error => ({ status: "error" as const, error: error.message }),
        )
        const history = await Session.messages({ sessionID })
        expect(history.map(row => row.info.role)).toEqual(["user", "assistant", "user", "assistant"])
        expect(history[1]!.parts.find(part => part.type === "tool")).toMatchObject({
          callID: "read_changes", state: { status: "completed", output: expect.stringContaining("three entries") },
        })
        const correctionID = history[2]!.info.id
        expect(history[2]!.info).toMatchObject({ extra: { sessionInboxItemID: steer.detail?.itemID } })
        const final = history.at(-1)!.info
        expect(final).toMatchObject({
          parentID: correctionID, acceptedInputMessageIDs: [child.inputMessageID, correctionID],
        })
        if (finish === "stop") {
          expect(outcome).toEqual({ status: "completed", handoff: "provider reply 2", inputMessageID: child.inputMessageID })
        } else {
          expect(outcome.status).toBe("error")
          if (outcome.status === "error") expect(outcome.error).toContain("content-filter")
        }
        const { isConsumed, finalMessageID } = await notification.promise
        expect(finalMessageID).toBe(final.id)
        const status = outcome.status
        const result = status === "completed" ? { status, handoff: outcome.handoff } : { status, error: outcome.error }
        const collected = await SessionHarnessDriver.open(parentSessionID).submit({
          type: "subagent", action: "wait", sessionID, waitMs: 0,
        })
        expect(collected.detail).toMatchObject({
          allSettled: true, snapshots: [{ sessionID, finalMessageID: final.id, ...result }],
        })
        expect(isConsumed()).toBe(true)
        expect(SubagentRuntime.observeManagedRuns(parentSessionID, new Set([sessionID]))).toEqual([
          { sessionID, agent: "coding", startedAt: child.time.created, status: "settled" },
        ])
        expect(SessionStatus.get(sessionID)).toMatchObject({
          type: "terminal", reason: status, final_message_id: final.id,
        })
        return {
          sessionID, parentSessionID, finalMessageID: final.id, ...result,
          siblingID: sibling.id, original: history[0]!.info.time.created, correction: history[2]!.info.time.created,
          handle: child.time.created, listed: SubagentRuntime.getManagedRun(parentSessionID, sessionID)?.startedAt,
        }
      } })
      await Instance.disposeAll()
      await Instance.provide({ directory, fn: async () => {
        using owners = spyOn(PartTable.message_id, "mapFromDriverValue")
        expect((await SessionHarnessDriver.open(expected.parentSessionID).snapshot()).managedSubagents).toBe(2)
        expect(SubagentRuntime.observeManagedRuns(expected.parentSessionID, new Set([expected.sessionID]))).toEqual([
          { sessionID: expected.sessionID, agent: "coding", startedAt: expected.original, status: "settled" },
        ])
        if (expected.status === "completed") {
          const run = SubagentRuntime.getManagedRun(expected.parentSessionID, expected.sessionID)
          expect(run).toMatchObject({ finalMessageID: expected.finalMessageID, handoff: "provider reply 2" })
          expect(owners.mock.calls).toEqual([[expected.finalMessageID]])
          owners.mockClear()
          const receipt = await SessionHarnessDriver.open(expected.parentSessionID).submit({
            type: "subagent", action: "cancel", sessionID: expected.sessionID,
          })
          expect(receipt.detail).toEqual({ snapshot: run, cancelled: false, alreadySettled: true })
          expect(owners.mock.calls).toEqual([[expected.finalMessageID]])
        }
        const restored = await SubagentRuntime.waitManagedRuns({
          parentSessionID: expected.parentSessionID, sessionIDs: [expected.sessionID], waitMs: 0,
        })
        const { siblingID, original, correction, handle, listed, ...identity } = expected
        expect(restored.snapshots).toMatchObject([identity])
        expect(correction).toBeGreaterThan(original)
        expect([handle, listed, restored.snapshots[0]?.startedAt]).toEqual([original, original, original])
        const order = () => SubagentRuntime.listManagedRuns(identity.parentSessionID).map(run => run.sessionID)
        expect(order()).toEqual([siblingID, identity.sessionID])
        const resumed = await SubagentRuntime.resume({
          sessionID: identity.sessionID, agent: "coding", model, promptText: "Review the follow-up.",
          fallbackCancellation: { actor: "runtime", source: "delegate_agent.parent_signal", surface: "agent", reason: "cancelled" },
        })
        const reply = await resumed.completion
        expect(SubagentRuntime.getManagedRun(identity.parentSessionID, identity.sessionID)).toMatchObject({
          startedAt: resumed.time.created, finalMessageID: reply.finalMessageID, handoff: "provider reply 3",
        })
        expect(order()).toEqual([identity.sessionID, siblingID])
      } })
    } finally {
      controls.autoRelease = true
      for (const request of provider.requests) request.release()
      await provider.server.stop(true)
    }
  }, 150_000)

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
          agent: "coding", model,
          fallbackCancellation: {
            actor: "runtime", source: "delegate_agent.parent_signal", surface: "agent", reason: "Stop the review",
          },
        } as const
        async function delay<T>(run: () => Promise<T>) {
          entered.resolve()
          await release.promise
          return run()
        }
        const persist = PromptParts.persistMaterializedUserMessage
        using write = phase === "input commit"
          ? spyOn(PromptParts, "persistMaterializedUserMessage").mockImplementationOnce((...args) => delay(() => persist(...args)))
          : undefined
        const original = await SubagentRuntime.spawn({
          ...turn, directory, parentID: parentSessionID, title: "Review",
          metadata: { delegation: { kind: "session-local", parentAgent: "coding" } },
          promptText: "Review the original.",
          withExecutionContext: phase === "context" ? delay : undefined,
        })
        const sessionID = original.session.id
        SubagentRuntime.registerManagedRun(original)
        await entered.promise
        const cancelling = SubagentRuntime.cancelManagedRun({ parentSessionID, sessionID, reason: "Review superseded" })
        await Bun.sleep(2_100)
        expect(SubagentRuntime.getManagedRun(parentSessionID, sessionID)).toMatchObject({ sessionID, status: "running" })
        release.resolve()
        const stopped = await cancelling
        expect(stopped).toMatchObject({
          cancelled: true, snapshot: { sessionID, status: "aborted", error: "Review superseded" },
        })

        const next = await SubagentRuntime.resume({ ...turn, sessionID, promptText: "Review the replacement." })
        SubagentRuntime.registerManagedRun(next)
        const current = await next.completion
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
    const text = "    Reviewed the first receipt.  \n\tKeep the original units.\n"
    const provider = startControlledStreamingProvider({
      autoRelease: true, finishReasons: [raw === "missing" ? null : raw], promptDeltas: [{ content: text }],
    })
    try {
      const model = { providerID: "local-review", modelID: "session-prompt-owner-model" }
      await configurePermissionProject(directory, model, provider.apiURL)
      const notifications: unknown[] = []
      const result = await Instance.provide({ directory, fn: async () => {
        await (await Plugin.extensionHost()).register({
          id: "test:subagent-receipt", kind: "js-plugin",
          register(host) {
            host.registerHook("subagent.stop", (_name, input, output) => {
              notifications.push({ input, output })
              throw new Error("Receipt observer is unavailable")
            })
          },
        })
        const parent = await Session.create({ kind: "assistant", title: "Review owner" })
        const child = await SubagentRuntime.spawn({
          directory, parentID: parent.id, title: "Review receipts",
          metadata: { delegation: { kind: "session-local", parentAgent: "coding" } },
          agent: "coding", model, promptText: "Review the receipts.",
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
        expect(notifications).toEqual([{
          input: {
            sessionID: result.sessionID, parentSessionID: result.parentSessionID,
            agent: "coding", finalMessageID: result.finalMessageID,
          },
          output: { text },
        }])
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

  test.each([
    ["read failure", "error"],
    ["structured cancellation", "aborted"],
    ["native abort", "aborted"],
    ["parent stop before settlement", "aborted"],
    ["parent stop after commit", "error"],
  ] as const)("a committed child input retains its %s disposition when reading its parts fails", async (scenario, reason) => {
    await using project = await memoryProject()
    const directory = project.path
    const model = { providerID: "local-delegation", modelID: "session-prompt-owner-model" }
    const provider = startControlledStreamingProvider({ autoRelease: true })
    try {
      await configurePermissionProject(directory, model, provider.apiURL)
      const stop = new AbortController()
      const stopReason = "Stop this delegated review"
      const failure = scenario === "structured cancellation" ? new ExecutionCancellationError({
        source: "session_prompt",
        message: "Operator stopped this review",
        origin: createExecutionCancellationOrigin({
          actor: "user", source: "session.abort", surface: "runtime", reason: "Operator stopped this review",
        }),
      }) : scenario === "native abort" ? new DOMException("Child read cancelled", "AbortError")
        : new Error("Failed to read the committed child input")
      const detail = scenario === "parent stop before settlement" ? stopReason : failure.message
      const child = await Instance.provide({ directory, fn: async () => {
        ensureTaskMessageProtocolBridge()
        const parent = await Session.create({ kind: "assistant", title: "Review owner" })
        const origin = await SessionPrompt.prompt({
          sessionID: parent.id, agent: "coding", author: "user", noReply: true, model,
          parts: [{ type: "text", text: "Review this session." }],
        })
        // Settlement can finish later than its committed receipt when a subscriber is busy.
        const committed = Promise.withResolvers<ProtocolEventView>()
        const observe = ProtocolStore.subscribeEvents(event => {
          if (event.payload?.parentSessionID === parent.id && SessionStatus.Info.parse(event.payload.status).type === "terminal") {
            committed.resolve(event)
          }
        }, { types: [SessionStatus.Event.Status.type] })
        using observer = { [Symbol.dispose]: observe }
        const unsubscribe = Bus.subscribe(SessionStatus.Event.Status, async ({ properties }) => {
          if (properties.status.type !== "terminal") return
          const event = await committed.promise
          expect(event.payload).toMatchObject({ inputMessageID: properties.inputMessageID, status: properties.status })
          if (scenario === "parent stop after commit") {
            stop.abort(stopReason)
          }
          await Bun.sleep(20)
        })
        using subscription = { [Symbol.dispose]: unsubscribe }
        const run = await SubagentRuntime.spawn({
          directory, parentID: parent.id, title: "Review", signal: stop.signal,
          metadata: { delegation: { kind: "session-local", parentAgent: "coding" } },
          agent: "coding", model, promptText: "Review this session.",
          fallbackCancellation: {
            actor: "runtime", source: "delegate_agent.parent_signal", surface: "agent", reason: "Stop the review",
          },
          withExecutionContext: async (execute) => {
            using read = spyOn(MessageStore, "get").mockRejectedValueOnce(failure)
            try {
              return await execute()
            } finally {
              if (scenario === "parent stop before settlement") stop.abort(stopReason)
            }
          },
        })
        SubagentRuntime.registerManagedRun(run)
        await expect(run.completion).rejects.toBe(failure)
        if (scenario === "parent stop before settlement" || scenario === "parent stop after commit") {
          expect(run.signal.reason).toBe(stopReason)
        }
        const expected = { sessionID: run.session.id, parentSessionID: parent.id, status: reason, error: detail }
        const live = SubagentRuntime.getManagedRun(parent.id, run.session.id)!
        expect(live).toMatchObject(expected)
        if (reason === "error") {
          const owner = SessionPromptState.start(parent.id, directory)
          if (!owner) throw new Error("Expected the parent to hold its prompt")
          try {
            await BackgroundWakeup.notifySubagentSettled({
              directory, originMessageID: origin.info.id, snapshot: live, isConsumed: () => false,
            })
            expect(SessionInbox.state(parent.id).nextTurn).toMatchObject([{
              requestID: `subagent-settled:${run.session.id}:${live.endedAt}`, sourceKind: "subagent",
            }])
          } finally {
            await SessionPromptState.finish(parent.id, owner, directory)
          }
        }
        return { sessionID: run.session.id, inputID: run.inputMessageID, created: run.time.created, expected, live }
      } })
      await Instance.disposeAll()
      await Instance.provide({ directory, fn: async () => {
        const input = await MessageStore.get({ sessionID: child.sessionID, messageID: child.inputID })
        expect(input.info).toMatchObject({ role: "user", id: child.inputID, sessionID: child.sessionID })
        expect(input.parts.find(part => part.type === "text")?.text).toBe("Review this session.")
        const receipt = ProtocolStore.latestSessionOccurrenceEvent(child.sessionID, "agent.execution.lifecycle", child.inputID)
        expect(receipt?.payload).toMatchObject({
          inputMessageID: child.inputID, status: { type: "terminal", reason, error: detail },
        })
        expect(child.created).toBe(input.info.time.created)
        const { parentSessionID } = child.expected
        const wait = await SubagentRuntime.waitManagedRuns({ parentSessionID, sessionIDs: [child.sessionID], waitMs: 0 })
        expect(wait).toMatchObject({ allSettled: true, timedOut: false, snapshots: [{ ...child.expected, endedAt: receipt!.time.emitted }] })
        expect(SubagentRuntime.listManagedRuns(parentSessionID)).toMatchObject([child.expected])
        expect(SubagentRuntime.getManagedRun(parentSessionID, child.sessionID)).toMatchObject(child.expected)
        if (reason === "error") {
          const next = SessionInbox.enqueue({
            sessionID: parentSessionID, sourceKind: "user", agent: "coding", requestID: "next-review",
            parts: [{ type: "text", text: "Check another session." }],
          }, { wakeup: false })
          const collected = await SessionHarnessDriver.open(parentSessionID).submit({
            type: "subagent", action: "wait", sessionID: child.sessionID, waitMs: 0,
          })
          expect(collected.detail).toMatchObject({ allSettled: true, snapshots: [child.expected] })
          expect(SessionInbox.state(parentSessionID).nextTurn.map(item => item.id)).toEqual([next.item.id])
        }
        expect(child.live.endedAt).toBe(receipt!.time.emitted)
      } })
    } finally {
      await provider.server.stop(true)
    }
  }, 60_000)

  test.each(["spawn", "fork", "harness fork"])("withdrawal during %s preparation preserves the retry's child identity", async operation => {
    await using project = await memoryProject()
    const directory = project.path
    await Instance.provide({ directory, fn: async () => {
      const parent = await Session.create({ kind: "assistant", title: "Parent review" })
      const caller = new AbortController()
      const reason = new Error("Withdraw before creating the child")
      const turn = {
        agent: "coding", model: { providerID: "test", modelID: "review" },
        promptText: "Review the invoice.", signal: caller.signal, title: "Withdrawn",
        fallbackCancellation: { actor: "runtime", source: "delegate_agent.parent_signal", surface: "agent", reason: reason.message },
      } as const
      const opening = operation === "harness fork"
        ? SessionHarnessDriver.open(parent.id).submit({ type: "fork", purpose: "subagent" }, { signal: caller.signal })
        : operation === "spawn"
          ? SubagentRuntime.spawn({ ...turn, parentID: parent.id, directory })
          : SubagentRuntime.fork({ ...turn, sourceSessionID: parent.id })
      caller.abort(reason)
      const outcome = await opening.then(async handle => {
        if ("completion" in handle) await handle.completion.catch(() => undefined)
        return handle
      }, error => error)
      const retry = await Session.createNext({ kind: "assistant", parentID: parent.id, directory, title: "Accepted" })
      expect((await Session.children(parent.id)).map(row => row.id)).toEqual([retry.id])
      expect(outcome).toBe(reason)
    } })
  }, 30_000)

  test("spawn, resume, and fork return their own persisted inputs and real child replies", async () => {
    await using project = await memoryProject()
    const directory = project.path
    await trustProjectHooks(directory)
    const receipts = await recordSubagentStops(directory)
    const model = { providerID: "local-delegation", modelID: "session-prompt-owner-model" }
    const provider = startControlledStreamingProvider({ autoRelease: true })
    try {
      await configurePermissionProject(directory, model, provider.apiURL)
      const recorded = await Instance.provide({ directory, fn: async () => {
        const parent = await Session.createNext({ kind: "assistant", directory, title: "Parent session" })
        const turn = {
          agent: "coding", model,
          fallbackCancellation: {
            actor: "runtime", source: "delegate_agent.parent_signal", surface: "agent", reason: "cancelled",
          },
        } as const
        const spawned = await SubagentRuntime.spawn({
          ...turn, parentID: parent.id, directory, title: "Spawned child", promptText: "first brief",
        })
        const registered = SubagentRuntime.registerManagedRun(spawned)
        const initial = await SubagentRuntime.awaitResult(spawned)
        expect(initial.session.parentID).toBe(parent.id)
        expect(registered).toMatchObject({ parentSessionID: parent.id, sessionID: initial.session.id, status: "running" })
        const reason = Object.freeze({ request: "withdrawn review" })
        const withdrawn = { ...turn, signal: AbortSignal.abort(reason), promptText: "Withdrawn review" }
        const rejected = await Promise.allSettled([
          SubagentRuntime.spawn({ ...withdrawn, parentID: parent.id, directory, title: "Withdrawn" }),
          SubagentRuntime.resume({ ...withdrawn, sessionID: initial.session.id }),
          SubagentRuntime.fork({ ...withdrawn, sourceSessionID: parent.id }),
        ])
        for (const result of rejected) {
          expect(result.status).toBe("rejected")
          if (result.status === "rejected") expect(result.reason).toBe(reason)
        }
        expect(SessionStatus.get(initial.session.id)).toMatchObject({
          type: "terminal", reason: "completed", final_message_id: initial.finalMessageID,
        })
        const resumed = await SubagentRuntime.resume({
          ...turn, sessionID: initial.session.id, promptText: "follow-up brief",
        })
        const next = await SubagentRuntime.awaitResult(resumed)
        expect(next.session.id).toBe(initial.session.id)
        const forked = await SubagentRuntime.fork({
          ...turn, sourceSessionID: parent.id, promptText: "forked investigation",
          metadata: { delegation: { kind: "session-local", parentAgent: turn.agent, readOnly: true, forked: true } },
          permission: CapabilityRules.fromConfig({ edit: "deny", write: "deny", bash: "deny" }),
        })
        const running = SubagentRuntime.registerManagedRun(forked)
        const branch = await SubagentRuntime.awaitResult(forked)
        expect(await receipts()).toEqual([initial, next, branch].map(outcome => ({
          event: "SubagentStop", project_dir: directory, session_id: outcome.session.id,
          parent_session_id: parent.id, agent: "coding", final_message_id: outcome.finalMessageID,
        })))
        const reloaded = await Session.get(branch.session.id)
        expect(reloaded).toMatchObject({ parentID: parent.id, title: "Parent session (fork #1)" })
        expect(CapabilityRules.evaluate("edit", "*", reloaded.permission).action).toBe("deny")
        const identity = { sessionID: reloaded.id, parentSessionID: parent.id, agent: turn.agent, model, readOnly: true, forked: true }
        expect(reloaded.metadata?.delegation).toMatchObject({ readOnly: true, forked: true })
        expect(running).toMatchObject({ ...identity, status: "running" })
        const settled = { ...identity, status: "completed", finalMessageID: branch.finalMessageID, handoff: branch.handoff }
        expect(SubagentRuntime.getManagedRun(parent.id, reloaded.id)).toMatchObject(settled)
        for (const [handle, outcome, ordinal, prompt] of [
          [spawned, initial, 1, "first brief"], [resumed, next, 2, "follow-up brief"],
          [forked, branch, 3, "forked investigation"],
        ] as const) {
          expect(outcome.inputMessageID).toBe(handle.inputMessageID)
          expect(outcome.handoff).toBe(`provider reply ${ordinal}`)
          const history = await Session.messages({ sessionID: handle.session.id })
          const input = history.find(row => row.info.id === handle.inputMessageID)
          expect(input?.parts.find(part => part.type === "text")?.text).toBe(prompt)
          expect(history.find(row => row.info.id === outcome.finalMessageID)?.info).toMatchObject({
            role: "assistant", parentID: handle.inputMessageID, finish: "stop",
          })
        }
        const root = await SubagentRuntime.spawn({ ...turn, directory, title: "Standalone", promptText: "Review directly." })
        expect((await SubagentRuntime.awaitResult(root)).handoff).toBe("provider reply 4")
        expect(() => SubagentRuntime.registerManagedRun(root))
          .toThrow(`Cannot register subagent session ${root.session.id} without a parent`)
        return settled
      } })
      await Instance.disposeAll()
      await Instance.provide({ directory, fn: async () => {
        expect(SubagentRuntime.getManagedRun(recorded.parentSessionID, recorded.sessionID)).toMatchObject(recorded)
      } })
    } finally {
      await provider.server.stop(true)
    }
  }, 150_000)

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
