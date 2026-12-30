const INDEPENDENT_FIND_SURFACE_SELECTOR = [
  ".right-dock",
  "[data-artifact-workspace]:popover-open",
  "#centerWorkbenchSpace",
  "#centerWorkbenchEvolution",
].join(", ")

interface ClosestCapable {
  closest(selector: string): unknown
}

function closestCapable(target: unknown): ClosestCapable | null {
  if (!target || typeof target !== "object") return null
  if (typeof (target as { closest?: unknown }).closest === "function") {
    return target as ClosestCapable
  }
  const parent = (target as { parentElement?: unknown }).parentElement
  if (parent && typeof parent === "object" && typeof (parent as { closest?: unknown }).closest === "function") {
    return parent as ClosestCapable
  }
  return null
}

/**
 * Scope conversation Find (`Ctrl/Cmd+F`) to the conversation surface so focus
 * inside the Right Dock, an expanded artifact workspace, Space, or Evolution
 * never jumps back to "Find in conversation".
 */
export function shouldHandleConversationFindShortcut(
  target: EventTarget | null,
  activeElement: Element | null,
): boolean {
  for (const candidate of [closestCapable(target), closestCapable(activeElement)]) {
    if (candidate?.closest(INDEPENDENT_FIND_SURFACE_SELECTOR)) return false
  }
  return true
}
