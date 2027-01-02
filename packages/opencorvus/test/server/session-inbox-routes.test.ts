import z from "zod"
import { afterEach, describe, expect, test } from "bun:test"
import { Hono } from "hono"
import { createRightSidebarConversationSession } from "@/chat/session"
import { Identifier } from "@/id/id"
import { ProjectMemory } from "@/memory/project-memory"
import { UserInputProvenance } from "@/memory/user-input-provenance"
import {
  closeMissionExecutionOperation,
  currentMissionExecutionClosure,
  MissionExecutionWakeNotOpenedError,
  prepareMissionInboxReopen,
} from "@/mission/execution-closure"
import { ensureMissionSession } from "@/mission/session"
import { Instance } from "@/project/instance"
import { provideInitializedProjectExecution } from "@/project/independent-project-owner"
import { ensureSessionProtocolBridge } from "@/protocol/session-mirror"
import { ProtocolStore } from "@/protocol/store"
import { RuntimeExecutionSettlement } from "@/runtime/execution-settlement"
import { serverErrorResponse } from "@/server/error-handler"
import { MissionRoutes } from "@/server/routes/mission"
import { SessionRoutes } from "@/server/routes/session"
import { Session } from "@/session"
import { SessionInbox } from "@/session/inbox"
import { SessionInboxRunner } from "@/session/inbox-runner"
import { SessionLoop } from "@/session/loop"
import { Message } from "@/session/message"
import { SessionPrompt } from "@/session/prompt"
import { SessionPromptOwner } from "@/session/prompt/owner"
import { SessionPromptState } from "@/session/prompt/state"
import { SessionWake } from "@/session/wake"
import { Database } from "@/storage/db"
import { awaitWithAbort } from "@/util/abort"
import { defer } from "@/util/defer"
import { configurePermissionProject, startControlledStreamingProvider } from "../fixture/controlled-streaming-provider"
import { memoryProject, resetMemoryDatabase } from "../fixture/memory"

const mutation = z.object({ accepted: z.literal(true), view: SessionInbox.View })
const enqueue = mutation.extend({ item: SessionInbox.Entry, deduplicated: z.boolean(), position: z.number() })

const testModel = { providerID: "local-inbox", modelID: "session-inbox-model" }

function createApp() {
  const app = new Hono()
  app.onError((error, c) => serverErrorResponse(error, c))
  app.route("/session", SessionRoutes())
  return app
}

afterEach(async () => {
  await Instance.disposeAll()
  await resetMemoryDatabase()
})

describe("Session inbox HTTP and SSE routes", () => {
  test.each(["attached", "settled"])("cancelling the %s wake preserves the same input's executing owner", async which => {
    await using project = await memoryProject("wake-owner")
    const directory = project.path
    const model = { providerID: "wake-ownership", modelID: "review" }
    const provider = startControlledStreamingProvider()
    const parked = Promise.withResolvers<string>()
    using standby = SessionLoop.TestHooks.installStandbyObserver(id => parked.resolve(id))
    const limit = AbortSignal.timeout(60_000)
    let sessionID = ""
    try {
      await configurePermissionProject(directory, model, provider.apiURL)
      const messageID = await provideInitializedProjectExecution({ directory, fn: async () => {
        sessionID = (await Session.create({ kind: "assistant", title: "Wake ownership" })).id
        return (await SessionPrompt.prompt({
          sessionID, author: "user", agent: "chat", model, noReply: true, parts: [{ type: "text", text: "Check the invoice." }],
        })).info.id
      } })
      const caller = new AbortController()
      const target = { sessionID, directory, messageID }
      const original = SessionWake.resumePersistedWakeWithReceipt({ ...target, signal: caller.signal })
      await awaitWithAbort(original.activation, limit)
      while (!provider.promptRequests().length) await awaitWithAbort(Bun.sleep(10), limit)
      const owner = SessionPromptOwner.current(sessionID)!
      if (which === "attached") {
        const peer = new AbortController()
        const replay = SessionWake.resumePersistedWakeWithReceipt({ ...target, signal: peer.signal })
        await awaitWithAbort(replay.activation, limit)
        peer.abort(new Error("Stop observing this invoice"))
        expect(await awaitWithAbort(replay.completion, AbortSignal.timeout(5_000))).toMatchObject({
          ok: false, cancellation: { reason: "Stop observing this invoice" },
        })
        expect(SessionPromptState.attachedReplyTargets(sessionID, directory)).toEqual([messageID])
      }
      provider.promptRequests()[0]!.release()
      expect(await awaitWithAbort(original.completion, limit)).toEqual({ ok: true })
      expect(await awaitWithAbort(parked.promise, limit)).toBe(sessionID)
      if (which === "settled") caller.abort(new Error("Caller finished"))
      expect(SessionPromptState.promptPhase(sessionID, directory)).toBe("open")
      expect(SessionPromptOwner.current(sessionID)).toMatchObject({ generation: owner.generation, active_input_message_id: null })
      expect((await Session.messages({ sessionID })).map(row => row.info)).toMatchObject([
        { id: messageID, role: "user" }, { role: "assistant", finish: "stop", parentID: messageID },
      ])
      expect(provider.promptRequests()).toHaveLength(1)
    } finally {
      for (const request of provider.requests) request.release()
      if (sessionID) await SessionPrompt.release(sessionID, directory)
      await provider.server.stop(true)
    }
  }, 90_000)

  test.each(["assistant", "mission"] as const)("%s wake releases the project at standby and answers after eviction", async kind => {
    await using project = await memoryProject("standby-wake")
    await using other = await memoryProject("standby-peer")
    const directory = project.path
    const model = { providerID: "local-standby", modelID: "session-prompt-owner-model" }
    const provider = startControlledStreamingProvider({ autoRelease: true })
    const app = createApp().route("/mission", MissionRoutes())
    let parked = Promise.withResolvers<string>()
    using _standby = SessionLoop.TestHooks.installStandbyObserver(id => parked.resolve(id))
    let sessionID = ""
    try {
      await configurePermissionProject(directory, model, provider.apiURL)
      sessionID = await provideInitializedProjectExecution({ directory, fn: async () => {
        if (kind === "mission") {
          const response = await app.request("/mission/wake", {
            method: "POST", headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              requestID: "open", productPillar: "work", expertSquadIDs: ["base"], text: "Read the report.",
              model: model.providerID + "/" + model.modelID,
            }),
          })
          expect(response.status).toBe(200)
          return (await response.json() as { sessionID: string }).sessionID
        }
        const { id } = await Session.create({ kind, title: "Standby" })
        const original = await SessionPrompt.prompt({
          sessionID: id, agent: "chat", author: "user", model, noReply: true,
          parts: [{ type: "text", text: "Read the report." }],
        })
        const receipt = SessionWake.resumePersistedWakeWithReceipt({ directory, sessionID: id, messageID: original.info.id })
        expect(await receipt.completion).toEqual({ ok: true })
        return id
      } })
      expect(await awaitWithAbort(parked.promise, AbortSignal.timeout(45_000))).toBe(sessionID)
      parked = Promise.withResolvers<string>()
      await Database.awaitEffectIdle(30_000)
      const owner = SessionPromptOwner.current(sessionID)!
      const messageID = (await Session.messages({ sessionID }))[0]!.info.id
      const replays = Array.from({ length: 2 }, () => SessionWake.resumePersistedWakeWithReceipt({
        sessionID, messageID, directory,
      }))
      expect(await Promise.all(replays.map(replay => replay.completion))).toEqual([{ ok: true }, { ok: true }])
      const activeOwner = SessionPrompt.promptOwner(sessionID)
      if (!activeOwner) throw new Error("Expected the original standby owner")
      for (const fact of await Promise.all(replays.map(replay => replay.activation))) {
        expect("owner" in fact && fact.owner).toBe(activeOwner)
      }
      // A reply can settle before its project lease closes. Keep the peer in use
      // so the only possible eviction is the project whose loop is on standby.
      const otherID = await Instance.withRetainedProjectIdentities({
        directories: [other.path],
        fn: async () => {
          const id = await Instance.provideProjectIdentity({ directory: other.path, fn: () => Instance.project.id })
          const deadline = AbortSignal.timeout(5_000)
          let result = await Instance.converge({ maximumRetained: 1 })
          while (result.retained > 1 && !result.disposed.length && !result.failures?.length) {
            await awaitWithAbort(Bun.sleep(10), deadline)
            result = await Instance.converge({ maximumRetained: 1 })
          }
          expect(result).toEqual({ maximumRetained: 1, retained: 1, active: 1, disposed: [directory] })
          return id
        },
      })
      expect(await Instance.provideProjectIdentity({ directory: other.path, fn: () => Instance.project.id })).toBe(otherID)
      const label = `session-wake-loop:${sessionID}:${messageID}`
      expect(RuntimeExecutionSettlement.snapshot().filter(entry => entry.label === label))
        .toEqual([{ kind: "session_wake_loop", label }])
      await provideInitializedProjectExecution({ directory, fn: async () => {
        const response = await app.request(`/session/${sessionID}/inbox`, {
          method: "POST", headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ requestID: "follow-up", model, parts: [{ type: "text", text: "Summarize it." }] }),
        })
        expect(response.status).toBe(200)
        expect(await awaitWithAbort(parked.promise, AbortSignal.timeout(45_000))).toBe(sessionID)
        expect(SessionPromptOwner.current(sessionID)?.generation).toBe(owner.generation)
        expect((await Session.messages({ sessionID })).map(row => row.parts.find(part => part.type === "text")?.text))
          .toEqual(["Read the report.", "provider reply 1", "Summarize it.", "provider reply 2"])
      } })
      await Instance.disposeAll()
      expect(SessionPromptOwner.current(sessionID)).toMatchObject({
        generation: owner.generation, active_input_message_id: null,
      })
    } finally {
      try {
        if (sessionID) await provideInitializedProjectExecution({ directory, fn: () => SessionInboxRunner.abortSession({
          session: { id: sessionID, directory },
          origin: { actor: "user", source: "session.abort", surface: "api", requestID: "finish", reason: "Stop after standby", targetSessionID: sessionID },
        }) })
      } finally {
        await provider.server.stop(true)
      }
    }
  }, 120_000)

  test.each(["dispatch", "wake"])("Mission %s replaces a withdrawn role model for the next input", async operation => {
    await using project = await memoryProject("mission-model-" + operation)
    const model = { providerID: "local-mission", modelID: "session-prompt-owner-model" }
    const selected = model.providerID + "/" + model.modelID
    const provider = startControlledStreamingProvider({ autoRelease: true })
    try {
      await configurePermissionProject(project.path, model, provider.apiURL)
      await provideInitializedProjectExecution({ directory: project.path, fn: async () => {
        ensureSessionProtocolBridge()
        const app = createApp().route("/mission", MissionRoutes())
        const post = (url: string, body: unknown) => app.request(url, {
          method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
        })
        const start = "Review the report."
        const draft = await post("/mission/draft", {
          requestID: "draft", title: "Review", request: start, productPillar: "work", expertSquadIDs: ["base"],
        })
        expect(draft.status).toBe(200)
        const { missionID, sessionID } = await draft.json() as { missionID: string; sessionID: string }
        await Session.mergeConfigOverlay({ sessionID, patch: { agent: {
          mission: { model: "local-mission/withdrawn", temperature: 0.3 }, chat: { model: selected },
        } } })
        let parked = Promise.withResolvers<string>()
        using standby = SessionLoop.TestHooks.installStandbyObserver(id => parked.resolve(id))
        const replace = () => operation === "dispatch"
          ? post("/mission/" + missionID + "/dispatch", { requestID: "replace", model: selected })
          : post("/mission/wake", { missionID, requestID: "replace", text: start, model: selected, productPillar: "work" })
        const replaced = await replace()
        expect({ status: replaced.status, body: await replaced.json() })
          .toMatchObject({ status: 200, body: { sessionID, missionID } })
        expect(await awaitWithAbort(parked.promise, AbortSignal.timeout(45_000))).toBe(sessionID)
        expect((await replace()).status).toBe(200)
        expect((await Session.get(sessionID)).metadata?.configOverlay).toEqual({
          model: selected, agent: { mission: { temperature: 0.3 }, chat: { model: selected } },
        })
        parked = Promise.withResolvers<string>()
        const follow = await post("/mission/wake", {
          missionID, requestID: "follow", text: "Summarize the review.", productPillar: "work",
        })
        expect(follow.status).toBe(200)
        expect(await awaitWithAbort(parked.promise, AbortSignal.timeout(45_000))).toBe(sessionID)
        expect(provider.promptRequests().map(request => request.body)).toMatchObject([
          { model: model.modelID, stream: true }, { model: model.modelID, stream: true },
        ])
        expect((await Session.messages({ sessionID })).map(({ info }) => info)).toMatchObject([
          { role: "user", model }, { role: "assistant", modelID: model.modelID, finish: "stop" },
          { role: "user", model }, { role: "assistant", modelID: model.modelID, finish: "stop" },
        ])
        await closeMissionExecutionOperation({
          sessionID, missionID, source: "mission.abort", requestID: "finish",
          provenance: { kind: "request", surface: "api", reason: "Review complete" },
        })
      } })
    } finally {
      await provider.server.stop(true)
    }
  }, 120_000)

  test.each(["resume", "wake"])("a Mission stopped before ownership answers only the new %s input", async operation => {
    await using project = await memoryProject("mission-before-owner")
    const model = { providerID: "local-mission", modelID: "session-prompt-owner-model" }
    const provider = startControlledStreamingProvider({ autoRelease: true })
    try {
      await configurePermissionProject(project.path, model, provider.apiURL)
      await Instance.provide({ directory: project.path, fn: async () => {
        ensureSessionProtocolBridge()
        const { missionID, id: sessionID } = await ensureMissionSession({
          missionID: "before-owner", defaultCwd: project.path, productPillar: "work", heldExpertSquadIDs: ["base"],
        })
        const app = createApp().route("/mission", MissionRoutes())
        const post = (url: string, body: unknown) => app.request(url, {
          method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
        })
        const wake = (requestID: string, text: string) => post("/mission/wake", {
          missionID, requestID, text, productPillar: "work", model: model.providerID + "/" + model.modelID,
        })
        const url = `/session/${sessionID}/inbox`
        const next = "Review the new report."
        {
          using _beforeOwner = SessionWake.TestHooks.installBeforeWakeLoopActivation(async () => {
            if (operation === "resume") {
              const queued = await post(url, {
                requestID: "new", model, wakeup: false, parts: [{ type: "text", text: next }],
              })
              expect(queued.status).toBe(200)
            }
            await closeMissionExecutionOperation({
              sessionID, missionID, source: "mission.abort", requestID: "pause",
              provenance: { kind: "request", surface: "api", reason: "Stop the original report" },
            })
          })
          const interrupted = await wake("initial", "Read the original report.")
          expect(interrupted.status).toBe(409)
          expect(currentMissionExecutionClosure(sessionID)).toMatchObject({ state: "closed", requestID: "pause" })
        }
        const response = operation === "resume" ? await post(url + "/resume", {}) : await wake("new", next)
        expect(response.status).toBe(200)
        if (operation === "resume") await SessionInboxRunner.waitForDrainForTest(sessionID)
        const limit = AbortSignal.timeout(60_000)
        while (!(await Session.messages({ sessionID })).some(({ info }) => info.role === "assistant" && info.finish === "stop")) {
          limit.throwIfAborted()
          await Bun.sleep(40)
        }
        const history = await Session.messages({ sessionID })
        expect(history.map(row => row.parts.find(part => part.type === "text")?.text))
          .toEqual(["Read the original report.", next, "provider reply 1"])
        const current = currentMissionExecutionClosure(sessionID)
        expect(current?.state).toBe("opened")
        expect(history[1]!.info).toMatchObject({ extra: { wake_reason: { openedEventID: current!.eventID } } })
        const reply = history[2]!.info
        if (reply.role !== "assistant") throw new Error("Expected a reply to the new input")
        expect(Message.acceptedInputMessageIDs(reply)).toEqual([history[1]!.info.id])
        expect(provider.promptRequests()).toHaveLength(1)
        const completed = await closeMissionExecutionOperation({
          sessionID, missionID, source: "mission.abort", requestID: "end-review",
          provenance: { kind: "request", surface: "api", reason: "Finish the reopened review" },
        })
        expect(completed).toMatchObject({ state: "closed", requestID: "end-review" })
      } })
    } finally {
      await provider.server.stop(true)
    }
  }, 120_000)

  test.each(["append", "resume", "notification only"])("stopped Mission with a queued handoff handles %s", async operation => {
    await using project = await memoryProject("mission-handoff")
    const model = { providerID: "local-handoff", modelID: "session-prompt-owner-model" }
    const provider = startControlledStreamingProvider({ autoRelease: true })
    try {
      await configurePermissionProject(project.path, model, provider.apiURL)
      await Instance.provide({ directory: project.path, fn: async () => {
        ensureSessionProtocolBridge()
        const app = createApp().route("/mission", MissionRoutes())
        const initial = await app.request("/mission/wake", {
          method: "POST", headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            requestID: "initial", text: "Prepare the report.", productPillar: "work", expertSquadIDs: ["base"],
            model: model.providerID + "/" + model.modelID,
          }),
        })
        expect(initial.status).toBe(200)
        const identity = await initial.json() as { sessionID: string; missionID: string }
        const session = await Session.get(identity.sessionID)
        const limit = AbortSignal.timeout(45_000)
        while (!(await Session.messages({ sessionID: session.id })).some(({ info }) => info.role === "assistant" && info.finish === "stop")) {
          limit.throwIfAborted()
          await Bun.sleep(30)
        }
        const url = `/session/${session.id}/inbox`
        const send = (suffix: string, body: unknown, method = "POST") => app.request(url + suffix, {
          method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
        })
        const handoff = SessionInbox.enqueue({
          sessionID: session.id, sourceKind: "subagent", author: "subagent", agent: "mission", model,
          requestID: "prior-report", parts: [{ type: "text", text: "The report is available." }],
        }, { wakeup: false })
        const closed = await closeMissionExecutionOperation({
          sessionID: session.id, missionID: identity.missionID, source: "mission.abort", requestID: "pause",
          provenance: { kind: "request", surface: "api", reason: "Pause before reviewing" },
        })
        expect(closed.state).toBe("closed")
        if (operation === "notification only") {
          const resume = await send("/resume", {})
          expect(await resume.json()).toMatchObject({
            resumed: false, view: { parked: true, revision: 1, capabilities: { resume: false }, nextTurn: [{ id: handoff.item.id }] },
          })
          const selected = await send("/" + handoff.item.id, { kind: "send_now" }, "PATCH")
          expect(selected.status).toBe(409)
          expect(await selected.json()).toMatchObject({
            name: "SessionInboxSteerUnavailableError", data: { itemID: handoff.item.id },
          })
          expect(currentMissionExecutionClosure(session.id)).toEqual(closed)
          expect(SessionInbox.view(session.id)).toMatchObject({ parked: true, revision: 1 })
          return
        }
        const response = await send("", {
          model, lane: "next_turn", requestID: "review", wakeup: operation === "append",
          parts: [{ type: "text", text: "Review the pending report." }],
        })
        expect(response.status).toBe(200)
        const receipt = await response.json() as { item: { id: string } }
        if (operation === "resume") expect((await send("/resume", {})).status).toBe(200)
        await SessionInboxRunner.waitForDrainForTest(session.id)
        const current = currentMissionExecutionClosure(session.id)
        expect(current).toMatchObject({ state: "opened", requestID: receipt.item.id })
        const history = await Session.messages({ sessionID: session.id })
        const admitted = history.flatMap(({ info }) => info.role === "user" && info.extra?.sessionInboxItemID ? [info] : [])
        expect(admitted.map(user => user.extra?.sessionInboxItemID)).toEqual([receipt.item.id, handoff.item.id])
        expect(admitted[0]?.extra?.wake_reason).toMatchObject({ source: "mission.operator", openedEventID: current!.eventID })
        expect(admitted[1]?.author).toBe("subagent")
        expect(history.at(-1)?.info).toMatchObject({ role: "assistant", parentID: admitted[1]!.id, finish: "stop" })
        expect(provider.promptRequests()).toHaveLength(3)
      } })
    } finally {
      await provider.server.stop(true)
    }
  }, 120_000)

  test.each(["resume", "send_now", "append"])("Mission %s opens the stopped queue on its first actual user input", async (operation) => {
    await using project = await memoryProject("mission-inbox")
    const provider = startControlledStreamingProvider({ autoRelease: true })
    await using server = defer(async () => { await provider.server.stop(true) })
    await configurePermissionProject(project.path, testModel, provider.apiURL)
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        ensureSessionProtocolBridge()
        const session = await ensureMissionSession({
          missionID: "mission-inbox",
          defaultCwd: project.path,
          productPillar: "work",
          heldExpertSquadIDs: ["base"],
        })
        const sessionID = session.id
        const first = SessionInbox.enqueue({
          sessionID,
          sourceKind: "mission",
          agent: "mission",
          lane: "next_turn",
          model: testModel,
          requestID: "first-mission-input",
          parts: [{ type: "text", text: "Read the report" }],
        })
        if (operation === "send_now") {
          SessionInbox.enqueue({
            sessionID,
            sourceKind: "mission",
            agent: "mission",
            lane: "next_step",
            model: testModel,
            requestID: "pending-correction",
            parts: [{ type: "text", text: "Check the date" }],
          })
        }
        const closed = await closeMissionExecutionOperation({
          missionID: session.missionID,
          sessionID,
          source: "mission.abort",
          requestID: "stop-before-resume",
          provenance: { kind: "request", surface: "api", reason: "Pause the pending work" },
        })
        expect(closed.state).toBe("closed")
        const app = createApp()
        const url = `/session/${sessionID}/inbox`
        const followUp = {
          lane: "next_turn",
          requestID: "second-mission-input",
          model: testModel,
          parts: [{ type: "text", text: "Report its ID" }],
        }
        const response = await app.request(operation === "append" ? url : `${url}/${operation === "resume" ? "resume" : first.item.id}`, {
          method: operation === "send_now" ? "PATCH" : "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(operation === "append" ? followUp : operation === "send_now" ? { kind: "send_now" } : {}),
        })
        expect(response.status).toBe(200)
        await SessionInboxRunner.waitForDrainForTest(sessionID)
        const current = currentMissionExecutionClosure(sessionID)
        expect(current).toMatchObject({ state: "opened", missionID: session.missionID, requestID: first.item.id })
        const users = (await Session.messages({ sessionID })).filter((message) => message.info.role === "user")
        expect(users.map(({ parts }) => parts.find((part) => part.type === "text")?.text))
          .toEqual({
            append: ["Read the report", "Report its ID"],
            send_now: ["Read the report", "Check the date"],
            resume: ["Read the report"],
          }[operation])
        expect(users[0]?.info).toMatchObject({
          agent: "mission",
          extra: {
            sessionInboxItemID: first.item.id,
            sessionInboxRequestID: "first-mission-input",
            wake_reason: { source: "mission.operator", openedEventID: current!.eventID, requestID: first.item.id },
          },
        })
        if (operation === "append") {
          const nextStop = await closeMissionExecutionOperation({
            missionID: session.missionID,
            sessionID,
            source: "mission.abort",
            requestID: "stop-after-resume",
            provenance: { kind: "request", surface: "api", reason: "Stop after both messages" },
          })
          const replay = await app.request(url, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(followUp),
          })
          expect(await replay.json()).toMatchObject({
            accepted: true, deduplicated: true, position: -1, item: { requestID: followUp.requestID },
          })
          expect(currentMissionExecutionClosure(sessionID)).toEqual(nextStop)
          if (closed.state !== "closed") throw new Error("Expected the first Mission stop")
          expect(() => prepareMissionInboxReopen({
            closure: closed,
            itemID: first.item.id,
            acceptedInput: { text: "Read the report", attachments: [], configPatch: {}, context: {}, model: null },
          })).toThrow(MissionExecutionWakeNotOpenedError)
        }
      },
    })
  }, 60_000)

  test("closed runtime returns a typed temporary failure for session execution and queue mutations", async () => {
    await using project = await memoryProject()
    const model = { providerID: "local-admission", modelID: "session-prompt-owner-model" }
    const provider = startControlledStreamingProvider({ autoRelease: true })
    try {
      await configurePermissionProject(project.path, model, provider.apiURL)
      await Instance.provide({ directory: project.path, fn: async () => {
        const { id: sessionID } = await Session.create({ kind: "assistant", title: "Runtime availability" })
        const app = createApp()
        const send = (path: string, body: unknown, method = "POST") => app.request(`/session/${sessionID}/${path}`, {
          method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
        })
        const parts = [{ type: "text", text: "Review the draft." }]
        const prompt = { messageID: Identifier.ascending("message"), model, parts }
        const parked = SessionInboxRunner.enqueueAndWake({
          directory: project.path, sessionID, model, parts: [{ type: "text", text: "First" }], wakeup: false,
        })
        const followUp = { requestID: "second", model, parts }
        {
          using gate = RuntimeExecutionSettlement.acquireSettlementGate()
          gate.closeAdmission(["session_wake_loop"])
          const responses = [
            await send("message", prompt),
            await send("inbox", followUp),
            await send("inbox/resume", {}),
            await send(`inbox/${parked.item.id}`, { kind: "send_now" }, "PATCH"),
          ]
          expect(responses.map(response => response.status)).toEqual([503, 503, 503, 503])
          for (const response of responses) {
            expect(response.headers.get("x-opencorvus-request-id")).toBeTruthy()
            expect(await response.json()).toEqual({
              name: "RuntimeExecutionAdmissionClosedError",
              data: { kind: "session_wake_loop", message: "Runtime execution admission is closed for session_wake_loop" },
            })
          }
          expect(SessionInbox.view(sessionID)).toEqual(parked.view)
        }
        const retry = await send("inbox", followUp)
        expect(retry.status).toBe(200)
        expect(await retry.json()).toMatchObject({ accepted: true, position: 1, item: { requestID: "second" } })
        await SessionInboxRunner.waitForDrainForTest(sessionID)
        const history = await Session.messages({ sessionID })
        expect(history.map(row => row.parts.find(part => part.type === "text")?.text))
          .toEqual(["First", "provider reply 1", "Review the draft.", "provider reply 2"])
      } })
    } finally {
      await provider.server.stop(true)
    }
  }, 120_000)

  test("clearing a reviewed queue checks the committed revision of both lanes", async () => {
    await using project = await memoryProject()
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const { id: sessionID } = await Session.create({ kind: "assistant", title: "Reviewed queue" })
        const app = createApp()
        const url = `/session/${sessionID}/inbox`
        const clear = (revision: number) => app.request(`${url}?expectedRevision=${revision}`, { method: "DELETE" })
        const enqueue = (lane: SessionInbox.Lane, text: string) =>
          SessionInbox.enqueue({ sessionID, lane, requestID: text, parts: [{ type: "text", text }] })
        const first = enqueue("next_turn", "17 packs")
        const reviewed = SessionInbox.View.parse(await (await app.request(url)).json())
        SessionInbox.edit({ sessionID, itemID: first.item.id, expectedText: "17 packs", text: "21 packs" })
        const stale = await clear(reviewed.revision)
        expect({ status: stale.status, result: await stale.json() }).toMatchObject({
          status: 409,
          result: { name: "SessionInboxClearConflictError", data: { sessionID, expectedRevision: 1, actualRevision: 2 } },
        })
        const { view } = enqueue("next_step", "updated reservation")
        const beforeSteer = await clear(2)
        expect(beforeSteer.status).toBe(409)
        expect(await (await app.request(url)).json()).toMatchObject({
          revision: 3, nextTurn: [{ textPreview: "21 packs" }], nextStep: [{ textPreview: "updated reservation" }],
        })
        const accepted = await clear(view.revision)
        expect(accepted.status).toBe(200)
        expect(await accepted.json()).toMatchObject({ accepted: true, removedCount: 2, view: { revision: 4 } })
        enqueue("next_turn", "replacement")
        const retry = await clear(view.revision)
        expect(retry.status).toBe(409)
        expect(SessionInbox.view(sessionID)).toMatchObject({ revision: 5, nextTurn: [{ textPreview: "replacement" }] })
      },
    })
  })

  test("moves across parked lanes atomically and reports stale neighbors with the current order intact", async () => {
    await using project = await memoryProject()
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const { id: sessionID } = await Session.create({ kind: "assistant", title: "Parked queue" })
        const app = createApp()
        const enqueue = (text: string, lane: SessionInbox.Lane) =>
          SessionInbox.enqueue({ sessionID, lane, requestID: text, parts: [{ type: "text", text }] }).item.id
        const first = enqueue("first", "next_turn")
        const second = enqueue("second", "next_turn")
        const correction = enqueue("correction", "next_step")
        const move = (itemID: string, toIndex: number, expectedNeighborID: string) =>
          app.request(`/session/${sessionID}/inbox/${itemID}`, {
            method: "PATCH",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ kind: "move", toIndex, expectedNeighborID }),
          })
        const stale = await move(first, 0, second)
        expect(stale.status).toBe(409)
        expect(await stale.json()).toMatchObject({ name: "SessionInboxMoveConflictError", data: { sessionID, itemID: first } })
        expect(SessionInbox.view(sessionID)).toMatchObject({
          revision: 3, parked: true, nextStep: [{ id: correction }], nextTurn: [{ id: first }, { id: second }],
        })

        const moved = await move(first, 0, correction)
        expect(moved.status).toBe(200)
        const order = [{ id: first }, { id: correction }, { id: second }]
        expect(await moved.json()).toMatchObject({ accepted: true, view: { parked: true, nextTurn: order } })
        const otherPage = await move(second, 1, first)
        expect(otherPage.status).toBe(409)
        expect(await otherPage.json()).toMatchObject({ name: "SessionInboxMoveConflictError", data: { sessionID, itemID: second } })
        const reopened = await app.request(`/session/${sessionID}/inbox`)
        expect(await reopened.json()).toMatchObject({ revision: 5, parked: true, nextTurn: order })
      },
    })
  })

  test("supports enqueue, idempotency, edit, move, remove, parked send_now, and live session.inbox.updated protocol events", async () => {
    await using project = await memoryProject()
    const provider = startControlledStreamingProvider({ autoRelease: true })
    await using server = defer(async () => { await provider.server.stop(true) })
    await configurePermissionProject(project.path, testModel, provider.apiURL)
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        ensureSessionProtocolBridge()
        const session = await Session.create({ kind: "assistant", title: "Inbox HTTP contract" })
        const app = createApp()

        const mirrorEvents: Array<{ type: string; revision?: number }> = []
        const stopMirror = ProtocolStore.subscribeEvents(
          (event) => {
            if (event.sessionID === session.id && event.type === "session.inbox.updated") {
              mirrorEvents.push({ type: event.type, revision: SessionInbox.Event.Updated.properties.parse(event.payload).view.revision })
            }
          },
          { aggregate: "session", types: ["session.inbox.updated"] },
        )

        try {
          // 1. Empty GET /inbox
          const initialRes = await app.request(`/session/${session.id}/inbox`)
          expect(initialRes.status).toBe(200)
          expect(await initialRes.json()).toMatchObject({
            sessionID: session.id,
            revision: 0,
            nextTurn: [],
            nextStep: [],
            parked: false,
            capabilities: { enqueue: true, edit: true, remove: true, reorder: true },
          })

          // 2. Non-waking enqueue (`wakeup: false`) lets us test edit/move/remove/steer-conflict deterministically while idle.
          const enq1 = await app.request(`/session/${session.id}/inbox`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              requestID: "http-req-1",
              lane: "next_turn",
              wakeup: false,
              model: testModel,
              parts: [{ type: "text", text: "Queued item A" }],
            }),
          })
          expect(enq1.status).toBe(200)
          const body1 = enqueue.parse(await enq1.json())
          expect(body1.accepted).toBe(true)
          expect(body1.deduplicated).toBe(false)
          expect(body1.view.parked).toBe(true)

          // Idempotent replay
          const enq1Replay = await app.request(`/session/${session.id}/inbox`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              requestID: "http-req-1",
              lane: "next_turn",
              wakeup: false,
              model: testModel,
              parts: [{ type: "text", text: "Queued item A" }],
            }),
          })
          expect(enq1Replay.status).toBe(200)
          expect((enqueue.parse(await enq1Replay.json())).deduplicated).toBe(true)

          // Conflicting requestID returns 409 SessionInboxRequestConflictError
          const enq1Conflict = await app.request(`/session/${session.id}/inbox`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              requestID: "http-req-1",
              lane: "next_turn",
              wakeup: false,
              model: testModel,
              parts: [{ type: "text", text: "Conflicting body" }],
            }),
          })
          expect(enq1Conflict.status).toBe(409)

          const enq2 = await app.request(`/session/${session.id}/inbox`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              requestID: "http-req-2",
              lane: "next_turn",
              wakeup: false,
              model: testModel,
              parts: [{ type: "text", text: "Queued item B" }],
            }),
          })
          expect(enq2.status).toBe(200)
          const itemA = body1.item.id
          const itemB = (enqueue.parse(await enq2.json())).item.id

          // 3. Edit item B and move it ahead of item A.
          const revisedText = "Queued item B\n(edited)"
          const editRes = await app.request(`/session/${session.id}/inbox/${itemB}`, {
            method: "PATCH",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ kind: "edit", expectedText: "Queued item B", text: revisedText }),
          })
          expect(editRes.status).toBe(200)
          const competingEdit = await app.request(`/session/${session.id}/inbox/${itemB}`, {
            method: "PATCH",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ kind: "edit", expectedText: "Queued item B", text: "Competing edit" }),
          })
          expect(competingEdit.status).toBe(409)
          expect(await competingEdit.json()).toMatchObject({
            name: "SessionInboxEditConflictError",
            data: { sessionID: session.id, itemID: itemB },
          })

          const moveRes = await app.request(`/session/${session.id}/inbox/${itemB}`, {
            method: "PATCH",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ kind: "move", toIndex: 0 }),
          })
          expect(moveRes.status).toBe(200)
          const movedBody = mutation.parse(await moveRes.json())
          expect(movedBody.view.nextTurn.map((i) => i.textPreview)).toEqual([
            "Queued item B (edited)",
            "Queued item A",
          ])

          // 4. Steer while idle returns 409 SessionInboxSteerUnavailableError.
          const steerIdle = await app.request(`/session/${session.id}/inbox/${itemB}`, {
            method: "PATCH",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ kind: "steer" }),
          })
          expect(steerIdle.status).toBe(409)

          // 5. Remove item A and verify repeat delete returns 409 SessionInboxItemNotPendingError.
          const rmRes = await app.request(`/session/${session.id}/inbox/${itemA}`, { method: "DELETE" })
          expect(rmRes.status).toBe(200)
          const rmAgain = await app.request(`/session/${session.id}/inbox/${itemA}`, { method: "DELETE" })
          expect(rmAgain.status).toBe(409)

          // 6. Dispatch the edited, parked item through send_now.
          const sendNowRes = await app.request(`/session/${session.id}/inbox/${itemB}`, {
            method: "PATCH",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ kind: "send_now" }),
          })
          expect(sendNowRes.status).toBe(200)
          await SessionInboxRunner.waitForDrainForTest(session.id)
          const finalView = SessionInbox.view(session.id)
          expect(finalView.nextTurn).toEqual([])
          expect(finalView.parked).toBe(false)
          const transcript = await Session.messages({ sessionID: session.id })
          const admitted = transcript.find((m) => m.info.role === "user")!
          expect(admitted.parts).toMatchObject([{ type: "text", text: revisedText }])
          expect(UserInputProvenance.read(admitted.info.extra)).toMatchObject({
            surface: "session.inbox", literalText: revisedText,
          })
          const deadline = Date.now() + 10_000
          while (ProjectMemory.read(session.projectID).revision === 0 && Date.now() < deadline) await Bun.sleep(25)
          expect(ProjectMemory.read(session.projectID)).toMatchObject({
            revision: 1, content: expect.stringContaining(admitted.info.id),
          })
          expect(transcript.find(m => m.info.role === "assistant")?.info).toMatchObject({
            parentID: admitted.info.id, finish: "stop",
          })

          await stopMirror.drain()
          expect(mirrorEvents.length).toBeGreaterThanOrEqual(4)
        } finally {
          stopMirror()
        }
      },
    })
  }, 30_000)

  test("propagates valid panel surfaces for background wakeup and inbox admission on right-sidebar chat and mission sessions", async () => {
    await using project = await memoryProject("session-inbox-surface-propagation")
    const model = { providerID: "local-surface", modelID: "session-surface-model" }
    const provider = startControlledStreamingProvider({ autoRelease: true })
    try {
      await configurePermissionProject(project.path, model, provider.apiURL)
      await Instance.provide({
        directory: project.path,
        fn: async () => {
          ensureSessionProtocolBridge()
          const chatSession = await createRightSidebarConversationSession("chat", {
            title: "Right-sidebar background wake surface test",
          })
          SessionInboxRunner.enqueueAndWake({
            sessionID: chatSession.id,
            directory: chatSession.directory,
            requestID: "process-settled:bg_surface_test",
            lane: "next_turn",
            sourceKind: "tool_context",
            author: "process",
            agent: "chat",
            model,
            parts: [{ type: "text", text: "<background_process_settled process_id=\"bg_surface_test\" exit_code=\"0\">done</background_process_settled>" }],
            metadata: {
              backgroundWakeup: { kind: "process", processID: "bg_surface_test", exitCode: 0 },
            },
          })
          await SessionInboxRunner.waitForDrainForTest(chatSession.id)
          const chatMessages = await Session.messages({ sessionID: chatSession.id })
          const admittedChatUser = chatMessages.find((m) => m.info.role === "user")!
          expect(admittedChatUser.info.role).toBe("user")
          if (admittedChatUser.info.role === "user") {
            expect(admittedChatUser.info.extra?.surface).toBe("right-sidebar")
            expect(admittedChatUser.info.extra?.source).toBe("right-sidebar-conversation")
            expect(admittedChatUser.info.extra?.experience).toBe("chat")
            expect(admittedChatUser.info.tools?.panel_expert_squad_inspect).toBe(true)
          }

          const app = createApp().route("/mission", MissionRoutes())
          const wakeRes = await app.request("/mission/wake", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              requestID: "open-mission-surface-test",
              text: "Start mission",
              productPillar: "work",
              expertSquadIDs: ["base"],
              model: `${model.providerID}/${model.modelID}`,
            }),
          })
          expect(wakeRes.status).toBe(200)
          const { sessionID: missionSessionID } = (await wakeRes.json()) as { sessionID: string; missionID: string }
          const limit = AbortSignal.timeout(45_000)
          while (!(await Session.messages({ sessionID: missionSessionID })).some(({ info }) => info.role === "assistant" && info.finish === "stop")) {
            limit.throwIfAborted()
            await Bun.sleep(30)
          }
          const inboxRes = await app.request(`/session/${missionSessionID}/inbox`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              requestID: "mission-http-inbox-surface",
              lane: "next_turn",
              model,
              parts: [{ type: "text", text: "Follow up via inbox" }],
            }),
          })
          expect(inboxRes.status).toBe(200)
          while (
            !(await Session.messages({ sessionID: missionSessionID })).some(
              ({ info }) => info.role === "user" && info.extra?.sessionInboxRequestID === "mission-http-inbox-surface",
            )
          ) {
            limit.throwIfAborted()
            await Bun.sleep(30)
          }

          SessionInboxRunner.enqueueAndWake({
            sessionID: missionSessionID,
            directory: project.path,
            requestID: "process-settled:bg_mission_surface_test",
            lane: "next_turn",
            sourceKind: "tool_context",
            author: "process",
            agent: "mission",
            model,
            parts: [{ type: "text", text: "<background_process_settled process_id=\"bg_mission_surface_test\" exit_code=\"0\">done</background_process_settled>" }],
            metadata: {
              backgroundWakeup: { kind: "process", processID: "bg_mission_surface_test", exitCode: 0 },
            },
          })
          while (
            !(await Session.messages({ sessionID: missionSessionID })).some(
              ({ info }) => info.role === "user" && info.extra?.sessionInboxRequestID === "process-settled:bg_mission_surface_test",
            )
          ) {
            limit.throwIfAborted()
            await Bun.sleep(30)
          }
          await SessionInboxRunner.waitForDrainForTest(missionSessionID)
          const missionMessages = await Session.messages({ sessionID: missionSessionID })
          const httpInboxUser = missionMessages.find(
            (m) => m.info.role === "user" && m.info.extra?.sessionInboxRequestID === "mission-http-inbox-surface",
          )!
          const bgMissionUser = missionMessages.find(
            (m) => m.info.role === "user" && m.info.extra?.sessionInboxRequestID === "process-settled:bg_mission_surface_test",
          )!
          expect(httpInboxUser.info.role).toBe("user")
          expect(bgMissionUser.info.role).toBe("user")
          if (httpInboxUser.info.role === "user") {
            expect(httpInboxUser.info.extra?.surface).toBe("panel")
          }
          if (bgMissionUser.info.role === "user") {
            expect(bgMissionUser.info.extra?.surface).toBe("panel")
          }
        },
      })
    } finally {
      await provider.server.stop(true)
    }
  }, 60_000)
})
