import z from "zod"
import { resolveRuntimeProfile } from "@/runtime/extension-host"
import { Log } from "../util/log"
import { createInstanceState } from "../project/instance-state"
import { currentProjectDirectory } from "../project/instance-context"
import { BusEvent } from "./bus-event"
import { busRuntimeID } from "./peer-change"
import { isBusTraceEnabled, traceBus } from "../util/debug-trace"
import { randomUUID } from "node:crypto"
import { Context } from "../util/context"
import type { DurableBusCausation } from "./bus.sql"
import type { Database } from "../storage/db"

export const log = Log.create({ service: "bus" })
export type Causation = DurableBusCausation

export type SerializedEnvelope<Properties = unknown, Type extends string = string> = {
  occurrenceID: string
  type: Type
  properties: Properties
  causation?: Causation
}

export type Envelope<Properties = unknown, Type extends string = string> = SerializedEnvelope<Properties, Type> & {
  /** Physical publication ownership; subscribers doing async work must stop on abort. */
  signal?: AbortSignal
}

export const causationContext = Context.create<Causation>("bus-causation")

export function withCausation<R>(causation: Causation, fn: () => R): R {
  return causationContext.provide(causation, fn)
}

type DurableSubscription = {
  durableID: string
  effect: "idempotent_by_occurrence"
  requiresProjection?: (payload: Envelope) => boolean
}
export type WildcardSubscription = DurableSubscription | { matches: (type: string) => boolean }

export type Subscription = {
  callback: (event: Envelope) => unknown | Promise<unknown>
  callbackIdentity: unknown
  matches?: (type: string) => boolean
  requiresProjection?: DurableSubscription["requiresProjection"]
  transaction?: (event: Envelope, db: Database.TxOrDb) => unknown
  id: string
  durable: boolean
  effectContract?: "idempotent_by_occurrence"
  source?: string
}
export const runtimeSubscriberPrefix = `runtime:${busRuntimeID}:`

export type Publication = Promise<void> & {
  readonly occurrenceID: string
  /** Reattempt the same logical occurrence, including after preparation fails. */
  retry(): Publication
}
export type OwnedPublication = {
  occurrenceID: string
  directory: string
  current: Publication
  pending?: Promise<void>
  error?: unknown
  unpersistedRetryAt?: number
  retryTimer?: ReturnType<typeof setTimeout>
  retryEpoch: number
}

export type PublicationActivityState = {
  executionID: string
  occurrenceID: string
  type: string
  phase: "local" | "global"
  pending: Map<
    string,
    {
      phase: "exact" | "wildcard"
      id: string
      durable: boolean
      source?: string
    }
  >
  aborted: boolean
  abortReason?: string
}

export const publicationActivity = new Map<string, PublicationActivityState>()

export function occurrenceID() {
  return `bus-occurrence:${randomUUID()}`
}

export const InstanceDisposed = BusEvent.define(
  "server.instance.disposed",
  z.object({
    directory: z.string(),
  }),
)

export function evaluateSubscriptionMatches(
  sub: Subscription,
  type: string,
): { matched: true } | { matched: false } | { matched: "error"; error: unknown } {
  if (!sub.matches) return { matched: true }
  try {
    return { matched: Boolean(sub.matches(type)) }
  } catch (error) {
    return { matched: "error", error }
  }
}

export function matchingSubscriptions(subscriptions: Map<string, Subscription[]>, key: string, type: string) {
  return (subscriptions.get(key) ?? []).filter((sub) => {
    const outcome = evaluateSubscriptionMatches(sub, type)
    if (outcome.matched === "error") {
      log.warn("transient Bus filter failed", {
        type,
        subscriberID: sub.id,
        source: sub.source,
        error: outcome.error instanceof Error ? outcome.error.message : String(outcome.error),
      })
      return false
    }
    return outcome.matched
  })
}

async function dispatchPhase(
  subscriptions: Map<string, Subscription[]>,
  payload: Envelope,
  key: string,
  activity?: PublicationActivityState,
) {
  const pending: Array<Promise<unknown>> = []
  let index = 0
  const candidates = [...(subscriptions.get(key) ?? [])]
  for (const sub of candidates) {
    const label = `${payload.type}/${sub.source ?? "unknown"}`
    const matchOutcome = evaluateSubscriptionMatches(sub, payload.type)
    if (matchOutcome.matched === false) continue
    if (matchOutcome.matched === "error") {
      pending.push(
        Promise.reject(matchOutcome.error).catch((err) => {
          log.warn("subscriber filter failed", { type: payload.type, label, error: String(err) })
          throw err
        }),
      )
      continue
    }
    if (isBusTraceEnabled()) {
      index += 1
      traceBus({
        phase: "before-dispatch",
        type: payload.type,
        key,
        index,
        source: sub.source,
      })
    }
    const phase = key === "*" ? "wildcard" : "exact"
    const activityKey = `${phase}:${sub.id}`
    activity?.pending.set(activityKey, {
      phase,
      id: sub.id,
      durable: sub.durable,
      source: sub.source,
    })
    let result: unknown
    try {
      result = payload.signal
        ? subscriberScope.provide(payload.signal, () => sub.callback(payload))
        : sub.callback(payload)
    } catch (err) {
      result = Promise.reject(err)
    }
    pending.push(
      Promise.resolve(result)
        .catch((err) => {
          log.warn("subscriber failed", { type: payload.type, label, error: String(err) })
          throw err
        })
        .finally(() => activity?.pending.delete(activityKey)),
    )
  }
  const settled = await Promise.allSettled(pending)
  const failures = settled
    .filter((result): result is PromiseRejectedResult => result.status === "rejected")
    .map((result) => result.reason)
  return { settled, failures }
}

export async function dispatchTo(
  subscriptions: Map<string, Subscription[]>,
  payload: Envelope,
  activity?: PublicationActivityState,
) {
  if (payload.type === "*") {
    const exact = await dispatchPhase(subscriptions, payload, payload.type, activity)
    if (exact.failures.length === 1) throw exact.failures[0]
    if (exact.failures.length > 1) {
      throw new AggregateError(exact.failures, `${exact.failures.length} Bus subscribers failed for ${payload.type}`)
    }
    return exact.settled
  }
  // Start both local phases before awaiting either receipt. A slow peer on
  // the exact channel must not prevent the durable wildcard consumer from
  // accepting the same occurrence.
  const [exact, wildcard] = await Promise.all([
    dispatchPhase(subscriptions, payload, payload.type, activity),
    dispatchPhase(subscriptions, payload, "*", activity),
  ])
  const failures = [...exact.failures, ...wildcard.failures]
  if (failures.length === 1) throw failures[0]
  if (failures.length > 1) {
    throw new AggregateError(failures, `${failures.length} Bus subscribers failed for ${payload.type}`)
  }
  return [...exact.settled, ...wildcard.settled]
}

export const state = createInstanceState(
  () => {
    const subscriptions = new Map<string, Subscription[]>()

    return {
      subscriptions,
      features: resolveRuntimeProfile().features,
      durableSubscriptions: new Map<string, Subscription>(),
    }
  },
  async (current) => {
    await dispatchTo(current.subscriptions, {
      occurrenceID: occurrenceID(),
      type: InstanceDisposed.type,
      properties: {
        directory: currentProjectDirectory(),
      },
    })
  },
  "bus",
)

export const subscriberScope = Context.create<AbortSignal>("plugin-event")

export function assertSubscriberActive() {
  subscriberScope.tryUse()?.throwIfAborted()
}
