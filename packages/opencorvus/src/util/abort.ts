/**
 * Creates an AbortController that automatically aborts after a timeout.
 *
 * Uses bind() instead of arrow functions to avoid capturing the surrounding
 * scope in closures. Arrow functions like `() => controller.abort()` capture
 * request bodies and other large objects, preventing GC for the timer lifetime.
 *
 * @param ms Timeout in milliseconds
 * @returns Object with controller, signal, and clearTimeout function
 */
export function abortAfter(ms: number) {
  const controller = new AbortController()
  const id = setTimeout(controller.abort.bind(controller), ms)
  return {
    controller,
    signal: controller.signal,
    clearTimeout: () => globalThis.clearTimeout(id),
  }
}

/**
 * Combines multiple AbortSignals with a timeout.
 *
 * @param ms Timeout in milliseconds
 * @param signals Additional signals to combine
 * @returns Combined signal that aborts on timeout or when any input signal aborts
 */
export function abortAfterAny(ms: number, ...signals: AbortSignal[]) {
  const timeout = abortAfter(ms)
  const signal = AbortSignal.any([timeout.signal, ...signals])
  const clear = () => {
    signal.removeEventListener("abort", timeout.clearTimeout)
    timeout.clearTimeout()
  }
  if (signal.aborted) clear()
  else signal.addEventListener("abort", timeout.clearTimeout, { once: true })
  return {
    signal,
    clearTimeout: clear,
  }
}

/** Resume a retry wait at its deadline or when any owner cancels.
 * The caller owns classification and settlement of the wake reason. */
export function sleepAbortable(ms: number, owner?: AbortSignal, options?: { ref?: boolean }): Promise<void> {
  if (ms <= 0 || owner?.aborted) return Promise.resolve()
  const signal = owner && AbortSignal.any([owner])
  return new Promise((resolve) => {
    const onAbort = () => {
      clearTimeout(timer)
      resolve()
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort)
      resolve()
    }, ms)
    if (options?.ref === false) timer.unref?.()
    signal?.addEventListener("abort", onAbort, { once: true })
  })
}

/** Stop awaiting an operation as soon as its physical owner is fenced. The
 * operation must also observe the same signal before each durable side effect;
 * this helper only controls the caller's wait authority. */
export function awaitWithAbort<T>(operation: PromiseLike<T>, owner?: AbortSignal): Promise<T> {
  const pending = Promise.resolve(operation)
  if (!owner) return pending
  // Another consumer can stop propagation of the owner's abort event.
  const signal = AbortSignal.any([owner])
  const wait = Promise.withResolvers<T>()
  const abort = () => wait.reject(signal.reason)
  if (signal.aborted) abort()
  else signal.addEventListener("abort", abort, { once: true })
  // The operation has already started, even if its owner cancelled during startup.
  pending.then(wait.resolve, wait.reject)
  return wait.promise.finally(() => signal.removeEventListener("abort", abort))
}
