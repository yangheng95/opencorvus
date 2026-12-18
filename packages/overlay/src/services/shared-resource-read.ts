export function resourceAbortReason(signal: AbortSignal): unknown {
  return signal.reason ?? new DOMException("Resource request aborted", "AbortError")
}

/** The owner decides how long to retain a result. Each consumer owns only its wait. */
export function shareResourceRead<T = string>(load: (signal: AbortSignal) => Promise<T>) {
  const controller = new AbortController()
  const promise = load(controller.signal)
  let consumers = 0
  let settled = false
  const settle = () => { settled = true }
  promise.then(settle, settle)

  function read(signal?: AbortSignal): Promise<T> {
    if (signal?.aborted) return Promise.reject(resourceAbortReason(signal))
    consumers++
    return new Promise<T>((resolve, reject) => {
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

export type SharedResourceRead<T = string> = ReturnType<typeof shareResourceRead<T>>

/** One open document owns these reads. A refresh can retain completed files
 * outside the reported change, but each pass claims its own dependencies. */
export function createDocumentReads<T>() {
  type Entry = {
    pass: AbortSignal
    promise: Promise<T>
    pending?: AbortController
    consumers: Set<number | string | undefined>
  }
  const entries = new Map<string, Entry>()

  function remove(path: string) {
    const entry = entries.get(path)
    entries.delete(path)
    entry?.pending?.abort()
  }

  function begin(pass: AbortSignal, load: (path: string, signal: AbortSignal) => Promise<T>) {
    function read(path: string, consumer?: number | string): Promise<T> {
      pass.throwIfAborted()
      let entry = entries.get(path)
      if (entry && entry.pass !== pass) {
        if (entry.pending) {
          remove(path)
          entry = undefined
        } else {
          entry.pass = pass
          entry.consumers.clear()
        }
      }
      if (!entry) {
        const pending = new AbortController()
        const signal = AbortSignal.any([pass, pending.signal])
        const promise = load(path, signal).then(value => {
          signal.throwIfAborted()
          const active = entries.get(path)
          if (active?.pending === pending) active.pending = undefined
          return value
        })
        entry = { pass, promise, pending, consumers: new Set() }
        entries.set(path, entry)
      }
      // A static declaration pins the file alongside any dynamic image keys.
      entry.consumers.add(consumer)
      return entry.promise
    }

    function prune() {
      if (pass.aborted) return
      for (const [path, entry] of entries) if (entry.pass !== pass) remove(path)
    }
    return { read, prune }
  }

  return {
    begin,
    get size() { return entries.size },
    keys: () => entries.keys(),
    invalidate(paths?: readonly string[]) {
      for (const path of paths ?? entries.keys()) remove(path)
    },
    release(path: string, consumer: number | string) {
      const entry = entries.get(path)
      if (entry?.consumers.delete(consumer) && !entry.consumers.size) remove(path)
    },
  }
}
