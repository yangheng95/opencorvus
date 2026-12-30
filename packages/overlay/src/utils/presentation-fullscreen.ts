export interface PresentationKeyboardFocusSnapshot {
  revealFocused: boolean
  hostConnected: boolean
  activeInsideHost: boolean
}

/**
 * Determine whether an embedded Reveal.js deck owns keyboard navigation.
 * Reveal's `configure()` resets its internal embedded focus flag on responsive
 * resize/notes toggles even while DOM focus remains on the deck host, so real
 * DOM focus inside a connected host remains authoritative.
 */
export function isPresentationKeyboardActive(snapshot: PresentationKeyboardFocusSnapshot): boolean {
  return snapshot.revealFocused || (snapshot.hostConnected && snapshot.activeInsideHost)
}

export interface PresentationJumpFocusRestoreSnapshot {
  jumpWasOpen: boolean
  jumpOpen: boolean
  jumpOwnedFocus: boolean
  deckBlocked: boolean
  hostConnected: boolean
  activeElementIsBodyOrNull: boolean
}

/**
 * Restore focus to the presentation host when Reveal's native JumpToSlide
 * overlay closes via Enter/Escape and drops DOM focus to `document.body`,
 * without stealing focus when the user explicitly clicked another control.
 */
export function shouldRestorePresentationJumpFocus(snapshot: PresentationJumpFocusRestoreSnapshot): boolean {
  return (
    snapshot.jumpWasOpen &&
    !snapshot.jumpOpen &&
    snapshot.jumpOwnedFocus &&
    !snapshot.deckBlocked &&
    snapshot.hostConnected &&
    snapshot.activeElementIsBodyOrNull
  )
}

export interface FullscreenHost {
  requestFullscreen?: () => Promise<void> | void
}

export interface FullscreenDocument {
  fullscreenElement?: Element | null
  exitFullscreen?: () => Promise<void> | void
}

export type FullscreenToggleResult =
  | { ok: true; state: "entered" | "exited" }
  | { ok: false; cause: unknown }

/**
 * Toggle native fullscreen for a presentation host while always catching
 * rejected fullscreen promises (such as browser permission denials).
 */
export async function togglePresentationFullscreen(
  host: FullscreenHost,
  doc: FullscreenDocument,
): Promise<FullscreenToggleResult> {
  try {
    if (doc.fullscreenElement) {
      if (typeof doc.exitFullscreen === "function") {
        await doc.exitFullscreen()
      }
      return { ok: true, state: "exited" }
    }
    if (typeof host.requestFullscreen !== "function") {
      return { ok: false, cause: new Error("Fullscreen API is unavailable") }
    }
    await host.requestFullscreen()
    return { ok: true, state: "entered" }
  } catch (cause) {
    return { ok: false, cause }
  }
}
