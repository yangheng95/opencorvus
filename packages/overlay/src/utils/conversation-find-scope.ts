const INDEPENDENT_FIND_SURFACE_SELECTOR = [
  ".right-dock",
  "[data-artifact-workspace]:popover-open",
  "#centerWorkbenchSpace",
  "#centerWorkbenchEvolution",
].join(", ")

const VISIBLE_DOCK_FIND_TARGETS = [
  '.right-dock[data-open="true"] .msg-artifact-file__pdf-preview',
  '.right-dock[data-open="true"] .office-preview',
  '.right-dock[data-open="true"] .md-preview-find',
  '.right-dock[data-open="true"] .cm-content',
  '.right-dock[data-open="true"] .file-editor-pane',
  '.right-dock[data-open="true"] .terminal-panel',
  '.right-dock[data-open="true"] .diff-preview-panel',
  '.right-dock[data-open="true"]',
] as const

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
 * inside the Right Dock, an expanded artifact workspace, Space, or Evolution,
 * or shared chrome while the conversation surface is hidden, never jumps back
 * to "Find in conversation".
 */
export function shouldHandleConversationFindShortcut(
  target: EventTarget | null,
  activeElement: Element | null,
  options?: { conversationVisible?: boolean },
): boolean {
  if (options?.conversationVisible === false) return false
  for (const candidate of [closestCapable(target), closestCapable(activeElement)]) {
    if (candidate?.closest(INDEPENDENT_FIND_SURFACE_SELECTOR)) return false
  }
  return true
}

/**
 * When the conversation pane is covered full-width by the Right Dock and focus
 * sits on shared chrome (e.g., after dismissing the titlebar View menu), route
 * `Ctrl/Cmd+F` to the visible active Right Dock viewer instead of the hidden
 * conversation.
 */
export function dispatchVisibleDockFindShortcut(event: KeyboardEvent, doc: Document = document): boolean {
  for (const selector of VISIBLE_DOCK_FIND_TARGETS) {
    const candidates = doc.querySelectorAll<HTMLElement>(selector)
    for (const element of candidates) {
      if (!element.isConnected || element.getClientRects().length === 0) continue
      const forwarded = new KeyboardEvent("keydown", {
        key: event.key,
        code: event.code,
        ctrlKey: event.ctrlKey,
        metaKey: event.metaKey,
        shiftKey: event.shiftKey,
        altKey: event.altKey,
        bubbles: true,
        cancelable: true,
        composed: true,
      })
      element.dispatchEvent(forwarded)
      if (forwarded.defaultPrevented) return true
    }
  }
  return false
}
