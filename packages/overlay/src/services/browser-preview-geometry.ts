import { createSignal } from "solid-js"

/** The command tail serializes native writes. Keep a single outstanding drain
 * per binding, including when the requested bounds return to the previous key. */
export function createPreviewGeometry() {
  const [acknowledged, acknowledge] = createSignal("")
  const [pending, setPending] = createSignal<Promise<void>>()

  function reset() {
    acknowledge("")
    setPending(undefined)
  }

  function reconcile(
    desired: () => string,
    dispatch: () => Promise<string | undefined>,
    mounted: () => void,
  ): Promise<void> {
    const running = pending()
    if (running) return running
    const key = desired()
    if (!key || key === acknowledged()) return Promise.resolve()
    const drain: Promise<void> = Promise.resolve().then(async () => {
      try {
        while (pending() === drain) {
          const applied = await dispatch()
          if (pending() !== drain) return
          acknowledge(applied ?? "")
          const latest = desired()
          if (!latest) return
          if (latest === applied) {
            mounted()
            return
          }
        }
      } finally {
        if (pending() === drain) setPending(undefined)
      }
    })
    setPending(drain)
    return drain
  }

  return {
    reconcile, reset,
    syncing: () => Boolean(pending()),
    ready: (key: string) => Boolean(key && !pending() && key === acknowledged()),
  }
}
