import { isPlainEscapeKey } from "../../utils/keyboard"

export type ArtifactWheelModifierEvent = {
  ctrlKey?: boolean
  metaKey?: boolean
}

export type ArtifactWheelBehavior = "scroll-container" | "zoom-artifact"
export type EmbeddedSurfaceWheelBehavior = "scroll-container" | "scroll-surface"

export type ArtifactWheelGuardHost = {
  addEventListener: (
    type: "wheel",
    listener: EventListenerOrEventListenerObject,
    options?: boolean | AddEventListenerOptions,
  ) => void
  removeEventListener: (
    type: "wheel",
    listener: EventListenerOrEventListenerObject,
    options?: boolean | EventListenerOptions,
  ) => void
  closest: (selector: string) => Element | null
}

export type EmbeddedSurfaceWheelGuardHost = {
  addEventListener: (
    type: "wheel" | "pointerdown",
    listener: EventListenerOrEventListenerObject,
    options?: boolean | AddEventListenerOptions,
  ) => void
  removeEventListener: (
    type: "wheel" | "pointerdown",
    listener: EventListenerOrEventListenerObject,
    options?: boolean | EventListenerOptions,
  ) => void
  closest: (selector: string) => Element | null
  contains: (target: Node | null) => boolean
  ownerDocument?: {
    addEventListener: (
      type: "pointerdown" | "keydown",
      listener: EventListenerOrEventListenerObject,
      options?: boolean | AddEventListenerOptions,
    ) => void
    removeEventListener: (
      type: "pointerdown" | "keydown",
      listener: EventListenerOrEventListenerObject,
      options?: boolean | EventListenerOptions,
    ) => void
  } | null
}

/**
 * Inline and side-dock interactive canvases yield plain mouse-wheel scrolling
 * to the outer conversation or dock container, while Ctrl/Cmd+wheel, trackpad
 * pinch-zoom (ctrlKey), and immersive fullscreen workspaces zoom the artifact.
 */
export function resolveArtifactWheelBehavior(
  event: ArtifactWheelModifierEvent,
  immersive: boolean,
): ArtifactWheelBehavior {
  if (immersive || event.ctrlKey || event.metaKey) return "zoom-artifact"
  return "scroll-container"
}

/**
 * Embedded scrollable surfaces (such as spreadsheets) let the outer feed scroll
 * freely until the user explicitly engages the surface via pointer interaction
 * or expands it into an immersive workspace.
 */
export function resolveEmbeddedSurfaceWheelBehavior(
  engaged: boolean,
  immersive: boolean,
): EmbeddedSurfaceWheelBehavior {
  return engaged || immersive ? "scroll-surface" : "scroll-container"
}

/**
 * Register a capture-phase wheel guard before mounting a canvas library so
 * plain scroll events never reach library zoom handlers or mark the viewport
 * user-modified, while leaving the browser's native scroll default intact.
 */
export function attachArtifactWheelZoomGuard(element: ArtifactWheelGuardHost): () => void {
  const onWheel: EventListener = (rawEvent) => {
    const event = rawEvent as WheelEvent
    const immersive = Boolean(element.closest('[data-artifact-immersive="true"]'))
    if (resolveArtifactWheelBehavior(event, immersive) !== "scroll-container") return
    event.stopImmediatePropagation()
  }
  element.addEventListener("wheel", onWheel, { capture: true, passive: true })
  return () => element.removeEventListener("wheel", onWheel, { capture: true })
}

/**
 * Gate wheel capture on an embedded scrollable canvas (like Univer spreadsheet)
 * so passing the cursor over an inline card scrolls the conversation natively,
 * while clicking inside the card or expanding to fullscreen unlocks inner scroll/zoom.
 */
export function attachEmbeddedSurfaceWheelGuard(element: EmbeddedSurfaceWheelGuardHost): () => void {
  let engaged = false
  const doc = element.ownerDocument
  const onHostPointerDown: EventListener = () => {
    engaged = true
  }
  const onDocumentPointerDown: EventListener = (event) => {
    const target = event.target as Node | null
    if (!target || !element.contains(target)) engaged = false
  }
  const onDocumentKeyDown: EventListener = (rawEvent) => {
    const event = rawEvent as KeyboardEvent
    if (!event.defaultPrevented && isPlainEscapeKey(event)) engaged = false
  }
  const onWheel: EventListener = (rawEvent) => {
    const event = rawEvent as WheelEvent
    const immersive = Boolean(element.closest('[data-artifact-immersive="true"]'))
    if (resolveEmbeddedSurfaceWheelBehavior(engaged, immersive) !== "scroll-container") return
    event.stopImmediatePropagation()
  }
  element.addEventListener("pointerdown", onHostPointerDown, { capture: true, passive: true })
  element.addEventListener("wheel", onWheel, { capture: true, passive: true })
  doc?.addEventListener("pointerdown", onDocumentPointerDown, { capture: true, passive: true })
  doc?.addEventListener("keydown", onDocumentKeyDown, { capture: true })
  return () => {
    element.removeEventListener("pointerdown", onHostPointerDown, { capture: true })
    element.removeEventListener("wheel", onWheel, { capture: true })
    doc?.removeEventListener("pointerdown", onDocumentPointerDown, { capture: true })
    doc?.removeEventListener("keydown", onDocumentKeyDown, { capture: true })
  }
}
