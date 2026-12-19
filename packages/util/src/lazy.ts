export function lazy<T>(fn: () => T): (() => T) & { reset(): void } {
  let current: { value: T } | undefined

  function load(): T {
    if (current) return current.value
    const entry = { value: fn() }
    current = entry
    if (entry.value instanceof Promise) {
      // A reset can install a new load while the previous one is in flight.
      void entry.value.catch(() => {
        if (current === entry) current = undefined
      })
    }
    return entry.value
  }

  load.reset = () => {
    current = undefined
  }
  return load
}
