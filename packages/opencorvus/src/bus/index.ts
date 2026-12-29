import { isDeepStrictEqual } from "node:util"
import * as publication from "./bus-publication"
import { publishPrepared } from "./bus-publication"
import z from "zod"
import { currentProjectDirectory } from "../project/instance-context"
import { BusEvent } from "./bus-event"
import { busRuntimeID, recordPeerChange } from "./peer-change"
import { GlobalBus } from "./global"
import { Database, eq, sql } from "../storage/db"
import { BusPublicationDeliveryTable, BusPublicationOutboxTable, BusPublicationOwnerTable } from "./bus.sql"
import { Instance, runAsInstanceActivity } from "../project/instance"
import { ProjectTable } from "../project/project.sql"
import { EventJobTable } from "../scheduler/event.sql"
import { durableRow, publicationOwner } from "./outbox-facts"
import * as subscriptions from "./bus-subscriptions"
import * as deliveryPhases from "./bus-delivery-phases"
import * as durable from "./bus-durable-runtime"

const {
  log,
  state,
  occurrenceID,
  causationContext,
} = subscriptions
const { requiresControl } = deliveryPhases
const transactionDurablePublications = new WeakMap<object, string[]>()
const pendingNamedDrains = new Map<string, Promise<void>>()

export namespace Bus {
  export type Causation = subscriptions.Causation
  export const withCausation = subscriptions.withCausation

  export const InstanceDisposed = subscriptions.InstanceDisposed

  export const configureDelivery = deliveryPhases.configureDelivery

  export type Envelope<Properties = unknown, Type extends string = string> = subscriptions.Envelope<Properties, Type>
  export type Publication = publication.Publication
  export const publicationActivitySnapshot = publication.publicationActivitySnapshot
  export const publish = publication.publish
  export const subscribe = publication.subscribe
  export import TransactionalPublicationRequiredError = publication.TransactionalPublicationRequiredError
  export const subscribeInTransaction = publication.subscribeInTransaction
  export const assertSubscriberActive = publication.assertSubscriberActive
  export const deliverPluginEvent = publication.deliverPluginEvent
  export const subscribeAll = publication.subscribeAll
  export const subscriptionStats = publication.subscriptionStats

  /** Acquire the instance dependency before registering a state that publishes on disposal. */
  export function ensureInitialized(): void {
    state()
  }

  export type ProcessSettlementGate = durable.ProcessSettlementGate
  export const acquireProcessSettlementGate = durable.acquireProcessSettlementGate
  export const resumeDurablePublications = durable.resumeDurablePublications
  export function waitForPendingPublication(pub: Publication): Promise<void> {
    return durable.waitForPendingDurableDrain(pub.occurrenceID)
  }
  export function trackPendingPublicationDrain(key: string, pub: Publication): Promise<void> {
    const pending = durable.waitForPendingDurableDrain(pub.occurrenceID)
    pendingNamedDrains.set(key, pending)
    void pending.finally(() => {
      if (pendingNamedDrains.get(key) === pending) pendingNamedDrains.delete(key)
    })
    return pending
  }
  export async function waitForNamedPublicationDrain(key: string, maxWaitMs = 5_000): Promise<void> {
    const pending = pendingNamedDrains.get(key)
    if (!pending) return
    await Promise.race([
      pending,
      new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, maxWaitMs)
        timer.unref?.()
      }),
    ]).catch(() => undefined)
  }
  export import TestHooks = durable.TestHooks

  // Only transaction-owned, explicitly rebuildable projections can be live.
  // Freeze the transient recipients in the writer snapshot without invoking
  // transient matchers inside the SQLite transaction; post-commit dispatch
  // applies the per-registration error boundary.
  function localProjection(db: Database.TxOrDb, projectID: string, payload: Envelope) {
    if (GlobalBus.hasDurableTargets() || (!state().features.taskControlPlane && requiresControl(payload.type))) return
    const recipients = new Map<string, subscriptions.Subscription[]>()
    let definitionsChecked = false
    for (const key of [payload.type, "*"]) {
      const local: subscriptions.Subscription[] = []
      for (const sub of state().subscriptions.get(key) ?? []) {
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
    let retry = () => durable.retryDurableOccurrence(id)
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
          !isDeepStrictEqual(existing.causation, causation ?? null) ||
          // Compare in the outbox's JSON domain (including omitted optional
          // fields). Object key order is immaterial, array order is not.
          !isDeepStrictEqual(existing.properties, JSON.parse(JSON.stringify(parsed)))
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
          const precedingDurableIDs = [...(transactionDurablePublications.get(db) ?? [])]
          const orderKey = durable.durableMessageOrderingKey(owner.projectID, def.type, parsed)
          const runPrepared = () => {
            const committed = durable.projectCommittedMessagePayload(payload)
            return publishPrepared(committed, owner.directory, recipients)
          }
          const retryPreparedLocal = (): Publication => {
            const pub = durable.serializeDurableMessageDrain(orderKey, runPrepared) as Publication
            Object.defineProperties(pub, {
              occurrenceID: { value: id, enumerable: true },
              retry: { value: retryPreparedLocal, enumerable: false },
            })
            return pub
          }
          retry = retryPreparedLocal
          Database.effect(() => {
            Database.runOutsideContext(() => {
              void runAsInstanceActivity(async () => {
                if (precedingDurableIDs.length > 0) {
                  await Promise.all(precedingDurableIDs.map((priorID) => durable.waitForPendingDurableDrain(priorID)))
                }
                return durable.serializeDurableMessageDrain(orderKey, runPrepared)
              }).catch((error) => {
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
      const txPublications = transactionDurablePublications.get(db) ?? []
      txPublications.push(id)
      transactionDurablePublications.set(db, txPublications)
      // Freeze durable identities in the source transaction directly without
      // invoking transient matchers. A crash before dispatch must not erase a
      // durable subscriber's obligation.
      if (current?.project.id === owner.projectID) {
        for (const key of [def.type, "*"]) {
          for (const sub of state().subscriptions.get(key) ?? []) {
            if (!sub.durable) continue
            if (sub.requiresProjection && !sub.requiresProjection({ occurrenceID: id, type: def.type, properties: parsed })) continue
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
      if (inserted && drainAfterCommit) durable.drainAfterCommit(id, owner.directory)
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

}
