import { afterAll, describe, expect, test } from "bun:test"
import { Bus } from "@/bus"
import { prepareTaskProcessBinding } from "@/engine/task-execution-capsule-binding"
import { Identifier } from "@/id/id"
import { ensureTaskMessageProtocolBridge } from "@/orchestrator/protocol/message-bridge"
import { Instance } from "@/project/instance"
import { ProtocolStore } from "@/protocol/store"
import { Session } from "@/session"
import { SessionPromptState } from "@/session/prompt/state"
import { publishSettledSessionTerminalStatus, publishSettledSessionTerminalStatusInCurrentProject } from "@/session/status-publication"
import { SessionStatus } from "@/session/status"
import { persistEstablishedTask } from "./fixture/engine-task"
import { memoryProject, resetMemoryDatabase } from "./fixture/memory"

afterAll(resetMemoryDatabase)

const packageRevision = {
  scope: "built_in" as const,
  projectID: null,
  namespace: "builtin",
  id: "settled-terminal",
  version: "2026.08.09.1",
  packageDigest: "c".repeat(64),
}

function userMessage(sessionID: string) {
  const id = Identifier.ascending("message")
  return {
    info: {
      id,
      sessionID,
      role: "user" as const,
      author: "user",
      agent: "assistant",
      model: { providerID: "test", modelID: "settled-terminal" },
      time: { created: Date.now() },
    },
    parts: [
      {
        id: Identifier.ascending("part"),
        messageID: id,
        sessionID,
        type: "text" as const,
        text: "settle me",
        kind: "user_content" as const,
        source: "user" as const,
      },
    ],
  }
}

describe("settled terminal publication", () => {
  test("an independent settlement receives the failure of a terminal still in dispatch", async () => {
    await using project = await memoryProject()
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const session = await Session.create({ kind: "assistant", title: "In-flight terminal" })
        const message = userMessage(session.id)
        await Session.persistMessage(message)
        const inputMessageID = message.info.id
        SessionStatus.beginExecutionOccurrence(session.id, inputMessageID)
        const status = { type: "terminal", reason: "error", error: "interrupted" } as const
        ensureTaskMessageProtocolBridge()
        const failed = new Error("lifecycle publication interrupted")
        const entered = Promise.withResolvers<void>()
        const release = Promise.withResolvers<void>()
        const unsubscribe = Bus.subscribe(SessionStatus.Event.Status, async ({ properties }) => {
          if (properties.sessionID !== session.id) return
          entered.resolve()
          await release.promise
          throw failed
        })
        try {
          const first = SessionStatus.set(session.id, status, { inputMessageID })
          await entered.promise
          const second = publishSettledSessionTerminalStatusInCurrentProject({ session, inputMessageID, status })
          const results = Promise.allSettled([first, second])
          release.resolve()
          expect(await results).toEqual([
            { status: "rejected", reason: failed },
            { status: "rejected", reason: failed },
          ])
        } finally {
          release.resolve()
          unsubscribe()
        }
        const latest = () => ProtocolStore.latestSessionOccurrenceEvent(session.id, SessionStatus.Event.Status.type, inputMessageID)
        const first = latest()!
        expect(first.payload?.status).toEqual(status)
        const restored = await publishSettledSessionTerminalStatusInCurrentProject({
          session, inputMessageID, status: { type: "terminal", reason: "completed" },
        })
        expect(restored).toEqual(status)
        expect(SessionStatus.getExecution(session.id, inputMessageID)).toEqual(status)
        expect(latest()?.id).toBe(first.id)

        const owner = SessionPromptState.start(session.id, project.path)!
        try {
          SessionStatus.beginExecutionOccurrence(session.id, inputMessageID, owner)
          const aborted = { type: "terminal", reason: "aborted" } as const
          const publish = () => SessionStatus.set(session.id, aborted, { promptGenerationOwner: owner })
          const stop = Bus.subscribe(SessionStatus.Event.Status, ({ properties }) => {
            if (properties.sessionID === session.id) throw failed
          })
          try {
            await expect(publish()).rejects.toThrow(failed.message)
          } finally {
            stop()
          }
          const committed = latest()!
          expect(committed).toMatchObject({ sequence: first.sequence + 1, payload: { status: aborted } })
          await publish()
          expect(latest()?.id).toBe(committed.id)
          expect(SessionStatus.getExecution(session.id, inputMessageID)).toEqual(aborted)
        } finally {
          await SessionPromptState.finish(session.id, owner, project.path)
        }
      },
    })
  }, 60_000)

  test("a subscriber handing off to a new input keeps the first caller's exact receipt", async () => {
    await using project = await memoryProject()
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const session = await Session.create({ kind: "assistant", title: "Settlement handoff" })
        const first = userMessage(session.id)
        const next = userMessage(session.id)
        await Session.persistMessage(first)
        await Session.persistMessage(next)
        const inputMessageID = first.info.id
        const status = { type: "terminal", reason: "completed" } as const
        const observed: SessionStatus.Info[] = []
        const unsubscribe = Bus.subscribe(SessionStatus.Event.Status, ({ properties }) => {
          if (properties.sessionID !== session.id || properties.inputMessageID !== inputMessageID) return
          observed.push(properties.status)
          SessionStatus.beginExecutionOccurrence(session.id, next.info.id)
        })
        try {
          const close = (reason: "completed" | "aborted") => publishSettledSessionTerminalStatusInCurrentProject({
            session, inputMessageID, status: { type: "terminal", reason },
          })
          expect(await Promise.all([close("completed"), close("aborted")])).toEqual([status, status])
          expect(await close("aborted")).toEqual(status)
          expect(observed).toEqual([status])
          expect(SessionStatus.executionOccurrence(session.id)?.inputMessageID).toBe(next.info.id)
        } finally {
          unsubscribe()
        }
      },
    })
  }, 60_000)

  test("the settled path's terminal reaches Bus subscribers through the same owner as the live path", async () => {
    await using project = await memoryProject()
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const taskID = Identifier.ascending("task")
        const root = Session.prepareRootNext({ kind: "root", directory: Instance.directory, title: "Settled terminal" })
        const now = Date.now()
        persistEstablishedTask({
          taskID,
          rootSession: root,
          now,
          title: "Settled terminal",
          request: "settle",
          productPillar: "code",
          source: "test",
          priority: "normal",
          metadata: { actor: "user" },
          projectID: Instance.project.id,
          packageRevision,
          executionCapsuleBinding: await prepareTaskProcessBinding({
            mode: "native",
            taskID,
            projectID: Instance.project.id,
            rootDirectory: Instance.directory,
            packageRevisionSHA256: packageRevision.packageDigest,
            timeCreated: now,
          }),
        })
        const message = userMessage(root.id)
        await Session.persistMessage(message)

        const observed: Array<{ inputMessageID: string; status: SessionStatus.Info }> = []
        const unsubscribe = Bus.subscribe(SessionStatus.Event.Status, async (event) => {
          if (event.properties.sessionID !== root.id) return
          observed.push({
            inputMessageID: event.properties.inputMessageID,
            status: event.properties.status,
          })
        })
        try {
          // The process latch is empty — exactly the restart-safe case the
          // settled path exists for. An attached client watching the Bus must
          // still receive the terminal lifecycle fact.
          const terminal = await publishSettledSessionTerminalStatus({
            session: root,
            taskID,
            inputMessageID: message.info.id,
            status: { type: "terminal", reason: "aborted", error: "task aborted" },
          })
          expect(terminal).toMatchObject({ type: "terminal", reason: "aborted" })
          expect(observed).toEqual([
            {
              inputMessageID: message.info.id,
              status: { type: "terminal", reason: "aborted", error: "task aborted" },
            },
          ])

          // Settling the same occurrence again converges on the latched
          // terminal instead of publishing a second lifecycle fact.
          const repeated = await publishSettledSessionTerminalStatus({
            session: root,
            taskID,
            inputMessageID: message.info.id,
            status: { type: "terminal", reason: "aborted", error: "task aborted" },
          })
          expect(repeated).toMatchObject({ type: "terminal", reason: "aborted" })
          expect(observed).toHaveLength(1)
        } finally {
          unsubscribe()
        }
      },
    })
  }, 30_000)

  test("a historical occurrence's settlement publishes without replacing the session's live occurrence", async () => {
    await using project = await memoryProject()
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const taskID = Identifier.ascending("task")
        const root = Session.prepareRootNext({ kind: "root", directory: Instance.directory, title: "Historical settlement" })
        const now = Date.now()
        persistEstablishedTask({
          taskID,
          rootSession: root,
          now,
          title: "Historical settlement",
          request: "settle",
          productPillar: "code",
          source: "test",
          priority: "normal",
          metadata: { actor: "user" },
          projectID: Instance.project.id,
          packageRevision,
          executionCapsuleBinding: await prepareTaskProcessBinding({
            mode: "native",
            taskID,
            projectID: Instance.project.id,
            rootDirectory: Instance.directory,
            packageRevisionSHA256: packageRevision.packageDigest,
            timeCreated: now,
          }),
        })
        const historical = userMessage(root.id)
        await Session.persistMessage(historical)
        const current = userMessage(root.id)
        await Session.persistMessage(current)
        SessionStatus.beginExecutionOccurrence(root.id, current.info.id)

        const observed: string[] = []
        const unsubscribe = Bus.subscribe(SessionStatus.Event.Status, async (event) => {
          if (event.properties.sessionID !== root.id) return
          observed.push(event.properties.inputMessageID)
          if (observed.length === 1) {
            await Promise.resolve()
            if (event.properties.status.type === "terminal") {
              await publishSettledSessionTerminalStatusInCurrentProject({
                session: root, taskID, inputMessageID: historical.info.id, status: event.properties.status,
              })
            }
          }
        })
        try {
          await publishSettledSessionTerminalStatus({
            session: root,
            taskID,
            inputMessageID: historical.info.id,
            status: { type: "terminal", reason: "error", error: "orphaned turn" },
          })
          const restored = await publishSettledSessionTerminalStatusInCurrentProject({
            session: root, taskID, inputMessageID: historical.info.id, status: { type: "terminal", reason: "completed" },
          })
          expect(restored).toEqual({ type: "terminal", reason: "error", error: "orphaned turn" })
          const facts = ProtocolStore.listTaskEvents(taskID).filter((event) => event.type === SessionStatus.Event.Status.type)
          expect(facts.map((event) => [event.sessionID, event.payload?.inputMessageID, event.payload?.status]))
            .toEqual([[root.id, historical.info.id, restored]])
          expect(observed).toEqual([historical.info.id])
          // The live occurrence is untouched by the historical settlement.
          expect(SessionStatus.executionOccurrence(root.id)?.inputMessageID).toBe(current.info.id)
        } finally {
          unsubscribe()
        }
      },
    })
  }, 30_000)
})
