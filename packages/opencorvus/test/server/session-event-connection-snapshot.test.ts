import { eventOfType, type EventEnvelope, type StreamEvent, type StreamEventName } from "../fixture/stream-event"
import { afterEach, expect, spyOn, test } from "bun:test"
import fs from "node:fs/promises"
import { randomUUID } from "node:crypto"
import path from "node:path"
import { Bus } from "@/bus"
import { createRightSidebarConversationSession, RIGHT_SIDEBAR_CONVERSATION_SOURCE } from "@/chat/session"
import { prepareTaskProcessBinding } from "@/engine/task-execution-capsule-binding"
import {
  SessionConnectedEvent,
  SessionConversationConnectionSnapshot,
  SessionProtocolEvent,
  SessionStreamEvent,
} from "@/engine/model"
import { Identifier } from "@/id/id"
import { listConversationAgentSessionsForSessionTree } from "@/orchestrator/task-event"
import { ensureMissionSession } from "@/mission/session"
import { Instance, runOutsideInstanceContext } from "@/project/instance"
import { ConfigPaths } from "@/config/paths"
import { Question } from "@/question"
import { SchedulerMessagePayload } from "@/protocol/schema"
import { ProtocolStore } from "@/protocol/store"
import { ensureSessionProtocolBridge } from "@/protocol/session-mirror"
import { ensureTaskMessageProtocolBridge } from "@/orchestrator/protocol/message-bridge"
import { Server } from "@/server/server"
import { Message, Session, SessionStatus } from "@/session"
import { publishSessionStatus } from "@/session/status-publication"
import { executionLifecycleOrderKey, sessionLifecycleOrderKey } from "@/session/status"
import { SessionEventStreamTestHooks } from "@/server/routes/session"
import { Database } from "@/storage/db"
import { memoryProject, resetMemoryDatabase } from "../fixture/memory"
import { persistEstablishedTask } from "../fixture/engine-task"

afterEach(async () => {
  SessionEventStreamTestHooks.afterConversationSnapshotRead = undefined
  Server.resetProjectRoutesAppForTest()
  await Instance.disposeAll()
  await resetMemoryDatabase()
})

test("cold Session stream reads durable history and interactions with an unavailable execution model", async () => {
  await using project = await memoryProject()
  let sessionID = ""
  let inputID = ""
  let questionID = ""
  let questionResult: Promise<Question.Answer[]> | undefined
  await Instance.provideProjectIdentity({
    directory: project.path,
    fn: async () => {
      const session = await Session.create({ kind: "assistant", title: "Cold history reader" })
      sessionID = session.id
      const input = await Session.updateMessage({
        id: Identifier.ascending("message"),
        sessionID,
        role: "user",
        author: "user",
        time: { created: Date.now() },
        agent: "chat",
        model: { providerID: "test", modelID: "test" },
      })
      inputID = input.id
      await Session.updatePart({
        id: Identifier.ascending("part"),
        sessionID,
        messageID: inputID,
        type: "text",
        text: "Persisted cold history.",
      })
      await publishSessionStatus(session, { type: "terminal", reason: "completed" }, { inputMessageID: inputID })
      await Bus.publish(Session.Event.Error, {
        sessionID,
        orderKey: sessionLifecycleOrderKey(sessionID),
        error: Message.fromError(new Error("Recorded history incident"), { providerID: "test" }),
      })
      const asked = new Promise<Question.Request>((resolve) => {
        const stop = Bus.subscribe(Question.Event.Asked, (event) => {
          if (event.properties.sessionID !== sessionID) return
          stop()
          resolve(event.properties)
        })
      })
      questionResult = Question.ask({
        sessionID,
        expireOnDeadline: false,
        questions: [
          {
            question: "Read this history?",
            header: "History",
            options: [{ value: "yes", label: "Yes", description: "Read the persisted history" }],
          },
        ],
      })
      questionID = (await asked).id
    },
  })
  const configFile = ConfigPaths.projectFile(project.path)
  await fs.mkdir(path.dirname(configFile), { recursive: true })
  await fs.writeFile(
    configFile,
    JSON.stringify({ model: "cold-history-unavailable/model", small_model: "cold-history-unavailable/model" }),
  )
  const abort = new AbortController()
  let events: ReturnType<typeof sessionEventReader> | undefined
  try {
    await runOutsideInstanceContext(async () => {
      const response = await Server.App().request(`/session/${sessionID}/events`, {
        headers: { "x-opencorvus-directory": project.path },
        signal: abort.signal,
      })
      if (response.status !== 200)
        console.log("cold Session stream original response", response.status, await response.clone().json())
      expect(response.status).toBe(200)
      events = sessionEventReader(response)
      const connected = await events.next("session.connected")
      const snapshot = SessionConnectedEvent.parse(connected).payload.conversationSnapshot
      expect(snapshot?.transcript.map((entry) => entry.info.id)).toEqual([inputID])
      expect(snapshot?.transcript[0]?.parts.map((part) => (part.type === "text" ? part.text : part.type))).toEqual([
        "Persisted cold history.",
      ])
      expect((await events.next("agent.execution.lifecycle")).payload.status).toEqual({
        type: "terminal",
        reason: "completed",
      })
      expect((await events.next("session.error")).payload.summary).toBe("Error: Recorded history incident")
      expect(snapshot?.pendingQuestions.map((request) => request.id)).toEqual([questionID])
      const config = await Server.App().request(`/session/${sessionID}/config`, {
        headers: { "x-opencorvus-directory": project.path },
      })
      expect({ status: config.status, body: await config.json() }).toMatchObject({
        status: 400,
        body: {
          name: "ProviderModelNotFoundError",
          data: { providerID: "cold-history-unavailable", modelID: "model", suggestions: [] },
        },
      })
    })
  } finally {
    abort.abort()
    if (events) await events.cancel()
    await Instance.provideProjectIdentity({
      directory: project.path,
      fn: () => Question.reply({ requestID: questionID, answers: [["yes"]] }),
    })
    expect(await questionResult).toEqual([["yes"]])
  }
})

function sessionEventReader(response: Response) {
  if (!response.body) throw new Error("Session event stream response has no body")
  const reader = response.body.getReader()
  const decoder = new TextDecoder()
  let buffered = ""
  const queued: EventEnvelope[] = []
  return {
    async next<K extends StreamEventName>(type: K): Promise<StreamEvent<K>> {
      const deadline = Date.now() + 5_000
      while (Date.now() < deadline) {
        const queuedIndex = queued.findIndex((event) => event.type === type)
        if (queuedIndex >= 0) return eventOfType(queued.splice(queuedIndex, 1)[0]!, type)
        const frames = buffered.split("\n\n")
        buffered = frames.pop() ?? ""
        for (const frame of frames) {
          const data = frame
            .split("\n")
            .filter((line) => line.startsWith("data:"))
            .map((line) => line.slice(5).trimStart())
            .join("\n")
          if (!data) continue
          queued.push(JSON.parse(data))
        }
        const frameIndex = queued.findIndex((event) => event.type === type)
        if (frameIndex >= 0) return eventOfType(queued.splice(frameIndex, 1)[0]!, type)
        const remaining = deadline - Date.now()
        const result = await Promise.race([
          reader.read(),
          new Promise<never>((_, reject) =>
            setTimeout(() => reject(new Error(`Timed out waiting for ${type}`)), remaining),
          ),
        ])
        if (result.done) break
        buffered += decoder.decode(result.value, { stream: true })
      }
      throw new Error(`Session event stream closed before ${type}`)
    },
    cancel: () => reader.cancel(),
  }
}

test.each(["idle", "mixed"] as const)("ordinary Session hydrate, history and reconnect retain both %s input occurrences", async (scenario) => {
  await using project = await memoryProject()
  await Instance.provide({
    directory: project.path,
    fn: async () => {
      const work = await createRightSidebarConversationSession("work")
      const inputs: Array<{ id: string }> = []
      const failure = "Second input failed while reading the project"
      const outcomes: SessionStatus.Info[] = scenario === "idle"
        ? [{ type: "idle" }, { type: "idle" }]
        : [{ type: "terminal", reason: "completed" }, { type: "terminal", reason: "error", error: failure }]
      const started = Date.now() - 2_000
      for (let index = 0; index < 2; index += 1) {
        const input = await Session.updateMessage({
          id: Identifier.ascending("message"),
          sessionID: work.id,
          role: "user",
          author: "user",
          time: { created: started + index * 1_000 },
          agent: "work",
          model: { providerID: "test", modelID: "test" },
        })
        await Session.updatePart({
          id: Identifier.ascending("part"),
          sessionID: work.id,
          messageID: input.id,
          type: "text",
          text: `Actual accepted input ${index + 1}`,
        })
        await publishSessionStatus(work, { type: "streaming" }, { inputMessageID: input.id })
        await publishSessionStatus(work, outcomes[index]!, { inputMessageID: input.id })
        inputs.push(input)
      }
      const latest = listConversationAgentSessionsForSessionTree({ sessionID: work.id, projectID: Instance.project.id })
        .find((entry) => entry.sessionID === work.id)
      expect(latest).toMatchObject({ latestStatus: outcomes[1], latestInputMessageID: inputs[1]!.id })
      if (scenario === "mixed") SessionStatus.release(work.id)
      const expectedEvents = inputs.map((input, index) => {
        const original = ProtocolStore.latestSessionOccurrenceEvent(work.id, "agent.execution.lifecycle", input.id)!
        return { id: original.id, input: input.id, status: outcomes[index] }
      })
      const rows = (sessions: Array<{ inputMessageID?: string; status?: string; errorReason?: string }>) =>
        sessions.map((row) => ({ input: row.inputMessageID, status: row.status, error: row.errorReason ?? null }))
      const expectedRows = scenario === "idle"
        ? inputs.map((input) => ({ input: input.id, status: "idle", error: null }))
        : [
            { input: inputs[0]!.id, status: "completed", error: null },
            { input: inputs[1]!.id, status: "error", error: failure },
          ]
      const eventFacts = (events: StreamEvent<"agent.execution.lifecycle">[]) =>
        events.map((event) => ({
          id: event.event_id,
          input: event.payload.inputMessageID,
          status: event.payload.status,
        }))
      const headers = { "x-opencorvus-directory": project.path }
      using reads = spyOn(ProtocolStore, "latestSessionOccurrenceEvents")
      const fullResponse = await Server.App().request(`/session/${work.id}/conversation`, { headers })
      expect(fullResponse.status).toBe(200)
      const full = await fullResponse.json()
      expect(reads.mock.calls).toEqual([[work.id, "agent.execution.lifecycle", inputs.map((input) => input.id)]])
      expect({
        rows: rows(full.agentView.sessions),
        events: eventFacts(full.events),
      }).toEqual({
        rows: expectedRows,
        events: expectedEvents,
      })
      const tailResponse = await Server.App().request(`/session/${work.id}/conversation?tail_limit=1`, { headers })
      expect(tailResponse.status).toBe(200)
      const tail = await tailResponse.json()
      const historyResponse = await Server.App().request(
        `/session/${work.id}/conversation/history?before=${tail.history.oldestTimestamp}` +
          `&before_order_key=${encodeURIComponent(tail.history.oldestOrderKey)}` +
          `&before_id=${encodeURIComponent(tail.history.oldestMessageID)}&limit=1`,
        { headers },
      )
      expect(historyResponse.status).toBe(200)
      const history = await historyResponse.json()
      expect({ tail: eventFacts(tail.events), history: eventFacts(history.events) }).toEqual({
        tail: expectedEvents.slice(1),
        history: expectedEvents.slice(0, 1),
      })
      const abort = new AbortController()
      const response = await Server.App().request(`/session/${work.id}/events`, { headers, signal: abort.signal })
      expect(response.status).toBe(200)
      const reader = sessionEventReader(response)
      try {
        const connected = SessionConnectedEvent.parse(await reader.next("session.connected"))
        expect(rows(connected.payload.conversationSnapshot.agentView.sessions)).toEqual(expectedRows)
        const replay = [await reader.next("agent.execution.lifecycle"), await reader.next("agent.execution.lifecycle")]
        expect(eventFacts(replay)).toEqual(expectedEvents)
      } finally {
        await reader.cancel()
        abort.abort()
      }
    },
  })
}, 30_000)

for (const kind of ["assistant", "mission"] as const) {
  test(`${kind} connection snapshot restores the complete latest child occurrence before lifecycle replay`, async () => {
    await using project = await memoryProject()
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const root =
          kind === "mission"
            ? await ensureMissionSession({
                missionID: randomUUID(),
                defaultCwd: project.path,
                productPillar: "work",
                heldExpertSquadIDs: ["base"],
              })
            : await Session.create({ kind, title: "Snapshot root" })
        const child = await Session.create({ kind: "assistant", parentID: root.id, title: "Snapshot member" })
        const started = Date.now() - 10_000
        const occurrences: Array<{
          input: Message.Info
          output: Message.Assistant
          part: Message.Part
          sources: Message.SourcePart[]
          created: number
        }> = []
        for (let index = 0; index < 2; index++) {
          const created = started + index * 1_000
          const input = await Session.updateMessage({
            id: Identifier.ascending("message"),
            sessionID: child.id,
            role: "user",
            author: "user",
            agent: "work",
            time: { created },
            model: { providerID: "test", modelID: "test" },
          })
          await Session.updatePart({
            id: Identifier.ascending("part"),
            sessionID: child.id,
            messageID: input.id,
            type: "text",
            text: `Member input ${index + 1}`,
          })
          const output = await Session.updateMessage({
            id: Identifier.ascending("message"),
            sessionID: child.id,
            parentID: input.id,
            role: "assistant",
            author: "work",
            agent: "work",
            providerID: "test",
            modelID: "test",
            path: { cwd: project.path, root: project.path },
            cost: 0,
            tokens: { total: 0, input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
            time: { created: created + 100 },
          })
          const part = await Session.updatePart({
            id: Identifier.ascending("part"),
            sessionID: child.id,
            messageID: output.id,
            type: "text",
            text: `Member result ${index + 1}`,
            time: { start: created + 100, end: created + 500 },
          })
          const sources: Message.SourcePart[] = []
          for (const source of [
            { type: "source-url", sourceId: "public-guide", url: "https://example.com/guide", title: "Public guide" },
            {
              type: "source-file",
              sourceId: "project-guide",
              path: "README.md",
              title: "Project guide",
              range: { startLine: 2, endLine: 3 },
            },
            {
              type: "source-document",
              sourceId: "document-guide",
              mediaType: "application/pdf",
              title: "Document guide",
              filename: "guide.pdf",
            },
          ] as const) {
            const entry = { ...source, id: Identifier.ascending("part"), sessionID: child.id, messageID: output.id }
            await Session.updatePart(entry)
            sources.push(entry)
          }
          if (output.role !== "assistant") throw new Error("Expected the original assistant reply")
          await Session.updateMessage({ ...output, time: { ...output.time, completed: created + 500 }, finish: "stop" })
          await publishSessionStatus(child, { type: "terminal", reason: "completed" }, { inputMessageID: input.id })
          occurrences.push({ input, output, part, sources, created })
        }
        const headers = { "x-opencorvus-directory": project.path }
        const hydrationResponse = await Server.App().request(`/session/${root.id}/conversation`, { headers })
        expect(hydrationResponse.status).toBe(200)
        const hydration = await hydrationResponse.json()
        const abort = new AbortController()
        const response = await Server.App().request(`/session/${root.id}/events`, { headers, signal: abort.signal })
        expect(response.status).toBe(200)
        const reader = sessionEventReader(response)
        try {
          const connected = SessionConnectedEvent.parse(await reader.next("session.connected"))
          const snapshot = connected.payload.conversationSnapshot
          expect(snapshot.agentView).toEqual(hydration.agentView)
          expect(snapshot.agentView.sessions.filter((entry) => entry.sessionID === child.id)).toEqual(
            occurrences.map(({ input, output, part, sources, created }, index) =>
              expect.objectContaining({
                inputMessageID: input.id,
                sessionID: child.id,
                parentSessionID: root.id,
                status: "completed",
                messageIDs: [input.id, output.id],
                firstObservedAt: created,
                lastDisplayMessageID: output.id,
                activity: [
                  expect.objectContaining({ id: part.id, messageID: output.id, text: `Member result ${index + 1}` }),
                  ...sources.map((source) =>
                    expect.objectContaining({
                      id: source.id,
                      messageID: output.id,
                      type: source.type,
                      sourceId: source.sourceId,
                    }),
                  ),
                ],
              }),
            ),
          )
          const replay = [
            await reader.next("agent.execution.lifecycle"),
            await reader.next("agent.execution.lifecycle"),
          ]
          expect(
            replay.map((event) => ({ input: event.payload.inputMessageID, status: event.payload.status })),
          ).toEqual(
            occurrences.map(({ input }) => ({ input: input.id, status: { type: "terminal", reason: "completed" } })),
          )
        } finally {
          await reader.cancel()
          abort.abort()
        }
      },
    })
  }, 30_000)
}

test("Session stream schema classifies connection snapshots and ordinary protocol events by type", () => {
  const envelope = {
    event_id: "event-1",
    session_id: "session-1",
    orderKey: "session:0000000000001:event-1",
    emittedAt: 1,
    timestamp: 1,
    sequence: 0,
    summary: "schema classification",
  }
  const connected = SessionStreamEvent.parse({
    ...envelope,
    type: "session.connected",
    payload: {
      sessionID: "session-1",
      conversationSnapshot: {
        changes: [],
        pendingPermissions: [],
        pendingQuestions: [],
        resolvedQuestions: [],
        transcript: [],
        view: { topLevelSessionIDs: [], sessions: [], messages: [] },
        agentView: { topLevelExecutionIDs: [], sessions: [], messages: [] },
        history: {
          oldestTimestamp: null,
          oldestOrderKey: null,
          oldestMessageID: null,
          hasMore: false,
          limit: 80,
        },
      },
    },
  })
  const heartbeat = SessionStreamEvent.parse({
    ...envelope,
    event_id: "event-2",
    type: "session.heartbeat",
    payload: { sessionID: "session-1" },
  })

  expect({
    connectedType: connected.type,
    connectedTranscriptLength:
      connected.type === "session.connected" ? connected.payload.conversationSnapshot.transcript.length : undefined,
    protocolType: heartbeat.type,
    protocolSchema: SessionProtocolEvent.safeParse(heartbeat).success,
  }).toEqual({
    connectedType: "session.connected",
    connectedTranscriptLength: 0,
    protocolType: "session.heartbeat",
    protocolSchema: true,
  })
})

test("Session stream schema reports malformed connection frames as a Zod contract error", () => {
  const parsed = SessionStreamEvent.safeParse({
    event_id: "event-malformed",
    session_id: "session-1",
    orderKey: "session:0000000000001:event-malformed",
    emittedAt: 1,
    timestamp: 1,
    sequence: 0,
    summary: "missing connection snapshot",
    type: "session.connected",
    payload: { sessionID: "session-1" },
  })

  expect(
    parsed.success
      ? { result: "parsed" }
      : {
          result: "contract-error",
          errorName: parsed.error.name,
          issuePath: parsed.error.issues[0]?.path.join("."),
        },
  ).toEqual({
    result: "contract-error",
    errorName: "ZodError",
    issuePath: "payload.conversationSnapshot",
  })
})

test("Session stream projects a non-message Session diff through Bus and ProtocolStore", async () => {
  await using project = await memoryProject()
  await Instance.provide({
    directory: project.path,
    fn: async () => {
      ensureSessionProtocolBridge()
      const work = await createRightSidebarConversationSession("work")
      const abort = new AbortController()
      const response = await Server.App().request(`/session/${work.id}/events`, {
        headers: { "x-opencorvus-directory": project.path },
        signal: abort.signal,
      })
      expect(response.status).toBe(200)
      const events = sessionEventReader(response)
      await events.next("session.connected")

      const schedulerPayload = SchedulerMessagePayload.parse({
        protocol: "scheduler-message-v4",
        invocation_id: "session-stream-public-vocabulary",
        message_kind: "notification",
        thread_id: "session-stream-contract",
        source_settlement_event_id: Identifier.ascending("protocol_event"),
        source_body_sha256: "0".repeat(64),
        subject: "Internal scheduler control",
      })
      const internalControl = await ProtocolStore.appendEvent({
        kind: "event",
        type: "scheduler.message",
        aggregate: "session",
        aggregate_id: work.id,
        session_id: null,
        source: "scheduler.message",
        payload: schedulerPayload,
      })
      expect(internalControl).toMatchObject({
        kind: "event",
        type: "scheduler.message",
        aggregate: "session",
        aggregateID: work.id,
        sessionID: work.id,
        source: "scheduler.message",
        payload: schedulerPayload,
      })
      await Database.awaitEffectIdle(5_000)

      await Bus.publish(Session.Event.Diff, {
        sessionID: work.id,
        diff: [],
      })
      const diff = await events.next("session.diff")
      await events.cancel()
      abort.abort()

      expect(SessionProtocolEvent.parse(diff)).toMatchObject({
        session_id: work.id,
        type: "session.diff",
        summary: "Session diff updated",
        payload: {
          sessionID: work.id,
          diff: [],
          channel: "assistant",
          orderKey: expect.any(String),
        },
      })
    },
  })
}, 30_000)

test("Session stream receives durable lifecycle and error facts for a non-Task Session", async () => {
  await using project = await memoryProject()
  await Instance.provide({
    directory: project.path,
    fn: async () => {
      const work = await createRightSidebarConversationSession("work")
      const input = await Session.updateMessage({
        id: Identifier.ascending("message"),
        sessionID: work.id,
        role: "user",
        author: "user",
        time: { created: Date.now() },
        agent: "work",
        model: { providerID: "test", modelID: "test" },
        extra: {
          surface: "right-sidebar",
          source: RIGHT_SIDEBAR_CONVERSATION_SOURCE,
          experience: "work",
        },
      })
      await Session.updatePart({
        id: Identifier.ascending("part"),
        sessionID: work.id,
        messageID: input.id,
        type: "text",
        text: "Reconnect this settled non-Task Session.",
      })
      const abort = new AbortController()
      const response = await Server.App().request(`/session/${work.id}/events`, {
        headers: { "x-opencorvus-directory": project.path },
        signal: abort.signal,
      })
      expect(response.status).toBe(200)
      const events = sessionEventReader(response)
      await events.next("session.connected")

      await publishSessionStatus(work, { type: "terminal", reason: "completed" }, { inputMessageID: input.id })
      const lifecycle = await events.next("agent.execution.lifecycle")
      const durable = ProtocolStore.latestSessionOccurrenceEvent(work.id, "agent.execution.lifecycle", input.id)

      await Bus.publish(Session.Event.Error, {
        sessionID: work.id,
        orderKey: sessionLifecycleOrderKey(work.id),
        error: Message.fromError(new Error("non-Task provider incident"), { providerID: "test" }),
      })
      const streamedError = await events.next("session.error")
      const durableError = ProtocolStore.latestSessionEvent(work.id, "session.error")
      await events.cancel()
      abort.abort()

      if (!durable || !durableError) throw new Error("Expected the committed lifecycle and error events")
      expect({
        streamed: SessionProtocolEvent.parse(lifecycle),
        durable: {
          id: durable.id,
          aggregate: durable.aggregate,
          aggregateID: durable.aggregateID,
          taskID: durable.taskID,
          sessionID: durable.sessionID,
          payload: durable.payload,
        },
        streamedError: SessionProtocolEvent.parse(streamedError),
        durableError: {
          id: durableError.id,
          aggregate: durableError.aggregate,
          aggregateID: durableError.aggregateID,
          taskID: durableError.taskID,
          sessionID: durableError.sessionID,
          payload: durableError.payload,
        },
      }).toEqual({
        streamed: expect.objectContaining({
          event_id: durable.id,
          session_id: work.id,
          type: "agent.execution.lifecycle",
          payload: expect.objectContaining({
            inputMessageID: input.id,
            status: { type: "terminal", reason: "completed" },
            channel: "assistant",
          }),
        }),
        durable: {
          id: durable.id,
          aggregate: "session",
          aggregateID: work.id,
          taskID: undefined,
          sessionID: work.id,
          payload: expect.objectContaining({
            inputMessageID: input.id,
            status: { type: "terminal", reason: "completed" },
            channel: "assistant",
          }),
        },
        streamedError: expect.objectContaining({
          event_id: durableError.id,
          session_id: work.id,
          type: "session.error",
          payload: expect.objectContaining({
            channel: "assistant",
            agentID: "work",
            resolvedRole: "work",
            summary: "Error: non-Task provider incident",
          }),
        }),
        durableError: {
          id: durableError.id,
          aggregate: "session",
          aggregateID: work.id,
          taskID: undefined,
          sessionID: work.id,
          payload: expect.objectContaining({
            channel: "assistant",
            agentID: "work",
            resolvedRole: "work",
            summary: "Error: non-Task provider incident",
          }),
        },
      })

      const createChildOccurrence = async (title: string, text: string) => {
        const child = await Session.create({ kind: "assistant", parentID: work.id, title })
        const childInput = await Session.updateMessage({
          id: Identifier.ascending("message"),
          sessionID: child.id,
          role: "user",
          author: "user",
          time: { created: Date.now() },
          agent: "assistant",
          model: { providerID: "test", modelID: "test" },
          extra: {
            surface: "right-sidebar",
            source: RIGHT_SIDEBAR_CONVERSATION_SOURCE,
            experience: "work",
          },
        })
        await Session.updatePart({
          id: Identifier.ascending("part"),
          sessionID: child.id,
          messageID: childInput.id,
          type: "text",
          text,
        })
        return { child, input: childInput }
      }
      const historicalChild = await createChildOccurrence(
        "Historical streaming child",
        "This process-local stream will be released.",
      )
      const settledChild = await createChildOccurrence(
        "Durably settled child",
        "This terminal occurrence should survive reconnect.",
      )
      await publishSessionStatus(
        historicalChild.child,
        { type: "streaming" },
        { inputMessageID: historicalChild.input.id },
      )
      await publishSessionStatus(
        settledChild.child,
        { type: "terminal", reason: "completed" },
        { inputMessageID: settledChild.input.id },
      )

      // Model a new backend process: no process-local execution latch exists
      // before the public stream reconnects, while the database remains exact.
      SessionStatus.release(work.id)
      SessionStatus.release(historicalChild.child.id)
      SessionStatus.release(settledChild.child.id)
      expect(SessionStatus.get(work.id)).toEqual({ type: "idle" })
      expect(
        listConversationAgentSessionsForSessionTree({
          sessionID: work.id,
          projectID: work.projectID,
        }).find((entry) => entry.sessionID === work.id),
      ).toMatchObject({
        latestStatus: { type: "terminal", reason: "completed" },
        latestInputMessageID: input.id,
      })
      const hydrationResponse = await Server.App().request(`/session/${work.id}/conversation`, {
        headers: { "x-opencorvus-directory": project.path },
      })
      expect(hydrationResponse.status).toBe(200)
      const hydration = await hydrationResponse.json()
      const reconnectAbort = new AbortController()
      const reconnectResponse = await Server.App().request(`/session/${work.id}/events`, {
        headers: { "x-opencorvus-directory": project.path },
        signal: reconnectAbort.signal,
      })
      expect(reconnectResponse.status).toBe(200)
      const reconnectEvents = sessionEventReader(reconnectResponse)
      const reconnected = await reconnectEvents.next("session.connected")
      const replayedLifecycle = await reconnectEvents.next("agent.execution.lifecycle")
      const replayedError = await reconnectEvents.next("session.error")
      await reconnectEvents.cancel()
      reconnectAbort.abort()
      expect(replayedError.payload).toMatchObject({ channel: "assistant", agentID: "work", resolvedRole: "work" })
      expect({
        connectedSessionIDs: reconnected.payload.conversationSnapshot.view.sessions.map(
          (entry: { sessionID?: string }) => entry.sessionID,
        ),
        rootProjection: hydration.agentView.sessions.find(
          (entry: { sessionID?: string }) => entry.sessionID === work.id,
        ),
        historicalChildProjection: hydration.agentView.sessions.find(
          (entry: { sessionID?: string }) => entry.sessionID === historicalChild.child.id,
        ),
        reconnectedHistoricalChildProjection: reconnected.payload.conversationSnapshot.agentView.sessions.find(
          (entry: { sessionID?: string }) => entry.sessionID === historicalChild.child.id,
        ),
        settledChildProjection: hydration.agentView.sessions.find(
          (entry: { sessionID?: string }) => entry.sessionID === settledChild.child.id,
        ),
        replayedLifecycleID: replayedLifecycle.event_id,
        replayedErrorID: replayedError.event_id,
      }).toEqual({
        connectedSessionIDs: expect.arrayContaining([work.id, historicalChild.child.id, settledChild.child.id]),
        rootProjection: expect.objectContaining({
          sessionID: work.id,
          status: "completed",
        }),
        historicalChildProjection: expect.objectContaining({
          sessionID: historicalChild.child.id,
          inputMessageID: historicalChild.input.id,
          status: "unobserved",
        }),
        reconnectedHistoricalChildProjection: expect.objectContaining({
          sessionID: historicalChild.child.id,
          inputMessageID: historicalChild.input.id,
          status: "unobserved",
        }),
        settledChildProjection: expect.objectContaining({
          sessionID: settledChild.child.id,
          status: "completed",
        }),
        replayedLifecycleID: durable?.id,
        replayedErrorID: durableError?.id,
      })
    },
  })
}, 30_000)

test("Session reconnect selects the globally newest lifecycle across Session and Task aggregates", async () => {
  await using project = await memoryProject()
  await Instance.provide({
    directory: project.path,
    fn: async () => {
      const work = await createRightSidebarConversationSession("work")
      const input = await Session.updateMessage({
        id: Identifier.ascending("message"),
        sessionID: work.id,
        role: "user",
        author: "user",
        time: { created: Date.now() },
        agent: "work",
        model: { providerID: "test", modelID: "test" },
        extra: {
          surface: "right-sidebar",
          source: RIGHT_SIDEBAR_CONVERSATION_SOURCE,
          experience: "work",
        },
      })
      await Session.updatePart({
        id: Identifier.ascending("part"),
        sessionID: work.id,
        messageID: input.id,
        type: "text",
        text: "Select one globally ordered lifecycle fact.",
      })
      const emittedAt = Date.now()
      const olderID = Identifier.ascending("protocol_event")
      const newerID = Identifier.ascending("protocol_event")
      const taskID = Identifier.ascending("task")
      const taskCreatedAt = emittedAt - 1
      const packageRevision = {
        scope: "built_in" as const,
        projectID: null,
        namespace: "builtin",
        id: "base",
        version: "2026.08.31.1",
        packageDigest: "c".repeat(64),
      }
      const taskRoot = Session.prepareRootNext({
        kind: "root",
        directory: project.path,
        title: "Lifecycle ordering Task aggregate",
      })
      persistEstablishedTask({
        taskID,
        rootSession: taskRoot,
        now: taskCreatedAt,
        title: "Lifecycle ordering Task aggregate",
        request: "Provide a real Task authority for the Task lifecycle fact",
        source: "test",
        productPillar: "code",
        metadata: { actor: "user" },
        projectID: Instance.project.id,
        packageRevision,
        executionCapsuleBinding: await prepareTaskProcessBinding({
          mode: "native",
          taskID,
          projectID: Instance.project.id,
          rootDirectory: project.path,
          packageRevisionSHA256: packageRevision.packageDigest,
          timeCreated: taskCreatedAt,
        }),
      })
      const orderKey = executionLifecycleOrderKey(work.id, input.id)
      await ProtocolStore.appendEvent({
        id: olderID,
        kind: "event",
        type: "agent.execution.lifecycle",
        aggregate: "session",
        aggregate_id: work.id,
        session_id: null,
        source: "test.session-lifecycle-order",
        emitted_at: emittedAt,
        order_key: orderKey,
        seq: 9,
        payload: { inputMessageID: input.id, status: { type: "streaming" } },
      })
      await ProtocolStore.appendEvent({
        id: newerID,
        kind: "event",
        type: "agent.execution.lifecycle",
        aggregate: "task",
        aggregate_id: taskID,
        session_id: work.id,
        source: "test.session-lifecycle-order",
        emitted_at: emittedAt,
        order_key: orderKey,
        seq: 5,
        payload: { inputMessageID: input.id, status: { type: "terminal", reason: "completed" } },
      })

      const latest = ProtocolStore.latestSessionEvent(work.id, "agent.execution.lifecycle")
      const latestOccurrence = ProtocolStore.latestSessionOccurrenceEvent(
        work.id,
        "agent.execution.lifecycle",
        input.id,
      )
      const ledger = listConversationAgentSessionsForSessionTree({
        sessionID: work.id,
        projectID: work.projectID,
      }).find((entry) => entry.sessionID === work.id)
      const hydrationResponse = await Server.App().request(`/session/${work.id}/conversation`, {
        headers: { "x-opencorvus-directory": project.path },
      })
      expect(hydrationResponse.status).toBe(200)
      const hydration = await hydrationResponse.json()
      const abort = new AbortController()
      const response = await Server.App().request(`/session/${work.id}/events`, {
        headers: { "x-opencorvus-directory": project.path },
        signal: abort.signal,
      })
      expect(response.status).toBe(200)
      const events = sessionEventReader(response)
      const connected = await events.next("session.connected")
      const replayed = await events.next("agent.execution.lifecycle")
      await events.cancel()
      abort.abort()

      expect({
        idOrder: newerID > olderID,
        latestID: latest?.id,
        latestOccurrenceID: latestOccurrence?.id,
        ledger,
        connectedSessionIDs: connected.payload.conversationSnapshot.view.sessions.map(
          (entry: { sessionID?: string }) => entry.sessionID,
        ),
        lifecycleProjection: hydration.agentView.sessions.find(
          (entry: { sessionID?: string }) => entry.sessionID === work.id,
        ),
        replayedID: replayed.event_id,
      }).toEqual({
        idOrder: true,
        latestID: newerID,
        latestOccurrenceID: newerID,
        ledger: expect.objectContaining({
          latestStatus: { type: "terminal", reason: "completed" },
          latestInputMessageID: input.id,
        }),
        connectedSessionIDs: [work.id],
        lifecycleProjection: expect.objectContaining({ sessionID: work.id, status: "completed" }),
        replayedID: newerID,
      })
    },
  })
}, 30_000)

test("session.connected converges the persisted first Work prompt at the stream cutover", async () => {
  await using project = await memoryProject()
  await Instance.provide({
    directory: project.path,
    fn: async () => {
      const work = await createRightSidebarConversationSession("work")
      const created = Date.now()
      const user = await Session.updateMessage({
        id: Identifier.ascending("message"),
        sessionID: work.id,
        role: "user",
        author: "user",
        time: { created },
        agent: "work",
        model: { providerID: "test", modelID: "test" },
        extra: {
          surface: "right-sidebar",
          source: RIGHT_SIDEBAR_CONVERSATION_SOURCE,
          experience: "work",
        },
      })
      const part = await Session.updatePart({
        id: Identifier.ascending("part"),
        sessionID: work.id,
        messageID: user.id,
        type: "text",
        text: "The first Work prompt must remain visible.",
      })

      const abort = new AbortController()
      const response = await Server.App().request(`/session/${work.id}/events`, {
        headers: { "x-opencorvus-directory": project.path },
        signal: abort.signal,
      })
      expect(response.status).toBe(200)
      const events = sessionEventReader(response)
      const connected = await events.next("session.connected")
      await events.cancel()
      abort.abort()
      const snapshot = connected.payload.conversationSnapshot
      expect(SessionConnectedEvent.safeParse(connected).success).toBe(true)
      expect(SessionConversationConnectionSnapshot.safeParse(snapshot).success).toBe(true)

      expect({
        sessionID: connected.payload.sessionID,
        transcript: snapshot.transcript.map((message) => ({
          id: message.info.id,
          role: message.info.role,
          author: message.info.author,
          agentID: message.info.agentID,
          sessionAgentID: message.info.sessionAgentID,
          channel: message.info.channel,
          source: message.info.originSource,
          parts: message.parts.map((item) => ({
            id: item.id,
            type: item.type,
            text: "text" in item ? item.text : undefined,
          })),
        })),
        view: snapshot.view.messages.map((message) => ({
          messageID: message.messageID,
          stage: message.stage,
          agentID: message.agentID,
          sessionAgentID: message.sessionAgentID,
        })),
        history: snapshot.history,
      }).toEqual({
        sessionID: work.id,
        transcript: [
          {
            id: user.id,
            role: "user",
            author: "user",
            agentID: "work",
            sessionAgentID: "work",
            channel: "assistant",
            source: RIGHT_SIDEBAR_CONVERSATION_SOURCE,
            parts: [{ id: part.id, type: "text", text: "The first Work prompt must remain visible." }],
          },
        ],
        view: [{ messageID: user.id, stage: "user", agentID: "work", sessionAgentID: "work" }],
        history: expect.objectContaining({
          oldestMessageID: user.id,
          hasMore: false,
          limit: 80,
        }),
      })
    },
  })
}, 30_000)

test("session.connected publishes a pageable canonical tail after a long disconnect", async () => {
  await using project = await memoryProject()
  await Instance.provide({
    directory: project.path,
    fn: async () => {
      const chat = await createRightSidebarConversationSession("chat")
      const messageIDs: string[] = []
      const started = Date.now() - 100_000
      for (let index = 0; index < 82; index += 1) {
        const message = await Session.updateMessage({
          id: Identifier.ascending("message"),
          sessionID: chat.id,
          role: "user",
          author: "user",
          time: { created: started + index },
          agent: "chat",
          model: { providerID: "test", modelID: "test" },
          extra: {
            surface: "right-sidebar",
            source: RIGHT_SIDEBAR_CONVERSATION_SOURCE,
            experience: "chat",
          },
        })
        messageIDs.push(message.id)
        await Session.updatePart({
          id: Identifier.ascending("part"),
          sessionID: chat.id,
          messageID: message.id,
          type: "text",
          text: `Disconnected prompt ${index}`,
        })
      }

      const abort = new AbortController()
      const response = await Server.App().request(`/session/${chat.id}/events`, {
        headers: { "x-opencorvus-directory": project.path },
        signal: abort.signal,
      })
      const events = sessionEventReader(response)
      const connected = await events.next("session.connected")
      await events.cancel()
      abort.abort()
      const snapshot = connected.payload.conversationSnapshot

      expect({
        messageIDs: snapshot.transcript.map((message) => message.info.id),
        history: snapshot.history,
      }).toEqual({
        messageIDs: messageIDs.slice(-80),
        history: expect.objectContaining({
          oldestMessageID: messageIDs[2],
          hasMore: true,
          limit: 80,
        }),
      })
    },
  })
}, 30_000)

test("session.connected precedes a newer live Part update captured after snapshot read", async () => {
  await using project = await memoryProject()
  await Instance.provide({
    directory: project.path,
    fn: async () => {
      ensureTaskMessageProtocolBridge()
      const work = await createRightSidebarConversationSession("work")
      const message = await Session.updateMessage({
        id: Identifier.ascending("message"),
        sessionID: work.id,
        role: "user",
        author: "user",
        time: { created: Date.now() },
        agent: "work",
        model: { providerID: "test", modelID: "test" },
        extra: {
          surface: "right-sidebar",
          source: RIGHT_SIDEBAR_CONVERSATION_SOURCE,
          experience: "work",
        },
      })
      const partID = Identifier.ascending("part")
      await Session.updatePart({
        id: partID,
        sessionID: work.id,
        messageID: message.id,
        type: "text",
        text: "snapshot content",
      })
      SessionEventStreamTestHooks.afterConversationSnapshotRead = async ({ sessionID }) => {
        if (sessionID !== work.id) return
        SessionEventStreamTestHooks.afterConversationSnapshotRead = undefined
        await Instance.provide({
          directory: project.path,
          fn: async () => {
            for (let index = 1; index <= 1025; index++) {
              await Session.updatePart({
                id: partID, sessionID: work.id, messageID: message.id, type: "text", text: "update " + index,
              })
            }
          },
        })
      }

      const abort = new AbortController()
      await using server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: Server.App().fetch })
      const response = await fetch(new URL(`/session/${work.id}/events`, server.url), {
        headers: { "x-opencorvus-directory": project.path },
        signal: abort.signal,
      })
      const events = sessionEventReader(response)
      const connected = await events.next("session.connected")
      const livePart = await events.next("message.part.updated")
      await Session.updatePart({
        id: partID, sessionID: work.id, messageID: message.id, type: "text", text: "following live update",
      })
      const following = await events.next("message.part.updated")
      const firstPart = connected.payload.conversationSnapshot.transcript[0]?.parts[0]
      if (firstPart?.type !== "text" || livePart.payload.part.type !== "text" || following.payload.part.type !== "text")
        throw new Error("Expected text parts in the snapshot and both updates")
      expect(following.payload.part.text).toBe("following live update")
      await events.cancel()
      abort.abort()

      expect({
        snapshotText: firstPart.text,
        liveSessionID: livePart.session_id,
        livePartID: livePart.payload.part.id,
        liveText: livePart.payload.part.text,
      }).toEqual({
        snapshotText: "snapshot content",
        liveSessionID: work.id,
        livePartID: partID,
        liveText: "update 1025",
      })
    },
  })
}, 30_000)

test("two project streams receive their own non-Task child Message and Part events", async () => {
  await using projectA = await memoryProject()
  await using projectB = await memoryProject()

  const ownerA = await Instance.provide({
    directory: projectA.path,
    fn: async () => ({
      root: await createRightSidebarConversationSession("work"),
      projectID: Instance.project.id,
    }),
  })
  const ownerB = await Instance.provide({
    directory: projectB.path,
    fn: async () => ({
      root: await createRightSidebarConversationSession("work"),
      projectID: Instance.project.id,
    }),
  })
  const abortA = new AbortController()
  const abortB = new AbortController()
  const responseA = await Server.App().request(`/session/${ownerA.root.id}/events`, {
    headers: { "x-opencorvus-directory": projectA.path },
    signal: abortA.signal,
  })
  const responseB = await Server.App().request(`/session/${ownerB.root.id}/events`, {
    headers: { "x-opencorvus-directory": projectB.path },
    signal: abortB.signal,
  })
  const eventsA = sessionEventReader(responseA)
  const eventsB = sessionEventReader(responseB)
  await Promise.all([eventsA.next("session.connected"), eventsB.next("session.connected")])

  const writeChildMessage = (input: { directory: string; rootID: string; text: string }) =>
    Instance.provide({
      directory: input.directory,
      fn: async () => {
        ensureTaskMessageProtocolBridge()
        const child = await Session.create({
          kind: "orchestrator",
          parentID: input.rootID,
          title: input.text,
        })
        const message = await Session.updateMessage({
          id: Identifier.ascending("message"),
          sessionID: child.id,
          role: "user",
          author: "user",
          time: { created: Date.now() },
          agent: "orchestrator",
          model: { providerID: "test", modelID: "test" },
        })
        const part = await Session.updatePart({
          id: Identifier.ascending("part"),
          sessionID: child.id,
          messageID: message.id,
          type: "text",
          text: input.text,
        })
        return { child, message, part }
      },
    })

  const writtenA = await writeChildMessage({
    directory: projectA.path,
    rootID: ownerA.root.id,
    text: "project A child",
  })
  const writtenB = await writeChildMessage({
    directory: projectB.path,
    rootID: ownerB.root.id,
    text: "project B child",
  })
  // Each reader has one stream cursor. Read each cursor sequentially while
  // retaining genuine concurrency between the two Project streams.
  const [[messageA, partA], [messageB, partB]] = await Promise.all(
    [eventsA, eventsB].map(async (events) => [
      await events.next("message.updated"),
      await events.next("message.part.updated"),
    ] as const),
  )
  await Promise.all([eventsA.cancel(), eventsB.cancel()])
  abortA.abort()
  abortB.abort()

  if (partA.payload.part.type !== "text" || partB.payload.part.type !== "text") throw new Error("Expected project text updates")
  expect([
    {
      sessionID: messageA.session_id,
      messageID: messageA.payload.info.id,
      projectID: messageA.payload.projectID,
      rootSessionID: messageA.payload.rootSessionID,
      lineage: messageA.payload.sessionLineage,
      partID: partA.payload.part.id,
      text: partA.payload.part.text,
    },
    {
      sessionID: messageB.session_id,
      messageID: messageB.payload.info.id,
      projectID: messageB.payload.projectID,
      rootSessionID: messageB.payload.rootSessionID,
      lineage: messageB.payload.sessionLineage,
      partID: partB.payload.part.id,
      text: partB.payload.part.text,
    },
  ]).toEqual([
    {
      sessionID: writtenA.child.id,
      messageID: writtenA.message.id,
      projectID: ownerA.projectID,
      rootSessionID: ownerA.root.id,
      lineage: [writtenA.child.id, ownerA.root.id],
      partID: writtenA.part.id,
      text: "project A child",
    },
    {
      sessionID: writtenB.child.id,
      messageID: writtenB.message.id,
      projectID: ownerB.projectID,
      rootSessionID: ownerB.root.id,
      lineage: [writtenB.child.id, ownerB.root.id],
      partID: writtenB.part.id,
      text: "project B child",
    },
  ])
}, 30_000)

test("a distinct 1025-frame Session backlog closes the connection and retires its subscriptions", async () => {
  await using project = await memoryProject()
  await Instance.provide({ directory: project.path, fn: async () => {
    ensureTaskMessageProtocolBridge()
    const session = await createRightSidebarConversationSession("work")
    const messageID = Identifier.ascending("message")
    const started = Promise.withResolvers<number>()
    SessionEventStreamTestHooks.afterConversationSnapshotRead = ({ sessionID }) => {
      if (sessionID !== session.id) return
      started.resolve(ProtocolStore.liveReplayStats().subscriptions)
      for (let i = 1; i <= 1025; ++i) {
        ProtocolStore.dispatchEphemeral({
          aggregate: "session", type: "message.part.updated", sessionID, orderKey: String(i), source: "session",
          payload: { part: { id: Identifier.ascending("part"), sessionID, messageID, type: "text", text: String(i) } },
        })
      }
    }
    const abort = new AbortController()
    try {
      const response = await Server.App().request(`/session/${session.id}/events`, {
        headers: { "x-opencorvus-directory": project.path }, signal: abort.signal,
      })
      const subscribed = await started.promise
      const result = await response.body!.getReader().read()
      expect(result.done).toBe(true)
      expect(ProtocolStore.liveReplayStats().subscriptions).toBe(subscribed - 2)
    } finally { abort.abort() }
  } })
}, 30_000)
