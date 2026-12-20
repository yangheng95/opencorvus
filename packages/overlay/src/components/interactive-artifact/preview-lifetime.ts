export function pageNumber(draft: string, total: number): number | undefined {
  const text = draft.trim()
  const page = Number(text)
  return /^[0-9]+$/.test(text) && page >= 1 && page <= total ? page : undefined
}

export function displayProperty(value: unknown, locale: string): string {
  if (typeof value === "number") return value.toLocaleString(locale, { maximumSignificantDigits: 15 })
  if (Array.isArray(value)) return value.map((item) => displayProperty(item, locale)).join(", ")
  if (value && typeof value === "object") {
    return Object.entries(value)
      .map(([key, item]) => key + " = " + displayProperty(item, locale))
      .join("\n")
  }
  return String(value)
}

export type RenderState = { status: "loading" | "ready" | "retired" } | { status: "failed"; cause: unknown }

export function rendererLifetime(publish: (state: RenderState) => void) {
  let status: RenderState["status"] = "loading"
  publish({ status })
  function transition(state: RenderState) {
    if (status === "retired" || (status === "failed" && state.status !== "retired")) return
    status = state.status
    publish(state)
  }
  return {
    ready: () => transition({ status: "ready" }),
    fail: (cause: unknown) => transition({ status: "failed", cause }),
    retire: () => transition({ status: "retired" }),
  }
}

/** One consumer per source generation. The resource cache owns object URLs. */
export function previewSubscription() {
  let current: AbortController | undefined
  function retire() {
    current?.abort()
    current = undefined
  }
  return {
    retire,
    replace() {
      retire()
      current = new AbortController()
      return current.signal
    },
  }
}
