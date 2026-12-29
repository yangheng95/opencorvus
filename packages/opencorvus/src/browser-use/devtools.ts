import type { BrowserInspectedElement } from "./protocol"

export function performanceMetrics() {
  const nav = performance.getEntriesByType("navigation")[0] as PerformanceNavigationTiming | undefined
  const resources = performance.getEntriesByType("resource") as PerformanceResourceTiming[]
  const memory = (performance as Performance & { memory?: { usedJSHeapSize: number } }).memory
  return {
    ttfbMs: nav ? Math.round(nav.responseStart) : null,
    domContentLoadedMs: nav ? Math.round(nav.domContentLoadedEventEnd) : null,
    loadMs: nav ? Math.round(nav.loadEventEnd) : null,
    resourceCount: resources.length,
    transferBytes: resources.every((entry) => Number.isFinite(entry.transferSize))
      ? resources.reduce((sum, entry) => sum + entry.transferSize, 0) : null,
    jsHeapUsedBytes: memory?.usedJSHeapSize ?? null,
  }
}

export async function evaluateExpression(expression: string) {
  const start = performance.now()
  const elapsed = () => Math.round(performance.now() - start)
  const preview = (value: unknown) => {
    const seen = new WeakSet<object>()
    const maxChars = 8000
    const maxEntries = 100
    let remaining = maxChars
    function bounded(text: string) {
      const size = Math.min(text.length, remaining)
      remaining -= size
      return size === text.length ? text : text.slice(0, Math.max(0, size - 1)) + "…"
    }
    function property(item: object, key: string | number, depth: number) {
      const descriptor = Object.getOwnPropertyDescriptor(item, key)
      if (!descriptor) return bounded("<empty>")
      return "value" in descriptor ? describe(descriptor.value, depth + 1) : bounded("[Accessor]")
    }
    function describe(item: unknown, depth: number): unknown {
      if (remaining <= 0) return "…"
      if (item === null || typeof item === "boolean") return item
      if (typeof item === "number" && Number.isFinite(item)) return item
      if (typeof item !== "object") return bounded(typeof item === "bigint" ? `${item}n` : String(item))
      if (item instanceof Element) return bounded(`<${item.localName}${item.id ? ` id="${item.id}"` : ""}>`)
      if (item instanceof Node) return bounded(item.nodeName)
      if (item instanceof Error || item instanceof Date || item instanceof RegExp) return bounded(String(item))
      if (seen.has(item)) return "[Circular]"
      if (depth === 6) return "…"
      seen.add(item)
      try {
        if (Array.isArray(item)) {
          const values: unknown[] = []
          const length = item.length
          const limit = Math.min(length, maxEntries)
          for (let index = 0; index < limit && remaining > 0; index++) {
            remaining--
            values.push(property(item, index, depth))
          }
          if (values.length < length) values.push("…")
          return values
        }
        if (item instanceof Map || item instanceof Set) {
          const map = item instanceof Map
          const entries = map ? Map.prototype.entries.call(item) : Set.prototype.values.call(item)
          const values: unknown[] = []
          for (const entry of entries) {
            if (values.length === maxEntries || remaining <= 0) {
              values.push("…")
              break
            }
            remaining--
            values.push(map
              ? [describe(entry[0], depth + 1), describe(entry[1], depth + 1)]
              : describe(entry, depth + 1))
          }
          return map ? { Map: values } : { Set: values }
        }
        const result: Record<string, unknown> = Object.create(null)
        for (const key in item) {
          if (!Object.hasOwn(item, key)) continue
          if (remaining <= 0) break
          const name = bounded(key)
          remaining = Math.max(0, remaining - 4)
          result[name] = property(item, key, depth)
        }
        return result
      } finally {
        seen.delete(item)
      }
    }
    try {
      const result = describe(value, 0)
      const text = typeof result === "string" ? result : JSON.stringify(result)
      return text.length > maxChars ? text.slice(0, maxChars - 1) + "…" : text
    } catch {
      return "[Unserializable]"
    }
  }
  let timeout: number | undefined
  try {
    const result = (0, eval)(expression)
    const value = await Promise.race([result, new Promise<never>((_, reject) => {
      timeout = window.setTimeout(() => reject(new Error("Evaluation timed out")), 10_000)
    })])
    return { ok: true, valuePreview: preview(value), durationMs: elapsed() }
  } catch (cause) {
    return { ok: false, error: preview(cause), durationMs: elapsed() }
  } finally {
    window.clearTimeout(timeout)
  }
}

export function inspectElement(
  target: { selector?: string; x?: number; y?: number },
  query: (selector: string) => ArrayLike<Element> = selector => document.querySelectorAll(selector),
): BrowserInspectedElement | undefined {
  function unique(selector: string) {
    const matches = query(selector)
    if (matches.length === 1) return matches[0]
  }
  const element = target.selector !== undefined
    ? unique(target.selector)
    : document.elementFromPoint(target.x!, target.y!)
  if (!element) return
  function selectorFor(node: Element) {
    const path: string[] = []
    for (let current: Element | null = node; current; current = current.parentElement) {
      const id = current.id && `#${CSS.escape(current.id)}`
      const tag = current.localName
      const classes = Array.from(current.classList).slice(0, 2).map((name) => `.${CSS.escape(name)}`).join("")
      let part = id && unique(id) === current ? id : CSS.escape(tag) + classes
      const siblings = Array.from(current.parentElement?.children ?? []).filter((child) => child.localName === tag)
      if (siblings.filter((child) => child.matches(part)).length > 1) part += `:nth-of-type(${siblings.indexOf(current) + 1})`
      path.unshift(part)
      const selector = path.join(" > ")
      if (unique(selector) === node) return selector
    }
  }
  const selector = selectorFor(element)
  if (!selector) return
  const clean = (text?: string | null) => text?.trim().replace(/\s+/g, " ").slice(0, 240) || undefined
  const attribute = (name: string) => element.getAttribute(name)
  const labels = (element as HTMLInputElement).labels
  const labelled = attribute("aria-labelledby")?.split(/\s+/).map((id) => document.getElementById(id)?.textContent).join(" ")
  const accessibleName = clean(labelled) || clean(attribute("aria-label")) || clean(labels?.[0]?.textContent) ||
    clean(attribute("alt")) || clean(attribute("title"))
  const allowed = new Set(["href", "src", "type", "name", "placeholder", "data-ui", "data-testid", "role", "title", "disabled"])
  if (!element.matches('input[type="password"], input[type="hidden"], input[type="file"]')) allowed.add("value")
  const attributes = Object.fromEntries(Array.from(element.attributes)
    .filter(({ name }) => allowed.has(name) || name.startsWith("aria-"))
    .slice(0, 12).map(({ name, value }) => [name, value.slice(0, 1024)]))
  const { x, y, width, height } = element.getBoundingClientRect()
  const style = getComputedStyle(element)
  return {
    tag: element.localName, id: element.id || undefined, classes: Array.from(element.classList), selector,
    role: clean(attribute("role")), accessibleName, textPreview: clean(element.textContent), attributes, rect: { x, y, width, height },
    computedStyles: {
      display: style.display, position: style.position, color: style.color, backgroundColor: style.backgroundColor,
      fontSize: style.fontSize, fontFamily: style.fontFamily, fontWeight: style.fontWeight, padding: style.padding,
      margin: style.margin, borderRadius: style.borderRadius, width: style.width, height: style.height,
    },
  }
}
