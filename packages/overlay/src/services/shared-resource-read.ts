export function resourceAbortReason(signal: AbortSignal): unknown {
  return signal.reason ?? new DOMException("Resource request aborted", "AbortError")
}

/** The owner decides how long to retain a result. Each consumer owns only its wait. */
export function shareResourceRead(load: (signal: AbortSignal) => Promise<string>) {
  const controller = new AbortController()
  const promise = load(controller.signal)
  let consumers = 0
  let settled = false
  const settle = () => { settled = true }
  promise.then(settle, settle)

  function read(signal?: AbortSignal): Promise<string> {
    if (signal?.aborted) return Promise.reject(resourceAbortReason(signal))
    consumers++
    return new Promise<string>((resolve, reject) => {
      let released = false
      function release() {
        if (released) return
        released = true
        signal?.removeEventListener("abort", abort)
        if (--consumers === 0 && !settled) {
          controller.abort(new DOMException("Resource request has no active consumers", "AbortError"))
        }
      }
      function abort() {
        release()
        reject(resourceAbortReason(signal!))
      }
      signal?.addEventListener("abort", abort, { once: true })
      promise.then(
        (value) => { release(); resolve(value) },
        (error) => { release(); reject(error) },
      )
    })
  }

  return { read, promise, signal: controller.signal }
}

export type SharedResourceRead = ReturnType<typeof shareResourceRead>
