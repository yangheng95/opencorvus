export const RUNTIME_EXECUTION_KINDS = [
  "task_control_activation",
  "task_cancellation",
  "scheduler_event_fire",
  "scheduler_automation_fire",
  "session_wake_loop",
  "protocol_publication",
  "detached_dispatch_pipeline",
  "declarative_hook_async",
  "database_checkpoint",
] as const
export type RuntimeExecutionKind = (typeof RUNTIME_EXECUTION_KINDS)[number]

export class RuntimeExecutionAdmissionClosedError extends Error {
  override readonly name = "RuntimeExecutionAdmissionClosedError"

  constructor(public readonly kind: RuntimeExecutionKind) {
    super(`Runtime execution admission is closed for ${kind}`)
  }

  toObject() {
    return { name: this.name, data: { kind: this.kind, message: this.message } }
  }
}

export class RuntimeExecutionSettlementInactivityError extends Error {
  override readonly name = "RuntimeExecutionSettlementInactivityError"

  constructor(
    public readonly kinds: readonly RuntimeExecutionKind[],
    public readonly labels: readonly string[],
    public readonly inactivityTimeoutMilliseconds: number,
  ) {
    super(
      `Runtime execution settlement made no progress for ${inactivityTimeoutMilliseconds}ms; ` +
        `${labels.length} execution(s) remain: ${labels.join(", ")}`,
    )
  }
}

const MAX_TIMER_DELAY_MS = 2_147_483_647

export async function waitForRuntimeSettlementIdle(input: {
  signal?: AbortSignal
  snapshot(): Array<{ label: string; settled: Promise<void> }>
  inactivityTimeoutMilliseconds: number
  inactivityError(labels: string[]): Error
}): Promise<void> {
  if (
    !Number.isInteger(input.inactivityTimeoutMilliseconds) ||
    input.inactivityTimeoutMilliseconds <= 0 ||
    input.inactivityTimeoutMilliseconds > MAX_TIMER_DELAY_MS
  ) {
    throw new Error(`Invalid runtime settlement inactivity timeout ${input.inactivityTimeoutMilliseconds}`)
  }
  // A snapshot can keep returning the same physical owner while its siblings
  // finish. Subscribe once and wake the current wait on either outcome.
  const signal = input.signal && AbortSignal.any([input.signal])
  const observed = new WeakSet<Promise<void>>()
  let notify: () => void
  const progress = () => notify()
  for (;;) {
    signal?.throwIfAborted()
    const pending = input.snapshot()
    if (pending.length === 0) return
    const wake = Promise.withResolvers<void>()
    notify = wake.resolve
    for (const { settled } of pending) {
      if (observed.has(settled)) continue
      observed.add(settled)
      void settled.then(progress, progress)
    }
    const abort = () => wake.reject(signal?.reason)
    signal?.addEventListener("abort", abort, { once: true })
    const timer = setTimeout(() => {
      wake.reject(input.inactivityError(pending.map(({ label }) => label)))
    }, input.inactivityTimeoutMilliseconds)
    try {
      signal?.throwIfAborted()
      await wake.promise
    } finally {
      signal?.removeEventListener("abort", abort)
      clearTimeout(timer)
    }
  }
}

type TaskActivation = Readonly<{
  taskID: string
  ingressID: string
  activationID: string
  ownerOccurrenceID: string
}>

type Entry = {
  activation?: TaskActivation
  kind: RuntimeExecutionKind
  label: string
  settled: Promise<void>
  requestCancellation(reason: unknown): void
}

export type RuntimeExecutionReservation = {
  readonly kind: RuntimeExecutionKind
  readonly label: string
  readonly signal: AbortSignal
  bindTaskActivation(activation: TaskActivation): void
  cancel(reason: unknown): void
  onCancel(cancel: (reason: unknown) => void): void
  settleWith(operation: Promise<unknown>): void
  settle(): void
}

type RuntimeExecutionSettlementGate = Disposable & {
  closeAdmission(kinds: readonly RuntimeExecutionKind[]): void
  requestCancellation(kinds: readonly RuntimeExecutionKind[], reason: unknown): void
  waitForIdle(kinds: readonly RuntimeExecutionKind[], inactivityTimeoutMilliseconds?: number): Promise<void>
  commit(): void
}

const entries = new Set<Entry>()
const closedAdmission = new Map<RuntimeExecutionKind, symbol>()
const admissionReopenedListeners = new Map<RuntimeExecutionKind, Set<() => void>>()
let activeGate: symbol | undefined

export namespace RuntimeExecutionSettlement {
  export function assertAdmissionOpen(kind: RuntimeExecutionKind): void {
    if (closedAdmission.has(kind)) throw new RuntimeExecutionAdmissionClosedError(kind)
  }

  export function taskActivationSettled(
    identity: TaskActivation,
    localOccurrenceID: string,
    observe: (ownerID: string) => "dead_or_reused" | "exact_live" | "unknown_live",
  ) {
    if (identity.ownerOccurrenceID === localOccurrenceID) {
      return ownsTaskActivation(identity) ? "local_active" : "settled"
    }
    const observation = observe(identity.ownerOccurrenceID)
    return observation === "dead_or_reused" ? "settled" : observation
  }

  export function ownsTaskActivation(identity: TaskActivation): boolean {
    for (const { activation } of entries) {
      if (activation && activation.taskID === identity.taskID && activation.ingressID === identity.ingressID &&
          activation.activationID === identity.activationID && activation.ownerOccurrenceID === identity.ownerOccurrenceID) return true
    }
    return false
  }

  /**
   * Cancel and join every in-process `task_control_activation` reservation
   * belonging to `taskID` (both pre-lease reservations labelled with the
   * task prefix and bound activations) before publishing stop settlement.
   */
  export async function cancelAndWaitTaskActivations(input: {
    taskID: string
    reason: unknown
    inactivityTimeoutMilliseconds: number
    signal?: AbortSignal
  }): Promise<void> {
    const labelPrefix = `task-control:${input.taskID}:`
    const matchesTask = (entry: Entry) =>
      entry.kind === "task_control_activation" &&
      (entry.activation ? entry.activation.taskID === input.taskID : entry.label.startsWith(labelPrefix))
    input.signal?.throwIfAborted()
    // Freeze this wave before cancellation callbacks can admit successors.
    const wave = [...entries].filter(matchesTask)
    const failures: unknown[] = []
    for (const entry of wave) {
      input.signal?.throwIfAborted()
      try {
        entry.requestCancellation(input.reason)
      } catch (error) {
        failures.push(error)
      }
    }
    if (failures.length) throw new AggregateError(failures, `Task activation cancellation failed for ${input.taskID}`)
    return waitForRuntimeSettlementIdle({
      signal: input.signal,
      snapshot: () => wave.filter(entry => entries.has(entry)),
      inactivityTimeoutMilliseconds: input.inactivityTimeoutMilliseconds,
      inactivityError: (labels) =>
        new RuntimeExecutionSettlementInactivityError(
          ["task_control_activation"],
          labels,
          input.inactivityTimeoutMilliseconds,
        ),
    })
  }

  export function reserve(kind: RuntimeExecutionKind, label: string): RuntimeExecutionReservation {
    assertAdmissionOpen(kind)
    const controller = new AbortController()
    const cancellationCallbacks = new Set<(reason: unknown) => void>()
    const { promise: settled, resolve: finish } = Promise.withResolvers<void>()
    let attached = false
    let finished = false
    let cancellationDispatched = false
    const complete = () => {
      if (finished) return
      finished = true
      cancellationCallbacks.clear()
      entries.delete(entry)
      finish()
    }
    const entry: Entry = {
      kind,
      label,
      settled,
      requestCancellation(reason) {
        if (!controller.signal.aborted) controller.abort(reason)
        if (cancellationDispatched) return
        cancellationDispatched = true
        const callbacks = [...cancellationCallbacks]
        cancellationCallbacks.clear()
        const failures: unknown[] = []
        for (const cancel of callbacks) {
          try {
            cancel(reason)
          } catch (error) {
            failures.push(error)
          }
        }
        if (failures.length > 0) {
          throw new AggregateError(failures, `Runtime execution cancellation failed for ${label}`)
        }
      },
    }
    entries.add(entry)
    return {
      kind,
      label,
      signal: controller.signal,
      bindTaskActivation(activation) {
        if (kind !== "task_control_activation" || entry.activation || attached || finished) {
          throw new Error('Invalid Task activation binding for ' + label)
        }
        entry.activation = { ...activation }
      },
      cancel(reason) {
        entry.requestCancellation(reason)
      },
      onCancel(cancel) {
        if (finished) return
        if (controller.signal.aborted) {
          cancel(controller.signal.reason)
          return
        }
        cancellationCallbacks.add(cancel)
      },
      settleWith(operation) {
        if (attached || finished) throw new Error(`Runtime execution reservation ${label} was already settled`)
        attached = true
        void Promise.resolve(operation).finally(complete).catch(() => undefined)
      },
      settle() {
        if (attached || finished) return
        attached = true
        complete()
      },
    }
  }

  export function acquireSettlementGate(): RuntimeExecutionSettlementGate {
    if (activeGate) throw new Error("Runtime execution settlement is already in progress")
    const token = Symbol("runtime-execution-settlement")
    activeGate = token
    const ownedKinds = new Set<RuntimeExecutionKind>()
    let committed = false
    return {
      closeAdmission(kinds) {
        for (const kind of kinds) {
          const owner = closedAdmission.get(kind)
          if (owner && owner !== token) throw new Error(`Runtime execution admission for ${kind} is already closed`)
          closedAdmission.set(kind, token)
          ownedKinds.add(kind)
        }
      },
      requestCancellation(kinds, reason) {
        const selected = new Set(kinds)
        const failures: unknown[] = []
        for (const entry of entries) {
          if (!selected.has(entry.kind)) continue
          try {
            entry.requestCancellation(reason)
          } catch (error) {
            failures.push(error)
          }
        }
        if (failures.length > 0) {
          throw new AggregateError(failures, "Runtime execution cancellation request failed")
        }
      },
      async waitForIdle(kinds, inactivityTimeoutMilliseconds) {
        if (
          inactivityTimeoutMilliseconds !== undefined &&
          (!Number.isInteger(inactivityTimeoutMilliseconds) ||
            inactivityTimeoutMilliseconds <= 0 ||
            inactivityTimeoutMilliseconds > MAX_TIMER_DELAY_MS)
        ) {
          throw new Error(`Invalid runtime execution settlement inactivity timeout ${inactivityTimeoutMilliseconds}`)
        }
        const selected = new Set(kinds)
        if (inactivityTimeoutMilliseconds === undefined) {
          for (;;) {
            const pending = [...entries].filter((entry) => selected.has(entry.kind)).map((entry) => entry.settled)
            if (pending.length === 0) return
            await Promise.allSettled(pending)
          }
        }
        await waitForRuntimeSettlementIdle({
          snapshot: () =>
            [...entries]
              .filter((entry) => selected.has(entry.kind))
              .map((entry) => ({ label: entry.label, settled: entry.settled })),
          inactivityTimeoutMilliseconds,
          inactivityError: (labels) =>
            new RuntimeExecutionSettlementInactivityError([...selected], labels, inactivityTimeoutMilliseconds),
        })
      },
      commit() {
        if (activeGate !== token) throw new Error("Runtime execution settlement gate is no longer authoritative")
        committed = true
      },
      [Symbol.dispose]() {
        if (activeGate !== token) return
        const reopened: RuntimeExecutionKind[] = []
        for (const kind of ownedKinds) {
          if (closedAdmission.get(kind) !== token) continue
          closedAdmission.delete(kind)
          reopened.push(kind)
        }
        activeGate = undefined
        if (committed) return
        const failures: unknown[] = []
        for (const kind of reopened) {
          for (const listener of [...(admissionReopenedListeners.get(kind) ?? [])]) {
            try {
              listener()
            } catch (error) {
              failures.push(error)
            }
          }
        }
        if (failures.length > 0) {
          throw new AggregateError(failures, "Runtime execution admission reopen listeners failed")
        }
      },
    }
  }

  export function onAdmissionReopened(kind: RuntimeExecutionKind, listener: () => void): Disposable {
    const listeners = admissionReopenedListeners.get(kind) ?? new Set<() => void>()
    listeners.add(listener)
    admissionReopenedListeners.set(kind, listeners)
    return {
      [Symbol.dispose]() {
        listeners.delete(listener)
        if (listeners.size === 0 && admissionReopenedListeners.get(kind) === listeners) {
          admissionReopenedListeners.delete(kind)
        }
      },
    }
  }

  export function snapshot(): Array<{ kind: RuntimeExecutionKind; label: string }> {
    return [...entries].map(({ kind, label }) => ({ kind, label }))
  }
}
