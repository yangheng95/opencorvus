import { admitEventSessionWake, missionDispositionForEventFire } from "./event-mission-admission"
import { Bus } from "@/bus"
import { Instance, reenterActiveInstance, runInstanceBackgroundWork } from "@/project/instance"
import { createRightSidebarConversationSession } from "@/chat/session"
import { createInstanceState } from "@/project/instance-state"
import { Database, and, eq } from "@/storage/db"
import { Log } from "@/util/log"
import { Session } from "@/session"
import { SessionTable } from "@/session/session.sql"
import type { SessionWake } from "@/session/wake"
import { randomUUID } from "node:crypto"
import { EventJobFireTable, EventJobTable } from "./event.sql"
import {
  currentEventFireHeadForDefinitionInTransaction,
  currentEventFireHeadPageInTransaction,
  projectEventFireInTransaction,
  projectEventJobForFireInTransaction,
  unresolvedEventProjectIDs,
} from "./event-projection"
import { RuntimeExecutionAdmissionClosedError, RuntimeExecutionSettlement } from "@/runtime/execution-settlement"
import { Project } from "@/project/project"
import { runWithInitializedIndependentProject } from "@/project/independent-project-execution"
import { createSchedulerExecutionInactivityFence } from "./execution-inactivity"
import {
  MissionExecutionWakeClosedError,
  MissionExecutionWakeNotOpenedError,
  type MissionExecutionWakeAdmission,
} from "@/mission/execution-closure"
import { MissionSchedulerOccurrenceClosedError } from "@/protocol/delivery"
import { FifoPermitPool, settledWork } from "@/util/queue"
import { globalExecutionCapacity } from "@/runtime/execution-capacity"
import { schedulerProjectDisposition } from "./project-owner"
import { Filesystem } from "@/util/filesystem"
import { type EventEnvelope, type EventJob, type EventJobFire } from "./event-contracts"
import * as definitions from "./event-definitions"
import {
  claimFire,
  renewFireLease,
  assertEventWakeOwnerInTransaction,
  assertEventProjectOwner,
  deterministicEventWakeID,
  findWakeMessageID,
} from "./event-claims"
import { acceptOccurrence } from "./event-acceptance"
import { createEventSettlement, errorMessage } from "./event-settlement"

export type { CreateEventJobInput, EventJobView } from "./event-contracts"

type EventWakeExecutor = (input: {
  fire: EventJobFire
  job: EventJob
  ownerID: string
  signal: AbortSignal
}) => Promise<{ sessionID: string; messageID: string }>
type EventSessionWakePort = Pick<typeof SessionWake, "resumePersistedWakeWithReceipt" | "wakeWithReceipt">
type EventFireAcceptedHook = (fire: EventJobFire) => void | Promise<void>
type BeforeSessionWakeHook = (input: {
  fire: EventJobFire
  ownerID: string
  signal: AbortSignal
}) => void | Promise<void>
type AfterEventFireClaimHook = (input: {
  fire: EventJobFire
  ownerID: string
  signal: AbortSignal
}) => void | Promise<void>

export namespace EventService {
  const log = Log.create({ service: "event-service" })
  /**
   * A recovery timer floor. A row whose retry time has already passed while a
   * lease is still live would otherwise re-enter claim every millisecond until
   * that lease expires, which is a hot loop rather than a wait.
   */
  const FIRE_RECOVERY_MIN_DELAY_MS = 250
  /**
   * How often a queued fire re-checks a head that is live in another runtime.
   * The head's own settlement wakes only its runtime, so this poll is what
   * hands the queue over here; the head's full lease is the crash bound.
   */
  const FIRE_RUNNING_HEAD_POLL_MS = 2_500
  const FIRE_LEASE_RENEW_MS = 5_000
  const PROJECT_RECOVERY_CONCURRENCY = 4
  const executionPermits = new FifoPermitPool(4)
  let executionCapacityForTest: number | undefined
  let afterExecutionPermitForTest: ((cancel: (reason: unknown) => void) => void | Promise<void>) | undefined

  async function acquireExecutionPermit(signal: AbortSignal): Promise<() => void> {
    executionPermits.resize(executionCapacityForTest ?? (await globalExecutionCapacity("event")))
    return executionPermits.acquire(signal)
  }

  let wakeExecutorForTest: EventWakeExecutor | undefined
  let fireAcceptedHookForTest: EventFireAcceptedHook | undefined
  let occurrenceAcceptedHookForTest:
    | ((input: { occurrenceID: string; fireIDs: string[]; replayed: boolean }) => void | Promise<void>)
    | undefined
  let beforeSessionWakeForTest: BeforeSessionWakeHook | undefined
  let afterEventFireClaimForTest: AfterEventFireClaimHook | undefined
  let createFireFailuresForTest = 0
  let beforeProcessRollbackRecoveryForTest: (() => void | Promise<void>) | undefined
  let processSettlementGate: { token: symbol; projectIDs: Set<string> } | undefined

  const state = createInstanceState(
    () => ({
      unsub: undefined as undefined | (() => void),
      lifecycle: new AbortController(),
      directory: Instance.directory,
      running: new Map<string, Promise<void>>(),
      discovery: undefined as Promise<void> | undefined,
      discoveryRequested: false,
      discoveryCursor: undefined as string | undefined,
      discoveryWake: Promise.withResolvers<void>(),
      discoveryRetry: undefined as ReturnType<typeof setTimeout> | undefined,
      recoveryTimers: new Map<string, ReturnType<typeof setTimeout>>(),
      recoveryOperations: new Set<Promise<void>>(),
      runtimeReopen: undefined as Disposable | undefined,
      sessionWake: undefined as EventSessionWakePort | undefined,
    }),
    async (s) => {
      s.unsub?.()
      s.unsub = undefined
      s.runtimeReopen?.[Symbol.dispose]()
      s.runtimeReopen = undefined
      s.lifecycle.abort(new Error("EventService Instance is disposing"))
      for (const timer of s.recoveryTimers.values()) clearTimeout(timer)
      s.recoveryTimers.clear()
      clearTimeout(s.discoveryRetry)
      while (s.recoveryOperations.size > 0) await Promise.allSettled([...s.recoveryOperations])
      while (s.running.size > 0) await Promise.allSettled([...s.running.values()])
      // Instance teardown reaches State disposal only after every serving
      // lease has drained. A discovery promise still present here is therefore
      // waiting for admission behind this same lifecycle turn, not executing
      // an Event effect. Its aborted Instance background owner will settle
      // after the turn releases; awaiting it here would make each side wait on
      // the other.
      const queuedDiscovery = s.discovery
      s.discovery = undefined
      if (queuedDiscovery) void queuedDiscovery.catch(() => undefined)
      s.sessionWake = undefined
    },
    "event-service",
  )

  export function init(input: { sessionWake: EventSessionWakePort }) {
    const s = state()
    if (s.unsub) {
      if (s.sessionWake !== input.sessionWake) {
        throw new Error("EventService is already initialized with a different Session wake owner")
      }
      return
    }
    if (s.lifecycle.signal.aborted) throw new Error("EventService cannot initialize while its Instance is disposing")
    s.sessionWake = input.sessionWake
    s.unsub = Bus.subscribeAll(
      async (event: EventEnvelope) => {
        await accept(event)
      },
      { durableID: "scheduler.event-service", effect: "idempotent_by_occurrence",
        requiresProjection: event => Database.use(db => !definitions.matchingDefinitions(db, event).next().done) },
    )
    s.runtimeReopen = RuntimeExecutionSettlement.onAdmissionReopened("scheduler_event_fire", () => {
      runRecoveryOperation(s, recoverProjectFires)
    })
    recoverProjectFires()
    log.info("event service initialized")
  }

  export type ProcessSettlementGate = Disposable & {
    commit(): void
    rollback(): () => Promise<void>
  }

  async function resumeProcessSettlementProjects(projectIDs: ReadonlySet<string>): Promise<void> {
    await beforeProcessRollbackRecoveryForTest?.()
    const results = await settledWork({
      items: projectIDs,
      concurrency: PROJECT_RECOVERY_CONCURRENCY,
      run: async (projectID) => {
        const project = Project.get(projectID)
        if (!project) throw new Error(`Event fire recovery references missing project ${projectID}`)
        await runWithInitializedIndependentProject({
          directory: project.worktree,
          fn: async () => {
            if (Instance.project.id !== projectID) {
              throw new Error(`Event fire rollback resolved project ${Instance.project.id}, expected ${projectID}`)
            }
            recoverProjectFires()
            await waitForIdle()
          },
        })
      },
    })
    const failures = results.flatMap(result => result.status === "rejected" ? [result.reason] : [])
    if (failures.length > 0) {
      throw new AggregateError(failures, "Failed to resume Event fire projects after runtime rollback")
    }
  }

  export function acquireProcessSettlementGate(): ProcessSettlementGate {
    if (processSettlementGate) throw new Error("Event fire process settlement is already in progress")
    const token = Symbol("event-fire-process-settlement")
    const projectIDs = Database.readSnapshot(() => new Set(unresolvedEventProjectIDs()))
    processSettlementGate = { token, projectIDs }
    let decision: "pending" | "commit" | "rollback" = "pending"
    let disposed = false
    let rollbackCompleted = false
    let rollbackOperation: Promise<void> | undefined
    return {
      commit() {
        if (decision === "rollback") throw new Error("Event fire process settlement rollback is already authoritative")
        decision = "commit"
      },
      rollback() {
        if (decision === "commit") throw new Error("Event fire process settlement commit is already authoritative")
        decision = "rollback"
        return async () => {
          if (!disposed) throw new Error("Event fire rollback can resume only after all runtime admission gates reopen")
          if (rollbackCompleted) return
          if (rollbackOperation) return await rollbackOperation
          rollbackOperation = resumeProcessSettlementProjects(projectIDs).then(() => {
            rollbackCompleted = true
          })
          try {
            await rollbackOperation
          } finally {
            rollbackOperation = undefined
          }
        }
      },
      [Symbol.dispose]() {
        if (processSettlementGate?.token !== token) return
        if (decision === "pending") {
          throw new Error("Event fire process settlement gate requires an explicit commit or rollback decision")
        }
        processSettlementGate = undefined
        disposed = true
      },
    }
  }

  export const list = definitions.list
  export const definitionReceiptInTransaction = definitions.definitionReceiptInTransaction
  export const deletionReceiptInTransaction = definitions.deletionReceiptInTransaction
  export const create = definitions.create
  export const createFromTool = definitions.createFromTool
  export const remove = definitions.remove
  export const removeFromTool = definitions.removeFromTool

  const { settleSuccess, settleDisposition, deferFire, scheduleRetry } = createEventSettlement(
    log, recoverProjectFires, scheduleLeaseRecovery,
  )

  async function accept(event: EventEnvelope): Promise<void> {
    if (event.type === Bus.InstanceDisposed.type) return
    const s = state()
    if (s.lifecycle.signal.aborted) return
    const { fires, replayed } = acceptOccurrence(event, () => {
      if (createFireFailuresForTest > 0) {
        createFireFailuresForTest -= 1
        throw new Error("injected Event fire durable insert failure")
      }
    })
    await occurrenceAcceptedHookForTest?.({
      occurrenceID: event.occurrenceID,
      fireIDs: fires.map((fire) => fire.id),
      replayed,
    })
    if (fires.length === 0 && !replayed) return
    processSettlementGate?.projectIDs.add(Instance.project.id)
    for (const fire of fires) {
      await fireAcceptedHookForTest?.(fire)
    }
    recoverProjectFires()
  }

  export function recoverProjectFires(): void {
    if (processSettlementGate) {
      processSettlementGate.projectIDs.add(Instance.project.id)
      return
    }
    const s = state()
    if (s.lifecycle.signal.aborted) return
    s.discoveryRequested = true
    s.discoveryWake.resolve()
    if (s.discovery) return
    s.discoveryRequested = false
    let discovery!: Promise<void>
    discovery = Database.runOutsideContext(() =>
      runInstanceBackgroundWork(
        "event-fire-discovery",
        async (signal) => {
          try {
            while (!signal.aborted && !s.lifecycle.signal.aborted) {
              s.discoveryRequested = false
              s.discoveryWake = Promise.withResolvers<void>()
              const head = nextRunnableProjectHead()
              if (!head) {
                if (s.running.size === 0) return
                await Promise.race([...s.running.values(), s.discoveryWake.promise])
                continue
              }
              const release = await acquireExecutionPermit(signal)
              try {
                signal.throwIfAborted()
                enqueueFire(head.fire.id, head.definitionID, release, signal)
              } catch (error) {
                release()
                if (error instanceof RuntimeExecutionAdmissionClosedError && error.kind === "scheduler_event_fire")
                  return
                throw error
              }
            }
          } catch (error) {
            if (!signal.aborted && !s.lifecycle.signal.aborted && !s.discoveryRetry) {
              s.discoveryRetry = setTimeout(() => {
                s.discoveryRetry = undefined
                runRecoveryOperation(s, recoverProjectFires)
              }, FIRE_RECOVERY_MIN_DELAY_MS)
              s.discoveryRetry.unref?.()
            }
            throw error
          } finally {
            await Promise.allSettled(s.running.values())
          }
        },
        s.lifecycle.signal,
      ).finally(() => {
        if (s.discovery === discovery) s.discovery = undefined
        if (s.discoveryRequested && !s.lifecycle.signal.aborted) runRecoveryOperation(s, recoverProjectFires)
      }),
    )
    s.discovery = discovery
  }

  function nextRunnableProjectHead() {
    const s = state()
    const now = Date.now()
    let afterDefinitionID = s.discoveryCursor
    let wrapped = afterDefinitionID === undefined
    while (true) {
      const page = Database.use((db) =>
        currentEventFireHeadPageInTransaction(db, {
          projectID: Instance.project.id,
          now,
          afterDefinitionID,
        }),
      )
      for (const head of page.rows) {
        if (s.running.has(head.fire.id) || s.recoveryTimers.has(head.fire.id)) continue
        if (head.status === "pending") {
          s.discoveryCursor = head.definitionID
          return head
        }
        scheduleLeaseRecovery(head.fire.id)
      }
      if (!page.hasMore) {
        if (wrapped) break
        afterDefinitionID = undefined
        wrapped = true
        continue
      }
      afterDefinitionID = page.nextDefinitionID
      if (!afterDefinitionID) throw new Error("Event Fire head page has no cursor")
    }
  }

  function enqueueFire(fireID: string, jobID: string, release: () => void, discoverySignal: AbortSignal): void {
    const s = state()
    const runtimeReservation = RuntimeExecutionSettlement.reserve("scheduler_event_fire", `event-fire:${fireID}`)
    let current!: Promise<void>
    current = Promise.resolve()
      .then(async () => {
        if (s.lifecycle.signal.aborted) return
        runtimeReservation.signal.throwIfAborted()
        await afterExecutionPermitForTest?.((reason) => runtimeReservation.cancel(reason))
        runtimeReservation.signal.throwIfAborted()
        await processFire(fireID, AbortSignal.any([runtimeReservation.signal, discoverySignal]))
      })
      .catch((error) => {
        scheduleLeaseRecovery(fireID)
        log.error("event fire execution failed", {
          fireID,
          jobID,
          error: error instanceof Error ? error.message : String(error),
        })
      })
      .finally(() => {
        if (s.running.get(fireID) === current) s.running.delete(fireID)
        release()
      })
    s.running.set(fireID, current)
    runtimeReservation.settleWith(current)
  }

  function resumeAdmittedEventWake(
    input: {
      ownerID: string
      session: Session.Info
      messageID: string
      fire: EventJobFire
      signal: AbortSignal
    },
    missionAdmission?: MissionExecutionWakeAdmission,
  ) {
    return requireSessionWake().resumePersistedWakeWithReceipt({
      sessionID: input.session.id,
      messageID: input.messageID,
      directory: input.session.directory,
      signal: input.signal,
      ownerPreflight: (db) => {
        assertEventWakeOwnerInTransaction(db, { fireID: input.fire.id, ownerID: input.ownerID, sessionID: input.session.id })
        missionAdmission?.ownerPreflight?.(db)
      },
      ownerLifecycle: missionAdmission?.ownerLifecycle,
    })
  }

  async function resumeEventWake(input: {
    ownerID: string
    session: Session.Info
    messageID: string
    fire: EventJobFire
    signal: AbortSignal
  }) {
    return admitEventSessionWake(input.session, input.fire, (missionAdmission) =>
      resumeAdmittedEventWake(input, missionAdmission),
    )
  }

  async function processFire(fireID: string, runtimeSignal: AbortSignal): Promise<void> {
    const s = state()
    // A delayed preflight from an earlier attempt must not inherit a new lease in this Instance.
    const ownerID = `event-fire-owner:${randomUUID()}`
    const claimed = claimFire(fireID, ownerID)
    if (!claimed) {
      scheduleLeaseRecovery(fireID)
      return
    }
    const leaseFence = createEventFireLeaseFence(claimed.id, ownerID)
    using inactivityFence = await createSchedulerExecutionInactivityFence({
      occurrence: `Event fire ${claimed.id}`,
      signals: [s.lifecycle.signal, runtimeSignal, leaseFence.signal],
      initialPhase: "claimed",
      configurationOwner: "project",
    })
    const signal = inactivityFence.signal
    const renewTimer = setInterval(() => {
      if (!leaseFence.renewOrAbort()) clearInterval(renewTimer)
    }, FIRE_LEASE_RENEW_MS)
    renewTimer.unref()
    let job: EventJob | undefined
    try {
      await afterEventFireClaimForTest?.({ fire: claimed, ownerID, signal })
      throwIfAborted(signal)
      const ownerDisposition = Database.use((db) =>
        schedulerProjectDisposition(db, {
          projectID: claimed.project_id,
          generation: claimed.project_generation,
        }),
      )
      if (ownerDisposition) {
        settleDisposition(claimed, ownerID, ownerDisposition, null)
        return
      }
      Database.use((db) => assertEventProjectOwner(db, claimed))
      inactivityFence.touch("wake reconciliation")
      const existingMessageID = findWakeMessageID(claimed)
      job = Database.use((db) => {
        const persisted = db
          .select()
          .from(EventJobTable)
          .where(
            and(eq(EventJobTable.id, claimed.event_job_revision_id), eq(EventJobTable.project_id, claimed.project_id)),
          )
          .get()
        return persisted ? projectEventJobForFireInTransaction(db, persisted, claimed) : undefined
      })
      inactivityFence.touch("job resolved")
      const missionDisposition = missionDispositionForEventFire(claimed)
      if (missionDisposition?.kind === "mission_closed") {
        settleDisposition(claimed, ownerID, "mission_closed", null, missionDisposition.closureEventID)
        return
      }
      if (claimed.causal_cycle) {
        settleDisposition(claimed, ownerID, "causal_cycle", "Event causation cycle")
        return
      }
      if (Database.use((db) => Session.deletedInTransaction(db, claimed.target_session_id))) {
        settleDisposition(claimed, ownerID, "target_deleted", null)
        return
      }
      await Bus.withCausation({ source: "scheduler.event", occurrenceID: claimed.id }, async () => {
        if (existingMessageID) {
          const session = await Session.get(claimed.target_session_id)
          await beforeSessionWakeForTest?.({ fire: claimed, ownerID, signal })
          throwIfAborted(signal)
          await resumeEventWake({ session, messageID: existingMessageID, fire: claimed, ownerID, signal })
          throwIfAborted(signal)
          settleSuccess(claimed, job, ownerID, claimed.target_session_id, existingMessageID)
          return
        }
        if (!job || !job.enabled) {
          settleDisposition(claimed, ownerID, "job_disabled", "Event Job is no longer enabled")
          return
        }
        if (!definitions.ready(job, Date.now())) {
          settleDisposition(claimed, ownerID, "cooldown", "Event Job cooldown has not elapsed")
          return
        }

        const activeJob = job
        inactivityFence.touch("wake dispatch")
        const result = await (wakeExecutorForTest ?? executeWake)({ fire: claimed, job: activeJob, ownerID, signal })
        throwIfAborted(signal)
        inactivityFence.touch("durable success settlement")
        settleSuccess(claimed, activeJob, ownerID, result.sessionID, result.messageID)
      })
    } catch (error) {
      try {
        const missionAdmissionRejected =
          MissionExecutionWakeClosedError.isInstance(error) ||
          MissionExecutionWakeNotOpenedError.isInstance(error) ||
          MissionSchedulerOccurrenceClosedError.isInstance(error)
        const ownerDisposition = Database.use((db) =>
          schedulerProjectDisposition(db, {
            projectID: claimed.project_id,
            generation: claimed.project_generation,
          }),
        )
        if (ownerDisposition && !leaseFence.lost) {
          settleDisposition(claimed, ownerID, ownerDisposition, null)
        } else if (missionAdmissionRejected && !leaseFence.lost) {
          const disposition = missionDispositionForEventFire(claimed)
          if (disposition?.kind !== "mission_closed") throw error
          settleDisposition(claimed, ownerID, "mission_closed", null, disposition.closureEventID)
        } else if (
          !leaseFence.lost &&
          Database.use((db) => Session.deletedInTransaction(db, claimed.target_session_id))
        ) {
          settleDisposition(claimed, ownerID, "target_deleted", null)
        } else if (leaseFence.lost) {
          scheduleLeaseRecovery(claimed.id)
        } else if (s.lifecycle.signal.aborted || runtimeSignal.aborted) {
          deferFire(claimed, ownerID, error)
        } else {
          scheduleRetry(claimed, ownerID, error)
        }
      } catch (settlementError) {
        log.error("event fire failure settlement failed", {
          fireID: claimed.id,
          jobID: claimed.event_job_id,
          error: errorMessage(error),
          settlementError: errorMessage(settlementError),
        })
      }
    } finally {
      clearInterval(renewTimer)
      // Every nonterminal claim exit retains a same-identity recovery owner.
      // Terminal rows make this a no-op. A retry_wait receipt now ends its own
      // lease, so its recovery schedule is the receipt's `retry_at`; a
      // deferred or lost claim still rides the current owner's lease.
      scheduleLeaseRecovery(claimed.id)
    }
  }

  function scheduleLeaseRecovery(fireID: string): void {
    const s = state()
    if (s.lifecycle.signal.aborted || s.recoveryTimers.has(fireID)) return
    let row: { status: EventJobFire["status"]; lease: number } | undefined
    try {
      row = Database.use((db) => {
        const persisted = db
          .select({
            fire: EventJobFireTable,
            projectID: EventJobTable.project_id,
            definitionID: EventJobTable.definition_id,
          })
          .from(EventJobFireTable)
          .innerJoin(EventJobTable, eq(EventJobTable.id, EventJobFireTable.event_job_revision_id))
          .where(eq(EventJobFireTable.id, fireID))
          .get()
        if (!persisted) return undefined
        const now = Date.now()
        const head = currentEventFireHeadForDefinitionInTransaction(db, {
          projectID: persisted.projectID,
          definitionID: persisted.definitionID,
          now,
        })
        if (!head || head.fire.id !== persisted.fire.id) return undefined
        // Only the current head has an in-memory recovery timer. Remote
        // completion may advance it before its lease expires; retry deadlines
        // remain owned by their immutable receipt.
        const deadline =
          head.status === "running"
            ? Math.min(head.leaseUntil, now + FIRE_RUNNING_HEAD_POLL_MS)
            : (head.retryAt ?? head.leaseUntil)
        return {
          status: head.status,
          lease: deadline,
        }
      })
    } catch (error) {
      log.warn("event fire recovery metadata read failed", { fireID, error: errorMessage(error) })
      scheduleRecoveryControlRetry(s, fireID)
      return
    }
    if (!row || (row.status !== "pending" && row.status !== "running" && row.status !== "retry_wait")) return
    const timer = setTimeout(
      () => {
        s.recoveryTimers.delete(fireID)
        try {
          // Recovery owns the definition frontier, not the Fire that happened
          // to seed this timer. A remote owner may have terminalized that Fire
          // and crashed before its process-local FIFO handoff; rereading here
          // transfers recovery to the durable successor.
          runRecoveryOperation(s, recoverProjectFires)
        } catch (error) {
          if (error instanceof RuntimeExecutionAdmissionClosedError && error.kind === "scheduler_event_fire") {
            log.info("event fire recovery deferred while runtime admission is closed", { fireID })
            return
          }
          log.error("event fire recovery enqueue failed", { fireID, error: errorMessage(error) })
          scheduleRecoveryControlRetry(s, fireID)
        }
      },
      // A row with no deadline of its own was refused by something else —
      // usually a head-of-queue fire running in another runtime — and this
      // timer is the only thing that will ask the definition frontier again.
      // Re-asking immediately is
      // a poll for the whole of that other attempt, so every refused claim
      // backs off. The head-of-queue handoff inside this runtime does not come
      // through here; completion requests durable head discovery directly.
      Math.min(2_147_483_647, Math.max(FIRE_RECOVERY_MIN_DELAY_MS, row.lease - Date.now() + 1)),
    )
    timer.unref?.()
    s.recoveryTimers.set(fireID, timer)
  }

  function scheduleRecoveryControlRetry(s: ReturnType<typeof state>, fireID: string): void {
    if (s.lifecycle.signal.aborted || s.recoveryTimers.has(fireID)) return
    const timer = setTimeout(() => {
      s.recoveryTimers.delete(fireID)
      runRecoveryOperation(s, () => scheduleLeaseRecovery(fireID))
    }, 250)
    timer.unref?.()
    s.recoveryTimers.set(fireID, timer)
  }

  function runRecoveryOperation(s: ReturnType<typeof state>, recover: () => void): void {
    if (s.lifecycle.signal.aborted) return
    let operation!: Promise<void>
    operation = Database.runOutsideContext(() =>
      reenterActiveInstance({
        directory: s.directory,
        signal: s.lifecycle.signal,
        fn: () => {
          if (state() === s && !s.lifecycle.signal.aborted) recover()
        },
      }),
    )
      .catch((error) => {
        if (s.lifecycle.signal.aborted) return
        log.error("event recovery operation failed", { directory: s.directory, error: errorMessage(error) })
      })
      .finally(() => s.recoveryOperations.delete(operation))
    s.recoveryOperations.add(operation)
  }

  function createEventFireLeaseFence(
    fireID: string,
    ownerID: string,
    renewLease: (fireID: string, ownerID: string) => boolean = renewFireLease,
  ) {
    const controller = new AbortController()
    let lost = false
    const lose = (cause: unknown) => {
      if (lost) return
      lost = true
      const reason = cause instanceof Error ? cause : new Error(String(cause))
      controller.abort(reason)
      log.warn("event fire lease fence lost", { fireID, ownerID, error: reason.message })
    }
    return {
      signal: controller.signal,
      get lost() {
        return lost
      },
      renewOrAbort(): boolean {
        try {
          if (renewLease(fireID, ownerID)) return true
          lose(new Error(`Event fire ${fireID} lease owner changed`))
        } catch (error) {
          lose(error)
        }
        return false
      },
    }
  }

  async function executeWake(input: {
    fire: EventJobFire
    job: EventJob
    ownerID: string
    signal: AbortSignal
  }): Promise<{ sessionID: string; messageID: string }> {
    throwIfAborted(input.signal)
    Database.use((db) => assertEventProjectOwner(db, input.fire))
    const target = Database.use((db) =>
      db
        .select({ directory: SessionTable.directory })
        .from(SessionTable)
        .where(eq(SessionTable.id, input.fire.target_session_id))
        .get(),
    )
    if (target)
      await Session.assertLineageInProject({
        sessionID: input.fire.target_session_id,
        projectID: input.fire.project_id,
      })
    // Event definitions name a Project or an existing Session. Their source
    // publication's ambient working directory is not another target identity.
    const directory = target?.directory ?? Project.get(input.fire.project_id)!.worktree
    if (Filesystem.resolve(Instance.directory) !== Filesystem.resolve(directory)) {
      return runWithInitializedIndependentProject({ directory, signal: input.signal, fn: () => executeWake(input) })
    }
    if (input.fire.creates_session) {
      const existing = Database.use((db) =>
        db
          .select({ id: SessionTable.id })
          .from(SessionTable)
          .where(eq(SessionTable.id, input.fire.target_session_id))
          .get(),
      )
      if (!existing) {
        await createRightSidebarConversationSession("work", {
          id: input.fire.target_session_id,
          title: input.job.name,
          commitInTransaction: (db, session) =>
            assertEventWakeOwnerInTransaction(db, {
              fireID: input.fire.id,
              ownerID: input.ownerID,
              sessionID: session.id,
            }),
        })
      }
    }
    throwIfAborted(input.signal)
    const messageID = deterministicEventWakeID("msg", input.fire.id)
    const textPartID = deterministicEventWakeID("prt", input.fire.id)
    await beforeSessionWakeForTest?.({ fire: input.fire, ownerID: input.ownerID, signal: input.signal })
    throwIfAborted(input.signal)
    const session = await Session.get(input.fire.target_session_id)
    const receipt = await admitEventSessionWake(session, input.fire, (missionAdmission) => {
      return requireSessionWake().wakeWithReceipt({
        sessionID: input.fire.target_session_id,
        messageID,
        textPartID,
        signal: input.signal,
        prompt: input.job.prompt,
        author: "orchestrator",
        agent: input.job.agent === "default" ? undefined : input.job.agent,
        reason: {
          source: "scheduler.event",
          jobID: input.job.id,
          jobName: input.job.name,
          fireID: input.fire.id,
          eventType: input.fire.event_type,
          oneShot: input.job.one_shot,
        },
        commitBundle: (message, parts) => {
          if (message.id !== messageID || !parts.some((part) => part.id === textPartID)) {
            throw new Error(`Event fire ${input.fire.id} wake materialized identities outside its durable authority`)
          }
          Database.use(db => assertEventWakeOwnerInTransaction(db, {
            fireID: input.fire.id,
            ownerID: input.ownerID,
            sessionID: message.sessionID,
          }))
        },
        preflightBundle: missionAdmission?.preflightBundle,
        ownerPreflight: (db) => {
          assertEventWakeOwnerInTransaction(db, { fireID: input.fire.id, ownerID: input.ownerID, sessionID: session.id })
          missionAdmission?.ownerPreflight?.(db)
        },
        ownerLifecycle: missionAdmission?.ownerLifecycle,
      }).catch(async (error) => {
        // Only a lost persistence response can be reconciled in this attempt.
        // Activation failures must return to the durable retry owner.
        throwIfAborted(input.signal)
        if (findWakeMessageID(input.fire) !== messageID) throw error
        const resumed = await resumeAdmittedEventWake(
          { session, messageID, fire: input.fire, ownerID: input.ownerID, signal: input.signal },
          missionAdmission,
        )
        return { sessionID: session.id, messageID, ...resumed }
      })
    })
    const sessionID = receipt.sessionID
    const persistedMessageID = findWakeMessageID(input.fire)
    if (persistedMessageID !== messageID) {
      throw new Error(`Event fire ${input.fire.id} wake returned outside its deterministic Message identity`)
    }
    return { sessionID, messageID: persistedMessageID }
  }

  function throwIfAborted(signal: AbortSignal): void {
    if (!signal.aborted) return
    throw signal.reason instanceof Error ? signal.reason : new Error("Event fire execution aborted")
  }

  function requireSessionWake(): EventSessionWakePort {
    const sessionWake = state().sessionWake
    if (!sessionWake) throw new Error("EventService has no configured Session wake owner")
    return sessionWake
  }

  async function waitForIdle(): Promise<void> {
    const s = state()
    while (s.recoveryOperations.size > 0 || s.discovery || s.running.size > 0) {
      await Promise.allSettled([
        ...s.recoveryOperations,
        ...s.running.values(),
        ...(s.discovery ? [s.discovery] : []),
      ])
    }
  }

  export const TestHooks = {
    installOccurrenceAcceptedHook(hook: NonNullable<typeof occurrenceAcceptedHookForTest>): Disposable {
      if (occurrenceAcceptedHookForTest) throw new Error("Event occurrence acceptance hook is already installed")
      occurrenceAcceptedHookForTest = hook
      return {
        [Symbol.dispose]() {
          occurrenceAcceptedHookForTest = undefined
        },
      }
    },
    installAfterExecutionPermit(hook: (cancel: (reason: unknown) => void) => void | Promise<void>): Disposable {
      if (afterExecutionPermitForTest) throw new Error("Event post-permit test hook is already installed")
      afterExecutionPermitForTest = hook
      return {
        [Symbol.dispose]() {
          if (afterExecutionPermitForTest === hook) afterExecutionPermitForTest = undefined
        },
      }
    },
    installExecutionCapacity(limit: number): Disposable {
      if (executionCapacityForTest !== undefined) throw new Error("Event execution capacity test override is installed")
      executionCapacityForTest = limit
      executionPermits.resize(limit)
      return {
        [Symbol.dispose]() {
          executionCapacityForTest = undefined
        },
      }
    },
    installBeforeProcessRollbackRecovery(hook: () => void | Promise<void>): Disposable {
      if (beforeProcessRollbackRecoveryForTest) {
        throw new Error("Event fire rollback recovery test hook is already installed")
      }
      beforeProcessRollbackRecoveryForTest = hook
      return {
        [Symbol.dispose]() {
          if (beforeProcessRollbackRecoveryForTest === hook) beforeProcessRollbackRecoveryForTest = undefined
        },
      }
    },
    acceptEnvelope(event: EventEnvelope): Promise<void> {
      return accept(event)
    },
    installWakeExecutor(executor: EventWakeExecutor): Disposable {
      if (wakeExecutorForTest) throw new Error("EventService test wake executor is already installed")
      wakeExecutorForTest = executor
      return {
        [Symbol.dispose]() {
          if (wakeExecutorForTest === executor) wakeExecutorForTest = undefined
        },
      }
    },
    installFireAcceptedHook(hook: EventFireAcceptedHook): Disposable {
      if (fireAcceptedHookForTest) throw new Error("EventService fire-accepted test hook is already installed")
      fireAcceptedHookForTest = hook
      return {
        [Symbol.dispose]() {
          if (fireAcceptedHookForTest === hook) fireAcceptedHookForTest = undefined
        },
      }
    },
    installBeforeSessionWake(hook: BeforeSessionWakeHook): Disposable {
      if (beforeSessionWakeForTest) throw new Error("EventService before-session-wake test hook is already installed")
      beforeSessionWakeForTest = hook
      return {
        [Symbol.dispose]() {
          if (beforeSessionWakeForTest === hook) beforeSessionWakeForTest = undefined
        },
      }
    },
    installAfterEventFireClaim(hook: AfterEventFireClaimHook): Disposable {
      if (afterEventFireClaimForTest) throw new Error("EventService after-fire-claim test hook is already installed")
      afterEventFireClaimForTest = hook
      return {
        [Symbol.dispose]() {
          if (afterEventFireClaimForTest === hook) afterEventFireClaimForTest = undefined
        },
      }
    },
    failNextCreateFires(count = 1): Disposable {
      const previous = createFireFailuresForTest
      createFireFailuresForTest = count
      return {
        [Symbol.dispose]() {
          createFireFailuresForTest = previous
        },
      }
    },
    createLeaseFence: createEventFireLeaseFence,
    claimFire,
    recoverProjectFires,
    scheduleLeaseRecovery,
    recoveryTimerActive(fireID: string): boolean {
      return state().recoveryTimers.has(fireID)
    },
    messageID: (fireID: string) => deterministicEventWakeID("msg", fireID),
    waitForIdle,
    executionSnapshot() {
      return { ...executionPermits.snapshot, reservations: state().running.size, discovery: Boolean(state().discovery) }
    },
    fires(projectID: string): EventJobFire[] {
      return Database.use((db) =>
        db
          .select()
          .from(EventJobFireTable)
          .orderBy(EventJobFireTable.time_created, EventJobFireTable.id)
          .all()
          .map((row) => projectEventFireInTransaction(db, row, Date.now()))
          .filter((row) => row.project_id === projectID),
      )
    },
  }
}
