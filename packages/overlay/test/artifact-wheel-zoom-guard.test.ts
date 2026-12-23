import { expect, test } from "bun:test"
import {
  attachArtifactWheelZoomGuard,
  attachEmbeddedSurfaceWheelGuard,
  resolveArtifactWheelBehavior,
  resolveEmbeddedSurfaceWheelBehavior,
  type ArtifactWheelGuardHost,
  type EmbeddedSurfaceWheelGuardHost,
} from "../src/components/interactive-artifact/wheel-zoom-guard"

type RecordedListener = {
  type: "wheel"
  listener: EventListenerOrEventListenerObject
  capture: boolean
  passive?: boolean
}

function createWheelHost(immersive: boolean) {
  const listeners: RecordedListener[] = []
  const host: ArtifactWheelGuardHost = {
    addEventListener(type, listener, options) {
      const capture = typeof options === "boolean" ? options : Boolean(options?.capture)
      const passive = typeof options === "object" && options ? options.passive : undefined
      listeners.push({ type, listener, capture, passive })
    },
    removeEventListener(type, listener, options) {
      const capture = typeof options === "boolean" ? options : Boolean(options?.capture)
      const index = listeners.findIndex(
        (entry) => entry.type === type && entry.listener === listener && entry.capture === capture,
      )
      if (index >= 0) listeners.splice(index, 1)
    },
    closest(selector) {
      return immersive && selector === '[data-artifact-immersive="true"]' ? ({} as Element) : null
    },
  }
  const dispatchWheel = (init: { ctrlKey?: boolean; metaKey?: boolean }) => {
    let stopped = false
    let defaultPrevented = false
    const deliveredTo: string[] = []
    const event = {
      ctrlKey: Boolean(init.ctrlKey),
      metaKey: Boolean(init.metaKey),
      stopImmediatePropagation() {
        stopped = true
      },
      preventDefault() {
        defaultPrevented = true
      },
    } as unknown as WheelEvent

    for (const entry of [...listeners].filter((item) => item.capture)) {
      if (typeof entry.listener === "function") entry.listener(event)
      else entry.listener.handleEvent(event)
      if (stopped) {
        return { stopped, defaultPrevented, deliveredTo }
      }
    }
    for (const entry of [...listeners].filter((item) => !item.capture)) {
      deliveredTo.push("canvas")
      if (typeof entry.listener === "function") entry.listener(event)
      else entry.listener.handleEvent(event)
    }
    return { stopped, defaultPrevented, deliveredTo }
  }
  return { host, listeners, dispatchWheel }
}

test("plain inline wheel resolves to outer container scroll while modifier or immersive wheel resolves to artifact zoom", () => {
  expect(resolveArtifactWheelBehavior({ ctrlKey: false, metaKey: false }, false)).toBe("scroll-container")
  expect(resolveArtifactWheelBehavior({ ctrlKey: true, metaKey: false }, false)).toBe("zoom-artifact")
  expect(resolveArtifactWheelBehavior({ ctrlKey: false, metaKey: true }, false)).toBe("zoom-artifact")
  expect(resolveArtifactWheelBehavior({ ctrlKey: false, metaKey: false }, true)).toBe("zoom-artifact")
})

test("capture-phase passive wheel guard yields plain inline wheel to native scroll and forwards modifier zoom", () => {
  const harness = createWheelHost(false)
  const dispose = attachArtifactWheelZoomGuard(harness.host)
  harness.host.addEventListener("wheel", () => {})

  expect(harness.listeners[0]?.capture).toBe(true)
  expect(harness.listeners[0]?.passive).toBe(true)

  expect(harness.dispatchWheel({ ctrlKey: false, metaKey: false })).toEqual({
    stopped: true,
    defaultPrevented: false,
    deliveredTo: [],
  })
  expect(harness.dispatchWheel({ ctrlKey: true, metaKey: false })).toEqual({
    stopped: false,
    defaultPrevented: false,
    deliveredTo: ["canvas"],
  })
  expect(harness.dispatchWheel({ ctrlKey: false, metaKey: true })).toEqual({
    stopped: false,
    defaultPrevented: false,
    deliveredTo: ["canvas"],
  })

  dispose()
  expect(harness.listeners).toHaveLength(1)
  expect(harness.dispatchWheel({ ctrlKey: false, metaKey: false })).toEqual({
    stopped: false,
    defaultPrevented: false,
    deliveredTo: ["canvas"],
  })
})

test("immersive fullscreen workspace forwards plain wheel events directly to the artifact canvas", () => {
  const harness = createWheelHost(true)
  const dispose = attachArtifactWheelZoomGuard(harness.host)
  harness.host.addEventListener("wheel", () => {})

  expect(harness.dispatchWheel({ ctrlKey: false, metaKey: false })).toEqual({
    stopped: false,
    defaultPrevented: false,
    deliveredTo: ["canvas"],
  })
  dispose()
})

test("embedded scrollable surface guard yields wheel until engaged or immersive and releases on outside click or Escape", () => {
  expect(resolveEmbeddedSurfaceWheelBehavior(false, false)).toBe("scroll-container")
  expect(resolveEmbeddedSurfaceWheelBehavior(true, false)).toBe("scroll-surface")
  expect(resolveEmbeddedSurfaceWheelBehavior(false, true)).toBe("scroll-surface")

  let immersive = false
  const insideNode = {} as Node
  const outsideNode = {} as Node
  const hostListeners: Array<{ type: string; listener: EventListenerOrEventListenerObject; capture: boolean }> = []
  const docListeners: Array<{ type: string; listener: EventListenerOrEventListenerObject; capture: boolean }> = []

  const host: EmbeddedSurfaceWheelGuardHost = {
    addEventListener(type, listener, options) {
      hostListeners.push({ type, listener, capture: typeof options === "boolean" ? options : Boolean(options?.capture) })
    },
    removeEventListener(type, listener, options) {
      const capture = typeof options === "boolean" ? options : Boolean(options?.capture)
      const index = hostListeners.findIndex((e) => e.type === type && e.listener === listener && e.capture === capture)
      if (index >= 0) hostListeners.splice(index, 1)
    },
    closest(selector) {
      return immersive && selector === '[data-artifact-immersive="true"]' ? ({} as Element) : null
    },
    contains(target) {
      return target === insideNode
    },
    ownerDocument: {
      addEventListener(type, listener, options) {
        docListeners.push({ type, listener, capture: typeof options === "boolean" ? options : Boolean(options?.capture) })
      },
      removeEventListener(type, listener, options) {
        const capture = typeof options === "boolean" ? options : Boolean(options?.capture)
        const index = docListeners.findIndex((e) => e.type === type && e.listener === listener && e.capture === capture)
        if (index >= 0) docListeners.splice(index, 1)
      },
    },
  }

  const invoke = (
    list: typeof hostListeners,
    type: string,
    event: Record<string, unknown>,
  ) => {
    let stopped = false
    const wrapped = {
      ...event,
      stopImmediatePropagation() {
        stopped = true
      },
    } as unknown as Event
    for (const entry of list.filter((item) => item.type === type && item.capture)) {
      if (typeof entry.listener === "function") entry.listener(wrapped)
      else entry.listener.handleEvent(wrapped)
      if (stopped) return { stopped, surfaceReached: false }
    }
    const reached = list.some((item) => item.type === type && !item.capture)
    return { stopped, surfaceReached: reached }
  }

  const dispose = attachEmbeddedSurfaceWheelGuard(host)
  host.addEventListener("wheel", () => {})

  // Unengaged inline wheel passes to conversation container
  expect(invoke(hostListeners, "wheel", {})).toEqual({ stopped: true, surfaceReached: false })

  // Clicking inside engages the spreadsheet surface
  invoke(hostListeners, "pointerdown", { target: insideNode })
  expect(invoke(hostListeners, "wheel", {})).toEqual({ stopped: false, surfaceReached: true })

  // Clicking outside releases engagement back to conversation scroll
  invoke(docListeners, "pointerdown", { target: outsideNode })
  expect(invoke(hostListeners, "wheel", {})).toEqual({ stopped: true, surfaceReached: false })

  // Re-engaging then pressing Escape releases engagement
  invoke(hostListeners, "pointerdown", { target: insideNode })
  expect(invoke(hostListeners, "wheel", {})).toEqual({ stopped: false, surfaceReached: true })
  invoke(docListeners, "keydown", { key: "Escape" })
  expect(invoke(hostListeners, "wheel", {})).toEqual({ stopped: true, surfaceReached: false })

  // Fullscreen immersive workspace forwards wheel immediately
  immersive = true
  expect(invoke(hostListeners, "wheel", {})).toEqual({ stopped: false, surfaceReached: true })

  dispose()
  expect(docListeners).toHaveLength(0)
})
