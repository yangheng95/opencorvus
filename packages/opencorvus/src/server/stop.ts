type RuntimeHandoff = { releaseHandoff(commit?: boolean): void | Promise<void> }

/** One rejected settlement shared by stop, managed shutdown and runtime transfer. */
export class ListenerSettlementError extends AggregateError {
  override readonly name = "ListenerSettlementError"

  constructor(readonly listenerStopped: boolean, failures: unknown[]) {
    super(failures, (listenerStopped ? "Listener stopped with cleanup failures" : "Listener stop failed") +
      ": " + failures.map(error => error instanceof Error ? error.message : String(error)).join(", "))
  }
}

/** The runtime's real cancellation boundary releases handlers which may be
 * holding listener drain. Both operations retain their original owner until
 * joined; a failed drain rolls back only the exact completed handoff. */
export async function settleRuntimeAndQuiesceListener<T extends RuntimeHandoff>(input: {
  settle(onRuntimeCancellationRequested: () => void): Promise<T>
  quiesce(): Promise<void>
  commitStopped?: (release: RuntimeHandoff["releaseHandoff"]) => Promise<void>
}): Promise<T> {
  const cancellation = Promise.withResolvers<void>()
  let cancellationRequested = false
  const settlement = Promise.resolve().then(() => input.settle(() => {
    cancellationRequested = true
    cancellation.resolve()
  }))
  void settlement.then(
    () => {
      if (!cancellationRequested) cancellation.reject(new Error("Runtime settlement completed without cancellation readiness"))
    },
    cancellation.reject,
  )
  const [listener, runtime] = await Promise.allSettled([
    cancellation.promise.then(() => input.quiesce()),
    settlement,
  ])
  if (runtime.status === "rejected") {
    const failures =
      listener.status === "rejected" && listener.reason !== runtime.reason
        ? [listener.reason, runtime.reason]
        : [runtime.reason]
    if (failures.length === 1) throw failures[0]
    throw new AggregateError(failures, "Server listener quiesce and runtime settlement failed")
  }
  if (listener.status === "rejected") {
    const failures: unknown[] = [listener.reason]
    try {
      // A physically stopped listener cannot resume admission. Finish its
      // original handoff before propagating the exact cleanup disposition.
      const stopped = listener.reason instanceof ListenerSettlementError && listener.reason.listenerStopped
      if (stopped && input.commitStopped) await input.commitStopped(runtime.value.releaseHandoff)
      else await runtime.value.releaseHandoff(stopped)
    } catch (error) {
      failures.push(error)
    }
    if (failures.length === 1) throw failures[0]
    throw new AggregateError(failures, "Server listener quiesce and runtime settlement failed")
  }
  return runtime.value
}

const MAX_TIMER_DELAY_MS = 2_147_483_647

export async function stopServerWithTimeout(input: {
  stop: () => void | Promise<void>
  timeoutMilliseconds: number
  onStopError: (error: unknown) => void
  onTimeout: (error: Error) => void
}): Promise<void> {
  if (
    !Number.isFinite(input.timeoutMilliseconds) ||
    input.timeoutMilliseconds <= 0 ||
    input.timeoutMilliseconds > MAX_TIMER_DELAY_MS
  ) {
    throw new RangeError(
      `stopServerWithTimeout requires timeoutMilliseconds to be a finite number in (0, ${MAX_TIMER_DELAY_MS}], got ${input.timeoutMilliseconds}`,
    )
  }
  let timer: ReturnType<typeof setTimeout> | undefined
  const stop = Promise.resolve().then(input.stop).then(
    () => ({ status: "fulfilled" as const }),
    (error: unknown) => {
      try { input.onStopError(error) }
      catch (diagnosticError) {
        if (diagnosticError !== error) error = new AggregateError([error, diagnosticError], "Server stop and error reporting failed")
      }
      return { status: "rejected" as const, error }
    },
  )
  try {
    const result = await Promise.race([
      stop,
      new Promise<{ status: "timeout"; error: Error }>((resolve) => {
        timer = setTimeout(() => {
          let error: Error = new Error(`Server stop timed out after ${input.timeoutMilliseconds}ms`)
          try { input.onTimeout(error) }
          catch (callbackError) {
            error = new AggregateError([error, callbackError], "Server stop timeout reporting failed")
          }
          resolve({ status: "timeout", error })
        }, input.timeoutMilliseconds)
      }),
    ])
    if (result.status === "timeout") {
      // Detect the original deadline without abandoning Bun's pending stop.
      // The CLI's timeout callback owns failed process exit for an
      // uncooperative listener; other callers retain their original owner.
      const terminal = await stop
      if (terminal.status === "rejected") {
        throw new AggregateError([result.error, terminal.error], "Server stop timed out and subsequently failed")
      }
      throw result.error
    }
    if (result.status === "rejected") throw result.error
  } finally {
    if (timer) clearTimeout(timer)
  }
}
