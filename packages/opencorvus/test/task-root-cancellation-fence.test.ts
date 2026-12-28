import { afterEach, expect, spyOn, test } from "bun:test"
import { releaseControlLease } from "@/engine/control-lease"
import { EngineTaskTable } from "@/engine/engine.sql"
import { Event } from "@/engine/model"
import { EngineProtocol } from "@/engine/protocol"
import {
  acceptTaskRootIngressInTransaction,
  acquireTaskRootIngressLease,
  projectTaskRootIngress,
  assertTaskRootActivationLeaseFenceInTransaction,
} from "@/engine/task-root-fact-store"
import { TaskRootActivationSupersededError } from "@/engine/task-root-ingress-integrity"
import { Identifier } from "@/id/id"
import { Instance } from "@/project/instance"
import { Session } from "@/session"
import { Message } from "@/session/message"
import { ExecutionCancellationError } from "@/session/prompt/cancellation"
import { Database } from "@/storage/db"
import { memoryProject, resetMemoryDatabase } from "./fixture/memory"

afterEach(async () => {
  await Instance.disposeAll()
  await resetMemoryDatabase()
})

async function activatedTask(title: string) {
  const taskID = Identifier.ascending("task")
  const root = await Session.create({ kind: "root", title })
  const now = Date.now()
  const ingress = Database.immediateTransaction((db) => {
    db.insert(EngineTaskTable)
      .values({
        id: taskID,
        project_id: Instance.project.id,
        session_id: root.id,
        source: "test",
        product_pillar: "code",
        title,
        request: title,
        metadata: { actor: "user" },
        time_created: now,
      })
      .run()
    return acceptTaskRootIngressInTransaction(db, {
      taskID,
      executionEpoch: 1,
      source: "inline",
      sourceID: `${taskID}:input`,
      inlinePayload: { command: "continue" },
      semanticTurnLimit: 3,
      activationLimit: 4,
      now: now + 1,
    })
  })
  using clock = spyOn(Date, "now").mockReturnValue(now + 2)
  const lease = acquireTaskRootIngressLease({
    ingressID: ingress.id,
    ownerOccurrenceID: `${taskID}:owner`,
    now: now + 2,
    leaseMilliseconds: 30_000,
    assertControlOwnerInTransaction: () => undefined,
  })
  if (!lease.acquired) throw new Error("Expected the actual Task-root lease")
  return { taskID, root, ingress, lease, now }
}

function cancellation(
  task: Awaited<ReturnType<typeof activatedTask>>,
  actor: "user" | "mission",
  stoppedThroughSequence = 1,
) {
  const origin = {
    actor,
    source: actor === "user" ? "task.cancel" : "mission.abort",
    surface: actor === "user" ? "api" : "runtime",
    requestID: `${task.taskID}:cancel`,
    reason: "Stop the original execution",
    ...(actor === "mission" ? { missionID: "mission-cancellation-fence", sessionID: task.root.id } : {}),
  } as const
  const event = Database.immediateTransaction(() =>
    EngineProtocol.emitInTransaction(
      Event.TaskStopRequested,
      {
        taskID: task.taskID,
        actor: origin.actor,
        surface: origin.surface,
        reason: origin.reason,
        summary: "Stop requested by the original caller",
        stopped_through_epoch: 1,
        stopped_through_sequence: stoppedThroughSequence,
        ...(origin.missionID ? { missionID: origin.missionID } : {}),
      },
      { source: origin.source, sessionID: origin.sessionID, correlationID: origin.requestID },
    ),
  )
  return { event, origin }
}

test.each(["write", "reclaim"] as const)("a Task handback survives clock rollback during %s", async (action) => {
  await using project = await memoryProject()
  await Instance.provide({
    directory: project.path,
    fn: async () => {
      const { taskID, ingress, lease, now } = await activatedTask("Release before rollback")
      const activationID = lease.activationID
      const ownerOccurrenceID = `${taskID}:owner`
      using clock = spyOn(Date, "now").mockReturnValue(now + 500)
      expect(releaseControlLease({
        target: "task_root_ingress", targetID: ingress.id,
        leaseID: activationID, ownerOccurrenceID, now: now + 500,
      })).toBe(true)
      Database.close()
      const observedAt = now + 100
      clock.mockReturnValue(observedAt)
      if (action === "write") {
        const check = (allowAcceptedActivitySettlement: boolean) => Database.transaction(db =>
          assertTaskRootActivationLeaseFenceInTransaction(db, {
            activationID, now: observedAt, allowAcceptedActivitySettlement,
          }),
        )
        expect(check(true)).toEqual({ ingressID: ingress.id, taskID, ownerOccurrenceID, expiresAt: now + 500 })
        expect(() => check(false)).toThrow(TaskRootActivationSupersededError)
        return
      }
      expect(projectTaskRootIngress(ingress.id, observedAt)).toEqual({ state: "ready" })
      const next = acquireTaskRootIngressLease({
        ingressID: ingress.id, ownerOccurrenceID: "successor", now: observedAt,
        leaseMilliseconds: 30_000, assertControlOwnerInTransaction: () => undefined,
      })
      if (!next.acquired) throw new Error("Expected successor ownership after handback")
      expect(projectTaskRootIngress(ingress.id, observedAt)).toEqual({
        state: "leased", activationID: next.activationID, ownerOccurrenceID: "successor", expiresAt: next.expiresAt,
      })
    },
  })
})

test.each(["user", "mission"] as const)(
  "current activation carries the original %s cancellation and its peer remains writable",
  async (actor) => {
    await using project = await memoryProject()
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const target = await activatedTask("Cancel the current activation")
        const peer = await activatedTask("Independent active peer")
        const { event, origin } = cancellation(target, actor)
        let failure: unknown
        try {
          Database.transaction((db) =>
            assertTaskRootActivationLeaseFenceInTransaction(db, {
              activationID: target.lease.activationID,
              now: Date.now(),
            }),
          )
        } catch (error) {
          failure = error
        }
        expect(failure).toBeInstanceOf(ExecutionCancellationError)
        if (!(failure instanceof ExecutionCancellationError)) throw failure
        const expectedOrigin = {
          actor: origin.actor,
          source: origin.source,
          surface: origin.surface,
          requestID: origin.requestID,
          reason: origin.reason,
          taskID: target.taskID,
          wakeID: target.ingress.id,
          causationEventID: event.id,
          ...(origin.missionID ? { missionID: origin.missionID } : {}),
        }
        expect(failure.origin).toEqual(expectedOrigin)
        expect(Message.fromError(failure, { providerID: "openai" })).toMatchObject({
          name: "MessageAbortedError",
          data: { cancellation: expectedOrigin },
        })
        expect(
          Database.transaction((db) =>
            assertTaskRootActivationLeaseFenceInTransaction(db, {
              activationID: target.lease.activationID,
              now: Date.now(),
              allowAcceptedActivitySettlement: true,
            }),
          ),
        ).toMatchObject({
          ingressID: target.ingress.id,
          taskID: target.taskID,
          ownerOccurrenceID: `${target.taskID}:owner`,
        })
        expect(
          Database.transaction((db) =>
            assertTaskRootActivationLeaseFenceInTransaction(db, {
              activationID: peer.lease.activationID,
              now: Date.now(),
            }),
          ),
        ).toMatchObject({ ingressID: peer.ingress.id, taskID: peer.taskID, ownerOccurrenceID: `${peer.taskID}:owner` })
      },
    })
  },
)

test("a settled stop wave fences the stopped activation while allowing a newer follow-up ingress to activate cleanly", async () => {
  await using project = await memoryProject()
  await Instance.provide({
    directory: project.path,
    fn: async () => {
      const task = await activatedTask("Original wave execution")
      const { event } = cancellation(task, "user", 1)
      Database.immediateTransaction(() =>
        EngineProtocol.emitInTransaction(
          Event.TaskStopSettled,
          {
            taskID: task.taskID,
            stopped_through_epoch: 1,
            stopped_through_sequence: 1,
            reason: "Wave 1 stop settled",
            summary: "Wave 1 stop settled",
          },
          {
            source: "task.cancel",
            causationID: event.id,
            correlationID: event.correlationID,
          },
        ),
      )
      expect(() =>
        Database.transaction((db) =>
          assertTaskRootActivationLeaseFenceInTransaction(db, {
            activationID: task.lease.activationID,
            now: Date.now(),
          }),
        ),
      ).toThrow(ExecutionCancellationError)
    },
  })
})
