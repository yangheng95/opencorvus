import { afterEach, expect, test } from "bun:test"
import { Identifier } from "@/id/id"
import {
  closeMissionExecutionOperation,
  currentMissionExecutionClosure,
  MissionExecutionClosureTestHooks,
} from "@/mission/execution-closure"
import { ensureMissionSession } from "@/mission/session"
import { Instance } from "@/project/instance"
import { ProtocolDeliveryReceiptTable, ProtocolInboxTable } from "@/protocol/protocol.sql"
import { ProtocolStore } from "@/protocol/store"
import { Session } from "@/session"
import { withHandoffDrainToolResultControl, withImmediateParkToolResultControl } from "@/session/tool-result-control"
import { SessionWake } from "@/session/wake"
import { Database, eq } from "@/storage/db"
import { memoryProject, resetMemoryDatabase } from "../fixture/memory"
import { openMissionThroughRealWake } from "../fixture/mission-opened"

afterEach(resetMemoryDatabase)

async function schedulerInput(sessionID: string, missionID: string) {
  const now = Date.now()
  const inboxID = Identifier.ascending("protocol_inbox")
  const messageID = Identifier.ascending("message")
  const event = Database.immediateTransaction((db) => {
    const event = ProtocolStore.appendEventInTransaction({
      kind: "event",
      type: "scheduler.message",
      aggregate: "session",
      aggregate_id: sessionID,
      session_id: null,
      source: "scheduler-endpoint:task",
      target: "scheduler-endpoint:mission",
      emitted_at: now,
      payload: {},
    })
    db.insert(ProtocolInboxTable)
      .values({
        id: inboxID,
        envelope_id: event.id,
        actor: "session",
        actor_id: sessionID,
        visible_at: now,
        time_created: now,
      })
      .run()
    return event
  })
  const project_id = Instance.project.id
  using loop = SessionWake.TestHooks.installWakeLoopExecutor(async () => undefined)
  const wake = await SessionWake.wakeWithReceipt({
    sessionID,
    messageID,
    prompt: "Review the Task's delivery.",
    author: "orchestrator",
    agent: "mission",
    reason: {
      source: "scheduler.message",
      eventID: event.id,
      inboxID,
      threadID: event.id,
      messageKind: "notification",
      sourceEndpoint: {
        kind: "task_scheduler",
        project_id,
        task_id: Identifier.ascending("task"),
        root_session_id: Identifier.ascending("session"),
      },
      targetEndpoint: { kind: "mission_scheduler", project_id, mission_id: missionID, session_id: sessionID },
    },
    commitBundle: (message) => {
      Database.use((db) =>
        db
          .insert(ProtocolDeliveryReceiptTable)
          .values({
            id: Identifier.ascending("protocol_inbox"),
            inbox_id: inboxID,
            receipt: { kind: "session_wake", message_id: message.id },
            time_created: Date.now(),
          })
          .run(),
      )
    },
  })
  await wake.activation
  return { inboxID, messageID }
}

test("Mission closure consumes the settled recovery boundary for the exact scheduler inbox", async () => {
  await using project = await memoryProject()
  await Instance.provide({
    directory: project.path,
    fn: async () => {
      const cases = [
        { name: "pre-prompt", finish: undefined, cancel: true },
        { name: "archive", finish: undefined, cancel: true, source: "mission.archive" as const },
        { name: "delete", finish: undefined, cancel: true, source: "mission.delete" as const },
        { name: "streaming", finish: "streaming", cancel: true },
        { name: "ordinary-step", finish: "tool-calls", cancel: true },
        { name: "summary", finish: "stop", summary: true, cancel: true },
        { name: "failed-compaction", finish: "error", compaction: true, cancel: true },
        { name: "interrupted", finish: "error", interrupted: true, cancel: true },
        { name: "batch", finish: "stop", batch: true, cancel: false },
        { name: "provider-failure", finish: "error", cancel: false },
        { name: "normal", finish: "stop", cancel: false },
        { name: "park", finish: "tool-calls", control: withImmediateParkToolResultControl({}), cancel: false },
        {
          name: "handoff",
          finish: "tool-calls",
          cancel: false,
          control: withHandoffDrainToolResultControl({}, { requestID: "request", dispatchLineageID: "lineage" }),
        },
      ]
      for (const item of cases) {
        const missionID = "closure-" + item.name
        const { id: sessionID } = await ensureMissionSession({
          missionID,
          defaultCwd: project.path,
          productPillar: "code",
          heldExpertSquadIDs: ["base"],
        })
        await openMissionThroughRealWake({
          missionID,
          sessionID,
          source: "mission.wake",
          requestID: "open-" + item.name,
        })
        const { inboxID, messageID } = await schedulerInput(sessionID, missionID)
        const parentID = item.batch ? (await schedulerInput(sessionID, missionID)).messageID : messageID
        const id = Identifier.ascending("message")
        const now = Date.now()
        if (item.finish)
          await Session.persistMessage({
            info: {
              sessionID,
              id,
              parentID,
              role: "assistant",
              author: item.compaction ? "compaction" : "mission",
              agent: "mission",
              providerID: "local",
              modelID: "closure",
              time: { created: now, completed: item.finish === "streaming" ? undefined : now + 3 },
              path: { cwd: project.path, root: project.path },
              cost: 0,
              finish: item.finish === "streaming" ? undefined : item.finish,
              summary: item.summary ?? false,
              tokens: { total: 0, input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
              ...(item.batch ? { acceptedInputMessageIDs: [messageID, parentID] } : {}),
              ...(item.finish === "error"
                ? {
                    error: {
                      name: item.interrupted ? "ProcessExecutionInterruptedError" : "UnknownError",
                      data: { message: item.name },
                    },
                  }
                : {}),
            },
            parts:
              item.finish === "tool-calls"
                ? [
                    {
                      type: "tool",
                      sessionID,
                      messageID: id,
                      id: Identifier.ascending("part"),
                      callID: item.name,
                      tool: "read",
                      state: {
                        status: "completed",
                        input: {},
                        output: "read",
                        title: "read",
                        metadata: item.control ?? {},
                        time: { start: now + 1, end: now + 2 },
                      },
                    },
                  ]
                : [],
          })
        const close = () =>
          closeMissionExecutionOperation({
            missionID,
            sessionID,
            source: item.source ?? "mission.abort",
            requestID: "close-" + item.name,
            provenance: { kind: "request", surface: "api", reason: "Close this Mission occurrence" },
          })
        if (item.name === "pre-prompt") {
          using interrupt = MissionExecutionClosureTestHooks.installAfterCloseLeaseAcquired(() => {
            throw new Error("interrupted after closing")
          })
          await expect(close()).rejects.toThrow("interrupted after closing")
          expect(currentMissionExecutionClosure(sessionID)).toMatchObject({ state: "closing" })
        }
        expect(await close()).toMatchObject({ missionID, state: "closed" })
        const closure = currentMissionExecutionClosure(sessionID)!
        expect(closure).toMatchObject({ missionID, state: "closed" })
        expect(
          Database.use((db) =>
            db
              .select()
              .from(ProtocolDeliveryReceiptTable)
              .where(eq(ProtocolDeliveryReceiptTable.inbox_id, inboxID))
              .all(),
          ),
        ).toMatchObject([{ receipt: { kind: "session_wake", message_id: messageID } }])
        const history = await Session.messages({ sessionID })
        if (item.name === "streaming") {
          expect(history.find((entry) => entry.info.id === id)?.info).toMatchObject({
            finish: "error",
            error: {
              name: "MessageAbortedError",
              data: { cancellation: { actor: "user", source: "mission.abort", missionID, requestID: "close-streaming" } },
            },
          })
        }
        const reply = history.find(
          (entry) =>
            entry.info.role === "assistant" &&
            (item.cancel ? entry.info.error?.name === "MessageAbortedError" : entry.info.id === id),
        )
        expect(reply?.info).toMatchObject(
          item.cancel
            ? { parentID: messageID, finish: "error", error: { name: "MessageAbortedError" } }
            : { id, finish: item.finish },
        )
      }
    },
  })
}, 120_000)
