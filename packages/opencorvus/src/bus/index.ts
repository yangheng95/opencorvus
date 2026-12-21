import z from "zod"
import { awaitWithAbort } from "@/util/abort"
import { currentProjectDirectory } from "../project/instance-context"
import { BusEvent } from "./bus-event"
import { busRuntimeID, recordPeerChange } from "./peer-change"
import { DurableBusSubscriptionIdentityConflictError, GlobalBus } from "./global"
import { isBusTraceEnabled, traceBus } from "../util/debug-trace"
import { randomUUID } from "node:crypto"
import {
  RuntimeExecutionAdmissionClosedError,
  RuntimeExecutionSettlement,
  type RuntimeExecutionReservation,
} from "../runtime/execution-settlement"
import { Database, and, asc, eq, sql } from "../storage/db"
import {
  BusPublicationAttemptReceiptTable,
  BusPublicationDeliveryReceiptTable,
  BusPublicationDeliveryTable,
  BusPublicationOutboxTable,
  BusPublicationOwnerTable,
  BusPublicationPhaseReceiptTable,
} from "./bus.sql"
import { Instance, runAsInstanceActivity, runOutsideInstanceContext } from "../project/instance"
import { Identifier } from "@/id/id"
import { acquireControlLeaseInTransaction } from "@/engine/control-lease"
import { ProjectTable } from "../project/project.sql"
import { EventJobTable } from "../scheduler/event.sql"
import {
  type DurableRow,
  durableRow,
  publicationOwner,
  assertPublicationOwner,
  ownerVerifierID,
  preserveUnavailablePublication,
  durableAttemptReceipts,
  durableAttemptProjection,
  phaseSettled,
  unfinishedPublication,
} from "./outbox-facts"
import * as subscriptions from "./bus-subscriptions"
import * as deliveryPhases from "./bus-delivery-phases"
import * as durableTargets from "./bus-durable-targets"

const {
  log,
  publicationActivity,
  dispatchTo,
  subscriberScope,
  state,
  matchingSubscriptions,
  occurrenceID,
  causationContext,
  runtimeSubscriberPrefix,
} = subscriptions
type OwnedPublication = subscriptions.OwnedPublication
type Subscription = subscriptions.Subscription
type PublicationActivityState = subscriptions.PublicationActivityState
type WildcardSubscription = subscriptions.WildcardSubscription
const { deferredPhases, requiresControl } = deliveryPhases
const { durableOutboxExists, dispatchDurableTargets } = durableTargets

export namespace Bus {
  export type Envelope<Properties = unknown, Type extends string = string> = subscriptions.Envelope<Properties, Type>
  export type Causation = subscriptions.Causation
  export const withCausation = subscriptions.withCausation

  let subscriptionSequence = 0
  export type Publication = subscriptions.Publication

  type ProcessSettlementScope = {
    token: symbol
    owners: Map<string, OwnedPublication>
  }

  let processSettlementGate: ProcessSettlementScope | undefined

  export const InstanceDisposed = subscriptions.InstanceDisposed

  export const configureDelivery = deliveryPhases.configureDelivery

  const ownedPublicationOwners = new Map<string, OwnedPublication>()
  let automaticDrainSuppressedForTest = false

  function observePublishPromise<T extends Promise<unknown>>(promise: T, type: string): T {
    void promise.catch((err) => {
      log.warn("publish failed", { type, error: err instanceof Error ? err.message : String(err) })
    })
    return promise
  }

  function publishPrepared(
    payload: Envelope,
    directory: string,
    subscriptions: Map<string, Subscription[]>,
    ownerSignal?: AbortSignal,
  ): Publication {
    let result: Promise<void>
    let reservation: RuntimeExecutionReservation | undefined
    let removeOwnerAbort: () => void = () => {}
    try {
      reservation = RuntimeExecutionSettlement.reserve(
        "protocol_publication",
        `${payload.type}:${payload.occurrenceID}`,
      )
      if (ownerSignal) {
        const cancel = () => reservation?.cancel(ownerSignal.reason)
        if (ownerSignal.aborted) cancel()
        else {
          ownerSignal.addEventListener("abort", cancel, { once: true })
          removeOwnerAbort = () => ownerSignal.removeEventListener("abort", cancel)
          reservation.onCancel(removeOwnerAbort)
        }
      }
      const delivery = executePublication(payload, directory, subscriptions, reservation.signal)
      reservation.settleWith(delivery)
      result = awaitWithAbort(delivery, reservation.signal)
    } catch (error) {
      reservation?.settle()
      result = Promise.reject(error)
    }
    void result.finally(removeOwnerAbort).catch(() => undefined)
    const observed = observePublishPromise(result, payload.type) as Publication
    Object.defineProperties(observed, {
      occurrenceID: { value: payload.occurrenceID, enumerable: true },
      retry: {
        value: () => retryPrepared(payload, directory),
        enumerable: false,
      },
    })
    return observed
  }

  function recordEnvelope(event: Envelope): Envelope<Record<string, unknown>> {
    if (!event.properties || typeof event.properties !== "object" || Array.isArray(event.properties)) {
      throw new TypeError("Bus event properties must be a record: " + event.type)
    }
    return event as Envelope<Record<string, unknown>>
  }

  async function executePublication(
    payload: Envelope,
    directory: string,
    subscriptions: Map<string, Subscription[]>,
    signal: AbortSignal,
  ): Promise<void> {
    signal.throwIfAborted()
    const activity: PublicationActivityState = {
      executionID: randomUUID(),
      occurrenceID: payload.occurrenceID,
      type: payload.type,
      phase: "local",
      pending: new Map(),
      aborted: false,
    }
    publicationActivity.set(activity.executionID, activity)
    const observeAbort = () => {
      activity.aborted = true
      activity.abortReason = String(signal.reason)
      log.warn("publication owner aborted while delivery remained active", {
        occurrenceID: payload.occurrenceID,
        type: payload.type,
        phase: activity.phase,
        pendingLocal: [...activity.pending.values()],
        pendingGlobal: GlobalBus.deliveryActivitySnapshot(payload.occurrenceID),
        reason: activity.abortReason,
      })
    }
    signal.addEventListener("abort", observeAbort, { once: true })
    const deliveryPayload = { ...payload } as Envelope
    Object.defineProperty(deliveryPayload, "signal", { value: signal, enumerable: false })
    const failures: unknown[] = []
    try {
      try {
        await dispatchTo(subscriptions, deliveryPayload, activity)
      } catch (error) {
        failures.push(error)
      }
      if (signal.aborted) throw signal.reason
      activity.phase = "global"
      try {
        await subscriberScope.provide(signal,
          () => GlobalBus.emitAndWait("event", { directory, payload: recordEnvelope(deliveryPayload) }))
      } catch (error) {
        failures.push(error)
      }
      if (signal.aborted) throw signal.reason
      if (failures.length === 1) throw failures[0]
      if (failures.length > 1) throw new AggregateError(failures, `Bus publication failed for ${payload.type}`)
    } finally {
      signal.removeEventListener("abort", observeAbort)
      publicationActivity.delete(activity.executionID)
    }
  }

  export function publicationActivitySnapshot() {
    return [...publicationActivity.values()]
      .map((activity) => ({
        execution_id: activity.executionID,
        occurrence_id: activity.occurrenceID,
        type: activity.type,
        phase: activity.phase,
        aborted: activity.aborted,
        abort_reason: activity.abortReason,
        pending_local: [...activity.pending.values()].sort((left, right) => left.id.localeCompare(right.id)),
        pending_global: GlobalBus.deliveryActivitySnapshot(activity.occurrenceID),
      }))
      .sort(
        (left, right) =>
          left.occurrence_id.localeCompare(right.occurrence_id) || left.execution_id.localeCompare(right.execution_id),
      )
  }

  function retryPrepared(payload: Envelope, directory: string): Publication {
    let reservation: RuntimeExecutionReservation | undefined
    let operation: Promise<void>
    try {
      reservation = RuntimeExecutionSettlement.reserve(
        "protocol_publication",
        `${payload.type}:${payload.occurrenceID}:retry`,
      )
      operation = (async () => {
        const { runWithInitializedIndependentProject } = await import("../project/independent-project-execution")
        await runWithInitializedIndependentProject({
          directory,
          signal: reservation!.signal,
          fn: () => executePublication(payload, directory, state().subscriptions, reservation!.signal),
        })
      })()
      reservation.settleWith(operation)
      operation = awaitWithAbort(operation, reservation.signal)
    } catch (error) {
      reservation?.settle()
      operation = Promise.reject(error)
    }
    const observed = observePublishPromise(operation, payload.type) as Publication
    Object.defineProperties(observed, {
      occurrenceID: { value: payload.occurrenceID, enumerable: true },
      retry: { value: () => retryPrepared(payload, directory), enumerable: false },
    })
    return observed
  }

  function scheduleOwnedPublicationRetry(entry: OwnedPublication) {
    if (processSettlementGate) {
      processSettlementGate.owners.set(entry.occurrenceID, entry)
      cancelOwnedPublicationRetry(entry)
      return
    }
    if (entry.retryTimer) return
    const retryEpoch = ++entry.retryEpoch
    let retryAt = Date.now() + 250
    try {
      retryAt = durableAttemptProjection(entry.occurrenceID)?.retry_at ?? retryAt
    } catch (error) {
      entry.error = error
      log.warn("durable Bus retry schedule metadata read failed", {
        occurrenceID: entry.occurrenceID,
        error: error instanceof Error ? error.message : String(error),
      })
    }
    entry.retryTimer = setTimeout(
      () => {
        Database.runOutsideContext(() =>
          runOutsideInstanceContext(() => {
            if (entry.retryEpoch !== retryEpoch || ownedPublicationOwners.get(entry.occurrenceID) !== entry) return
            entry.retryTimer = undefined
            if (entry.pending || entry.error === undefined) return
            try {
              if (!durableOutboxExists(entry.occurrenceID)) {
                ownedPublicationOwners.delete(entry.occurrenceID)
                return
              }
              trackOwnedPublication(entry, executeDurableOccurrence(entry.occurrenceID))
            } catch (error) {
              entry.error = error
              scheduleOwnedPublicationRetry(entry)
            }
          }),
        )
      },
      Math.min(2_147_483_647, Math.max(0, retryAt - Date.now())),
    )
    entry.retryTimer.unref()
  }

  function recordDurablePublicationFailure(entry: OwnedPublication, error: unknown): void {
    if (!durableOutboxExists(entry.occurrenceID)) return
    const attempt = durableAttemptReceipts(entry.occurrenceID).length + 1
    const exponential = Math.min(30_000, 250 * 2 ** Math.min(16, attempt - 1))
    let jitterHash = attempt >>> 0
    for (let index = 0; index < entry.occurrenceID.length; index += 1) {
      jitterHash = Math.imul(jitterHash ^ entry.occurrenceID.charCodeAt(index), 16_777_619) >>> 0
    }
    const jitter = Math.floor((exponential * (jitterHash % 25)) / 100)
    const now = Date.now()
    Database.use((db) =>
      db
        .insert(BusPublicationAttemptReceiptTable)
        .values({
          id: Identifier.ascending("call"),
          occurrence_id: entry.occurrenceID,
          error: error instanceof Error ? error.message : String(error),
          retry_at: now + exponential + jitter,
          time_created: now,
        })
        .run(),
    )
  }

  function cancelOwnedPublicationRetry(entry: OwnedPublication) {
    entry.retryEpoch += 1
    if (entry.retryTimer) clearTimeout(entry.retryTimer)
    entry.retryTimer = undefined
  }

  function trackOwnedPublication(entry: OwnedPublication, publication: Publication) {
    entry.current = publication
    entry.error = undefined
    let pending!: Promise<void>
    pending = publication
      .then(
        () => {
          if (ownedPublicationOwners.get(publication.occurrenceID) === entry) {
            cancelOwnedPublicationRetry(entry)
            ownedPublicationOwners.delete(publication.occurrenceID)
          }
        },
        (error) => {
          entry.error = error
          if (error instanceof RuntimeExecutionAdmissionClosedError && error.kind === "protocol_publication") {
            cancelOwnedPublicationRetry(entry)
            return
          }
          try {
            recordDurablePublicationFailure(entry, error)
          } catch (metadataError) {
            log.warn("durable Bus retry metadata write failed", {
              occurrenceID: entry.occurrenceID,
              error: metadataError instanceof Error ? metadataError.message : String(metadataError),
            })
          }
          scheduleOwnedPublicationRetry(entry)
        },
      )
      .finally(() => {
        if (entry.pending === pending) entry.pending = undefined
      })
    entry.pending = pending
  }

  RuntimeExecutionSettlement.onAdmissionReopened("protocol_publication", () => {
    if (processSettlementGate) return
    for (const entry of ownedPublicationOwners.values()) {
      if (entry.pending || entry.error === undefined) continue
      cancelOwnedPublicationRetry(entry)
      Database.runOutsideContext(() =>
        runOutsideInstanceContext(() => {
          if (!durableOutboxExists(entry.occurrenceID)) {
            ownedPublicationOwners.delete(entry.occurrenceID)
            return
          }
          scheduleOwnedPublicationRetry(entry)
        }),
      )
    }
  })

  export type ProcessSettlementGate = Disposable & {
    commit(): void
    rollback(): () => Promise<void>
  }

  export function acquireProcessSettlementGate(): ProcessSettlementGate {
    if (processSettlementGate) throw new Error("Bus process settlement is already in progress")
    const scope: ProcessSettlementScope = { token: Symbol("bus-process-settlement"), owners: new Map() }
    for (const entry of ownedPublicationOwners.values()) {
      if (!durableOutboxExists(entry.occurrenceID)) continue
      scope.owners.set(entry.occurrenceID, entry)
      cancelOwnedPublicationRetry(entry)
    }
    processSettlementGate = scope
    let decision: "pending" | "commit" | "rollback" = "pending"
    let disposed = false
    let rollbackCompleted = false
    let rollbackOperation: Promise<void> | undefined
    return {
      commit() {
        if (decision === "rollback") throw new Error("Bus process settlement rollback is already authoritative")
        decision = "commit"
      },
      rollback() {
        if (decision === "commit") throw new Error("Bus process settlement commit is already authoritative")
        decision = "rollback"
        return async () => {
          if (!disposed) throw new Error("Bus rollback can resume only after all runtime admission gates reopen")
          if (rollbackCompleted) return
          if (rollbackOperation) return await rollbackOperation
          rollbackOperation = (async () => {
            const failures: unknown[] = []
            for (const [occurrenceID, captured] of scope.owners) {
              try {
                if (!durableOutboxExists(occurrenceID)) {
                  if (ownedPublicationOwners.get(occurrenceID) === captured) {
                    ownedPublicationOwners.delete(occurrenceID)
                  }
                  continue
                }
                let entry = ownedPublicationOwners.get(occurrenceID)
                let publication: Publication
                if (entry?.pending) {
                  publication = entry.current
                } else {
                  publication = executeDurableOccurrence(occurrenceID)
                  entry = entry ?? {
                    occurrenceID,
                    directory: captured.directory,
                    current: publication,
                    retryEpoch: 0,
                  }
                  ownedPublicationOwners.set(occurrenceID, entry)
                  trackOwnedPublication(entry, publication)
                }
                await publication
              } catch (error) {
                failures.push(error)
              }
            }
            if (failures.length > 0) {
              throw new AggregateError(failures, "Failed to resume Bus publications after runtime rollback")
            }
          })()
          try {
            await rollbackOperation
            rollbackCompleted = true
          } finally {
            rollbackOperation = undefined
          }
        }
      },
      [Symbol.dispose]() {
        if (processSettlementGate?.token !== scope.token) return
        if (decision === "pending") {
          throw new Error("Bus process settlement gate requires an explicit commit or rollback decision")
        }
        const failures: unknown[] = []
        if (decision === "commit") {
          for (const [occurrenceID, captured] of scope.owners) {
            cancelOwnedPublicationRetry(captured)
            if (captured.pending) {
              failures.push(new Error(`Bus publication ${occurrenceID} is still physically running at commit`))
              continue
            }
            if (ownedPublicationOwners.get(occurrenceID) === captured) {
              ownedPublicationOwners.delete(occurrenceID)
            }
          }
        }
        processSettlementGate = undefined
        disposed = true
        if (failures.length > 0) throw new AggregateError(failures, "Bus process settlement commit failed")
      },
    }
  }
  function acquireDeliveryLease(db: Database.TxOrDb, deliveryID: string, ownerID: string) {
    return acquireControlLeaseInTransaction(db, {
      target: "bus_delivery",
      targetID: deliveryID,
      ownerOccurrenceID: ownerID,
      now: Date.now(),
      leaseMilliseconds: 30_000,
    })
  }

  async function executeDurableRow(row: DurableRow, signal: AbortSignal) {
    const owner = Database.use((db) => publicationOwner(db, row))
    if (owner.kind !== "bound") {
      await preserveUnavailablePublication(row, owner.kind)
      return
    }
    Database.use((db) => assertPublicationOwner(db, row))
    const deferred = deferredPhases(row)
    const payload: Envelope = {
      occurrenceID: row.occurrence_id,
      type: row.event_type,
      properties: row.properties,
      ...(row.causation ? { causation: row.causation as Causation } : {}),
    }
    Object.defineProperty(payload, "signal", { value: signal, enumerable: false })
    const failures: unknown[] = []
    await Promise.all(
      (["exact", "wildcard"] as const).map(async (phase) => {
        if (phaseSettled(row, phase)) return
        try {
          const key = phase === "exact" ? payload.type : "*"
          const targets = matchingSubscriptions(state().subscriptions, key, payload.type).map((sub) => ({
            id: sub.id,
            durable: sub.durable,
            effectContract: sub.effectContract,
            settleFailure: !sub.durable,
            deliver: () => sub.callback(payload),
            ...(sub.transaction ? { transaction: (db: Database.TxOrDb) => sub.transaction!(payload, db) } : {}),
          }))
          // A base subscriber can still consume the live projection. Its
          // delivery receipt never closes an unmounted business phase.
          if (targets.length || !deferred.has(phase)) {
            await dispatchDurableTargets(acquireDeliveryLease, row, payload, phase, targets, deferred.has(phase))
          }
        } catch (error) {
          failures.push(error)
        }
      }),
    )
    if (!deferred.has("global") && !phaseSettled(row, "global")) {
      try {
        const targets = GlobalBus.deliveryTargets("event", { directory: row.directory, payload: recordEnvelope(payload) }).map((target) => ({
          id: target.id,
          durable: target.durable,
          effectContract: target.effectContract,
          settleFailure: !target.durable,
          deliver: target.deliver,
        }))
        await dispatchDurableTargets(acquireDeliveryLease, row, payload, "global", targets)
      } catch (error) {
        failures.push(error)
      }
    }
    if (!(["exact", "wildcard", "global"] as const).every((phase) => deferred.has(phase) || phaseSettled(row, phase))) {
      failures.push(new Error(`Durable Bus publication ${row.occurrence_id} has unresolved phases`))
    }
    if (failures.length === 1) throw failures[0]
    if (failures.length > 1) throw new AggregateError(failures, `Durable Bus publication failed for ${row.event_type}`)
  }

  function executeDurableOccurrence(id: string): Publication {
    const row = durableRow(id)
    if (!row) {
      const complete = Promise.resolve() as Publication
      Object.defineProperties(complete, {
        occurrenceID: { value: id, enumerable: true },
        retry: { value: () => retryDurableOccurrence(id), enumerable: false },
      })
      return complete
    }
    let reservation: RuntimeExecutionReservation | undefined
    let operation: Promise<void>
    try {
      reservation = RuntimeExecutionSettlement.reserve("protocol_publication", `${row.event_type}:${id}:outbox`)
      const owner = Database.use((db) => publicationOwner(db, row))
      operation = (["exact", "wildcard", "global"] as const).every((phase) => phaseSettled(row, phase))
        ? Promise.resolve()
        : owner.kind !== "bound"
          ? preserveUnavailablePublication(row, owner.kind)
          : Instance.current()?.project.id === row.project_id &&
              Instance.current()?.projectGeneration === owner.generation
            ? runAsInstanceActivity(() => executeDurableRow(row, reservation!.signal))
            : (async () => {
                const resumedActive = await Instance.tryProvideActive({
                  directory: owner.directory,
                  fn: async () => {
                    await executeDurableRow(row, reservation!.signal)
                    return true
                  },
                })
                if (resumedActive) return
                const { runWithInitializedIndependentProject } = await import("../project/independent-project-execution")
                await runWithInitializedIndependentProject({
                  directory: owner.directory,
                  signal: reservation!.signal,
                  fn: () => executeDurableRow(row, reservation!.signal),
                })
              })()
      reservation.settleWith(operation)
    } catch (error) {
      reservation?.settle()
      operation = Promise.reject(error)
    }
    const publication = observePublishPromise(operation, row.event_type) as Publication
    Object.defineProperties(publication, {
      occurrenceID: { value: id, enumerable: true },
      retry: { value: () => retryDurableOccurrence(id), enumerable: false },
    })
    return publication
  }

  function retryDurableOccurrence(id: string): Publication {
    const existing = ownedPublicationOwners.get(id)
    if (existing?.pending) return existing.current
    if (existing) cancelOwnedPublicationRetry(existing)
    const publication = executeDurableOccurrence(id)
    const row = durableRow(id)
    if (!row && !existing) return publication
    const entry =
      existing ??
      ({
        occurrenceID: id,
        directory: row!.directory,
        current: publication,
        retryEpoch: 0,
      } satisfies OwnedPublication)
    ownedPublicationOwners.set(id, entry)
    trackOwnedPublication(entry, publication)
    return publication
  }

  function dormantDurablePublication(id: string): Publication {
    const publication = Promise.resolve() as Publication
    Object.defineProperties(publication, {
      occurrenceID: { value: id, enumerable: true },
      retry: { value: () => retryDurableOccurrence(id), enumerable: false },
    })
    return publication
  }

  export function resumeDurablePublications(directory?: string): Promise<void> {
    const table = BusPublicationOutboxTable
    const scope = directory ? eq(table.directory, directory) : eq(table.project_id, Instance.project.id)
    return runAsInstanceActivity(async () => {
      let cursor: string | undefined
      const window = 8
      for (;;) {
        const rows: { id: string }[] = Database.use(db => db.select({ id: table.occurrence_id }).from(table)
          .where(and(scope, unfinishedPublication(db), cursor ? sql`${table.occurrence_id} > ${cursor}` : undefined))
          .orderBy(asc(table.occurrence_id)).limit(window).all())
        if (!rows.length) return
        await Promise.all(rows.map(resumeOccurrence))
        cursor = rows.at(-1)!.id
        if (rows.length < window) return
      }
    })
  }

  function resumeOccurrence(row: { id: string }) {
    const authority = durableRow(row.id)
    if (!authority || (["exact", "wildcard", "global"] as const).every((phase) => phaseSettled(authority, phase)))
      return
    const existing = ownedPublicationOwners.get(row.id)
    // An existing owner may itself be waiting for this Project bootstrap.
    if (existing?.pending) return
    const retry = durableAttemptProjection(row.id)
    if (retry && retry.retry_at > Date.now()) {
      const entry =
        existing ??
        ({
          occurrenceID: row.id,
          directory: authority.directory,
          current: dormantDurablePublication(row.id),
          retryEpoch: 0,
        } satisfies OwnedPublication)
      entry.error = new Error(retry.error)
      ownedPublicationOwners.set(row.id, entry)
      scheduleOwnedPublicationRetry(entry)
      return
    }
    const publication = executeDurableOccurrence(row.id)
    const entry =
      existing ??
      ({
        occurrenceID: row.id,
        directory: authority.directory,
        current: publication,
        retryEpoch: 0,
      } satisfies OwnedPublication)
    ownedPublicationOwners.set(row.id, entry)
    trackOwnedPublication(entry, publication)
    return entry.pending
  }

  // Only transaction-owned, explicitly rebuildable projections can be live.
  // Freeze the transient recipients in the writer snapshot so that a later
  // scheduler definition cannot consume this change during post-commit drain.
  function localProjection(db: Database.TxOrDb, projectID: string, payload: Envelope) {
    if (GlobalBus.hasDurableTargets() || (!state().features.taskControlPlane && requiresControl(payload.type))) return
    const recipients = new Map<string, Subscription[]>()
    let definitionsChecked = false
    for (const key of [payload.type, "*"]) {
      const local: Subscription[] = []
      for (const sub of matchingSubscriptions(state().subscriptions, key, payload.type)) {
        if (!sub.durable) {
          local.push(sub)
          continue
        }
        if (!sub.requiresProjection || sub.requiresProjection(payload)) return
        definitionsChecked = true
      }
      recipients.set(key, local)
    }
    // Identity-only and bootstrap writers may run before the scheduler has
    // attached. Only its live matcher can rule out a stored definition.
    if (!definitionsChecked && db.select({ id: EventJobTable.id }).from(EventJobTable)
      .where(eq(EventJobTable.project_id, projectID)).limit(1).get()) return
    return recipients
  }

  function publishForProjectInTransaction<Definition extends BusEvent.Definition>(
    def: Definition,
    properties: z.output<Definition["properties"]>,
    owner: { projectID: string; directory: string },
    operation: string,
    exactOccurrenceID?: string,
    drainAfterCommit = true,
    allowProjection = false,
  ): Publication {
    assertSubscriberActive()
    Database.requireActiveTransaction(operation)
    const id = exactOccurrenceID ?? occurrenceID()
    const parsed = BusEvent.parseProperties(def, properties)
    const causation = causationContext.tryUse()
    const projection = def.projection?.(parsed)
    let retry = () => retryDurableOccurrence(id)
    const accepted = Promise.resolve() as Publication
    Object.defineProperties(accepted, {
      occurrenceID: { value: id, enumerable: true },
      retry: { value: () => retry(), enumerable: false },
    })
    const now = Date.now()
    const inserted = Database.use((db) => {
      const project = db
        .select({ generation: ProjectTable.generation })
        .from(ProjectTable)
        .where(eq(ProjectTable.id, owner.projectID))
        .get()
      if (!project) throw new Error(`Durable Bus source Project ${owner.projectID} has no current generation`)
      const current = Instance.current()
      if (current?.project.id === owner.projectID && current.projectGeneration !== project.generation)
        throw new Error(`Durable Bus source Project ${owner.projectID} changed its generation`)
      const existing = exactOccurrenceID
        ? db
            .select()
            .from(BusPublicationOutboxTable)
            .where(eq(BusPublicationOutboxTable.occurrence_id, exactOccurrenceID))
            .get()
        : undefined
      if (existing) {
        const originalOwner = db
          .select()
          .from(BusPublicationOwnerTable)
          .where(eq(BusPublicationOwnerTable.occurrence_id, existing.occurrence_id))
          .get()
        if (
          originalOwner?.project_generation !== project.generation ||
          existing.project_id !== owner.projectID ||
          existing.directory !== owner.directory ||
          existing.event_type !== def.type ||
          JSON.stringify(existing.properties) !== JSON.stringify(parsed)
        ) {
          throw new Error(`Durable Bus occurrence ${exactOccurrenceID} has conflicting immutable input`)
        }
        return false
      }
      if (projection?.peer) {
        recordPeerChange(db, { projectID: owner.projectID, projectGeneration: project.generation }, projection.peer, busRuntimeID)
      }
      const disposable = allowProjection && !causation && !exactOccurrenceID && projection !== undefined
      // Task-root message transfer needs the original immutable increments.
      const local = disposable && projection.rebuildable && current?.project.id === owner.projectID &&
        (!projection.peer || db.get<{ kind: string }>(sql`SELECT kind FROM session WHERE id=${projection.peer.sessionID}`)?.kind !== "root")
      if (local) {
        const payload = { occurrenceID: id, type: def.type, properties: parsed }
        const recipients = localProjection(db, owner.projectID, payload)
        if (recipients) {
          retry = () => publishPrepared(payload, owner.directory, recipients)
          Database.effect(() => {
            Database.runOutsideContext(() => {
              void runAsInstanceActivity(() => publishPrepared(payload, owner.directory, recipients)).catch((error) => {
                log.warn("live projection failed", { type: def.type, error: String(error) })
              })
            })
          })
          return false
        }
      }
      db.insert(BusPublicationOutboxTable)
        .values({
          occurrence_id: id,
          project_id: owner.projectID,
          directory: owner.directory,
          event_type: def.type,
          properties: parsed,
          causation,
          time_created: now,
        })
        .run()
      db.insert(BusPublicationOwnerTable)
        .values({ occurrence_id: id, project_generation: project.generation, time_created: now,
          retain_history: disposable ? 0 : 1 })
        .run()
      // Freeze durable identities in the source transaction. A crash before
      // dispatch must not erase a subscriber's obligation.
      if (current?.project.id === owner.projectID) {
        for (const key of [def.type, "*"]) {
          for (const sub of matchingSubscriptions(state().subscriptions, key, def.type)) {
            if (!sub.durable || (sub.requiresProjection && !sub.requiresProjection({ occurrenceID: id, type: def.type, properties: parsed }))) continue
            db.insert(BusPublicationDeliveryTable).values({
              occurrence_id: id, phase: key === "*" ? "wildcard" : "exact",
              subscriber_id: sub.id, effect_contract: sub.effectContract, time_created: now,
            }).onConflictDoNothing().run()
          }
        }
      }
      return true
    })
    Database.effect(() => {
      if (!inserted || !drainAfterCommit || automaticDrainSuppressedForTest) return
      Database.runOutsideContext(() => {
        const publication = executeDurableOccurrence(id)
        const entry = {
          occurrenceID: id,
          directory: owner.directory,
          current: publication,
          retryEpoch: 0,
        } satisfies OwnedPublication
        ownedPublicationOwners.set(id, entry)
        trackOwnedPublication(entry, publication)
      })
    })
    return accepted
  }

  export function publishOwnedInTransaction<Definition extends BusEvent.Definition>(
    def: Definition,
    properties: z.output<Definition["properties"]>,
  ): Publication {
    return publishForProjectInTransaction(
      def,
      properties,
      { projectID: Instance.project.id, directory: currentProjectDirectory() },
      "Bus.publishOwnedInTransaction",
      undefined,
      true,
      true,
    )
  }

  /** Append or replay one deterministic durable occurrence inside the
   * caller's active transaction. The transaction can therefore atomically
   * validate the occurrence owner and persist the outbox fact. */
  export function publishOwnedExactInTransaction<Definition extends BusEvent.Definition>(
    def: Definition,
    properties: z.output<Definition["properties"]>,
    exactOccurrenceID: string,
  ): Publication {
    return publishForProjectInTransaction(
      def,
      properties,
      { projectID: Instance.project.id, directory: currentProjectDirectory() },
      "Bus.publishOwnedExactInTransaction",
      exactOccurrenceID,
    )
  }

  /** Publish from durable Project authority when no live Instance exists, for
   * example while deleting a Task whose registered repository is absent. */
  export function publishProjectOwnedInTransaction<Definition extends BusEvent.Definition>(
    def: Definition,
    properties: z.output<Definition["properties"]>,
    owner: { projectID: string; directory: string },
    delivery: "automatic" | "caller" = "automatic",
  ): Publication {
    return publishForProjectInTransaction(
      def, properties, owner, "Bus.publishProjectOwnedInTransaction", undefined, delivery === "automatic",
    )
  }

  /** A cleanup may own a durable terminal after its repository has gone
   * offline. Deliver to an existing owner only. Without one the outbox stays
   * unfinished until that Project registers subscribers during bootstrap. */
  export async function deliverIfActive(publication: Publication): Promise<void> {
    const row = durableRow(publication.occurrenceID)
    if (!row) throw new Error(`Missing durable publication ${publication.occurrenceID}`)
    const owner = Database.use((db) => publicationOwner(db, row))
    if (owner.kind !== "bound") {
      await publication.retry()
      return
    }
    const deliver = () => {
      if (Instance.project.id !== row.project_id || Instance.projectGeneration !== owner.generation)
        throw new Error(`Durable publication ${row.occurrence_id} Project changed during delivery`)
      return publication.retry()
    }
    if (Instance.current()?.project.id === row.project_id) await deliver()
    else await Instance.tryProvideActive({ directory: owner.directory, fn: deliver })
  }

  function stageDurablePublication<Definition extends BusEvent.Definition>(
    def: Definition,
    properties: z.output<Definition["properties"]>,
    exactOccurrenceID?: string,
    owner?: { projectID: string; directory: string },
  ): Publication {
    let publication: Publication | undefined
    Database.immediateTransaction(() => {
      publication = publishForProjectInTransaction(
        def,
        properties,
        owner ?? { projectID: Instance.project.id, directory: currentProjectDirectory() },
        "Bus.publishOwned",
        exactOccurrenceID,
        exactOccurrenceID === undefined,
      )
    })
    return publication!
  }

  export function publish<Definition extends BusEvent.Definition>(
    def: Definition,
    properties: z.output<Definition["properties"]>,
    options?: { signal?: AbortSignal },
  ): Publication {
    assertSubscriberActive()
    const id = occurrenceID()
    try {
      const parsed = BusEvent.parseProperties(def, properties)
      const payload = {
        occurrenceID: id,
        type: def.type,
        properties: parsed,
        ...(causationContext.tryUse() ? { causation: causationContext.use() } : {}),
      }
      log.debug("publishing", {
        type: def.type,
      })
      const directory = currentProjectDirectory()
      const current = state()
      return publishPrepared(payload, directory, current.subscriptions, options?.signal)
    } catch (err) {
      const rejected = observePublishPromise(Promise.reject(err), def.type) as Publication
      Object.defineProperties(rejected, {
        occurrenceID: { value: id, enumerable: true },
        retry: { value: () => publish(def, properties, options), enumerable: false },
      })
      return rejected
    }
  }

  /** Observations of an already committed change must not trigger a second mutation. */
  export async function publishAfterCommit<Definition extends BusEvent.Definition>(
    def: Definition, properties: z.output<Definition["properties"]>,
  ) {
    try {
      const publication = Bus.publish(def, properties)
      await publication
      return publication.occurrenceID
    } catch (error) {
      log.warn("post-commit notification failed", { type: def.type, error })
    }
  }

  /** Fire-and-forget publication with a durable in-process retry owner. */
  export function publishOwned<Definition extends BusEvent.Definition>(
    def: Definition,
    properties: z.output<Definition["properties"]>,
    owner?: { projectID: string; directory: string },
  ): Publication {
    return stageDurablePublication(def, properties, undefined, owner)
  }

  /** Append or replay one deterministic durable occurrence. The caller owns
   * the terminal slot identity; a non-equivalent replay fails closed. */
  export function publishOwnedExact<Definition extends BusEvent.Definition>(
    def: Definition,
    properties: z.output<Definition["properties"]>,
    exactOccurrenceID: string,
    owner?: { projectID: string; directory: string },
  ): Publication {
    return stageDurablePublication(def, properties, exactOccurrenceID, owner)
  }

  export function subscribe<Definition extends BusEvent.Definition>(
    def: Definition,
    callback: (event: Envelope<z.infer<Definition["properties"]>, Definition["type"]>) => unknown | Promise<unknown>,
    options?: { durableID: string; effect: "idempotent_by_occurrence" },
  ) {
    return raw(def.type, event => callback(event as Envelope<z.output<Definition["properties"]>, Definition["type"]>), options, undefined, callback)
  }

  export class TransactionalPublicationRequiredError extends Error {
    override readonly name = "TransactionalPublicationRequiredError"
    readonly code = "BUS_DURABLE_PUBLICATION_REQUIRED"
    constructor(
      readonly occurrenceID: string,
      readonly subscriberID: string,
    ) {
      super(`Transactional Bus subscriber ${subscriberID} requires a durable publication: ${occurrenceID}`)
    }
  }

  /** A synchronous database effect and its existing delivery receipt commit
   * together. External/async effects belong to the ordinary subscription API. */
  export function subscribeInTransaction<Definition extends BusEvent.Definition, Result>(
    def: Definition,
    callback: (event: Envelope<z.infer<Definition["properties"]>, Definition["type"]>, db: Database.TxOrDb) => Result,
    options: { durableID: string; effect: "idempotent_by_occurrence" },
    ..._synchronousOnly: Result extends PromiseLike<unknown> ? [never] : []
  ) {
    const transaction = (event: Envelope, db: Database.TxOrDb): void => {
      const result = callback(event as Envelope<z.output<Definition["properties"]>, Definition["type"]>, db)
      if (result && typeof (result as unknown as PromiseLike<unknown>).then === "function") {
        throw new TypeError(`Transactional Bus subscriber ${options.durableID} must complete synchronously`)
      }
    }
    return raw(
      def.type,
      (event) => {
        throw new TransactionalPublicationRequiredError(event.occurrenceID, options.durableID)
      },
      options,
      transaction,
      callback,
    )
  }

  export const assertSubscriberActive = subscriptions.assertSubscriberActive

  /** Each plugin receives an isolated payload and a revocable execution lifetime. */
  export async function deliverPluginEvent(
    event: Envelope, invoke: (event: Envelope) => Promise<unknown>, owner?: AbortSignal,
  ) {
    const lifetime = new AbortController()
    const signals = [lifetime.signal]
    if (event.signal) signals.push(event.signal)
    if (owner) signals.push(owner)
    const signal = AbortSignal.any(signals)
    signal.throwIfAborted()
    const timer = setTimeout(() => lifetime.abort(new Error(`Plugin event deadline exceeded for ${event.type}`)), 5000)
    try {
      const payload = structuredClone({ ...event })
      Object.defineProperty(payload, "signal", { value: signal, enumerable: false })
      await awaitWithAbort(subscriberScope.provide(signal, () => invoke(payload)), signal)
    } finally {
      clearTimeout(timer)
      lifetime.abort()
    }
  }

  export function subscribeAll(
    callback: (event: Envelope<Record<string, unknown>>) => unknown | Promise<unknown>,
    options?: WildcardSubscription,
  ) {
    return raw("*", event => callback(recordEnvelope(event)), options, undefined, callback)
  }

  export function subscriptionStats() {
    const subscriptions = state().subscriptions
    let callbacks = 0
    for (const match of subscriptions.values()) callbacks += match.length
    return {
      types: subscriptions.size,
      callbacks,
    }
  }

  export namespace TestHooks {
    export const installBeforeDurableDeliveryLease = durableTargets.installBeforeDurableDeliveryLease
    export function ownedPublications() {
      return [...ownedPublicationOwners.entries()].map(([id, entry]) => ({
        directory: entry.directory,
        id,
        pending: Boolean(entry.pending),
        failed: entry.error !== undefined,
      }))
    }

    export async function disposeOwnedState() {
      for (;;) {
        const pending = [...ownedPublicationOwners.values()].flatMap((entry) => (entry.pending ? [entry.pending] : []))
        if (pending.length === 0) break
        await Promise.allSettled(pending)
      }
      const failures = [...ownedPublicationOwners.values()].flatMap((entry) =>
        entry.error === undefined ? [] : [entry.error],
      )
      if (failures.length > 0) {
        throw new AggregateError(failures, `${failures.length} owned Bus publication(s) remain unresolved`)
      }
      for (const entry of ownedPublicationOwners.values()) if (entry.retryTimer) clearTimeout(entry.retryTimer)
      ownedPublicationOwners.clear()
    }

    export function suppressAutomaticDurableDrain() {
      automaticDrainSuppressedForTest = true
      return {
        [Symbol.dispose]() {
          automaticDrainSuppressedForTest = false
        },
      }
    }

    export function outbox() {
      return Database.use((db) => db.select().from(BusPublicationOutboxTable).where(unfinishedPublication(db)).all())
    }

    export function deliveries(occurrenceID: string) {
      return Database.use((db) => {
        const completedPhases = db
          .select({ phase: BusPublicationPhaseReceiptTable.phase })
          .from(BusPublicationPhaseReceiptTable)
          .where(eq(BusPublicationPhaseReceiptTable.occurrence_id, occurrenceID))
          .all()
        if (new Set(completedPhases.map((item) => item.phase)).size === 3) return []
        return db
          .select()
          .from(BusPublicationDeliveryTable)
          .where(eq(BusPublicationDeliveryTable.occurrence_id, occurrenceID))
          .all()
          .map((row) => {
            const outcomes = db
              .select({ outcome: BusPublicationDeliveryReceiptTable.outcome })
              .from(BusPublicationDeliveryReceiptTable)
              .where(
                and(
                  eq(BusPublicationDeliveryReceiptTable.occurrence_id, occurrenceID),
                  eq(BusPublicationDeliveryReceiptTable.phase, row.phase),
                  eq(BusPublicationDeliveryReceiptTable.subscriber_id, row.subscriber_id),
                ),
              )
              .all()
            return {
              ...row,
              settled: outcomes.some((item) => item.outcome === "succeeded" || item.outcome === "ignored"),
            }
          })
      })
    }
  }

  function raw(
    type: string,
    callback: (event: Envelope) => unknown | Promise<unknown>,
    scope?: WildcardSubscription,
    transaction?: Subscription["transaction"],
    callbackIdentity: unknown = callback,
  ) {
    const options = scope && "durableID" in scope ? scope : undefined
    if (options?.durableID === ownerVerifierID)
      throw new TypeError(`${ownerVerifierID} is the host publication validator`)
    log.debug("subscribing", { type })
    if (isBusTraceEnabled()) {
      const stack = new Error().stack
        ?.split("\n")
        .slice(2, 6)
        .map((x) => x.trim())
        .join(" | ")
      traceBus({
        phase: "subscribe",
        type,
        callback: callback.name || "anonymous",
        source: stack,
      })
    }
    const current = state()
    const subscriptions = current.subscriptions
    const durableKey = options ? `${type}\u0000${options.durableID}` : undefined
    if (durableKey) {
      const existing = current.durableSubscriptions.get(durableKey)
      if (
        existing &&
        (existing.callbackIdentity !== callbackIdentity || Boolean(existing.transaction) !== Boolean(transaction))
      ) {
        throw new DurableBusSubscriptionIdentityConflictError({
          channel: `local:${type}`,
          durableID: options!.durableID,
        })
      }
      if (existing) return createUnsubscribe(existing)
    }
    const source = new Error().stack
      ?.split("\n")
      .slice(2, 6)
      .map((x) => x.trim())
      .join(" | ")
    const subscription: Subscription = {
      callback,
      callbackIdentity,
      matches: !options && scope && "matches" in scope ? scope.matches : undefined,
      requiresProjection: options?.requiresProjection,
      transaction,
      id: options?.durableID ?? `${runtimeSubscriberPrefix}${++subscriptionSequence}`,
      durable: options !== undefined,
      effectContract: options?.effect,
      source,
    }
    if (durableKey) current.durableSubscriptions.set(durableKey, subscription)
    let match = subscriptions.get(type) ?? []
    match.push(subscription)
    subscriptions.set(type, match)

    function createUnsubscribe(target: Subscription) {
      return () => {
        log.debug("unsubscribing", { type })
        const match = subscriptions.get(type)
        if (!match) return
        const index = match.indexOf(target)
        if (index === -1) return
        match.splice(index, 1)
        if (durableKey && current.durableSubscriptions.get(durableKey) === target) {
          current.durableSubscriptions.delete(durableKey)
        }
        if (match.length === 0) subscriptions.delete(type)
      }
    }
    return createUnsubscribe(subscription)
  }
}
