import { Bus } from "@/bus"
import { Database } from "../storage/db"
import { Context } from "@/util/context"
import { SessionPromptState } from "./prompt/state"
import { HostProcessingFaultError } from "@/llm/host-fault"
import { SessionPromptOwner } from "./prompt/owner"

/** Explicit mutation refusal. Keep the detailed reason in host diagnostics only. */
export class ImmutableContentError extends HostProcessingFaultError {
  constructor(
    message: string,
    readonly code: "immutable_part" | "immutable_message" | "immutable_tool_request" | "immutable_tool_outcome" = "immutable_part",
  ) {
    super(message)
  }
}

const processorOwner = Context.create<{ sessionID: string; generation?: string; owner: AbortSignal }>("processor-write")

export function processorWrites(sessionID: string, owner: AbortSignal) {
  const generation = SessionPromptState.generationForOwner(sessionID, owner)
  return <T>(fn: () => T) => processorOwner.provide({ sessionID, owner, generation }, fn)
}

/** Clear any ambient processor write owner before entering an independent execution loop. */
export function withoutProcessorWrites<T>(fn: () => T): T {
  return processorOwner.without(fn)
}

/**
 * Run a SQLite mutation transaction while keeping `processorOwner` strictly inside the
 * synchronous SQLite callback. Post-commit `Database.effect` / `Bus` callbacks drain
 * outside `processorOwner` so subscribers and detached workers never inherit a turn's
 * prompt generation authority.
 */
export function withMutationTransaction<T>(
  callback: (db: Database.TxOrDb) => T,
  ...synchronousOnly: T extends PromiseLike<unknown> ? [never] : []
): T {
  const execution = processorOwner.tryUse()
  if (!execution || Database.hasActiveTransaction()) return Database.immediateTransaction(callback, ...synchronousOnly)
  return processorOwner.without(() =>
    Database.immediateTransaction((db) => processorOwner.provide(execution, () => callback(db)), ...synchronousOnly),
  )
}

export function withExternalMutationTransaction<T>(
  sessionID: string,
  mutate: (db: Database.TxOrDb) => T,
  ...synchronousOnly: T extends PromiseLike<unknown> ? [never] : []
): T {
  // Physical process observation must never run under the SQLite writer lock.
  const observed = !Database.hasActiveTransaction() && SessionPromptState.localPromptOccupancy(sessionID).status === "unowned"
    ? SessionPromptOwner.observeCurrent(sessionID)
    : undefined
  return withMutationTransaction(db => {
    assertMutationOwner(db, sessionID, true, observed)
    return mutate(db)
  }, ...synchronousOnly)
}

export function assertExternalMutationAllowed(sessionID: string) {
  withExternalMutationTransaction(sessionID, () => undefined)
}

function assertPromptIdle(db: Database.TxOrDb, sessionID: string, observed?: SessionPromptOwner.ObservedAuthority) {
  const local = SessionPromptState.localPromptOccupancy(sessionID)
  if (local.status === "busy") throw new BusyError(sessionID)
  const owner = SessionPromptOwner.currentInTransaction(db, sessionID)
  if (!owner) return
  if (local.status === "unowned" && SessionPromptOwner.releaseDeadStandbyOrSettledInTransaction(db, owner, observed)) {
    return
  }
  if (
    local.status === "idle_standby" &&
    owner.generation === local.generation &&
    owner.active_input_message_id === null
  ) {
    return
  }
  if (
    local.status === "unowned" &&
    observed &&
    observed.observation !== "dead_or_reused" &&
    SessionPromptOwner.sameAuthority(owner, observed.authority) &&
    SessionPromptOwner.isIdleStandbyInTransaction(db, owner)
  ) {
    throw new BusyError(sessionID, {
      reason: "live_peer_standby",
      ownerPid: owner.owner_pid,
    })
  }
  throw new BusyError(sessionID)
}

export function assertMutationOwner(
  db: Database.TxOrDb,
  sessionID: string,
  external = false,
  observed?: SessionPromptOwner.ObservedAuthority,
) {
  Bus.assertSubscriberActive()
  const execution = processorOwner.tryUse()
  if (execution?.sessionID === sessionID && execution.generation) {
    if (SessionPromptState.generationForOwner(sessionID, execution.owner) !== execution.generation ||
        SessionPromptOwner.currentInTransaction(db, sessionID)?.generation !== execution.generation) {
      throw new SessionPromptOwner.GenerationLostError(sessionID)
    }
    return
  }
  if (external || execution?.sessionID === sessionID) assertPromptIdle(db, sessionID, observed)
}

export type BusyErrorReason = "active" | "live_peer_standby"

export class BusyError extends Error {
  readonly reason: BusyErrorReason
  readonly ownerPid?: number

  constructor(
    public readonly sessionID: string,
    options?: {
      reason?: BusyErrorReason
      ownerPid?: number
    },
  ) {
    const reason = options?.reason ?? "active"
    const ownerPid = options?.ownerPid
    super(
      reason === "live_peer_standby"
        ? `Session ${sessionID} is held in idle standby by another live OpenCorvus process${ownerPid ? ` (PID ${ownerPid})` : ""}`
        : `Session ${sessionID} is busy`,
    )
    this.reason = reason
    this.ownerPid = ownerPid
  }
}
