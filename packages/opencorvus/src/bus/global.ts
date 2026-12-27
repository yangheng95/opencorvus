import z from "zod"
import { BusEvent } from "@/bus/bus-event"
import { Log } from "@/util/log"
import { randomUUID } from "node:crypto"
import type { Envelope } from "./bus-subscriptions"

// Direct global notifications may have no durable occurrence.
type GlobalPayload = Envelope<Record<string, unknown>>
export type GlobalEvent = {
  directory?: string
  payload: Omit<GlobalPayload, "occurrenceID"> & Partial<Pick<GlobalPayload, "occurrenceID">>
}

export function validateDurableSubscriptionID(id: string): void {
  if (!id.trim()) throw new TypeError("Durable Bus subscription durableID must be non-empty")
  if (id.trim().startsWith("host:")) throw new TypeError(`${id} is reserved for host publication validators`)
}

type GlobalEventFilter = (event: GlobalEvent) => boolean

type GlobalBusEvents = {
  event: [GlobalEvent]
}

const log = Log.create({ service: "global-bus" })

export class DurableBusSubscriptionIdentityConflictError extends Error {
  readonly channel: string
  readonly durableID: string

  constructor(input: { channel: string; durableID: string }) {
    super(`Durable Bus subscription ${input.durableID} is already registered on ${input.channel}`)
    this.name = "DurableBusSubscriptionIdentityConflictError"
    this.channel = input.channel
    this.durableID = input.durableID
  }
}

function compareCodePoints(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0
}

class GlobalEventBus {
  private readonly registrations = new Set<{
    eventName: "event"
    callback: (...args: GlobalBusEvents["event"]) => unknown
    id: string
    durable: boolean
    effectContract?: "idempotent_by_occurrence"
    matches?: GlobalEventFilter
    source?: string
  }>()
  private readonly runtimeID = randomUUID()
  private readonly durableListeners = new Map<string, {
    callback: (...args: GlobalBusEvents["event"]) => unknown
    id: string
    durable: boolean
    eventName: "event"
    source?: string
  }>()
  private readonly activeDeliveries = new Map<string, {
    occurrenceID: string
    pending: Map<string, { id: string; durable: boolean; source?: string }>
  }>()
  private sequence = 0

  on(
    eventName: "event",
    listener: (...args: GlobalBusEvents["event"]) => unknown | Promise<unknown>,
    subscription?: { durableID: string; effect: "idempotent_by_occurrence" } | { matches: GlobalEventFilter },
  ): this {
    const options = subscription && "durableID" in subscription ? subscription : undefined
    if (options) {
      validateDurableSubscriptionID(options.durableID)
      const durableKey = `${eventName}\u0000${options.durableID}`
      const existing = this.durableListeners.get(durableKey)
      if (existing && existing.callback !== listener) {
        throw new DurableBusSubscriptionIdentityConflictError({
          channel: `global:${eventName}`,
          durableID: options.durableID,
        })
      }
      if (existing) return this
    }
    const registration = {
      eventName,
      callback: listener,
      id: options?.durableID ?? `runtime-global:${this.runtimeID}:${++this.sequence}`,
      durable: options !== undefined,
      effectContract: options?.effect,
      matches: !options && subscription && "matches" in subscription ? subscription.matches : undefined,
      source: new Error().stack
        ?.split("\n")
        .slice(2, 6)
        .map((line) => line.trim())
        .join(" | "),
    }
    this.registrations.add(registration)
    if (options) this.durableListeners.set(`${eventName}\u0000${options.durableID}`, registration)
    return this
  }

  off(eventName: "event", listener: (...args: GlobalBusEvents["event"]) => unknown | Promise<unknown>): this {
    for (const registration of [...this.registrations]) {
      if (registration.eventName !== eventName || registration.callback !== listener) continue
      this.registrations.delete(registration)
      if (registration.durable) {
        const durableKey = `${eventName}\u0000${registration.id}`
        if (this.durableListeners.get(durableKey) === registration) this.durableListeners.delete(durableKey)
      }
    }
    return this
  }

  async emit(eventName: "event", ...args: GlobalBusEvents["event"]): Promise<boolean> {
    const outcome = await this.dispatchEvent(eventName, args)
    if (outcome.failures.length > 0) {
      log.warn("global bus listener failed", {
        error: errorMessage(new AggregateError(outcome.failures, `${outcome.failures.length} global bus listener(s) failed`)),
      })
    }
    return outcome.matchedCount > 0
  }

  // Only transient projections can narrow their scope. A durable effect has to
  // remain discoverable under its original identity during recovery.
  private evaluateRegistrationMatch(
    entry: {
      eventName: "event"
      id: string
      durable: boolean
      matches?: GlobalEventFilter
      source?: string
    },
    eventName: "event",
    event: GlobalEvent,
  ): { matched: true } | { matched: false } | { matched: "error"; error: unknown } {
    if (entry.eventName !== eventName) return { matched: false }
    if (!entry.matches) return { matched: true }
    try {
      return { matched: Boolean(entry.matches(event)) }
    } catch (error) {
      return { matched: "error", error }
    }
  }

  private async dispatchEvent(eventName: "event", args: GlobalBusEvents["event"]) {
    const event = args[0]
    const listeners: Array<{
      eventName: "event"
      callback: (...args: GlobalBusEvents["event"]) => unknown
      id: string
      durable: boolean
      effectContract?: "idempotent_by_occurrence"
      matches?: GlobalEventFilter
      source?: string
    }> = []
    const filterFailures: unknown[] = []
    for (const entry of [...this.registrations]) {
      const match = this.evaluateRegistrationMatch(entry, eventName, event)
      if (match.matched === true) listeners.push(entry)
      else if (match.matched === "error") filterFailures.push(match.error)
    }
    const occurrenceID = event?.payload?.occurrenceID
    const deliveryID = randomUUID()
    const pending = typeof occurrenceID === "string"
      ? new Map<string, { id: string; durable: boolean; source?: string }>()
      : undefined
    if (pending && occurrenceID !== undefined) this.activeDeliveries.set(deliveryID, { occurrenceID, pending })
    const settled = await Promise.allSettled(
      listeners.map(async (registration) => {
        pending?.set(registration.id, {
          id: registration.id,
          durable: registration.durable,
          source: registration.source,
        })
        try {
          await Reflect.apply(registration.callback, this, args)
        } finally {
          pending?.delete(registration.id)
        }
      }),
    )
    if (pending) this.activeDeliveries.delete(deliveryID)
    const callbackFailures = settled
      .filter((result): result is PromiseRejectedResult => result.status === "rejected")
      .map((result) => result.reason)
    return {
      matchedCount: listeners.length,
      failures: [...filterFailures, ...callbackFailures],
    }
  }

  async emitAndWait(eventName: "event", ...args: GlobalBusEvents["event"]): Promise<boolean> {
    const outcome = await this.dispatchEvent(eventName, args)
    if (outcome.failures.length > 0) {
      throw new AggregateError(outcome.failures, `${outcome.failures.length} global bus listener(s) failed`)
    }
    return outcome.matchedCount > 0
  }

  deliveryActivitySnapshot(occurrenceID?: string) {
    return [...this.activeDeliveries.entries()]
      .filter(([, delivery]) => occurrenceID === undefined || delivery.occurrenceID === occurrenceID)
      .map(([deliveryID, delivery]) => ({
        delivery_id: deliveryID,
        occurrence_id: delivery.occurrenceID,
        pending: [...delivery.pending.values()].sort((left, right) => compareCodePoints(left.id, right.id)),
      }))
      .sort(
        (left, right) =>
          compareCodePoints(left.occurrence_id, right.occurrence_id) ||
          compareCodePoints(left.delivery_id, right.delivery_id),
      )
  }

  hasDurableTargets() {
    return this.durableListeners.size > 0
  }

  deliveryTargets(eventName: "event", event: GlobalEvent) {
    const matched: Array<{
      id: string
      durable: boolean
      effectContract?: "idempotent_by_occurrence"
      deliver: () => unknown
    }> = []
    for (const registration of [...this.registrations]) {
      const outcome = this.evaluateRegistrationMatch(registration, eventName, event)
      if (outcome.matched === "error") {
        log.warn("transient global bus filter failed", {
          subscriberID: registration.id,
          source: registration.source,
          error: errorMessage(outcome.error),
        })
        continue
      }
      if (!outcome.matched) continue
      matched.push({
        id: registration.id,
        durable: registration.durable,
        effectContract: registration.effectContract,
        deliver: () => Reflect.apply(registration.callback, this, [event]),
      })
    }
    return matched
  }
}

function errorMessage(error: unknown): string {
  if (error instanceof AggregateError) {
    const causes = error.errors.map(errorMessage).filter(Boolean)
    return causes.length > 0 ? `${error.message}: ${causes.join("; ")}` : error.message
  }
  if (error instanceof Error) return error.message
  return String(error)
}

export const GlobalBus = new GlobalEventBus()
export const GlobalDisposed = BusEvent.define("global.disposed", z.object({}))
