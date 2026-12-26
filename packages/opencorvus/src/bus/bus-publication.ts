import type z from "zod"
import { awaitWithAbort } from "@/util/abort"
import { currentProjectDirectory } from "../project/instance-context"
import { BusEvent } from "./bus-event"
import { GlobalBus } from "./global"
import { registerSubscription } from "./register-subscription"
import { randomUUID } from "node:crypto"
import { RuntimeExecutionSettlement, type RuntimeExecutionReservation } from "../runtime/execution-settlement"
import type { Database } from "../storage/db"
import * as subscriptions from "./bus-subscriptions"

const { log, publicationActivity, dispatchTo, subscriberScope, state, occurrenceID, causationContext } = subscriptions
type Subscription = subscriptions.Subscription
type PublicationActivityState = subscriptions.PublicationActivityState
type WildcardSubscription = subscriptions.WildcardSubscription

export type Envelope<Properties = unknown, Type extends string = string> = subscriptions.Envelope<Properties, Type>
export type Publication = subscriptions.Publication

export function observePublishPromise<T extends Promise<unknown>>(promise: T, type: string): T {
  void promise.catch((err) => {
    log.warn("publish failed", { type, error: err instanceof Error ? err.message : String(err) })
  })
  return promise
}

export function publishPrepared(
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

export function recordEnvelope(event: Envelope): Envelope<Record<string, unknown>> {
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

export function publish<Definition extends BusEvent.Definition>(
  def: Definition,
  properties: z.output<Definition["properties"]>,
  options?: { signal?: AbortSignal },
): Publication {
  const id = occurrenceID()
  const causation = causationContext.tryUse()
  let directory: string | undefined
  function prepare(): Publication {
    assertSubscriberActive()
    try {
      const retrying = directory !== undefined
      directory ??= currentProjectDirectory()
      const parsed = BusEvent.parseProperties(def, properties)
      const payload = {
        occurrenceID: id,
        type: def.type,
        properties: parsed,
        ...(causation ? { causation } : {}),
      }
      log.debug("publishing", { type: def.type })
      // A retry can run after the caller has left its original Project.
      if (retrying) return retryPrepared(payload, directory)
      return publishPrepared(payload, directory, state().subscriptions, options?.signal)
    } catch (err) {
      const rejected = observePublishPromise(Promise.reject(err), def.type) as Publication
      Object.defineProperties(rejected, {
        occurrenceID: { value: id, enumerable: true },
        retry: { value: prepare, enumerable: false },
      })
      return rejected
    }
  }
  return prepare()
}

export function subscribe<Definition extends BusEvent.Definition>(
  def: Definition,
  callback: (event: Envelope<z.infer<Definition["properties"]>, Definition["type"]>) => unknown | Promise<unknown>,
  options?: { durableID: string; effect: "idempotent_by_occurrence" },
) {
  return registerSubscription(def.type, event => callback(event as Envelope<z.output<Definition["properties"]>, Definition["type"]>), options, undefined, callback)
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
    if (result && (typeof result === "object" || typeof result === "function") &&
        "then" in result && typeof result.then === "function") {
      throw new TypeError(`Transactional Bus subscriber ${options.durableID} must complete synchronously`)
    }
  }
  return registerSubscription(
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
  return registerSubscription("*", event => callback(recordEnvelope(event)), options, undefined, callback)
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
