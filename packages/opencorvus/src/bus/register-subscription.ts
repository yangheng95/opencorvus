import { DurableBusSubscriptionIdentityConflictError } from "./global"
import { isBusTraceEnabled, traceBus } from "../util/debug-trace"
import { ownerVerifierID } from "./outbox-facts"
import { log, runtimeSubscriberPrefix, state, type Envelope, type Subscription, type WildcardSubscription } from "./bus-subscriptions"

let subscriptionSequence = 0

export function registerSubscription(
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
  const match = subscriptions.get(type) ?? []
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
