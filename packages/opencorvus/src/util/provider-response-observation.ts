import type { ReadableStreamActivitySettlement, ReadableStreamErrorFacts } from "./stream-activity"
import type { StreamRequestIdentity } from "../session/stream-request"

export type ProviderRequestContext = Readonly<{
  sessionID: string
  affinity?: string
  interaction?: "conversation-agent" | "conversation-subagent" | "conversation-background" | "conversation-compaction"
  origin: "user" | "agent"
  streamRequest: Readonly<StreamRequestIdentity>
  activity?: Readonly<{ id: string; attempt: number; assistantMessageID?: string }>
}>

// The SDK can dispatch several callers concurrently through one transport.
// Bind each immutable caller to its own init object, outside the wire headers.
export type PhysicalRequestContext = ProviderRequestContext | Readonly<{ origin: "agent" }>
const requests = new WeakMap<RequestInit, PhysicalRequestContext>()

export function bindProviderRequestContext(init: RequestInit, context: PhysicalRequestContext) {
  requests.set(init, context)
}

export function providerRequestContext(init: RequestInit | undefined) {
  const context = init && requests.get(init)
  return context && "streamRequest" in context ? context : undefined
}

export function providerRequestOrigin(init: RequestInit | undefined) {
  return init && requests.get(init)?.origin
}

export interface ProviderResponseObserver {
  onBind(context?: ProviderRequestContext): void
  onChunk(byteLength: number): void
  onSettlement(settlement: ReadableStreamActivitySettlement, error?: ReadableStreamErrorFacts): void
  onObservationError(): void
}

export class ProviderResponseObserverConflictError extends Error {
  override readonly name = "ProviderResponseObserverConflictError"
  readonly code = "PROVIDER_RESPONSE_OBSERVER_CONFLICT"

  constructor() {
    super("Provider Response already has an observation owner.")
  }
}

const observers = new WeakMap<Response, ProviderResponseObserver>()

/** Bind diagnostics to the exact Response without consuming its body. */
export function registerProviderResponseObserver(response: Response, observer: ProviderResponseObserver): void {
  if (observers.has(response)) throw new ProviderResponseObserverConflictError()
  const onObservationError = () => {
    try {
      observer.onObservationError()
    } catch {
      // Diagnostic failure cannot replace the physical stream's result.
    }
  }
  const forward = (callback: () => void) => {
    try {
      callback()
    } catch {
      onObservationError()
    }
  }
  observers.set(response, {
    onBind: (context) => forward(() => observer.onBind(context)),
    onChunk: (byteLength) => forward(() => observer.onChunk(byteLength)),
    onSettlement: (settlement, error) => forward(() => observer.onSettlement(settlement, error)),
    onObservationError,
  })
}

/** Consume only this object binding; the existing reader owner performs onBind. */
export function takeProviderResponseObserver(response: Response): ProviderResponseObserver | undefined {
  const observer = observers.get(response)
  observers.delete(response)
  return observer
}
