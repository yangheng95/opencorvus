import type { z } from "zod"
import type { SessionConnectedEvent } from "@/engine/model-conversation"
import type { Message } from "@/session/message"
import type { SessionInbox } from "@/session/inbox"
import { afterEach, expect, test } from "bun:test"
import path from "node:path"
import { Identifier } from "@/id/id"
import { requireTask } from "@/engine/store"
import { ProtocolStore } from "@/protocol/store"
import { Database } from "@/storage/db"
import { createRightSidebarConversationSession } from "@/chat/session"
import { Instance, runOutsideInstanceContext } from "@/project/instance"
import { ProjectMemory } from "@/memory/project-memory"
import { SubagentRuntime } from "@/runtime/subagent-runtime"
import { ensureSessionProtocolBridge } from "@/protocol/session-mirror"
import { Server } from "@/server/server"
import { SessionEventStreamTestHooks } from "@/server/routes/session"
import { SessionSummary } from "@/session/summary"
import { Session } from "@/session"
import { SessionHarnessDriver } from "@/session/harness-driver"
import { MessageStore } from "@/session/message-store"
import { SessionPromptState } from "@/session/prompt/state"
import { SessionPrompt } from "@/session/prompt"
import { SessionPromptOwner } from "@/session/prompt/owner"
import { SessionWake } from "@/session/wake"
import { awaitWithAbort } from "@/util/abort"
import { SessionWakeHub } from "@/session/wake-hub"
import { memoryDirectory, memoryProject, resetMemoryDatabase } from "../fixture/memory"
import { configurePermissionProject, startControlledStreamingProvider } from "../fixture/controlled-streaming-provider"
import { createEngineGitCheckpointTask } from "../fixture/engine-git"

afterEach(async () => {
  SessionEventStreamTestHooks.afterConversationSnapshotRead = undefined
  Server.resetProjectRoutesAppForTest()
  await Instance.disposeAll()
  await resetMemoryDatabase()
})

type StreamPayloads = {
  "session.connected": z.output<typeof SessionConnectedEvent>["payload"]
  "session.inbox.updated": { view: SessionInbox.View }
  "message.updated": { info: Message.Info }
  "message.part.updated": { part: Message.VisiblePart }
  "agent.execution.lifecycle": { inputMessageID: string; status: { type: string } }
  "session.diff": { sessionID: string; diff: unknown }
}

type StreamEvent<T extends string> = {
  type: T
  event_id: string
  sequence: number
  task_id: string
  payload: T extends keyof StreamPayloads ? StreamPayloads[T] : unknown
}

function eventReader(response: Response) {
  const reader = response.body!.getReader()
  const decoder = new TextDecoder()
  let buffer = ""
  return {
    async next<T extends string>(type: T, timeout = 3000): Promise<StreamEvent<T>> {
      const deadline = Date.now() + timeout
      let lastEvent = "none"
      for (;;) {
        const boundary = buffer.indexOf("\n\n")
        if (boundary >= 0) {
          const frame = buffer.slice(0, boundary)
          buffer = buffer.slice(boundary + 2)
          const data = frame.split("\n").filter((line) => line.startsWith("data:")).map((line) => line.slice(5).trimStart()).join("\n")
          if (data) {
            const event = JSON.parse(data)
            if (event.type === type) return event
            lastEvent = event.type
          }
          continue
        }
        let timer: ReturnType<typeof setTimeout> | undefined
        try {
          const item = await Promise.race([
            reader.read(),
            new Promise<never>((_, reject) => {
              timer = setTimeout(() => reject(new Error(`Session stream timed out reading ${type} after ${lastEvent}`)), Math.max(1, deadline - Date.now()))
            }),
          ])
          if (item.done) throw new Error(`Session stream ended while reading ${type}`)
          buffer += decoder.decode(item.value, { stream: true }).replace(/\r\n/g, "\n")
        } finally {
          if (timer) clearTimeout(timer)
        }
      }
    },
    close: () => reader.cancel(),
  }
}

type PeerOperation = "send" | "accept" | "settle" | "enqueue" | "reorder" | "clear" | "progress" | "retry" | "tool-step"
  | "memory-notice" | "memory-ack" | "stream-reply" | "retry-reply"

function startPeer(directory: string, sessionID: string, messageID: string, operation: PeerOperation, progressPartID?: string) {
  const root = process.env.OPENCORVUS_TEST_PROCESS_ROOT
  if (!root) throw new Error("The repository test runtime is required")
  return Bun.spawn([
    process.execPath, `--config=${path.resolve(import.meta.dir, "../empty-bunfig.toml")}`,
    path.resolve(import.meta.dir, "../fixture/peer-session-publication.ts"),
    root, Database.Path(), directory, sessionID, messageID, operation, ...(progressPartID ? [progressPartID] : []),
  ], { cwd: path.resolve(import.meta.dir, "../.."), env: process.env, stdin: "pipe", stdout: "pipe", stderr: "pipe" })
}

async function publishFromPeer(directory: string, sessionID: string, messageID: string, operation: Exclude<PeerOperation, "progress">) {
  const child = startPeer(directory, sessionID, messageID, operation)
  child.stdin.end()
  const [code, diagnostic] = await Promise.all([child.exited, new Response(child.stderr).text()])
  expect(code, diagnostic).toBe(0)
}

test.each(["complete", "interrupt", "resume", "retry", "steer"] as const)("a peer reply settles the exact wake on %s", async (action) => {
  await using project = await memoryDirectory()
  const filePath = path.join(project.path, "review.txt")
  if (action === "steer") await Bun.write(filePath, "Three entries changed.")
  const controls = {
    autoRelease: false, failPromptFrom: action === "retry" ? 1 : undefined,
    promptToolCalls: action === "steer" ? [{ id: "read_changes", name: "read", arguments: { filePath } }] : undefined,
  }
  const provider = startControlledStreamingProvider(controls)
  const model = { providerID: "local-peer-wake", modelID: "session-prompt-owner-model" }
  try {
    await configurePermissionProject(project.path, model, provider.apiURL)
    await Instance.provide({ directory: project.path, fn: async () => {
      const { id: parentSessionID } = await Session.create({ kind: "assistant", title: "Peer supervisor" })
      const { id: sessionID } = await Session.create({
        kind: "assistant", title: "Peer wake", parentID: parentSessionID,
        metadata: { delegation: { kind: "session-local", parentAgent: "coding" } },
      })
      let retryInput: string | undefined
      if (action === "resume" || action === "retry") {
        const handle = await SubagentRuntime.resume({
          sessionID, agent: "coding", model, promptText: "Prepare the first report.",
          fallbackCancellation: {
            actor: "runtime", source: "delegate_agent.parent_signal", surface: "agent", reason: "Parent stopped",
          },
        })
        SubagentRuntime.registerManagedRun(handle)
        const ready = AbortSignal.timeout(45_000)
        while (!provider.promptRequests().length) {
          ready.throwIfAborted()
          await Bun.sleep(20)
        }
        provider.promptRequests()[0]!.release()
        const first = await SubagentRuntime.waitManagedRuns({ parentSessionID, sessionIDs: [sessionID], waitMs: 60_000 })
        await SessionPromptState.release(sessionID, project.path)
        if (action === "retry") {
          const failed = (await Session.messages({ sessionID })).find(row => row.info.role === "assistant")!
          expect(failed.info).toMatchObject({ finish: "error", parentID: handle.inputMessageID })
          expect(first.snapshots).toMatchObject([{ status: "error", sessionID, finalMessageID: failed.info.id }])
          retryInput = handle.inputMessageID
          controls.failPromptFrom = undefined
        } else {
          expect(first.snapshots).toMatchObject([{
            status: "completed", finalMessageID: (await handle.completion).finalMessageID, handoff: "provider reply 1",
          }])
        }
      }
      const previous = provider.promptRequests().length
      const message = retryInput ? await MessageStore.get({ sessionID, messageID: retryInput }) : await SessionPrompt.prompt({
        sessionID, model, agent: "coding", author: "user", noReply: true,
        parts: [{ type: "text", text: "Report the observed result." }],
      })
      const messageID = message.info.id
      const peer = startPeer(project.path, sessionID, messageID, retryInput ? "retry-reply" : "stream-reply")
      const diagnostic = new Response(peer.stderr).text()
      const startup = AbortSignal.timeout(90_000)
      try {
        while (provider.promptRequests().length === previous) {
          if (peer.exitCode !== null) throw new Error(await diagnostic)
          startup.throwIfAborted()
          await Bun.sleep(25)
        }
        expect(SessionPromptOwner.activeExecution(sessionID)).toMatchObject({
          inputMessageID: messageID, authority: { owner_pid: peer.pid },
        })
        const target = { parentSessionID, sessionIDs: [sessionID] }
        const poll = await SubagentRuntime.waitManagedRuns({ ...target, waitMs: 0 })
        expect({
          single: SubagentRuntime.getManagedRun(parentSessionID, sessionID)?.status,
          list: SubagentRuntime.listManagedRuns(parentSessionID).map(run => run.status),
          compacted: SubagentRuntime.listManagedRuns(parentSessionID, new Set()).map(run => run.status),
          poll,
        }).toMatchObject({
          single: "running", list: ["running"], compacted: ["running"],
          poll: { allSettled: false, timedOut: true, snapshots: [{ sessionID, status: "running" }] },
        })
        await expect(SubagentRuntime.cancelManagedRun({ parentSessionID, sessionID })).rejects.toBeInstanceOf(Session.BusyError)
        const stop = new AbortController()
        const abandoned = SubagentRuntime.waitManagedRuns({ ...target, signal: stop.signal })
        stop.abort(new Error("Stop observing the child"))
        await expect(abandoned).rejects.toBe(stop.signal.reason)
        const childResult = SubagentRuntime.waitManagedRuns({ ...target, waitMs: 60_000 })
        if (action === "steer") {
          const correction = await SessionHarnessDriver.open(sessionID).submit({
            type: "steer", agent: "coding", text: "Include the count.", model, wakeup: true,
          })
          provider.promptRequests()[0]!.release()
          while (!provider.promptRequests()[1]) {
            if (peer.exitCode !== null) throw new Error(await diagnostic)
            startup.throwIfAborted()
            await Bun.sleep(25)
          }
          const history = await Session.messages({ sessionID })
          const step = history.find(row => row.info.role === "user" && row.info.extra?.sessionInboxItemID === correction.detail?.itemID)
          const final = history.at(-1)!.info
          expect(final).toMatchObject({
            role: "assistant", parentID: step!.info.id, acceptedInputMessageIDs: [messageID, step!.info.id],
          })
          expect(SessionPromptOwner.activeExecution(sessionID)).toMatchObject({
            inputMessageID: step!.info.id, assistantMessageID: final.id, authority: { owner_pid: peer.pid },
          })
          const during = await SubagentRuntime.waitManagedRuns({ ...target, waitMs: SessionWakeHub.PEER_LIVENESS_INTERVAL_MS * 2 })
          expect(during).toMatchObject({
            timedOut: true, snapshots: [{ sessionID, status: "running", startedAt: message.info.time.created }],
          })
          provider.promptRequests()[1]!.release()
          expect(await childResult).toMatchObject({
            allSettled: true, timedOut: false, snapshots: [{
              sessionID, status: "completed", startedAt: message.info.time.created, finalMessageID: final.id, handoff: "provider reply 2",
            }],
          })
          return
        }
        if (action === "resume" || action === "retry") {
          provider.promptRequests()[previous]!.release()
          const settled = await childResult
          expect(settled).toMatchObject({
            allSettled: true, timedOut: false, snapshots: [{ sessionID, status: "completed", handoff: "provider reply 2" }],
          })
          expect(SubagentRuntime.getManagedRun(parentSessionID, sessionID)).toEqual(settled.snapshots[0])
          expect(SubagentRuntime.listManagedRuns(parentSessionID)).toEqual(settled.snapshots)
          return
        }
        async function observe(signal?: AbortSignal, retryFailedReply = false) {
          const admitted = Promise.withResolvers<number | undefined>()
          const receipt = SessionWake.resumePersistedWakeWithReceipt({
            sessionID, messageID, directory: project.path, signal, retryFailedReply,
            ownerPreflight: db => admitted.resolve(SessionPromptOwner.currentInTransaction(db, sessionID)?.owner_pid),
          })
          expect(await awaitWithAbort(admitted.promise, startup)).toBe(peer.pid)
          return receipt
        }
        if (action === "interrupt") {
          const waiting = await observe()
          const retry = await observe(undefined, true)
          controls.autoRelease = true
          peer.stdin.write("interrupt")
          await peer.stdin.flush()
          const results = await awaitWithAbort(
            Promise.all([waiting.completion, retry.completion]), AbortSignal.timeout(30_000),
          )
          const replies = (await Session.messages({ sessionID })).filter(row => row.info.role === "assistant")
          const assistant = replies[0]?.info
          if (assistant?.role !== "assistant" || assistant.error?.name !== "MessageAbortedError") {
            throw new Error("Expected a persisted operator cancellation")
          }
          const cancellation = assistant.error.data.cancellation
          expect(cancellation).toMatchObject({ source: "session.abort", actor: "user", targetSessionID: sessionID })
          const expected = { ok: false, error: "Operator stopped the peer request", cancellation }
          expect(results).toEqual([expected, expected])
          expect(await childResult).toMatchObject({
            allSettled: true, timedOut: false, snapshots: [{ sessionID, status: "aborted" }],
          })
          for (const receipt of [waiting, retry]) {
            await expect(receipt.activation).rejects.toMatchObject({ name: "ExecutionCancellationError", origin: cancellation })
          }
          expect(await SessionWake.resumePersistedWake({
            sessionID, messageID, directory: project.path, retryFailedReply: true,
          })).toEqual(expected)
          // Exercise local admission after the prior process has released the Session.
          await awaitWithAbort(peer.exited, AbortSignal.timeout(30_000))
          await expect(SessionPrompt.loop({
            sessionID, reply_to_message_id: messageID, retry_failed_reply: true,
          })).rejects.toMatchObject({ name: "ExecutionCancellationError", origin: cancellation })
          expect(replies.map(row => row.info)).toMatchObject([{ parentID: messageID, finish: "error" }])
          expect(provider.promptRequests()).toHaveLength(1)
          return
        }
        const controller = new AbortController()
        const interrupted = await observe(controller.signal)
        const waiting = await observe()
        controller.abort(new Error("Stop waiting for the peer"))
        const cancelled = await awaitWithAbort(interrupted.completion, AbortSignal.timeout(5_000))
        await expect(awaitWithAbort(interrupted.activation, AbortSignal.timeout(5_000))).rejects.toThrow("Stop waiting for the peer")
        const next = await SessionPrompt.prompt({
          sessionID, model, agent: "coding", author: "user", noReply: true,
          parts: [{ type: "text", text: "Review the next item separately." }],
        })
        expect(next.info).toMatchObject({ role: "user", pendingDelivery: true })
        expect(SubagentRuntime.getManagedRun(parentSessionID, sessionID)).toMatchObject({
          status: "running", startedAt: message.info.time.created,
        })
        provider.promptRequests()[0]!.release()
        // The owner can advance before observers see the first commit. Hold
        // the real second request so both waits must resolve independently.
        const advanced = AbortSignal.timeout(30_000)
        while (provider.promptRequests().length < 2) {
          if (peer.exitCode !== null) throw new Error(await diagnostic)
          advanced.throwIfAborted()
          await Bun.sleep(25)
        }
        expect(SessionPromptOwner.activeExecution(sessionID)).toMatchObject({
          inputMessageID: next.info.id, authority: { owner_pid: peer.pid },
        })
        const completed = await awaitWithAbort(waiting.completion, AbortSignal.timeout(30_000))
        const activation = await awaitWithAbort(waiting.activation, AbortSignal.timeout(5_000))
        const replies = (await Session.messages({ sessionID })).filter(row => row.info.role === "assistant")
        expect(replies.map(row => row.info)).toMatchObject([
          { parentID: messageID, finish: "stop" }, { parentID: next.info.id },
        ])
        expect(await childResult).toMatchObject({
          allSettled: true, timedOut: false,
          snapshots: [{ sessionID, status: "completed", finalMessageID: replies[0]!.info.id, handoff: "provider reply 1" }],
        })
        expect({ completed, activation, cancelled }).toMatchObject({
          completed: { ok: true },
          activation: { replyMessageID: replies[0]!.info.id },
          cancelled: { ok: false, cancellation: { source: "runtime.prompt_owner", messageID, reason: "Stop waiting for the peer" } },
        })
        const second = SessionWake.resumePersistedWakeWithReceipt({ sessionID, messageID: next.info.id, directory: project.path })
        provider.promptRequests()[1]!.release()
        expect(await awaitWithAbort(second.completion, AbortSignal.timeout(30_000))).toMatchObject({ ok: true })
        expect(await second.activation).toMatchObject({ replyMessageID: replies[1]!.info.id })
        const history = (await Session.messages({ sessionID })).filter(row => row.info.role === "assistant")
        expect(history.map(row => row.info)).toMatchObject([
          { parentID: messageID, finish: "stop" }, { parentID: next.info.id, finish: "stop" },
        ])
        expect(provider.promptRequests()).toHaveLength(2)
      } finally {
        controls.autoRelease = true
        for (const request of provider.requests) request.release()
        peer.stdin.end()
        await SessionPromptState.release(sessionID, project.path)
        await peer.exited
        expect(peer.exitCode, await diagnostic).toBe(0)
      }
    } })
  } finally {
    await provider.server.stop(true)
  }
}, 150_000)

test("a peer memory notice and its acknowledgement reach the open Work Ledger", async () => {
  await using project = await memoryProject("peer-memory")
  await Instance.provide({
    directory: project.path,
    fn: async () => {
      const session = await createRightSidebarConversationSession("work")
      const generation = Identifier.ascending("message")
      await Database.awaitEffectIdle(5_000)
      const abort = new AbortController()
      const ledger = eventReader(await Server.App().request("/work-ledger/events", { signal: abort.signal }))
      try {
        await ledger.next("work-ledger.connected")
        for (const operation of ["memory-notice", "memory-ack"] as const) {
          await publishFromPeer(project.path, session.id, generation, operation)
          expect(await ledger.next("work-ledger.changed")).toMatchObject({
            projectID: session.projectID, sourceType: ProjectMemory.Event.NoticeChanged.type,
          })
          expect(ProjectMemory.read(session.projectID).notice).toMatchObject({
            generation, status: "capacity_reached", acknowledged: operation === "memory-ack",
          })
        }
      } finally {
        abort.abort()
        await ledger.close()
      }
    },
  })
}, 60_000)

test("active Task replay directs a reader to the committed peer input for the selected Task", async () => {
  await using project = await memoryProject("peer-task-stream")
  await Instance.provide({
    directory: project.path,
    fn: async () => {
      const taskID = await createEngineGitCheckpointTask({ projectPath: project.path, title: "Cross-process handoff" })
      const sessionID = requireTask(taskID).session_id!
      const messageID = Identifier.ascending("message")
      const headers = { "x-opencorvus-directory": project.path }
      const abort = new AbortController()
      const response = await runOutsideInstanceContext(() =>
        Server.App().request(`/task/${taskID}/events?after_live=0`, { signal: abort.signal }),
      )
      expect(response.status).toBe(200)
      const events = eventReader(response)
      try {
        expect((await events.next("task.connected")).task_id).toBe(taskID)
        await publishFromPeer(project.path, sessionID, messageID, "send")
        const tail = await Server.App().request(`/task/${taskID}/conversation`, { headers })
        expect(tail.status).toBe(200)
        expect((await tail.json()).transcript).toContainEqual(expect.objectContaining({
          info: expect.objectContaining({ id: messageID, sessionID }),
          parts: expect.arrayContaining([expect.objectContaining({ text: "Please verify the transfer." })]),
        }))
        const expired = await events.next("task.live_replay_expired")
        expect(expired).toMatchObject({ task_id: taskID, payload: { taskID } })
        const cursor = ProtocolStore.latestTaskSequence(taskID)
        const resumed = eventReader(await runOutsideInstanceContext(() =>
          Server.App().request(`/task/${taskID}/events?after=${cursor}`, { signal: abort.signal }),
        ))
        const ledger = eventReader(await runOutsideInstanceContext(() =>
          Server.App().request("/work-ledger/events", { signal: abort.signal }),
        ))
        try {
          expect((await resumed.next("task.connected")).task_id).toBe(taskID)
          await ledger.next("work-ledger.connected")
          await publishFromPeer(project.path, sessionID, messageID, "settle")
          const settled = ProtocolStore.latestTaskEvent(taskID, "task.settled")!
          expect(await resumed.next("task.settled")).toMatchObject({
            task_id: taskID, event_id: settled.id, sequence: settled.sequence,
            payload: { dispositionID: settled.payload?.dispositionID, summary: "Peer completed the transfer" },
          })
          // The fixture releases the pending ingress with a recorded
          // infrastructure disposition before it publishes the idle receipt.
          const release = ProtocolStore.latestTaskEvent(taskID, "task.infrastructure.failed")!
          expect(await ledger.next("work-ledger.changed")).toMatchObject({
            sourceType: "task.infrastructure.failed", taskID, sequence: release.sequence,
          })
          expect(await ledger.next("work-ledger.changed")).toMatchObject({
            sourceType: "task.settled", taskID, sequence: settled.sequence,
          })
        } finally {
          await ledger.close()
          await resumed.close()
        }
      } finally {
        abort.abort()
        await events.close()
      }
    },
  })
}, 60_000)

test("a peer's inbox edits reach an open Session stream before message admission", async () => {
  await using project = await memoryProject("peer-inbox")
  await Instance.provide({
    directory: project.path,
    fn: async () => {
      ensureSessionProtocolBridge()
      const { id } = await createRightSidebarConversationSession("work")
      const requestID = Identifier.ascending("message")
      const subscribe = async () => eventReader(await Server.App().request(`/session/${id}/events`, {
        headers: { "x-opencorvus-directory": project.path },
      }))
      const events = await subscribe()
      try {
        const initial = (await events.next("session.connected")).payload.conversationSnapshot.inbox
        expect(initial).toMatchObject({ sessionID: id, revision: 0, nextTurn: [] })
        await publishFromPeer(project.path, id, requestID, "enqueue")
        const first = (await events.next("session.inbox.updated")).payload.view
        expect(first).toMatchObject({
          sessionID: id, revision: 1, parked: true, nextTurn: [{ requestID, textPreview: "First request" }],
        })
        await publishFromPeer(project.path, id, requestID, "reorder")
        let current = first
        while (current.revision < 4) current = (await events.next("session.inbox.updated")).payload.view
        expect(current).toMatchObject({
          sessionID: id, revision: 4, parked: true,
          nextTurn: [{ textPreview: "Urgent request" }, { id: first.nextTurn[0].id, textPreview: "Revised request" }],
        })
        const reconnected = await subscribe()
        try {
          expect((await reconnected.next("session.connected")).payload.conversationSnapshot.inbox).toEqual(current)
          await publishFromPeer(project.path, id, requestID, "clear")
          for (const stream of [events, reconnected]) {
            expect((await stream.next("session.inbox.updated")).payload.view).toMatchObject({
              sessionID: id, revision: 5, nextTurn: [], parked: false,
            })
          }
        } finally {
          await reconnected.close()
        }
      } finally {
        await events.close()
      }
    },
  })
}, 60_000)

test("an open Session stream follows a peer's queued input and its exact assistant acceptance", async () => {
  await using project = await memoryProject("peer-stream")
  await Instance.provide({
    directory: project.path,
    fn: async () => {
      ensureSessionProtocolBridge()
      const session = await createRightSidebarConversationSession("work")
      const messageID = Identifier.ascending("message")
      const abort = new AbortController()
      const response = await Server.App().request(`/session/${session.id}/events`, {
        headers: { "x-opencorvus-directory": project.path }, signal: abort.signal,
      })
      const events = eventReader(response)
      try {
        expect((await events.next("session.connected")).payload.sessionID).toBe(session.id)
        await publishFromPeer(project.path, session.id, messageID, "send")
        const update = await events.next("session.connected")
        expect(update.payload.conversationSnapshot.transcript).toMatchObject([{
          info: { id: messageID, sessionID: session.id, pendingDelivery: true },
          parts: expect.arrayContaining([expect.objectContaining({ type: "text", text: "Please verify the transfer." })]),
        }])
        const readActivity = SessionWakeHub.createPeerMessageReader("assistant")
        await publishFromPeer(project.path, session.id, messageID, "accept")
        expect(readActivity()).toEqual([{ sessionID: session.id }])
        for (;;) {
          const { transcript } = (await events.next("session.connected")).payload.conversationSnapshot
          if (transcript.length === 1) continue
          const [input, reply] = transcript
          if (input.info.role !== "user" || reply.info.role !== "assistant") throw new Error("Expected a user/reply pair")
          expect({
            input: input.info.id,
            pending: input.info.pendingDelivery === true,
            parent: reply.info.parentID,
            accepted: reply.info.acceptedInputMessageIDs,
          }).toEqual({ input: messageID, pending: false, parent: messageID, accepted: [messageID] })
          break
        }
      } finally {
        abort.abort()
        await events.close()
      }
    },
  })
}, 60_000)

for (const operation of ["tool-step", "retry", "cutover"] as const) {
  test(`a peer ${operation} reaches an open Session through ordered live events`, async () => {
    await using project = await memoryProject("peer-live")
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        ensureSessionProtocolBridge()
        const session = await createRightSidebarConversationSession("work")
        const input = Identifier.ascending("message")
        await publishFromPeer(project.path, session.id, input, "send")
        await publishFromPeer(project.path, session.id, input, "accept")
        const cutover = operation === "cutover" ? Promise.withResolvers<void>() : undefined
        if (cutover) {
          await publishFromPeer(project.path, session.id, input, "retry")
          SessionEventStreamTestHooks.afterConversationSnapshotRead = ({ sessionID }) => {
            if (sessionID !== session.id) return
            cutover.resolve(publishFromPeer(project.path, sessionID, input, "retry"))
            return cutover.promise
          }
        }
        const history = ProtocolStore.latestSessionEvent(session.id, "agent.execution.lifecycle")
        const abort = new AbortController()
        const events = eventReader(await Server.App().request(`/session/${session.id}/events`, {
          headers: { "x-opencorvus-directory": project.path }, signal: abort.signal,
        }))
        try {
          // The route awaits the injected writer before sending the first frame.
          // Finish the child before timing reads or releasing the test database.
          if (cutover) await cutover.promise
          const initial = (await events.next("session.connected")).payload.conversationSnapshot
          const assistant = initial.transcript.at(-1)!.info.id
          if (operation === "tool-step") {
            const partID = Identifier.ascending("part")
            await publishFromPeer(project.path, session.id, partID, operation)
            let step = await events.next("message.updated")
            const part = await events.next("message.part.updated")
            expect(part.payload.part).toMatchObject({
              id: partID, messageID: assistant, type: "tool", state: { status: "completed", output: "11 cartons" },
            })
            // The completed Part and step are separate commits. A wake can
            // land between them and deliver the still-open Message first.
            if (step.payload.info.role !== "assistant") throw new Error("Expected the assistant step")
            if (!step.payload.info.finish) step = await events.next("message.updated")
            expect(step.payload.info).toMatchObject({ id: assistant, parentID: input, finish: "tool-calls" })
          } else {
            if (operation === "cutover") {
              const restored = await events.next("agent.execution.lifecycle")
              expect(restored.event_id).toBe(history!.id)
              expect(restored.payload.status.type).toBe("idle")
            } else {
              await publishFromPeer(project.path, session.id, input, operation)
            }
            const retry = await events.next("agent.execution.lifecycle")
            const error = await events.next("session.error")
            const resumed = await events.next("agent.execution.lifecycle")
            const idle = await events.next("agent.execution.lifecycle")
            expect([retry, resumed, idle].map((event) => [event.payload.inputMessageID, event.payload.status.type]))
              .toEqual([[input, "retry"], [input, "streaming"], [input, "idle"]])
            expect(error.event_id).toBe(ProtocolStore.latestSessionEvent(session.id, "session.error")!.id)
            expect([retry, error, resumed, idle].map((event) => event.sequence))
              .toEqual([retry.sequence, retry.sequence + 1, retry.sequence + 2, retry.sequence + 3])
          }
        } finally {
          abort.abort()
          await events.close()
        }
      },
    })
  }, 60_000)
}

for (const kind of ["Session", "Task", "Mission"] as const) {
  test(`two ${kind} observers receive the committed peer text and its shorter revision before completion`, async () => {
    await using project = await memoryProject("peer-progress")
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        ensureSessionProtocolBridge()
        const taskID = kind === "Task"
          ? await createEngineGitCheckpointTask({ projectPath: project.path, title: "Live transfer" })
          : undefined
        const session = taskID ? await Session.create({
          kind: "orchestrator", parentID: requireTask(taskID).session_id!, title: "Live transfer",
        })
          : kind === "Mission" ? await Session.create({
            kind: "mission", title: "Live transfer",
            metadata: { mission: {
              id: "peer-progress", channelKey: "mission:peer-progress", cwd: project.path,
              productPillar: "work", visibleExpertSquadIDs: ["base"],
            } },
          })
          : await createRightSidebarConversationSession("work")
        const input = Identifier.ascending("message")
        const partID = Identifier.ascending("part")
        const abort = new AbortController()
        const connect = async () => {
          if (taskID) {
            const response = await runOutsideInstanceContext(() =>
              Server.App().request(`/task/${taskID}/events?after_live=0`, { signal: abort.signal }),
            )
            const events = eventReader(response)
            expect((await events.next("task.connected")).task_id).toBe(taskID)
            return events
          }
          const response = await Server.App().request(`/session/${session.id}/events`, {
            headers: { "x-opencorvus-directory": project.path }, signal: abort.signal,
          })
          const events = eventReader(response)
          const initial = await events.next("session.connected")
          const last = initial.payload.conversationSnapshot.transcript.at(-1)?.info
          if (last?.role !== "assistant") throw new Error("Expected the last reply")
          expect(last.parentID).toBe(input)
          return events
        }
        const peer = startPeer(project.path, session.id, input, "progress", partID)
        const diagnostic = new Response(peer.stderr).text()
        const observers: ReturnType<typeof eventReader>[] = []
        const readiness = peer.stdout.getReader()
        try {
          const ready = await readiness.read()
          if (ready.done) throw new Error(await diagnostic)
          observers.push(await connect())
          observers.push(await connect())
          for (const text of ["Transfer review in progress", "Revised total: 11"]) {
            peer.stdin.write("next\n")
            await peer.stdin.flush()
            const events = await Promise.all(observers.map((reader) => reader.next("message.part.updated", 15000)))
            for (const event of events) {
              expect(event.payload.part).toMatchObject({ id: partID, sessionID: session.id, type: "text", text })
            }
            // The peer holds its physical prompt generation until we acknowledge the update.
            expect(() => {
              using start = SessionPromptState.claimPromptStartReservation(session.id)
            }).toThrow(`Session ${session.id} is busy`)
          }
        } finally {
          abort.abort()
          readiness.releaseLock()
          peer.stdin.end()
          await Promise.all([peer.exited, ...observers.map((reader) => reader.close())])
        }
        expect(peer.exitCode, await diagnostic).toBe(0)
      },
    })
  }, 60_000)
}

for (const phase of ["saved", "buffered"] as const) {
  test(`Session stream connects ${phase} root comparisons and delivers the next live value`, async () => {
    await using project = await memoryProject()
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        ensureSessionProtocolBridge()
        const root = await createRightSidebarConversationSession("work")
        const sibling = await createRightSidebarConversationSession("chat")
        const comparison = (after: string) => [{
          file: "交付 核对/余额.csv", before: "opening\n", after,
          additions: 1, deletions: 1, status: "modified" as const, comparisonKind: "text" as const,
        }]
        const initial = comparison("11,16,-4\n")
        const current = comparison("total,23\n")
        expect(await SessionSummary.publishDiff({ sessionID: root.id, diff: initial })).toEqual({ stored: true })
        expect(await SessionSummary.publishDiff({ sessionID: sibling.id, diff: comparison("sibling,7\n") })).toEqual({ stored: true })
        if (phase === "buffered") {
          SessionEventStreamTestHooks.afterConversationSnapshotRead = async ({ sessionID }) => {
            if (sessionID === root.id) {
              await Instance.provideProjectIdentity({
                directory: project.path,
                fn: async () => {
                  expect(await SessionSummary.publishDiff({ sessionID: root.id, diff: current })).toEqual({ stored: true })
                },
              })
            }
          }
        }
        const abort = new AbortController()
        let events: ReturnType<typeof eventReader> | undefined
        try {
          const response = await Server.App().request(`/session/${root.id}/events`, {
            headers: { "x-opencorvus-directory": project.path }, signal: abort.signal,
          })
          expect(response.status).toBe(200)
          events = eventReader(response)
          const connected = await events.next("session.connected")
          expect(connected.payload.sessionID).toBe(root.id)
          expect(connected.payload.conversationSnapshot.changes).toEqual(initial)
          if (phase === "buffered") {
            const replay = await events.next("session.diff")
            expect(replay).toMatchObject({
              session_id: root.id, type: "session.diff", payload: { sessionID: root.id, diff: current },
            })
          }
          const next = comparison("checked,total,23\n")
          expect(await SessionSummary.publishDiff({ sessionID: root.id, diff: next })).toEqual({ stored: true })
          expect((await events.next("session.diff")).payload).toMatchObject({ sessionID: root.id, diff: next })
        } finally {
          abort.abort()
          await events?.close()
        }
      },
    })
  })
}
