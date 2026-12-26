import { afterEach, describe, expect, spyOn, test } from "bun:test"
import { Config } from "@/config/config"
import { Identifier } from "@/id/id"
import { acquireControlLease, releaseControlLeaseOnErrorPath } from "@/engine/control-lease"
import { MessageStore } from "@/session/message-store"
import { fn } from "@opencorvus-ai/util/fn"
import { MissionProcessRecoveryTestHooks, recoverMissionProcessSession } from "@/mission/process-recovery"
import { readActionableMissionProcessRecoveryWake } from "@/mission/process-recovery-facts"
import {
  ensureMissionSession,
  listGlobalMissionProcessRecoveryCandidates,
  setMissionPendingPrompt,
} from "@/mission/session"
import {
  closeMissionExecutionOperation,
  currentMissionExecutionClosure,
  MissionExecutionClosingError,
  openMissionExecutionWithWake,
  resumeMissionExecutionClosure,
} from "@/mission/execution-closure"
import { Instance } from "@/project/instance"
import { InstanceBootstrap } from "@/project/bootstrap"
import { Session } from "@/session"
import { SessionLoop } from "@/session/loop"
import { SessionPromptOwner } from "@/session/prompt/owner"
import { SessionWake } from "@/session/wake"
import { memoryProject, resetMemoryDatabase } from "./fixture/memory"
import { sessionDeletedInTransaction } from "@/session/retention-read"
import { ensureMissionDeleteRetentionIntentInTransaction } from "@/mission/retention-facts"
import { Database, eq, sql } from "@/storage/db"
import { MessageTable } from "@/session/session.sql"
import { EngineTaskTable } from "@/engine/engine.sql"
import { ProtocolStore } from "@/protocol/store"
import {
  auditSchedulerSessionDeliverySettlement,
  listUnansweredSchedulerSessionWakes,
  schedulerTargetOccurrenceIdentity,
} from "@/protocol/delivery"
import { SchedulerMessageTestHooks, drainSchedulerMessagesForProject, sendSchedulerMessage } from "@/protocol/scheduler-message"
import "@/task-api"

afterEach(async () => {
  await Instance.disposeAll()
  await resetMemoryDatabase()
})

async function missionFixture(label: string) {
  const model = { providerID: "mission-recovery-test", modelID: "recovery-model" }
  if ((await Config.get()).model !== `${model.providerID}/${model.modelID}`) await Config.updateProjectPatch({
    model: `${model.providerID}/${model.modelID}`,
    provider: {
      [model.providerID]: {
        name: "Mission process recovery test provider",
        npm: "@ai-sdk/openai-compatible",
        api: "http://127.0.0.1:1/v1",
        models: {
          [model.modelID]: {
            name: "Mission process recovery model",
            tool_call: true,
            modalities: { input: ["text"], output: ["text"] },
            limit: { context: 32_000, output: 4_096 },
          },
        },
      },
    },
  })
  const mission = await ensureMissionSession({
    missionID: `mission-${label}`,
    defaultCwd: Instance.directory,
    productPillar: "code",
    heldExpertSquadIDs: ["base"],
  })
  await setMissionPendingPrompt({ session: mission, pendingPrompt: { text: `Open Mission recovery fixture ${label}` } })
  using _loop = SessionWake.TestHooks.installWakeLoopExecutor(async () => undefined)
  await openMissionExecutionWithWake({
    missionID: mission.missionID,
    sessionID: mission.id,
    source: "mission.dispatch",
    requestID: `${label}:open`,
    acceptedInput: {
      text: `Open Mission recovery fixture ${label}`,
      model: null,
      attachments: [],
      configPatch: {},
      context: {},
    },
    wake: (admission) => {
      if (!admission.operatorRequest) throw new Error("Mission operator admission is missing request authority")
      return SessionWake.wakeWithReceipt({
        sessionID: mission.id,
        messageID: admission.messageID,
        textPartID: admission.textPartID,
        controlID: admission.controlID,
        prompt: `Open Mission recovery fixture ${label}`,
        author: "user",
        agent: "mission",
        surface: "panel",
        userAuthored: true,
        reason: {
          source: "mission.operator",
          missionID: mission.missionID,
          requestID: admission.operatorRequest.requestID,
          requestFingerprint: admission.operatorRequest.requestFingerprint,
          openedEventID: admission.closureEventID,
        },
        commitBundle: admission.commitBundle,
        preflightBundle: admission.preflightBundle,
        ownerPreflight: admission.ownerPreflight,
        ownerLifecycle: admission.ownerLifecycle,
      })
    },
  })
  const opened = currentMissionExecutionClosure(mission.id)
  if (!opened || opened.state !== "opened") throw new Error(`Mission ${mission.missionID} did not open`)
  return { mission, opened }
}

async function incompleteAssistant(sessionID: string, label: string, parentID?: string) {
  const now = Date.now()
  const resolvedParentID =
    parentID ??
    (
      await Session.updateMessage({
        id: Identifier.ascending("message"),
        sessionID,
        role: "user",
        author: "operator",
        time: { created: now },
        agent: "mission",
        model: { providerID: "test", modelID: "mission-recovery" },
      })
    ).id
  const assistant = await Session.updateMessage({
    id: Identifier.ascending("message"),
    sessionID,
    role: "assistant",
    author: "mission",
    parentID: resolvedParentID,
    time: { created: now + 1 },
    agent: "mission",
    providerID: "test",
    modelID: "mission-recovery",
    path: { cwd: Instance.directory, root: Instance.directory },
    cost: 0,
    tokens: { input: 0, output: 0, reasoning: 0, total: 0, cache: { read: 0, write: 0 } },
  })
  await Session.updatePart({
    id: Identifier.ascending("part"),
    sessionID,
    messageID: assistant.id,
    type: "tool",
    callID: `call_${label}`,
    tool: "glob",
    state: { status: "running", input: { pattern: "*" }, time: { start: now + 2 } },
  })
  return assistant
}

async function materializeChildTaskSchedulerWake(input: {
  missionID: string
  sessionID: string
  label: string
}) {
  const root = await Session.create({ kind: "root", title: `Child task ${input.label}` })
  const taskID = Identifier.ascending("task")
  const now = Date.now()
  const settlementEventID = Database.immediateTransaction((db) => {
    db.insert(EngineTaskTable)
      .values({
        id: taskID,
        project_id: Instance.project.id,
        session_id: root.id,
        source: "mission",
        product_pillar: "code",
        title: `Child task ${input.label}`,
        request: "Verify scheduler wake ownership",
        metadata: { actor: "mission", mission: { id: input.missionID, session_id: input.sessionID } },
        time_created: now,
      })
      .run()
    return ProtocolStore.appendEventInTransaction({
      aggregate: "task",
      aggregate_id: taskID,
      type: "task.settled",
      kind: "event",
      source: "engine.task-control",
      payload: { task_id: taskID, summary: `Settled ${input.label}` },
      emitted_at: now + 1,
    }).id
  })
  using _initialWake = SessionWake.TestHooks.installWakeLoopExecutor(async () => undefined)
  const receipt = await sendSchedulerMessage({
    invocationID: `task-settled:${input.label}:${taskID}`,
    kind: "notification",
    source: {
      kind: "task_scheduler",
      project_id: Instance.project.id,
      task_id: taskID,
      root_session_id: root.id,
    },
    target: {
      kind: "mission_scheduler",
      project_id: Instance.project.id,
      mission_id: input.missionID,
      session_id: input.sessionID,
    },
    subject: `Task ${taskID} settled`,
    sourceSettlementEventID: settlementEventID,
  })
  await drainSchedulerMessagesForProject()
  const ids = schedulerTargetOccurrenceIdentity(receipt.inboxID)
  return { taskID, receipt, wakeMessageID: ids.messageID }
}

describe("canonical Mission close and process reconciliation", () => {
  test("Project opening recovers its pending Mission deletion while the unopened sibling stays actionable", async () => {
    await using firstProject = await memoryProject()
    await using secondProject = await memoryProject()
    const pending: Array<{ sessionID: string; missionID: string; projectID: string; directory: string }> = []
    for (const [index, directory] of [firstProject.path, secondProject.path].entries()) {
      await Instance.provide({
        directory,
        fn: async () => {
          const missionID = `delete-project-scope-${index}`
          const mission = await ensureMissionSession({
            missionID,
            defaultCwd: directory,
            productPillar: "code",
            heldExpertSquadIDs: ["base"],
          })
          Database.immediateTransaction(db => ensureMissionDeleteRetentionIntentInTransaction(db, {
            missionID,
            sessionID: mission.id,
            requestID: `delete-project-scope-${index}:request`,
            provenance: { kind: "request", surface: "api", reason: `Delete Project-scoped Mission ${index}` },
          }))
          pending.push({ sessionID: mission.id, missionID, projectID: Instance.project.id, directory })
        },
      })
    }
    const [first, second] = pending
    expect({
      first: listGlobalMissionProcessRecoveryCandidates({ scopeProjectID: first!.projectID, limit: 4 }),
      second: listGlobalMissionProcessRecoveryCandidates({ scopeProjectID: second!.projectID, limit: 4 }),
    }).toEqual({
      first: [{ sessionID: first!.sessionID, projectID: first!.projectID, directory: first!.directory }],
      second: [{ sessionID: second!.sessionID, projectID: second!.projectID, directory: second!.directory }],
    })

    for (const item of [first!, second!]) {
      await Instance.provide({ directory: item.directory, init: InstanceBootstrap, fn: () => undefined })
      const deleted = () => Database.use((db) => sessionDeletedInTransaction(db, item.sessionID))
      const deadline = Date.now() + 10_000
      while (!deleted() && Date.now() < deadline) await Bun.sleep(10)
      expect(deleted()).toBe(true)
      if (item === first) {
        expect(listGlobalMissionProcessRecoveryCandidates({ scopeProjectID: second!.projectID, limit: 4 })).toEqual([
          { sessionID: second!.sessionID, projectID: second!.projectID, directory: second!.directory },
        ])
      }
    }
  }, 60_000)

  test("discovers one Project's Mission recovery candidates through fixed cursor pages", async () => {
    await using project = await memoryProject()
    await Instance.provide({
      directory: project.path,
      init: InstanceBootstrap,
      fn: async () => {
        const sessionIDs: string[] = []
        using owners = new DisposableStack()
        for (let index = 0; index < 9; index += 1) {
          const { mission } = await missionFixture(`paged-${index}`)
          // The running application scans these rows while later pages are being seeded.
          // A physical assistant always has a Prompt generation at admission.
          const owner = SessionPromptOwner.acquire({
            sessionID: mission.id, projectID: mission.projectID, directory: mission.directory,
          })
          if (!owner.acquired) throw new Error("Missing pagination Prompt owner")
          owners.defer(() => { SessionPromptOwner.release(owner.authority) })
          await incompleteAssistant(mission.id, `paged_${index}`)
          sessionIDs.push(mission.id)
        }
        const first = listGlobalMissionProcessRecoveryCandidates({
          scopeProjectID: Instance.project.id,
          limit: 4,
        })
        const second = listGlobalMissionProcessRecoveryCandidates({
          scopeProjectID: Instance.project.id,
          afterSessionID: first.at(-1)!.sessionID,
          limit: 4,
        })
        const third = listGlobalMissionProcessRecoveryCandidates({
          scopeProjectID: Instance.project.id,
          afterSessionID: second.at(-1)!.sessionID,
          limit: 4,
        })
        expect({
          pageSizes: [first.length, second.length, third.length],
          sessionIDs: [...first, ...second, ...third].map((candidate) => candidate.sessionID),
        }).toEqual({
          pageSizes: [4, 4, 1],
          sessionIDs: sessionIDs.toSorted(),
        })
      },
    })
  }, 120_000)

  test("startup discovers one pure closing occurrence and resumes its original provenance", async () => {
    await using project = await memoryProject()
    await Instance.provide({
      directory: project.path,
      init: InstanceBootstrap,
      fn: async () => {
        const { mission } = await missionFixture("closing-takeover")
        const peerOwnerOccurrenceID = Identifier.ascending("call")
        const held = acquireControlLease({
          target: "lifecycle",
          targetID: `mission:${mission.id}`,
          ownerOccurrenceID: peerOwnerOccurrenceID,
          now: Date.now(),
          leaseMilliseconds: 30_000,
        })
        if (!held.acquired) throw new Error("closing takeover fixture did not acquire its peer lease")
        try {
          expect(await recoverMissionProcessSession(mission.id)).toEqual({
            status: "owned",
            sessionID: mission.id,
            ownerExpiresAt: held.lease.expires_at,
          })
          await expect(
            closeMissionExecutionOperation({
              missionID: mission.missionID,
              sessionID: mission.id,
              source: "mission.archive",
              requestID: "closing-takeover:archive",
              provenance: {
                kind: "request",
                surface: "overlay.archive_panel",
                reason: "Archive the Mission from the exact operator request",
              },
            }),
          ).rejects.toBeInstanceOf(MissionExecutionClosingError)
          const closing = currentMissionExecutionClosure(mission.id)
          expect({
            closing,
            candidates: listGlobalMissionProcessRecoveryCandidates({
              scopeProjectID: Instance.project.id,
              limit: 4,
            }),
          }).toMatchObject({
            closing: {
              state: "closing",
              source: "mission.archive",
              provenance: {
                kind: "request",
                surface: "overlay.archive_panel",
                reason: "Archive the Mission from the exact operator request",
              },
            },
            candidates: [{ sessionID: mission.id, directory: project.path }],
          })
        } finally {
          releaseControlLeaseOnErrorPath({
            target: "lifecycle",
            targetID: `mission:${mission.id}`,
            leaseID: held.lease.id,
            ownerOccurrenceID: peerOwnerOccurrenceID,
            now: Date.now(),
          })
        }

        const closed = await resumeMissionExecutionClosure({ sessionID: mission.id })
        expect(closed).toMatchObject({
          state: "closed",
          source: "mission.archive",
          requestID: "closing-takeover:archive",
          provenance: {
            kind: "request",
            surface: "overlay.archive_panel",
            reason: "Archive the Mission from the exact operator request",
          },
        })
      },
    })
  }, 30_000)

  test("a recovery tool step reserves the owner until a batch reply accepts the recovery input", async () => {
    await using project = await memoryProject()
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const { mission, opened } = await missionFixture("recovery-batch")
        const target = { sessionID: mission.id, projectID: mission.projectID, directory: mission.directory }
        const initial = SessionPromptOwner.acquire(target)
        if (!initial.acquired) throw new Error("Expected initial Mission owner")
        const { orderKey: _priorOrder, ...interrupted } = await incompleteAssistant(mission.id, "prior-turn")
        if (interrupted.role !== "assistant") throw new Error("Expected interrupted assistant")
        using observation = SessionPromptOwner.TestHooks.installOwnerObservation((owner) =>
          owner.generation === initial.authority.generation ? "dead_or_reused" : "exact_live",
        )
        let accepted: string | undefined
        using handoff = MissionProcessRecoveryTestHooks.installAfterWriteAhead(({ wakeMessageID }) => {
          accepted = wakeMessageID
        })
        const get = MessageStore.get
        using interruptedRead = spyOn(MessageStore, "get").mockImplementation(fn(get.schema, async ref => {
          if (!accepted && ref.sessionID === mission.id && readActionableMissionProcessRecoveryWake({
            sessionID: mission.id, missionID: mission.missionID, openedEventID: opened.eventID,
          })?.messageID === ref.messageID) throw new Error("Recovery receipt read interrupted")
          return get.force(ref)
        }))
        using recovery = SessionWake.TestHooks.installWakeLoopExecutor(async ({ sessionID, messageID }) => {
          expect(accepted).toBe(messageID)
          const now = Date.now()
          const stepID = Identifier.ascending("message")
          await Session.persistMessage({
            info: {
              ...interrupted, id: stepID, parentID: messageID,
              time: { created: now, completed: now + 1 }, finish: "tool-calls",
            },
            parts: [{
              id: Identifier.ascending("part"), sessionID, messageID: stepID,
              type: "tool", tool: "read", callID: "read-recovery-context",
              state: {
                status: "completed", input: {}, output: "Current context", title: "Read context",
                metadata: {}, time: { start: now, end: now + 1 },
              },
            }],
          })
          expect(listGlobalMissionProcessRecoveryCandidates({ sessionID, limit: 1 })).toEqual([
            { sessionID, projectID: mission.projectID, directory: mission.directory },
          ])
          expect(readActionableMissionProcessRecoveryWake({
            sessionID, missionID: mission.missionID, openedEventID: opened.eventID,
          })?.messageID).toBe(messageID)
          expect(() => SessionPromptOwner.acquire(target)).toThrow(SessionPromptOwner.RecoveryFenceError)

          const followUp = await Session.updateMessage({
            id: Identifier.ascending("message"), sessionID, role: "user", author: "operator", agent: "mission",
            model: { providerID: interrupted.providerID, modelID: interrupted.modelID }, time: { created: now + 2 },
          })
          await Session.updateMessage({
            ...interrupted, id: Identifier.ascending("message"), parentID: followUp.id,
            acceptedInputMessageIDs: [messageID, followUp.id], time: { created: now + 3, completed: now + 4 }, finish: "stop",
          })
          const next = SessionPromptOwner.acquire(target)
          if (!next.acquired) throw new Error("Expected owner after the batch reply")
          expect(SessionPromptOwner.release(next.authority)).toBe(true)
        })
        expect(await recoverMissionProcessSession(mission.id)).toMatchObject({ status: "woken", sessionID: mission.id })
      },
    })
  }, 30_000)

  test("preserves an exact live Prompt owner and its persisted assistant frontier", async () => {
    await using project = await memoryProject()
    await Instance.provide({
      directory: project.path,
      init: InstanceBootstrap,
      fn: async () => {
        const { mission } = await missionFixture("live-owner")
        const assistant = await incompleteAssistant(mission.id, "live_owner")
        const admission = SessionPromptOwner.acquire({
          sessionID: mission.id,
          projectID: mission.projectID,
          directory: mission.directory,
        })
        if (!admission.acquired) throw new Error("live owner fixture did not acquire Prompt ownership")

        const live = await recoverMissionProcessSession(mission.id)
        const liveAssistant = (await Session.messages({ sessionID: mission.id })).find(
          (item) => item.info.id === assistant.id,
        )?.info
        if (liveAssistant?.role !== "assistant") throw new Error("Persisted live-owner assistant is required")
        expect({
          live,
          assistantState: liveAssistant.time.completed === undefined ? "persisted_running" : "terminal",
        }).toEqual({
          live: { status: "live", sessionID: mission.id, ownerGeneration: admission.authority.generation },
          assistantState: "persisted_running",
        })
        expect(SessionPromptOwner.release(admission.authority)).toBe(true)
      },
    })
  }, 30_000)

  test("leaves an interrupted scheduler.message wake to SchedulerMessageDeliveryService without dual-owner recovery", async () => {
    await using project = await memoryProject()
    await Instance.provide({
      directory: project.path,
      init: InstanceBootstrap,
      fn: async () => {
        const { mission, opened } = await missionFixture("scheduler-wake-owner")
        const { receipt, wakeMessageID } = await materializeChildTaskSchedulerWake({
          missionID: mission.missionID,
          sessionID: mission.id,
          label: "scheduler-wake-owner",
        })
        const deadOwner = SessionPromptOwner.acquire({
          sessionID: mission.id,
          projectID: mission.projectID,
          directory: mission.directory,
        })
        if (!deadOwner.acquired) throw new Error("Expected initial Mission owner for interrupted scheduler wake")
        const interrupted = await incompleteAssistant(mission.id, "scheduler-wake-interrupted", wakeMessageID)
        using _deadObservation = SessionPromptOwner.TestHooks.installOwnerObservation((owner) =>
          owner.generation === deadOwner.authority.generation ? "dead_or_reused" : "exact_live",
        )

        expect(
          listUnansweredSchedulerSessionWakes({ projectID: Instance.project.id, limit: 64 }),
        ).toEqual([
          {
            inboxID: receipt.inboxID,
            sessionID: mission.id,
            messageID: wakeMessageID,
            openedEventID: opened.eventID,
          },
        ])
        expect(
          listGlobalMissionProcessRecoveryCandidates({ scopeProjectID: Instance.project.id, limit: 4 }),
        ).toEqual([])
        expect(await recoverMissionProcessSession(mission.id)).toEqual({
          status: "not_needed",
          sessionID: mission.id,
        })

        const resumedWakeIDs: string[] = []
        using _resumeLoop = SessionWake.TestHooks.installWakeLoopExecutor(async ({ sessionID, messageID }) => {
          resumedWakeIDs.push(messageID)
          const acquired = SessionPromptOwner.acquire({
            sessionID,
            projectID: mission.projectID,
            directory: mission.directory,
          })
          if (!acquired.acquired) throw new Error("Expected scheduler recovery to replace dead owner")
          try {
            await SessionLoop.terminalizeRecoveredIncompleteAssistant(sessionID)
            const now = Date.now()
            await Session.updateMessage({
              id: Identifier.ascending("message"),
              sessionID,
              role: "assistant",
              author: "mission",
              parentID: messageID,
              acceptedInputMessageIDs: [messageID],
              time: { created: now, completed: now + 1 },
              finish: "stop",
              agent: "mission",
              providerID: "test",
              modelID: "mission-recovery",
              path: { cwd: mission.directory, root: mission.directory },
              cost: 0,
              tokens: { input: 0, output: 0, reasoning: 0, total: 0, cache: { read: 0, write: 0 } },
            })
          } finally {
            SessionPromptOwner.release(acquired.authority)
          }
        })

        await drainSchedulerMessagesForProject()
        const settledInterrupted = (await Session.messages({ sessionID: mission.id })).find(
          (item) => item.info.id === interrupted.id,
        )?.info
        expect({
          resumedWakeIDs,
          interruptedError: settledInterrupted?.role === "assistant" ? settledInterrupted.error?.name : undefined,
          settlement: auditSchedulerSessionDeliverySettlement(mission.id),
        }).toMatchObject({
          resumedWakeIDs: [wakeMessageID],
          interruptedError: "ProcessExecutionInterruptedError",
          settlement: { passed: true, unansweredInboxIDs: [] },
        })
      },
    })
  }, 30_000)

  test("re-observes a concurrent live owner and settled frontier when recovery claim races during preflight", async () => {
    await using project = await memoryProject()
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const { mission, opened } = await missionFixture("cas-concurrent-owner")
        const target = { sessionID: mission.id, projectID: mission.projectID, directory: mission.directory }
        const initial = SessionPromptOwner.acquire(target)
        if (!initial.acquired) throw new Error("Expected dead initial Mission owner")
        await incompleteAssistant(mission.id, "cas-concurrent-owner")
        using _observation = SessionPromptOwner.TestHooks.installOwnerObservation((owner) =>
          owner.generation === initial.authority.generation ? "dead_or_reused" : "exact_live",
        )

        let concurrentOwner: SessionPromptOwner.Authority | undefined
        using _beforeWriteAhead = MissionProcessRecoveryTestHooks.installBeforeWriteAhead(async () => {
          const takeover = SessionPromptOwner.acquire(target)
          if (!takeover.acquired) throw new Error("Expected concurrent live wake to acquire Prompt ownership")
          concurrentOwner = takeover.authority
          await SessionLoop.terminalizeRecoveredIncompleteAssistant(mission.id)
        })

        const recovered = await recoverMissionProcessSession(mission.id)
        expect({
          recovered,
          actionableRecoveryWake: readActionableMissionProcessRecoveryWake({
            sessionID: mission.id,
            missionID: mission.missionID,
            openedEventID: opened.eventID,
          }),
        }).toEqual({
          recovered: {
            status: "live",
            sessionID: mission.id,
            ownerGeneration: concurrentOwner!.generation,
          },
          actionableRecoveryWake: undefined,
        })

        expect(SessionPromptOwner.release(concurrentOwner!)).toBe(true)
        expect(await recoverMissionProcessSession(mission.id)).toEqual({
          status: "not_needed",
          sessionID: mission.id,
        })
      },
    })
  }, 30_000)

  test("defers unanswered scheduler wake recovery behind an active Mission recovery fence and resumes after settlement", async () => {
    await using project = await memoryProject()
    await Instance.provide({
      directory: project.path,
      init: InstanceBootstrap,
      fn: async () => {
        const { mission, opened } = await missionFixture("scheduler-recovery-fence")
        const target = { sessionID: mission.id, projectID: mission.projectID, directory: mission.directory }
        const { receipt, wakeMessageID } = await materializeChildTaskSchedulerWake({
          missionID: mission.missionID,
          sessionID: mission.id,
          label: "scheduler-recovery-fence",
        })
        const deadOwner = SessionPromptOwner.acquire(target)
        if (!deadOwner.acquired) throw new Error("Expected dead owner before recovery fence")
        await incompleteAssistant(mission.id, "scheduler-recovery-fence")
        using _observation = SessionPromptOwner.TestHooks.installOwnerObservation((owner) =>
          owner.generation === deadOwner.authority.generation ? "dead_or_reused" : "exact_live",
        )

        let recoveryMessageID = ""
        let deferredDrainCompleted = false
        let recoveryLoopDisposable: Disposable | undefined
        try {
          using _afterWriteAhead = MissionProcessRecoveryTestHooks.installAfterWriteAhead(
            async ({ wakeMessageID: id }) => {
              expect(
                readActionableMissionProcessRecoveryWake({
                  sessionID: mission.id,
                  missionID: mission.missionID,
                  openedEventID: opened.eventID,
                })?.messageID,
              ).toBe(id)
              // Without a test wake-loop override, drainSchedulerMessagesForProject enters
              // the real SessionPrompt.loop -> SessionPromptOwner.acquire path and hits the
              // durable RecoveryFenceError while `id` is unanswered, deferring cleanly.
              await drainSchedulerMessagesForProject()
              deferredDrainCompleted = true
              expect(listUnansweredSchedulerSessionWakes({ projectID: Instance.project.id, limit: 64 })).toEqual([
                {
                  inboxID: receipt.inboxID,
                  sessionID: mission.id,
                  messageID: wakeMessageID,
                  openedEventID: opened.eventID,
                },
              ])
              recoveryLoopDisposable = SessionWake.TestHooks.installWakeLoopExecutor(
                async ({ sessionID, messageID }) => {
                  if (sessionID !== mission.id) return
                  const now = Date.now()
                  if (messageID === id) recoveryMessageID = messageID
                  await Session.updateMessage({
                    id: Identifier.ascending("message"),
                    sessionID,
                    role: "assistant",
                    author: "mission",
                    parentID: messageID,
                    acceptedInputMessageIDs: [messageID],
                    time: { created: now, completed: now + 1 },
                    finish: "stop",
                    agent: "mission",
                    providerID: "test",
                    modelID: "mission-recovery",
                    path: { cwd: mission.directory, root: mission.directory },
                    cost: 0,
                    tokens: { input: 0, output: 0, reasoning: 0, total: 0, cache: { read: 0, write: 0 } },
                  })
                },
              )
            },
          )

          expect(await recoverMissionProcessSession(mission.id)).toMatchObject({
            status: "woken",
            sessionID: mission.id,
          })
          expect({ deferredDrainCompleted, recoveryMessageID }).toEqual({
            deferredDrainCompleted: true,
            recoveryMessageID: expect.any(String),
          })

          await drainSchedulerMessagesForProject()
          expect(auditSchedulerSessionDeliverySettlement(mission.id)).toMatchObject({
            passed: true,
            unansweredInboxIDs: [],
          })
        } finally {
          recoveryLoopDisposable?.[Symbol.dispose]()
        }
      },
    })
  }, 30_000)
})

test("one malformed Mission wake reports its conflict after the other recipient and Project run", async () => {
  await using first = await memoryProject()
  await using second = await memoryProject()
  const occurrences: Array<{ projectID: string; inboxID: string; messageID: string }> = []
  for (const [index, directory] of [first.path, second.path].entries()) {
    await Instance.provide({ directory, init: InstanceBootstrap, fn: async () => {
      for (let recipient = 0; recipient < 2; recipient++) {
        const label = `isolation-${index}-${recipient}`
        const { mission } = await missionFixture(label)
        const { receipt, wakeMessageID } = await materializeChildTaskSchedulerWake({
          missionID: mission.missionID, sessionID: mission.id, label,
        })
        occurrences.push({ projectID: Instance.project.id, inboxID: receipt.inboxID, messageID: wakeMessageID })
      }
    } })
  }
  occurrences.sort((a, b) => a.projectID < b.projectID ? -1 : a.projectID === b.projectID ? 0 : 1)
  const [invalid, ...healthy] = occurrences
  Database.immediateTransaction(db => {
    db.update(MessageTable).set({
      data: sql`json_set(${MessageTable.data}, '$.extra.wake_reason.inboxID', ${healthy[0]!.inboxID})`,
    }).where(eq(MessageTable.id, invalid!.messageID)).run()
  })
  const resumed = new Set<string>()
  using loop = SessionWake.TestHooks.installWakeLoopExecutor(async ({ messageID }) => { resumed.add(messageID) })
  await expect(SchedulerMessageTestHooks.poll(AbortSignal.timeout(25_000)))
    .rejects.toMatchObject({ name: "SchedulerMessageConflictError" })
  expect([...resumed].sort()).toEqual(healthy.map(item => item.messageID).sort())
}, 60_000)
