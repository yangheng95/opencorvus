import { Bus } from "@/bus"
import { BusEvent } from "@/bus/bus-event"
import z from "zod"
import { afterAll, describe, expect, spyOn, test } from "bun:test"
import {
  EventJobDefinitionTombstoneTable,
  EventJobFireReceiptTable,
  EventJobFireTable,
  EventJobTable,
  EventOccurrenceTable,
} from "../src/scheduler/event.sql"
import { EventService } from "../src/scheduler/event-service"
import { schedulerMissionReservationInTransaction } from "../src/scheduler/mission-reservation"
import { missionSchedulerOccurrenceDisposition } from "../src/protocol/delivery"
import { Instance } from "../src/project/instance"
import { Database, eq } from "../src/storage/db"
import { memoryProject, resetMemoryDatabase } from "./fixture/memory"
import { Config } from "@/config/config"
import { provideInitializedProjectExecution } from "@/project/independent-project-owner"
import { Session } from "@/session"
import { SessionWake } from "@/session/wake"
import { listWorkLedger } from "@/work-ledger/projection"
import {
  closeMissionExecutionOperation,
  currentMissionExecutionClosure,
  missionOperatorWakeReason,
  openMissionExecutionWithWake,
} from "@/mission/execution-closure"
import { ensureMissionSession } from "@/mission/session"

afterAll(resetMemoryDatabase)

const TYPE = "test.scheduler.event.fact"
const Lifecycle = BusEvent.define("test.scheduler.activation.lifecycle", z.object({ attempt: z.number() }))

function observeReservation(sessionID: string) {
  return Database.immediateTransaction(db => {
    using reads = spyOn(db, "select")
    const reservation = schedulerMissionReservationInTransaction(db, sessionID)
    return { reservation, reads: reads.mock.calls.length }
  })
}

async function openMissionOccurrence(
  mission: Awaited<ReturnType<typeof ensureMissionSession>>,
  requestID: string,
): Promise<void> {
  await openMissionExecutionWithWake({
    missionID: mission.missionID,
    sessionID: mission.id,
    source: "mission.wake",
    requestID,
    acceptedInput: {
      text: `Open Mission occurrence ${requestID}`,
      model: null,
      attachments: [],
      configPatch: {},
      context: { surface: "test.scheduler-event" },
    },
    wake: (admission) =>
      SessionWake.wakeWithReceipt({
        sessionID: mission.id,
        messageID: admission.messageID,
        textPartID: admission.textPartID,
        controlID: admission.controlID,
        prompt: `Open Mission occurrence ${requestID}`,
        author: "user",
        agent: "mission",
        surface: "panel",
        userAuthored: true,
        reason: missionOperatorWakeReason(admission, mission.missionID),
        commitBundle: admission.commitBundle,
        preflightBundle: admission.preflightBundle,
        ownerPreflight: admission.ownerPreflight,
        ownerLifecycle: admission.ownerLifecycle,
      }),
  })
}

async function configureMissionWakeModel(): Promise<void> {
  await Config.updateProjectPatch({
    model: "scheduler-event-mission/wake-model",
    provider: {
      "scheduler-event-mission": {
        name: "Scheduler Event Mission test",
        npm: "@ai-sdk/openai-compatible",
        api: "http://127.0.0.1:1/v1",
        models: {
          "wake-model": {
            name: "Scheduler Event Mission model",
            tool_call: true,
            modalities: { input: ["text"], output: ["text"] },
            limit: { context: 32_000, output: 4_096 },
          },
        },
      },
    },
  })
}

describe("Event Job durable fact authority", () => {
  test("an admitted Mission event persists the panel surface on its exact wake message", async () => {
    await using project = await memoryProject()
    await Instance.provide({ directory: project.path, fn: async () => {
      await configureMissionWakeModel()
      const mission = await ensureMissionSession({
        missionID: "event-surface", defaultCwd: project.path, productPillar: "work", heldExpertSquadIDs: ["base"],
      })
      using loop = SessionWake.TestHooks.installWakeLoopExecutor(async () => undefined)
      await openMissionOccurrence(mission, "event-surface-open")
      EventService.init({ sessionWake: SessionWake })
      const job = await EventService.create({
        name: "Check the delivery", eventType: TYPE, prompt: "Review today's updated shipment.",
        projectId: Instance.project.id, sessionId: mission.id,
      })
      await EventService.TestHooks.acceptEnvelope({
        occurrenceID: "event:mission-surface", type: TYPE, properties: { exact: true },
      })
      await EventService.TestHooks.waitForIdle()
      const fire = EventService.TestHooks.fires(Instance.project.id).find(row => row.event_job_id === job.id)!
      const messageID = EventService.TestHooks.messageID(fire.id)
      const wake = (await Session.messages({ sessionID: mission.id })).find(row => row.info.id === messageID)
      expect(wake?.info).toMatchObject({
        agent: "mission", author: "orchestrator",
        extra: { surface: "panel", wake_reason: { source: "scheduler.event", fireID: fire.id } },
      })
    } })
  }, 60_000)

  test.each(["new", "persisted"])("settles a %s Mission fire against its original opened occurrence after close and reopen", async path => {
    await using project = await memoryProject()
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        await Config.updateProjectPatch({
          model: "scheduler-event-mission/wake-model",
          provider: {
            "scheduler-event-mission": {
              name: "Scheduler Event Mission test",
              npm: "@ai-sdk/openai-compatible",
              api: "http://127.0.0.1:1/v1",
              models: {
                "wake-model": {
                  name: "Scheduler Event Mission model",
                  tool_call: true,
                  modalities: { input: ["text"], output: ["text"] },
                  limit: { context: 32_000, output: 4_096 },
                },
              },
            },
          },
        })
        const mission = await ensureMissionSession({
          missionID: `event-mission-${Date.now()}`,
          defaultCwd: project.path,
          productPillar: "work",
          heldExpertSquadIDs: ["base"],
        })
        using _loop = SessionWake.TestHooks.installWakeLoopExecutor(async () => undefined)
        expect(observeReservation(mission.id)).toEqual({
          reservation: {
            kind: "mission_not_opened",
            missionID: mission.missionID,
            openedEventID: null,
            disposition: null,
            closureEventID: null,
          },
          reads: 2,
        })
        await openMissionOccurrence(mission, "event-old-occurrence")
        const opened = currentMissionExecutionClosure(mission.id)!
        const active = observeReservation(mission.id)
        const job = await EventService.create({
          name: "Mission closure disposition",
          eventType: TYPE,
          prompt: "This old fire must not cross the reopen.",
          projectId: Instance.project.id,
          sessionId: mission.id,
        })
        using _claim = EventService.TestHooks.installAfterEventFireClaim(async ({ fire }) => {
          if (path === "persisted") {
            await Session.updateMessage({
              id: EventService.TestHooks.messageID(fire.id), sessionID: mission.id,
              role: "user", author: "orchestrator", agent: "mission", time: { created: Date.now() },
              model: { providerID: "scheduler-event-mission", modelID: "wake-model" },
              extra: SessionWake.reasonExtra({
                source: "scheduler.event", jobID: job.id, jobName: job.name, fireID: fire.id,
                eventType: TYPE, oneShot: false,
              }),
            })
          }
        })
        using _admission = EventService.TestHooks.installBeforeSessionWake(async () => {
          await closeMissionExecutionOperation({
            missionID: mission.missionID,
            sessionID: mission.id,
            source: "mission.abort",
            requestID: "close-event-old-occurrence",
            provenance: { kind: "request", surface: "api", reason: "Close the Event fire occurrence" },
            signal: AbortSignal.timeout(20_000),
          })
          await openMissionOccurrence(mission, "event-new-occurrence")
        })
        await EventService.TestHooks.acceptEnvelope({
          occurrenceID: `event:mission-close:${Date.now()}`,
          type: TYPE,
          properties: { exact: true },
        })
        await EventService.TestHooks.waitForIdle()
        const fire = EventService.TestHooks.fires(Instance.project.id).find((candidate) => candidate.event_job_id === job.id)!
        expect(fire).toMatchObject({
          status: "disposition",
          disposition: "mission_closed",
          mission_opened_event_id: opened.eventID,
          closure_event_id: expect.stringMatching(/^pev_/),
        })
        expect(active).toEqual({
          reservation: { kind: "active", openedEventID: opened.eventID, disposition: null, closureEventID: null },
          reads: 2,
        })
      },
    })
  }, 60_000)

  test("a closed Mission fire survives acceptance crash and terminalizes in FIFO recovery after reopen", async () => {
    await using project = await memoryProject()
    const missionID = `event-closed-reservation-${Date.now()}`
    const first = await Instance.provide({ directory: project.path, fn: async () => {
      await Config.updateProjectPatch({
        model: "scheduler-event-mission/wake-model",
        provider: {
          "scheduler-event-mission": {
            name: "Scheduler Event Mission test",
            npm: "@ai-sdk/openai-compatible",
            api: "http://127.0.0.1:1/v1",
            models: {
              "wake-model": {
                name: "Scheduler Event Mission model",
                tool_call: true,
                modalities: { input: ["text"], output: ["text"] },
                limit: { context: 32_000, output: 4_096 },
              },
            },
          },
        },
      })
      const mission = await ensureMissionSession({
        missionID,
        defaultCwd: project.path,
        productPillar: "work",
        heldExpertSquadIDs: ["base"],
      })
      using _loop = SessionWake.TestHooks.installWakeLoopExecutor(async () => undefined)
      await openMissionOccurrence(mission, "event-closed-reservation-open")
      const job = await EventService.create({
        name: "Closed Mission Event reservation",
        eventType: TYPE,
        prompt: "Never deliver this closed Mission fire.",
        projectId: Instance.project.id,
        sessionId: mission.id,
      })
      const closed = await closeMissionExecutionOperation({
        missionID,
        sessionID: mission.id,
        source: "mission.abort",
        requestID: "event-closed-reservation-close",
        provenance: { kind: "request", surface: "api", reason: "Close before Event reservation" },
        signal: AbortSignal.timeout(20_000),
      })
      expect(observeReservation(mission.id)).toEqual({
        reservation: { kind: "mission_closed", openedEventID: null, disposition: "mission_closed", closureEventID: closed.eventID },
        reads: 2,
      })
      using _crash = EventService.TestHooks.installFireAcceptedHook(() => {
        throw new Error("simulated Event process crash after durable reservation")
      })
      await expect(EventService.TestHooks.acceptEnvelope({
        occurrenceID: `event:closed-reservation:${Date.now()}`,
        type: TYPE,
        properties: { exact: true },
      })).rejects.toThrow("simulated Event process crash")
      const fire = Database.use((db) => {
        const revision = db.select({ id: EventJobTable.id }).from(EventJobTable)
          .where(eq(EventJobTable.definition_id, job.id)).get()!
        return db.select().from(EventJobFireTable)
          .where(eq(EventJobFireTable.event_job_revision_id, revision.id)).get()!
      })
      const receipts = Database.use((db) => db.select().from(EventJobFireReceiptTable)
        .where(eq(EventJobFireReceiptTable.fire_id, fire.id)).all())
      return { missionSessionID: mission.id, jobID: job.id, fireID: fire.id, closureEventID: closed.eventID, fire, receipts }
    } })

    await Instance.provide({ directory: project.path, fn: async () => {
      const mission = await ensureMissionSession({
        missionID,
        defaultCwd: project.path,
        productPillar: "work",
        heldExpertSquadIDs: ["base"],
      })
      using _loop = SessionWake.TestHooks.installWakeLoopExecutor(async () => undefined)
      await openMissionOccurrence(mission, "event-closed-reservation-reopen")
      EventService.TestHooks.recoverProjectFires()
      await EventService.TestHooks.waitForIdle()
      const recovered = EventService.TestHooks.fires(Instance.project.id).find((fire) => fire.id === first.fireID)
      const recoveredReceipts = Database.use((db) =>
        db.select().from(EventJobFireReceiptTable).where(eq(EventJobFireReceiptTable.fire_id, first.fireID)).all(),
      )
      expect({ first, recovered, recoveredReceipts }).toMatchObject({
        first: {
          fire: {
            mission_opened_event_id: null,
            mission_disposition: "mission_closed",
            mission_closure_event_id: first.closureEventID,
          },
          receipts: [],
        },
        recovered: {
          status: "disposition",
          disposition: "mission_closed",
          closure_event_id: first.closureEventID,
        },
        recoveredReceipts: [
          { outcome: "disposition", disposition: "mission_closed", closure_event_id: first.closureEventID },
        ],
      })
    } })
  }, 60_000)

  test("a closed-Mission causal-cycle successor settles by its frozen Mission reservation at the FIFO head", async () => {
    await using project = await memoryProject()
    await Instance.provide({ directory: project.path, fn: async () => {
      await configureMissionWakeModel()
      const mission = await ensureMissionSession({
        missionID: `event-closed-cycle-${Date.now()}`,
        defaultCwd: project.path,
        productPillar: "work",
        heldExpertSquadIDs: ["base"],
      })
      using _loop = SessionWake.TestHooks.installWakeLoopExecutor(async () => undefined)
      await openMissionOccurrence(mission, "event-closed-cycle-open")
      const job = await EventService.create({
        name: "Closed Mission causal cycle",
        eventType: TYPE,
        prompt: "Settle the frozen closed Mission occurrence.",
        projectId: Instance.project.id,
        sessionId: mission.id,
      })
      const closed = await closeMissionExecutionOperation({
        missionID: mission.missionID,
        sessionID: mission.id,
        source: "mission.abort",
        requestID: "event-closed-cycle-close",
        provenance: { kind: "request", surface: "api", reason: "Close before both Event reservations" },
        signal: AbortSignal.timeout(20_000),
      })
      expect(() => missionSchedulerOccurrenceDisposition({ sessionID: mission.id, openedEventID: null }))
        .toThrow(`Scheduler fact for Mission Session ${mission.id} has no exact opened occurrence binding`)
      const firstOccurrenceID = `event:closed-cycle:head:${Date.now()}`
      const secondOccurrenceID = `event:closed-cycle:successor:${Date.now()}`
      {
        using _crash = EventService.TestHooks.installFireAcceptedHook(() => {
          throw new Error("simulated Event process crash before FIFO processing")
        })
        await expect(EventService.TestHooks.acceptEnvelope({
          occurrenceID: firstOccurrenceID,
          type: TYPE,
          properties: { queue: 1 },
        })).rejects.toThrow("simulated Event process crash")
        const firstFireID = Database.use((db) =>
          db.select({ id: EventJobFireTable.id }).from(EventJobFireTable)
            .where(eq(EventJobFireTable.event_occurrence_id, firstOccurrenceID)).get()?.id,
        )
        if (!firstFireID) throw new Error("Closed Mission FIFO fixture omitted its first Fire")
        await expect(EventService.TestHooks.acceptEnvelope({
          occurrenceID: secondOccurrenceID,
          type: TYPE,
          properties: { queue: 2 },
          causation: { source: "scheduler.event", occurrenceID: firstFireID },
        })).rejects.toThrow("simulated Event process crash")
      }

      EventService.TestHooks.recoverProjectFires()
      await EventService.TestHooks.waitForIdle()
      const fires = EventService.TestHooks.fires(Instance.project.id).filter((fire) => fire.event_job_id === job.id)
      expect(fires.map((fire) => ({
        queuePosition: fire.queue_position,
        causalCycle: fire.causal_cycle,
        status: fire.status,
        disposition: fire.disposition,
        closureEventID: fire.closure_event_id,
      }))).toEqual([
        {
          queuePosition: 1,
          causalCycle: false,
          status: "disposition",
          disposition: "mission_closed",
          closureEventID: closed.eventID,
        },
        {
          queuePosition: 2,
          causalCycle: true,
          status: "disposition",
          disposition: "mission_closed",
          closureEventID: closed.eventID,
        },
      ])
    } })
  }, 60_000)

  test("the configured production wake owner persists and activates the exact Event fire Message", async () => {
    await using project = await memoryProject()
    const model = { providerID: "scheduler-event-test", modelID: "wake-model" }
    await Instance.provide({
      directory: project.path,
      fn: () => Config.updateProjectPatch({
        model: `${model.providerID}/${model.modelID}`,
        provider: {
          [model.providerID]: {
            name: "Scheduler Event test provider",
            npm: "@ai-sdk/openai-compatible",
            api: "http://127.0.0.1:1/v1",
            models: {
              [model.modelID]: {
                name: "Scheduler Event wake model",
                tool_call: true,
                modalities: { input: ["text"], output: ["text"] },
                limit: { context: 32_000, output: 4_096 },
              },
            },
          },
        },
      }),
    })
    await provideInitializedProjectExecution({
      directory: project.path,
      fn: async () => {
        const entered = Promise.withResolvers<void>()
        const release = Promise.withResolvers<void>()
        using barrier = SessionWake.TestHooks.installBeforeWakeLoopActivation(async () => {
          entered.resolve()
          await release.promise
        })
        const activation = Promise.withResolvers<{ sessionID: string; messageID: string }>()
        using _loop = SessionWake.TestHooks.installWakeLoopExecutor(async ({ sessionID, messageID }) => {
          activation.resolve({ sessionID, messageID })
        })
        const job = await EventService.create({
          name: "production wake",
          eventType: TYPE,
          prompt: "wake through the configured Session owner",
          projectId: Instance.project.id,
          oneShot: true,
        })
        await EventService.TestHooks.acceptEnvelope({
          occurrenceID: "event:production-wake:1",
          type: TYPE,
          properties: { value: "exact" },
        })
        try {
          await entered.promise
          await Bun.sleep(0)
          const pending = EventService.TestHooks.fires(Instance.project.id)[0]!
          expect(pending).toMatchObject({ event_job_id: job.id, status: "running", owner_id: expect.any(String) })
          expect(pending.lease_until).toBeGreaterThan(Date.now())
        } finally {
          release.resolve()
        }
        await EventService.TestHooks.waitForIdle()
        const fire = EventService.TestHooks.fires(Instance.project.id)[0]!
        expect(fire).toMatchObject({
          event_job_id: job.id,
          event_occurrence_id: "event:production-wake:1",
          status: "succeeded",
        })
        const activated = await activation.promise
        expect(await Session.get(fire.target_session_id)).toMatchObject({
          id: fire.target_session_id,
          projectID: Instance.project.id,
          directory: Instance.directory,
          title: "production wake",
          metadata: { conversation: { surface: "right-sidebar", experience: "work" } },
        })
        expect((await listWorkLedger({ directory: Instance.directory, search: "production wake" })).rows).toEqual([
          expect.objectContaining({ kind: "chat", experience: "work", sessionID: fire.target_session_id }),
        ])
        const message = (await Session.messages({ sessionID: fire.target_session_id })).find((entry) => entry.info.id === activated.messageID)
        expect({ fire, activated, message }).toMatchObject({
          fire: { target_session_id: activated.sessionID },
          message: {
            info: {
              id: activated.messageID,
              role: "user",
              author: "orchestrator",
              extra: {
                wake_reason: {
                  source: "scheduler.event",
                  jobID: job.id,
                  jobName: "production wake",
                  fireID: fire.id,
                  eventType: TYPE,
                  oneShot: true,
                },
              },
            },
            parts: [
              expect.objectContaining({ type: "text", text: "wake through the configured Session owner" }),
              expect.objectContaining({
                sessionID: activated.sessionID,
                messageID: activated.messageID,
                type: "text",
                kind: "context",
                source: "system",
                metadata: { runtime_context: { version: 1, kind: "scheduler_execution", snapshot: fire.id } },
              }),
            ],
          },
        })
      },
    })
  }, 60_000)

  test("a lost enqueue response reconciles the committed Message under the same claim before success", async () => {
    await using project = await memoryProject()
    await Instance.provide({ directory: project.path, fn: async () => {
      const session = await Session.create({ kind: "assistant", title: "Reconcile committed input" })
      const resumed = Promise.withResolvers<Parameters<typeof SessionWake.resumePersistedWakeWithReceipt>[0]>()
      const release = Promise.withResolvers<void>()
      let signal!: AbortSignal
      using claim = EventService.TestHooks.installAfterEventFireClaim(input => { signal = input.signal })
      using barrier = SessionWake.TestHooks.installBeforeWakeLoopActivation(() => release.promise)
      using loop = SessionWake.TestHooks.installWakeLoopExecutor(async () => undefined)
      EventService.init({ sessionWake: {
        async wakeWithReceipt(input) {
          const info = {
            id: input.messageID!, sessionID: input.sessionID, role: "user" as const, author: input.author, agent: "chat",
            time: { created: Date.now() }, model: { providerID: "local", modelID: "reconcile" },
            extra: SessionWake.reasonExtra(input.reason),
          }
          const parts = [{
            id: input.textPartID!, sessionID: info.sessionID, messageID: info.id, type: "text" as const, text: input.prompt,
          }]
          Session.persistMessageWithCommitInTransaction({ info, parts }, () => input.commitBundle!(info, parts))
          throw new Error("enqueue response lost")
        },
        resumePersistedWakeWithReceipt(input) {
          resumed.resolve(input)
          return SessionWake.resumePersistedWakeWithReceipt(input)
        },
      } })
      await EventService.create({
        name: "recover enqueue", eventType: TYPE, prompt: "recover the committed input",
        projectId: Instance.project.id, sessionId: session.id,
      })
      await EventService.TestHooks.acceptEnvelope({ occurrenceID: "event:lost-enqueue", type: TYPE, properties: {} })
      const input = await resumed.promise
      try {
        expect(input.signal).toBe(signal)
        expect(EventService.TestHooks.fires(Instance.project.id)[0]).toMatchObject({ status: "running", attempt: 1 })
      } finally {
        release.resolve()
      }
      await EventService.TestHooks.waitForIdle()
      expect(EventService.TestHooks.fires(Instance.project.id)[0]).toMatchObject({
        status: "succeeded", attempt: 1, message_id: input.messageID,
      })
    } })
  }, 60_000)

  test("a failed activation retries its persisted Message under the new claim's cancellation signal", async () => {
    await using project = await memoryProject()
    await Instance.provide({ directory: project.path, fn: async () => {
      await configureMissionWakeModel()
      const session = await Session.create({ kind: "assistant", title: "Activation retry" })
      let cancel!: (reason: unknown) => void
      let claimSignal!: AbortSignal
      const resumed = Promise.withResolvers<Parameters<typeof SessionWake.resumePersistedWakeWithReceipt>[0]>()
      const release = Promise.withResolvers<void>()
      using permit = EventService.TestHooks.installAfterExecutionPermit(stop => { cancel = stop })
      using claim = EventService.TestHooks.installAfterEventFireClaim(({ signal }) => { claimSignal = signal })
      using loop = SessionWake.TestHooks.installWakeLoopExecutor(async () => undefined)
      let attempt = 0
      const ancestry: Array<Bus.Causation | undefined> = []
      const unsubscribe = Bus.subscribe(Lifecycle, event => { ancestry.push(event.causation) })
      using activation = SessionWake.TestHooks.installBeforeWakeLoopActivation(async () => {
        await Bus.publish(Lifecycle, { attempt: ++attempt })
        if (attempt === 1) throw new Error("activation interrupted before ownership")
        await release.promise
      })
      EventService.init({ sessionWake: {
        wakeWithReceipt: SessionWake.wakeWithReceipt,
        resumePersistedWakeWithReceipt(input) {
          resumed.resolve(input)
          return SessionWake.resumePersistedWakeWithReceipt(input)
        },
      } })
      const job = await EventService.create({
        name: "retry activation", eventType: TYPE, prompt: "resume the saved input",
        projectId: Instance.project.id, sessionId: session.id,
      })
      await EventService.TestHooks.acceptEnvelope({ occurrenceID: "event:failed-activation", type: TYPE, properties: {} })
      await EventService.TestHooks.waitForIdle()
      const first = EventService.TestHooks.fires(Instance.project.id)[0]!
      expect(first).toMatchObject({
        event_job_id: job.id, status: "retry_wait", error: "Error: activation interrupted before ownership",
      })
      const reason = new Error("cancel the retry after admission")
      try {
        const input = await resumed.promise
        expect(input.messageID).toBe(EventService.TestHooks.messageID(first.id))
        expect(input.signal).toBe(claimSignal)
        while (ancestry.length < 2) await Bun.sleep(5)
        expect(ancestry).toEqual(Array(2).fill({ source: "scheduler.event", occurrenceID: first.id }))
        cancel(reason)
        expect(input.signal?.reason).toBe(reason)
      } finally {
        unsubscribe()
        release.resolve()
      }
      await EventService.TestHooks.waitForIdle()
      expect(EventService.TestHooks.fires(Instance.project.id)[0]).toMatchObject({
        id: first.id, attempt: 2, status: "running",
      })
      expect(EventService.TestHooks.recoveryTimerActive(first.id)).toBe(true)
    } })
  }, 60_000)

  test("persists a transient Bus input once and binds one successful fire to the exact definition revision", async () => {
    await using project = await memoryProject()
    await Instance.provide({ directory: project.path, fn: async () => {
      const job = await EventService.create({ name: "one shot", eventType: TYPE, prompt: "wake", projectId: Instance.project.id, oneShot: true })
      using _wake = EventService.TestHooks.installWakeExecutor(async ({ fire }) => ({ sessionID: fire.target_session_id, messageID: `message:${fire.id}` }))
      await EventService.TestHooks.acceptEnvelope({ occurrenceID: "event:transient:1", type: TYPE, properties: { value: 1 } })
      await EventService.TestHooks.waitForIdle()
      const occurrence = Database.use((db) => db.select().from(EventOccurrenceTable).where(eq(EventOccurrenceTable.id, "event:transient:1")).get())
      expect(occurrence).toMatchObject({ bus_outbox_id: null, project_id: Instance.project.id, event_type: TYPE, properties: { value: 1 } })
      expect(EventService.TestHooks.fires(Instance.project.id)).toEqual([
        expect.objectContaining({ event_job_id: job.id, event_occurrence_id: "event:transient:1", status: "succeeded" }),
      ])
      expect(EventService.list(Instance.project.id)).toEqual([
        { ...job, enabled: false, sessionId: null, lastRun: expect.any(Number), lastEvent: "event:transient:1" },
      ])
      expect(Database.use((db) => db.select().from(EventJobTable).where(eq(EventJobTable.definition_id, job.id)).get())?.enabled).toBe(true)
    } })
  })

  test("runs distinct Event Job heads across Projects through one physical capacity frontier", async () => {
    await using firstProject = await memoryProject()
    await using secondProject = await memoryProject()
    const projects = [firstProject, secondProject]
    const jobs = (
      await Promise.all(
        projects.map((project, projectIndex) =>
          Instance.provide({
            directory: project.path,
            fn: () =>
              Promise.all(
                Array.from({ length: projectIndex === 0 ? 2 : 1 }, (_, jobIndex) =>
                  EventService.create({
                    name: `capacity job ${projectIndex}:${jobIndex}`,
                    eventType: TYPE,
                    prompt: `wake capacity job ${projectIndex}:${jobIndex}`,
                    projectId: Instance.project.id,
                  }),
                ),
              ),
          }),
        ),
      )
    ).flat()
    const firstStarted = Promise.withResolvers<void>()
    const releaseFirst = Promise.withResolvers<void>()
    let active = 0
    let maximumActive = 0
    let starts = 0
    const within = <T>(label: string, operation: Promise<T>) =>
      Promise.race([
        operation,
        Bun.sleep(15_000).then(() => {
          throw new Error(`${label} did not settle`)
        }),
      ])
    using _capacity = EventService.TestHooks.installExecutionCapacity(1)
    using _wake = EventService.TestHooks.installWakeExecutor(async ({ fire }) => {
      starts += 1
      const start = starts
      active += 1
      maximumActive = Math.max(maximumActive, active)
      if (start === 1) {
        firstStarted.resolve()
        await releaseFirst.promise
      }
      active -= 1
      return { sessionID: fire.target_session_id, messageID: `message:${fire.id}` }
    })
    const executions = projects.map((project, index) =>
      Instance.provide({
        directory: project.path,
        fn: async () => {
          await EventService.TestHooks.acceptEnvelope({
            occurrenceID: `event:physical-capacity:${index}`,
            type: TYPE,
            properties: { capacity: index },
          })
          await EventService.TestHooks.waitForIdle()
          return EventService.TestHooks.fires(Instance.project.id)
        },
      }),
    )
    await within("first cross-Project Event fire", firstStarted.promise)
    await Bun.sleep(25)
    const readFires = (project: typeof firstProject) =>
      Instance.provide({
        directory: project.path,
        fn: () => EventService.TestHooks.fires(Instance.project.id),
      })
    const saturated = (await Promise.all(projects.map(readFires))).flat()
    expect({ active, starts, states: saturated.map((fire) => fire.status).toSorted() }).toEqual({
      active: 1,
      starts: 1,
      states: ["pending", "pending", "running"],
    })
    releaseFirst.resolve()
    const settled = (await within("cross-Project Event settlement", Promise.all(executions))).flat()
    expect({
      jobIDs: settled.map((fire) => fire.event_job_id).toSorted(),
      maximumActive,
      starts,
      states: settled.map((fire) => fire.status),
    }).toEqual({
      jobIDs: jobs.map((job) => job.id).toSorted(),
      maximumActive: 1,
      starts: 3,
      states: ["succeeded", "succeeded", "succeeded"],
    })
  }, 30_000)

  test("keeps an accepted Event fire pending when its owner is cancelled after permit grant", async () => {
    await using project = await memoryProject()
    await Instance.provide({ directory: project.path, fn: async () => {
      const job = await EventService.create({
        name: "post-permit cancellation",
        eventType: TYPE,
        prompt: "do not claim after owner cancellation",
        projectId: Instance.project.id,
      })
      const reason = new DOMException("Event owner cancelled after permit grant", "AbortError")
      using _capacity = EventService.TestHooks.installExecutionCapacity(1)
      using _postPermit = EventService.TestHooks.installAfterExecutionPermit((cancel) => cancel(reason))

      await EventService.TestHooks.acceptEnvelope({
        occurrenceID: "event:post-permit-cancellation:1",
        type: TYPE,
        properties: { cancelled: true },
      })
      await EventService.TestHooks.waitForIdle()

      expect(EventService.TestHooks.fires(Instance.project.id)).toMatchObject([
        { event_job_id: job.id, status: "pending", attempt: 0 },
      ])
    } })
  })

  test("definition removal appends a tombstone without erasing an already accepted fire", async () => {
    await using project = await memoryProject()
    await Instance.provide({ directory: project.path, fn: async () => {
      const job = await EventService.create({ name: "removable", eventType: TYPE, prompt: "wake", projectId: Instance.project.id })
      let release!: () => void
      const gate = new Promise<void>((resolve) => { release = resolve })
      using _accepted = EventService.TestHooks.installFireAcceptedHook(async () => gate)
      using _wake = EventService.TestHooks.installWakeExecutor(async ({ fire }) => ({ sessionID: fire.target_session_id, messageID: `message:${fire.id}` }))
      const accepted = EventService.TestHooks.acceptEnvelope({ occurrenceID: "event:remove:1", type: TYPE, properties: {} })
      while (EventService.TestHooks.fires(Instance.project.id).length === 0) await Bun.sleep(5)
      expect(EventService.remove(job.id, Instance.project.id)).toBe(true)
      release()
      await accepted
      await EventService.TestHooks.waitForIdle()
      expect(EventService.TestHooks.fires(Instance.project.id)[0]).toMatchObject({ event_job_id: job.id, status: "succeeded" })
      const revisions = Database.use((db) => db.select().from(EventJobTable).where(eq(EventJobTable.definition_id, job.id)).orderBy(EventJobTable.revision).all())
      expect(revisions).toHaveLength(1)
      expect(Database.use((db) => db.select().from(EventJobDefinitionTombstoneTable).where(eq(EventJobDefinitionTombstoneTable.definition_id, job.id)).get()))
        .toMatchObject({ definition_id: job.id, revision: 2 })
    } })
  })

  test("a paused job settles its accepted retry on the original revision and keeps ordered receipts", async () => {
    await using project = await memoryProject()
    await Instance.provide({ directory: project.path, fn: async () => {
      const job = await EventService.create({ name: "retry", eventType: TYPE, prompt: "wake", projectId: Instance.project.id })
      let calls = 0
      using _wake = EventService.TestHooks.installWakeExecutor(async ({ fire }) => {
        calls += 1
        if (calls === 1) throw new Error("retryable")
        return { sessionID: fire.target_session_id, messageID: `message:${fire.id}` }
      })
      await EventService.TestHooks.acceptEnvelope({ occurrenceID: "event:retry:1", type: TYPE, properties: {} })
      await EventService.TestHooks.waitForIdle()
      const [retry] = EventService.TestHooks.fires(Instance.project.id)
      expect(retry).toMatchObject({ status: "retry_wait", event_job_revision_id: job.id })
      const failed = {
        ...job, sessionId: null, lastRun: null, lastEvent: "event:retry:1", failureCount: 1, lastError: "Error: retryable",
      }
      expect(EventService.list(Instance.project.id)).toEqual([failed])
      const target = { projectId: Instance.project.id, id: job.id }
      expect(EventService.setEnabled({ ...target, enabled: false })).toEqual({ ...failed, enabled: false })
      await EventService.TestHooks.acceptEnvelope({ occurrenceID: "event:while-paused", type: TYPE, properties: {} })
      await Bun.sleep(1_050)
      EventService.TestHooks.recoverProjectFires()
      await EventService.TestHooks.waitForIdle()
      const fires = EventService.TestHooks.fires(Instance.project.id)
      expect({ calls, fires }).toMatchObject({
        calls: 2,
        fires: [{
          id: retry.id, event_job_id: job.id, event_job_revision_id: job.id, event_occurrence_id: "event:retry:1",
          status: "succeeded", target_session_id: retry.target_session_id,
        }],
      })
      const [fire] = fires
      const recovered = {
        ...job, sessionId: null, lastRun: fire.time_completed, lastEvent: "event:retry:1", failureCount: 0, lastError: null,
      }
      expect(EventService.list(Instance.project.id)).toEqual([{ ...recovered, enabled: false }])
      expect(EventService.setEnabled({ ...target, enabled: true })).toEqual(recovered)
      expect(Database.use((db) => db.select().from(EventJobFireReceiptTable).where(eq(EventJobFireReceiptTable.fire_id, fire.id)).orderBy(EventJobFireReceiptTable.time_created).all()).map((row) => row.outcome)).toEqual(["retry_wait", "succeeded"])
    } })
  }, 10_000)

  test("duplicate acceptance is idempotent and preserves one fire", async () => {
    await using project = await memoryProject()
    await Instance.provide({ directory: project.path, fn: async () => {
      await EventService.create({ name: "dedupe", eventType: TYPE, prompt: "wake", projectId: Instance.project.id })
      using _wake = EventService.TestHooks.installWakeExecutor(async ({ fire }) => ({ sessionID: fire.target_session_id, messageID: `message:${fire.id}` }))
      const envelope = { occurrenceID: "event:dedupe:1", type: TYPE, properties: { exact: true } }
      await EventService.TestHooks.acceptEnvelope(envelope)
      await EventService.TestHooks.acceptEnvelope(envelope)
      await EventService.TestHooks.waitForIdle()
      expect(EventService.TestHooks.fires(Instance.project.id)).toHaveLength(1)
    } })
  })

  test("same occurrence identity rejects a different immutable input", async () => {
    await using project = await memoryProject()
    await Instance.provide({ directory: project.path, fn: async () => {
      await EventService.create({ name: "conflict", eventType: TYPE, prompt: "wake", projectId: Instance.project.id })
      using _wake = EventService.TestHooks.installWakeExecutor(async ({ fire }) => ({ sessionID: fire.target_session_id, messageID: `message:${fire.id}` }))
      await EventService.TestHooks.acceptEnvelope({ occurrenceID: "event:conflict:1", type: TYPE, properties: { value: 1 } })
      await expect(EventService.TestHooks.acceptEnvelope({ occurrenceID: "event:conflict:1", type: TYPE, properties: { value: 2 } }))
        .rejects.toThrow("conflicts with its immutable input fact")
      await EventService.TestHooks.waitForIdle()
      expect(EventService.TestHooks.fires(Instance.project.id)).toHaveLength(1)
    } })
  })
})
