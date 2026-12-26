import { ExecutionCancellationError, isExecutionCancellationError, type ExecutionCancellationOrigin } from "./cancellation"
import { awaitWithAbort } from "@/util/abort"

const missionPublicationOwners = new Map<
  string,
  {
    tail: Promise<void>
    entries: Map<string, Promise<unknown>>
    queued: Map<string, AbortController>
    idleWaiters: Set<() => void>
  }
>()
type RootSessionDestructiveOrigin = Omit<ExecutionCancellationOrigin, "targetSessionID" | "wakeID">
const rootSessionDestructiveScopes = new Map<string, Map<symbol, RootSessionDestructiveOrigin>>()

function rootSessionDestructiveOrigin(rootSessionID: string): RootSessionDestructiveOrigin | undefined {
  return rootSessionDestructiveScopes.get(rootSessionID)?.values().next().value
}

/**
 * Wait for the current physical owner of one durable wake identity to
 * settle. Callers may then re-evaluate durable state before deciding
 * whether the same wake still requires a different delivery phase.
 */
export async function waitForRootWakeSettlement(rootSessionID: string, wakeID: string): Promise<void> {
  const execution = missionPublicationOwners.get(rootSessionID)?.entries.get(wakeID)
  if (!execution) return
  await execution.catch(() => undefined)
}

/**
 * Serialize Mission acceptance publication within one root Session.
 * The wake ID belongs to the acceptance occurrence. Physical Task
 * activations are owned by their runtime execution reservations.
 * Joiners receive the writer's result and must verify their own request identity.
 */
export function runTaskRootIngress<T>(input: {
  rootSessionID: string
  wakeID: string
  run: () => Promise<T>
}): Promise<T> {
  const destructiveOrigin = rootSessionDestructiveOrigin(input.rootSessionID)
  if (destructiveOrigin) {
    return Promise.reject(
      new ExecutionCancellationError({
        source: "session_prompt",
        sessionID: input.rootSessionID,
        message: destructiveOrigin.reason,
        origin: {
          ...destructiveOrigin,
          targetSessionID: input.rootSessionID,
          wakeID: input.wakeID,
        },
      }),
    )
  }
  let ownership = missionPublicationOwners.get(input.rootSessionID)
  if (!ownership) {
    ownership = {
      tail: Promise.resolve(),
      entries: new Map(),
      queued: new Map(),
      idleWaiters: new Set(),
    }
    missionPublicationOwners.set(input.rootSessionID, ownership)
  }
  const existing = ownership.entries.get(input.wakeID)
  if (existing) return existing as Promise<T>

  const controller = new AbortController()
  ownership.queued.set(input.wakeID, controller)
  const execution = ownership.tail.then(() => {
    // Once run starts, only settlement can release this occurrence.
    ownership.queued.delete(input.wakeID)
    if (controller.signal.aborted) {
      if (!isExecutionCancellationError(controller.signal.reason)) {
        throw new Error(`Root Session wake ${input.wakeID} has an untyped cancellation reason`)
      }
      throw controller.signal.reason
    }
    return input.run()
  })
  ownership.entries.set(input.wakeID, execution)
  ownership.tail = execution.then(
    () => undefined,
    () => undefined,
  )
  void execution
    .finally(() => {
      const current = missionPublicationOwners.get(input.rootSessionID)
      if (!current || current.entries.get(input.wakeID) !== execution) return
      current.entries.delete(input.wakeID)
      if (current.entries.size > 0) return
      missionPublicationOwners.delete(input.rootSessionID)
      for (const resolve of current.idleWaiters) resolve()
      current.idleWaiters.clear()
    })
    .catch(() => undefined)
  return execution
}

export function cancelTaskRootIngresses(rootSessionID: string, origin: RootSessionDestructiveOrigin): number {
  const ownership = missionPublicationOwners.get(rootSessionID)
  if (!ownership) return 0
  let cancelled = 0
  for (const [wakeID, controller] of ownership.queued) {
    if (controller.signal.aborted) continue
    controller.abort(
      new ExecutionCancellationError({
        source: "session_prompt",
        sessionID: rootSessionID,
        message: origin.reason,
        origin: {
          ...origin,
          targetSessionID: rootSessionID,
          wakeID,
        },
      }),
    )
    cancelled += 1
  }
  return cancelled
}

export function assertSessionCreationAllowed(ancestorSessionIDs: readonly string[]): void {
  const blocked = ancestorSessionIDs
    .map((sessionID) => ({ sessionID, origin: rootSessionDestructiveOrigin(sessionID) }))
    .find((candidate) => candidate.origin)
  if (!blocked?.origin) return
  throw new ExecutionCancellationError({
    source: "session_prompt",
    sessionID: blocked.sessionID,
    message: blocked.origin.reason,
    origin: { ...blocked.origin, targetSessionID: blocked.sessionID },
  })
}

export function beginRootSessionDestructiveScope(
  rootSessionID: string,
  origin: RootSessionDestructiveOrigin,
): {
  cancelledWakes: number
  close(): void
} {
  const token = Symbol(rootSessionID)
  const scopes = rootSessionDestructiveScopes.get(rootSessionID) ?? new Map<symbol, RootSessionDestructiveOrigin>()
  scopes.set(token, origin)
  rootSessionDestructiveScopes.set(rootSessionID, scopes)
  const cancelledWakes = cancelTaskRootIngresses(rootSessionID, origin)
  let closed = false
  return {
    cancelledWakes,
    close() {
      if (closed) return
      closed = true
      const current = rootSessionDestructiveScopes.get(rootSessionID)
      if (!current?.delete(token)) return
      if (current.size === 0) rootSessionDestructiveScopes.delete(rootSessionID)
    },
  }
}

/** The shutdown writer persists recovery facts while this destructive scope fences new ingress. */
export function beginRootSessionProcessShutdownHandoff(
  rootSessionID: string,
  origin: RootSessionDestructiveOrigin,
) {
  return beginRootSessionDestructiveScope(rootSessionID, origin)
}

export async function waitForTaskRootIngressIdle(
  rootSessionID: string,
  inactivityTimeoutMs: number,
  signal?: AbortSignal,
): Promise<void> {
  signal?.throwIfAborted()
  if (!Number.isInteger(inactivityTimeoutMs) || inactivityTimeoutMs <= 0) {
    throw new Error(`Invalid root Session wake idle timeout ${inactivityTimeoutMs}`)
  }
  let remaining = missionPublicationOwners.get(rootSessionID)?.entries.size ?? 0
  if (remaining === 0) return
  let inactiveAt = Date.now() + inactivityTimeoutMs
  const pollMs = Math.min(250, Math.max(25, Math.floor(inactivityTimeoutMs / 10)))
  while (remaining > 0) {
    const ownership = missionPublicationOwners.get(rootSessionID)
    if (!ownership || ownership.entries.size === 0) return
    let timer: ReturnType<typeof setTimeout> | undefined
    let onIdle: (() => void) | undefined
    const step = new Promise<void>((resolve) => {
      onIdle = () => resolve()
      ownership.idleWaiters.add(onIdle)
      timer = setTimeout(resolve, pollMs)
    })
    try {
      await awaitWithAbort(step, signal)
    } finally {
      if (timer !== undefined) clearTimeout(timer)
      if (onIdle) ownership.idleWaiters.delete(onIdle)
    }
    signal?.throwIfAborted()
    const next = missionPublicationOwners.get(rootSessionID)?.entries.size ?? 0
    if (next === 0) return
    if (next !== remaining) {
      remaining = next
      inactiveAt = Date.now() + inactivityTimeoutMs
      continue
    }
    if (Date.now() >= inactiveAt) {
      throw new Error(
        `Root Session ${rootSessionID} root ingress delivery made no settlement progress for ${inactivityTimeoutMs}ms; ${remaining} wake(s) remain`,
      )
    }
  }
}

export function taskRootIngressSnapshot(rootSessionID: string) {
  const ownership = missionPublicationOwners.get(rootSessionID)
  return ownership ? { entries: ownership.entries.size, idleWaiters: ownership.idleWaiters.size } : undefined
}
