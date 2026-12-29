import * as publication from "./bus-publication"
import { observePublishPromise, recordEnvelope } from "./bus-publication"
import { GlobalBus } from "./global"
import { RuntimeExecutionAdmissionClosedError, RuntimeExecutionSettlement, type RuntimeExecutionReservation } from "../runtime/execution-settlement"
import { Database, and, asc, eq, sql } from "../storage/db"
import {
  BusPublicationAttemptReceiptTable,
  BusPublicationDeliveryReceiptTable,
  BusPublicationDeliveryTable,
  BusPublicationOutboxTable,
  BusPublicationPhaseReceiptTable,
} from "./bus.sql"
import { Instance, isInheritedLeaseOpen, runAsInstanceActivity, runOutsideInstanceContext } from "../project/instance"
import { Identifier } from "@/id/id"
import { acquireControlLeaseInTransaction } from "@/engine/control-lease"
import {
  type DurableRow,
  durableRow,
  publicationOwner,
  assertPublicationOwner,
  preserveUnavailablePublication,
  durableAttemptProjection,
  phaseSettled,
  unfinishedPublication,
} from "./outbox-facts"
import * as subscriptions from "./bus-subscriptions"
import { configureDelivery, deferredPhases, deliveryPhases } from "./bus-delivery-phases"
import * as durableTargets from "./bus-durable-targets"

const {
  log,
  state,
  matchingSubscriptions,
} = subscriptions
type OwnedPublication = subscriptions.OwnedPublication
const { durableOutboxExists, dispatchDurableTargets } = durableTargets
type ProcessSettlementScope = {
  token: symbol
  owners: Map<string, OwnedPublication>
}

let processSettlementGate: ProcessSettlementScope | undefined

const ownedPublicationOwners = new Map<string, OwnedPublication>()
const messageDrainTails = new Map<string, Promise<void>>()
let automaticDrainSuppressedForTest = false

const MESSAGE_ORDERED_EVENT_TYPES = new Set([
  "message.updated",
  "message.part.updated",
  "message.part.removed",
  "message.moved",
])

export function durableMessageOrderingKey(
  projectID: string,
  eventType: string,
  properties: unknown,
): string | undefined {
  if (!MESSAGE_ORDERED_EVENT_TYPES.has(eventType)) return undefined
  if (!properties || typeof properties !== "object") return undefined
  const record = properties as Record<string, unknown>
  const info = record.info && typeof record.info === "object" ? (record.info as Record<string, unknown>) : undefined
  const part = record.part && typeof record.part === "object" ? (record.part as Record<string, unknown>) : undefined
  const messageID = info?.id ?? part?.messageID ?? record.messageID
  if (typeof messageID !== "string" || !messageID) return undefined
  return `${projectID}:${messageID}`
}

export function serializeDurableMessageDrain<T>(key: string | undefined, run: () => Promise<T>): Promise<T> {
  if (!key) return run()
  const prior = messageDrainTails.get(key)
  const operation = prior ? prior.catch(() => undefined).then(run) : run()
  const tail = operation.then(
    () => undefined,
    () => undefined,
  )
  messageDrainTails.set(key, tail)
  void tail.finally(() => {
    if (messageDrainTails.get(key) === tail) messageDrainTails.delete(key)
  })
  return operation
}

export function projectCommittedMessagePayload(payload: Envelope): Envelope {
  if (payload.type !== "message.updated") return payload
  const props = payload.properties
  if (!props || typeof props !== "object") return payload
  const record = props as Record<string, unknown>
  const info = record.info && typeof record.info === "object" ? (record.info as Record<string, unknown>) : undefined
  if (!info || info.role !== "user" || info.pendingDelivery !== true) return payload
  const messageID = info.id
  const sessionID = info.sessionID
  if (typeof messageID !== "string" || typeof sessionID !== "string" || !messageID || !sessionID) return payload
  // Read the authoritative committed message row directly (same layer-safe
  // SQLite pattern as bus/index.ts and outbox-facts.ts) so delayed drains or
  // retries never regress a user message whose pendingDelivery was cleared,
  // even when clearance took the fast localProjection path.
  const current = Database.use((db) =>
    db.get<{ pending: number | null }>(
      sql`SELECT json_extract(data, '$.pendingDelivery') AS pending FROM message WHERE id = ${messageID} AND session_id = ${sessionID}`,
    ),
  )
  if (!current || current.pending === 1) return payload
  const { pendingDelivery: _stalePending, ...clearedInfo } = info
  return {
    ...payload,
    properties: {
      ...record,
      info: clearedInfo,
    },
  }
}

type Envelope<Properties = unknown, Type extends string = string> = subscriptions.Envelope<Properties, Type>
type Publication = publication.Publication

function scheduleOwnedPublicationRetry(entry: OwnedPublication) {
  if (processSettlementGate) {
    processSettlementGate.owners.set(entry.occurrenceID, entry)
    cancelOwnedPublicationRetry(entry)
    return
  }
  if (entry.retryTimer) return
  const retryEpoch = ++entry.retryEpoch
  const now = Date.now()
  let deadline = entry.unpersistedRetryAt
  try {
    deadline = retryDeadline(entry, durableAttemptProjection(entry.occurrenceID))
  } catch (error) {
    entry.error = error
    log.warn("durable Bus retry schedule metadata read failed", {
      occurrenceID: entry.occurrenceID,
      error: error instanceof Error ? error.message : String(error),
    })
  }
  const retryAt = deadline && deadline > now ? deadline : now + 250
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
    Math.min(2_147_483_647, Math.max(1, retryAt - Date.now())),
  )
  entry.retryTimer.unref()
}

function recordDurablePublicationFailure(entry: OwnedPublication, error: unknown): void {
  if (!durableOutboxExists(entry.occurrenceID)) return
  const attempt = (durableAttemptProjection(entry.occurrenceID)?.count ?? 0) + 1
  const exponential = Math.min(30_000, 250 * 2 ** Math.min(16, attempt - 1))
  let jitterHash = attempt >>> 0
  for (let index = 0; index < entry.occurrenceID.length; index += 1) {
    jitterHash = Math.imul(jitterHash ^ entry.occurrenceID.charCodeAt(index), 16_777_619) >>> 0
  }
  const jitter = Math.floor((exponential * (jitterHash % 25)) / 100)
  const now = Date.now()
  const retryAt = now + exponential + jitter
  entry.unpersistedRetryAt = retryAt
  Database.use((db) =>
    db
      .insert(BusPublicationAttemptReceiptTable)
      .values({
        id: Identifier.ascending("call"),
        occurrence_id: entry.occurrenceID,
        error: error instanceof Error ? error.message : String(error),
        retry_at: retryAt,
        time_created: now,
      })
      .run(),
  )
  entry.unpersistedRetryAt = undefined
}

function cancelOwnedPublicationRetry(entry: OwnedPublication) {
  entry.retryEpoch += 1
  if (entry.retryTimer) clearTimeout(entry.retryTimer)
  entry.retryTimer = undefined
}

function trackOwnedPublication(entry: OwnedPublication, publication: Publication) {
  entry.current = publication
  entry.unpersistedRetryAt = undefined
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
  let deferred = deferredPhases(row)
  for (;;) {
    await dispatchPublicationPhases(row, signal, deferred)
    if (!deferred.size) return
    // Bootstrap cannot await a pending drain that may itself be opening the
    // Project. If its owner mounted during dispatch, close the gap inside the
    // same reservation and message ordering slot. Each pass must make progress.
    const current = deferredPhases(row)
    if (![...deferred].some(phase => !current.has(phase) && !phaseSettled(row, phase))) return
    signal.throwIfAborted()
    Database.use(db => assertPublicationOwner(db, row))
    deferred = current
  }
}

async function dispatchPublicationPhases(row: DurableRow, signal: AbortSignal, deferred: ReturnType<typeof deferredPhases>) {
  const payload: Envelope = {
    occurrenceID: row.occurrence_id,
    type: row.event_type,
    properties: row.properties,
    ...(row.causation ? { causation: row.causation } : {}),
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
  if (!phaseSettled(row, "global")) {
    try {
      const globalPayload = projectCommittedMessagePayload(payload)
      const targets = GlobalBus.deliveryTargets("event", { directory: row.directory, payload: recordEnvelope(globalPayload) }).map((target) => ({
        id: target.id,
        durable: target.durable,
        effectContract: target.effectContract,
        settleFailure: !target.durable,
        deliver: target.deliver,
      }))
      // Live global subscribers (SSE, CLI, ACP) still consume committed facts in
      // minimal profiles while deferred business phases remain open for recovery.
      if (targets.length || !deferred.has("global")) {
        await dispatchDurableTargets(acquireDeliveryLease, row, payload, "global", targets, deferred.has("global"))
      }
    } catch (error) {
      failures.push(error)
    }
  }
  if (!deliveryPhases.every((phase) => deferred.has(phase) || phaseSettled(row, phase))) {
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
    const orderKey = durableMessageOrderingKey(row.project_id, row.event_type, row.properties)
    const runRow = () =>
      deliveryPhases.every((phase) => phaseSettled(row, phase))
        ? Promise.resolve()
        : owner.kind !== "bound"
          ? preserveUnavailablePublication(row, owner.kind)
          : isInheritedLeaseOpen() &&
              Instance.current()?.project.id === row.project_id &&
              Instance.current()?.projectGeneration === owner.generation
            ? runAsInstanceActivity(() => executeDurableRow(row, reservation!.signal))
            : (async () => {
                const resumedActive = await runOutsideInstanceContext(() =>
                  Instance.tryProvideActive({
                    directory: owner.directory,
                    fn: async () => {
                      await executeDurableRow(row, reservation!.signal)
                      return true
                    },
                  }),
                )
                if (resumedActive) return
                const { runWithInitializedIndependentProject } = await import("../project/independent-project-execution")
                await runOutsideInstanceContext(() =>
                  runWithInitializedIndependentProject({
                    directory: owner.directory,
                    signal: reservation!.signal,
                    fn: () => executeDurableRow(row, reservation!.signal),
                  }),
                )
              })()
    operation = serializeDurableMessageDrain(orderKey, runRow)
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

export function retryDurableOccurrence(id: string): Publication {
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

function retryDeadline(entry: OwnedPublication | undefined, attempt: ReturnType<typeof durableAttemptProjection>) {
  return Math.max(entry?.unpersistedRetryAt ?? 0, attempt?.retry_at ?? 0) || undefined
}

/** Inspect the current Project's unfinished obligations in one read snapshot.
 * Age and count cover the entire backlog, independent of the occurrence cursor. */
export function inspectDurablePublications(after?: string) {
  const projectID = Instance.project.id
  const table = BusPublicationOutboxTable
  return Database.readSnapshot(db => {
    const now = Date.now()
    const scope = and(eq(table.project_id, projectID), unfinishedPublication(db))
    const totals = db.select({
      count: sql<number>`count(*)`,
      oldest: sql<number | null>`min(${table.time_created})`,
    }).from(table).where(scope).get()!
    const limit = 64
    const rows = db.select({ occurrenceID: table.occurrence_id }).from(table)
      .where(and(scope, after ? sql`${table.occurrence_id} > ${after}` : undefined))
      .orderBy(asc(table.occurrence_id)).limit(limit + 1).all()
    // Decode one source at a time. A moved message may hold a full transcript snapshot.
    const publications = rows.slice(0, limit).map(({ occurrenceID }) => {
      const row = durableRow(occurrenceID)!
      const owner = publicationOwner(db, row)
      const current = owner.kind === "bound" && owner.generation === Instance.projectGeneration
      const missingPhases = deliveryPhases.filter(phase => !phaseSettled(row, phase))
      const deferred = current ? deferredPhases(row) : undefined
      const waiting = missingPhases.filter(phase => deferred?.has(phase))
      const entry = ownedPublicationOwners.get(occurrenceID)
      const attempt = durableAttemptProjection(occurrenceID)
      const retryAt = retryDeadline(entry, attempt)
      const recovery = entry?.pending ? "running"
        : processSettlementGate ? "settling"
        : retryAt !== undefined && retryAt > now ? "retry_wait"
        : owner.kind !== "bound" ? "retire"
        : !current ? "generation_changed"
        : waiting.length === missingPhases.length ? "deferred"
        : "ready"
      return {
        occurrenceID, eventType: row.event_type, ageMs: Math.max(0, now - row.time_created),
        owner: owner.kind, missingPhases, deferredPhases: waiting,
        businessOwnersAvailable: current && waiting.length === 0,
        attempts: attempt?.count ?? 0, retryAt: retryAt ?? null, recovery, recoveryEligible: recovery === "ready",
      } as const
    })
    const { taskControlPlane, memoryOrganizer, schedulers } = state().features
    return {
      projectID, unsettledCount: totals.count,
      owners: { taskControlPlane, memoryOrganizer, schedulers },
      oldestUnsettledAgeMs: totals.oldest === null ? null : Math.max(0, now - totals.oldest),
      publications, next: rows.length > limit ? publications.at(-1)!.occurrenceID : null,
    }
  })
}

/** Publish the mounted owner set and reconcile its original durable occurrences together. */
export function recoverReadyDeliveryOwners(features: Parameters<typeof configureDelivery>[0]) {
  configureDelivery(features)
  return resumeDurablePublications()
}

export function resumeDurablePublications(directory?: string): Promise<void> {
  const table = BusPublicationOutboxTable
  const scope = and(eq(table.project_id, Instance.project.id), directory ? eq(table.directory, directory) : undefined)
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
  if (!authority || deliveryPhases.every((phase) => phaseSettled(authority, phase)))
    return
  const existing = ownedPublicationOwners.get(row.id)
  // An existing owner may itself be waiting for this Project bootstrap.
  if (existing?.pending) return
  const retry = durableAttemptProjection(row.id)
  const retryAt = retryDeadline(existing, retry)
  if (retryAt !== undefined && retryAt > Date.now()) {
    const entry =
      existing ??
      ({
        occurrenceID: row.id,
        directory: authority.directory,
        current: dormantDurablePublication(row.id),
        retryEpoch: 0,
      } satisfies OwnedPublication)
    if (retry) entry.error = new Error(retry.error)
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

export function waitForPendingDurableDrain(id: string): Promise<void> {
  const entry = ownedPublicationOwners.get(id)
  if (!entry?.pending) return Promise.resolve()
  return entry.pending.catch(() => undefined)
}

export function drainAfterCommit(id: string, directory: string) {
  if (automaticDrainSuppressedForTest) return
  Database.runOutsideContext(() => {
    const publication = executeDurableOccurrence(id)
    const entry = {
      occurrenceID: id,
      directory,
      current: publication,
      retryEpoch: 0,
    } satisfies OwnedPublication
    ownedPublicationOwners.set(id, entry)
    trackOwnedPublication(entry, publication)
  })
}
