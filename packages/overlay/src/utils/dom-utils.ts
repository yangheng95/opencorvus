import { IMAGE_PREVIEW_TRIGGER_DATA_UI } from "./image-preview-trigger"
import { createAnimationFrameScheduler } from "./animation-frame"
import { isReadingViewportVisible, observeReadingViewport } from "./top-layer"

// ── Auto-scroll ──

/**
 * Set up user-controlled follow-to-bottom on a scrollable container.
 *
 * Behavior:
 * - Tracking state is owned by the caller (accessor `isTracking`). When true,
 *   new content triggers an rAF scroll-to-bottom; when false the container
 *   is left alone so the user can read without the viewport jumping.
 * - When tracking is ON and the user manually scrolls away from the bottom,
 *   `onUserScrollUp` is invoked so the caller can flip tracking off.
 * - The caller supplies the initial position: new conversations land at the
 *   bottom; returning readers restore their position as content mounts.
 * - `contentChanged` is the only content-growth trigger. Callers wire it to
 *   their data source version. The controller also observes the current direct
 *   content boxes because Markdown, code highlighting, and media can resize
 *   after the data notification without mutating the scroll owner itself.
 * - `scrollToBottom` on the returned controller jumps to the bottom without
 *   being mis-classified as a user scroll (used when the caller turns
 *   tracking on again).
 * - Native fullscreen preserves the covered transcript's reading position;
 *   fullscreen input belongs to its visible content, not the background reader.
 *
 * Program-initiated scrolls (our own scrollTop writes) are distinguished
 * from user scrolls by tracking the last landing position we set. Scroll
 * events that land within `PROGRAM_TOLERANCE` px of that position are
 * treated as program-echo and never fire `onUserScrollUp`.
 *
 * Owned upward input releases follow before asynchronous layout can change
 * the viewport. Layout/program echoes cannot rearm it; reaching the bottom
 * through owned downward movement can. Native scrollbar gestures retain
 * their actual movement attribution.
 */
const BOTTOM_TOLERANCE = 8
const PROGRAM_TOLERANCE = 2
const TRANSCRIPT_READING_EVENT = "opencorvus:transcript-reading"
const TRANSCRIPT_ACTION_EVENT = "opencorvus:transcript-action"

type TranscriptAction = { follow?: () => void }

/** Capture the live edge before a reply or stop replaces the active card. */
export function captureTranscriptActionFollow(element: HTMLElement): (() => void) | undefined {
  const detail: TranscriptAction = {}
  element.dispatchEvent(new CustomEvent(TRANSCRIPT_ACTION_EVENT, { bubbles: true, detail }))
  return detail.follow
}

/** An explicit disclosure opens content for reading, independently of new output. */
export function pauseAutoScrollForReading(element: HTMLElement, reveal?: HTMLElement): void {
  element.dispatchEvent(new CustomEvent(TRANSCRIPT_READING_EVENT, { bubbles: true, detail: reveal }))
}

/** Keep the target's start visible, accounting for the transcript header and composer. */
export function transcriptReadingOffset(scroll: HTMLElement, target: HTMLElement): number {
  const viewport = scroll.getBoundingClientRect()
  const rect = target.getBoundingClientRect()
  const style = getComputedStyle(scroll)
  const start = Number.parseFloat(style.scrollPaddingTop) || 0
  const end = Number.parseFloat(style.scrollPaddingBottom) || 0
  return Math.max(start, Math.min(rect.top - viewport.top, viewport.height - end - rect.height))
}

type AutoScrollRestorePosition = {
  kind: "position"
  top: number
  layoutRoot: HTMLElement
  resolveTop?: () => number | null
  isTargetReady?: () => boolean
  stabilizeMs?: number
  maxWaitMs?: number
  onRestoreSettled?: (restored: boolean) => void
}

export interface AutoScrollOptions {
  initialPosition: { kind: "bottom" } | AutoScrollRestorePosition
  onViewportResize?: () => AutoScrollRestorePosition | undefined
  onPositionRestored?: () => void
  isTracking: () => boolean
  onUserScrollUp: () => void
  onFollowRequested: () => void
}

export interface AutoScrollController {
  readingRevision: () => number
  readingPosition: () => { top: number; following: boolean; atBottom: boolean }
  hasScrollInput: () => boolean
  hasViewportResize: () => boolean
  canCaptureReading: () => boolean
  cleanup: () => void
  contentChanged: () => void
  scrollToBottom: () => void
}

export function collectObservedScrollChildren(
  root: Element,
  resolveDisplay: (element: Element) => string = (element) =>
    typeof getComputedStyle === "function" ? getComputedStyle(element).display : "",
): Element[] {
  const collected: Element[] = []
  const visit = (parent: Element) => {
    for (const child of Array.from(parent.children)) {
      if (child.getAttribute("data-follow-size") === "managed") continue
      if (resolveDisplay(child) === "contents") {
        visit(child)
        continue
      }
      collected.push(child)
    }
  }
  visit(root)
  return collected
}

export function setupAutoScroll(el: HTMLElement, opts: AutoScrollOptions): AutoScrollController {
  let rafPending = false
  let disposed = false
  let expectedTop = el.scrollTop
  let programScrollTarget: number | null = null
  let pointerScrollIntent = false
  let readingRevision = 0
  let inputIntent: { direction: "up" | "down"; expiresAt: number } | null = null
  let touchStartY: number | null = null
  let restoration = opts.initialPosition.kind === "position" ? opts.initialPosition : undefined
  let restoreTop = restoration?.top ?? null
  let viewportWidth = el.clientWidth
  let viewportHeight = el.clientHeight
  let restoreGeometry = ""
  let stableRestoreFrames = 0
  let restoreStartedAt = performance.now()
  let restoreStableSince: number | null = null
  let fullscreenReturnPending = false
  let fullscreenReturnViewport: { width: number; height: number } | undefined
  let observedContentElements = new Set<Element>()

  const contentResizeObserver = new ResizeObserver(() => scheduleFollowScroll())
  const contentFrame = createAnimationFrameScheduler(() => {
    if (disposed) return
    syncObservedContentElements()
    scheduleFollowScroll()
  })

  function retirePositionRestore(restored = false) {
    if (restoreTop === null) return
    const settled = restoration?.onRestoreSettled
    restoreTop = null
    restoration = undefined
    fullscreenReturnPending = false
    fullscreenReturnViewport = undefined
    settled?.(restored)
  }

  function pauseCoveredViewport(beforeRequest = false): boolean {
    if (isReadingViewportVisible(el)) return false
    if (!fullscreenReturnPending) {
      fullscreenReturnPending = true
      if (beforeRequest) {
        const viewport = el.ownerDocument.documentElement
        fullscreenReturnViewport = { width: viewport.clientWidth, height: viewport.clientHeight }
      }
      if (restoreTop === null) {
        const top = beforeRequest ? el.scrollTop : expectedTop
        restoreTop = top
        restoration = {
          kind: "position", top, layoutRoot: el,
          onRestoreSettled: (restored) => { if (restored) opts.onPositionRestored?.() },
        }
      }
      restoreGeometry = ""
      stableRestoreFrames = 0
      restoreStartedAt = performance.now()
      restoreStableSince = null
      programScrollTarget = null
      inputIntent = null
      pointerScrollIntent = false
      touchStartY = null
    }
    return true
  }

  function fullscreenViewportRestored(): boolean {
    if (!fullscreenReturnViewport) return true
    const viewport = el.ownerDocument.documentElement
    return viewport.clientWidth === fullscreenReturnViewport.width && viewport.clientHeight === fullscreenReturnViewport.height
  }

  function takeOverFullscreenReturn() {
    if (!fullscreenReturnPending) return
    retirePositionRestore()
    expectedTop = el.scrollTop
    programScrollTarget = null
  }

  function onReadingIntent(event: Event) {
    // Only the nearest transcript owns this operator intent.
    event.stopPropagation()
    if (pauseCoveredViewport()) return
    releaseFollowForReading()
    const region = (event as CustomEvent<HTMLElement | null>).detail
    const trigger = event.target
    if (!region || !(trigger instanceof HTMLElement)) return
    // The virtual list may publish its larger scroll extent after the section
    // first paints. Use the same layout settlement as other reading targets.
    restoreTop = el.scrollTop
    restoreGeometry = ""
    stableRestoreFrames = 0
    restoration = {
      kind: "position", top: restoreTop, layoutRoot: region,
      resolveTop() {
        // A native summary exposes its state on the parent details. Buttons
        // expose the same state directly through aria-expanded.
        const expanded = trigger.matches('details[open] > summary, [aria-expanded="true"]')
        if (!region.contains(trigger) || !expanded ||
          !ownsTranscriptInput(trigger) || !region.clientWidth) {
          retirePositionRestore()
          return null
        }
        const offset = transcriptReadingOffset(el, region)
        const delta = region.getBoundingClientRect().top - el.getBoundingClientRect().top - offset
        // At the live edge, list growth can push the start above the viewport.
        return Math.max(0, el.scrollTop + delta)
      },
      onRestoreSettled: (restored) => { if (restored) opts.onPositionRestored?.() },
    }
    scheduleFollowScroll()
  }

  function releaseFollowForReading() {
    readingRevision++
    retirePositionRestore()
    programScrollTarget = null
    inputIntent = null
    expectedTop = el.scrollTop
    opts.onUserScrollUp()
    syncFollowLockAttribute()
  }

  function onTranscriptAction(event: Event) {
    event.stopPropagation()
    if (!ownsTranscriptInput(event.target) || fullscreenReturnPending || restoreTop !== null ||
      distanceFromBottom() > BOTTOM_TOLERANCE) return
    const revision = ++readingRevision
    const { detail } = event as CustomEvent<TranscriptAction>
    detail.follow = () => {
      if (disposed || revision !== readingRevision || pauseCoveredViewport() || fullscreenReturnPending) return
      opts.onFollowRequested()
      scheduleFollowScroll()
    }
  }

  function onFocusIn(event: FocusEvent) {
    if (fullscreenReturnPending) return
    const target = event.target
    if (target === el || !ownsTranscriptInput(target)) return
    // Opening a modal image and restoring its trigger's focus do not expand
    // the transcript. Preserve existing follow only at the live edge.
    if (target instanceof HTMLElement && target.dataset.ui === IMAGE_PREVIEW_TRIGGER_DATA_UI &&
      opts.isTracking() && distanceFromBottom() <= BOTTOM_TOLERANCE) return
    releaseFollowForReading()
  }

  function syncObservedContentElements() {
    const nextElements = new Set<Element>([
      el,
      el.ownerDocument.documentElement,
      // Virtual windows already report their measured height via contentChanged().
      // Unwrap display:contents wrappers (e.g. QuotationSelection) because they
      // generate no CSS box and never fire ResizeObserver callbacks.
      ...collectObservedScrollChildren(el),
      ...(opts.initialPosition.kind === "position" ? [opts.initialPosition.layoutRoot] : []),
    ])
    for (const element of observedContentElements) {
      if (!nextElements.has(element)) contentResizeObserver.unobserve(element)
    }
    for (const element of nextElements) {
      if (!observedContentElements.has(element)) contentResizeObserver.observe(element)
    }
    observedContentElements = nextElements
  }

  function ownsTranscriptInput(target: EventTarget | null): boolean {
    return !pauseCoveredViewport() && target instanceof Element && target.closest("[data-follow-lock]") === el
  }

  function rememberInputIntent(direction: "up" | "down") {
    readingRevision++
    retirePositionRestore()
    inputIntent = { direction, expiresAt: performance.now() + 250 }
    if (direction === "up") {
      programScrollTarget = null
      expectedTop = el.scrollTop
      opts.onUserScrollUp()
      syncFollowLockAttribute()
    }
  }

  function onWheel(event: WheelEvent) {
    if (!ownsTranscriptInput(event.target)) return
    if (event.deltaY < 0) rememberInputIntent("up")
    else if (event.deltaY > 0) rememberInputIntent("down")
  }

  function onKeyDown(event: KeyboardEvent) {
    if (!ownsTranscriptInput(event.target)) return
    takeOverFullscreenReturn()
    if (event.defaultPrevented || event.altKey || event.metaKey || event.shiftKey) return
    if (event.ctrlKey && event.key !== "Home" && event.key !== "End") return
    if (
      event.target instanceof Element &&
      event.target.closest(
        'input, textarea, select, [contenteditable]:not([contenteditable="false"]), [role="textbox"], [role="combobox"], [role="slider"]',
      )
    ) return
    if (
      !event.ctrlKey &&
      event.target instanceof Element &&
      event.target.closest(
        '[role="application"], [role="tree"], [role="treeitem"], [role="listbox"], [role="grid"], [role="tablist"]',
      )
    ) return
    if (event.key === "End") {
      if (hasNestedVerticalScrollTarget(event.target)) return
      rememberInputIntent("down")
      opts.onFollowRequested()
      scheduleFollowScroll()
      return
    }
    if (event.key === "ArrowUp" || event.key === "PageUp" || event.key === "Home") rememberInputIntent("up")
    else if (event.key === "ArrowDown" || event.key === "PageDown") rememberInputIntent("down")
  }

  function hasNestedVerticalScrollTarget(target: EventTarget | null): boolean {
    if (!(target instanceof Element)) return false
    for (let element: Element | null = target; element && element !== el; element = element.parentElement) {
      const overflow = getComputedStyle(element).overflowY
      if ((overflow === "auto" || overflow === "scroll" || overflow === "hidden") && element.scrollHeight > element.clientHeight)
        return true
    }
    return false
  }

  function onPointerDown(event: PointerEvent) {
    if (!ownsTranscriptInput(event.target)) return
    takeOverFullscreenReturn()
    if (event.target === el) {
      readingRevision++
      retirePositionRestore()
      pointerScrollIntent = true
      inputIntent = null
    }
  }

  function clearPointerScrollIntent() {
    pointerScrollIntent = false
  }

  function onTouchStart(event: TouchEvent) {
    if (ownsTranscriptInput(event.target)) retirePositionRestore()
    touchStartY = ownsTranscriptInput(event.target) ? event.touches[0]?.clientY ?? null : null
  }

  function onTouchMove(event: TouchEvent) {
    if (!ownsTranscriptInput(event.target)) return
    const nextY = event.touches[0]?.clientY ?? null
    if (touchStartY !== null && nextY !== null && nextY !== touchStartY) {
      rememberInputIntent(nextY > touchStartY ? "up" : "down")
    }
    touchStartY = nextY
  }

  function clearTouchIntent() {
    touchStartY = null
  }

  function syncFollowLockAttribute() {
    const lock = opts.isTracking() ? "true" : "false"
    if (el.dataset.followLock !== lock) el.dataset.followLock = lock
  }

  function distanceFromBottom(): number {
    return el.scrollHeight - el.clientHeight - el.scrollTop
  }

  function onScroll() {
    if (pauseCoveredViewport() || fullscreenReturnPending) return
    const nextTop = el.scrollTop
    const delta = nextTop - expectedTop
    const bottomDistance = distanceFromBottom()
    if (programScrollTarget !== null && Math.abs(nextTop - programScrollTarget) <= PROGRAM_TOLERANCE) {
      programScrollTarget = null
      expectedTop = nextTop
      syncFollowLockAttribute()
      return
    }
    if (Math.abs(delta) <= PROGRAM_TOLERANCE) {
      expectedTop = nextTop
      syncFollowLockAttribute()
      return
    }
    const movedUp = delta < -PROGRAM_TOLERANCE
    expectedTop = nextTop
    const direction = inputIntent && performance.now() <= inputIntent.expiresAt ? inputIntent.direction : null
    const ownsUpwardMovement = pointerScrollIntent || direction === "up"
    if (opts.isTracking() && movedUp && ownsUpwardMovement && bottomDistance > BOTTOM_TOLERANCE) {
      inputIntent = null
      opts.onUserScrollUp()
      syncFollowLockAttribute()
      return
    }
    if (bottomDistance <= BOTTOM_TOLERANCE && delta > PROGRAM_TOLERANCE && (pointerScrollIntent || direction === "down")) {
      inputIntent = null
      opts.onFollowRequested()
    }
    syncFollowLockAttribute()
  }

  function pinToBottom() {
    el.scrollTop = el.scrollHeight
    programScrollTarget = el.scrollTop
    expectedTop = el.scrollTop
  }

  function restoreReadingPosition() {
    if (restoreTop === null) return false
    if (restoration?.resolveTop) {
      const currentTop = restoration.resolveTop()
      if (currentTop === null) return false
      restoreTop = currentTop
    }
    const availableTop = Math.max(0, el.scrollHeight - el.clientHeight)
    el.scrollTop = Math.min(restoreTop, availableTop)
    programScrollTarget = el.scrollTop
    expectedTop = el.scrollTop
    if (!restoration) return false
    const now = performance.now()
    const layout = restoration.layoutRoot.getBoundingClientRect()
    const targetReady = restoration.isTargetReady ? restoration.isTargetReady() : true
    const geometry = `${layout.width}:${layout.height}:${el.clientHeight}:${el.scrollHeight}:${restoreTop}:${targetReady}`
    if (targetReady && geometry === restoreGeometry) {
      stableRestoreFrames += 1
      restoreStableSince ??= now
    } else {
      stableRestoreFrames = 0
      restoreStableSince = null
    }
    restoreGeometry = geometry
    const stabilizeMs = restoration.stabilizeMs ?? 0
    const settledByStability =
      layout.width > 0 &&
      targetReady &&
      stableRestoreFrames >= 2 &&
      (stabilizeMs <= 0 || (restoreStableSince !== null && now - restoreStableSince >= stabilizeMs))
    const expired =
      restoration.maxWaitMs !== undefined && now - restoreStartedAt >= restoration.maxWaitMs && layout.width > 0
    // A message near the end can only land at the available scroll limit.
    // Settle that same clamped position once its real layout is stable.
    if (settledByStability || expired)
      retirePositionRestore(targetReady)
    return true
  }

  function scheduleFollowScroll() {
    if (disposed || pauseCoveredViewport() || !fullscreenViewportRestored()) return
    if (fullscreenReturnPending && opts.isTracking()) retirePositionRestore()
    const width = el.clientWidth
    const height = el.clientHeight
    if (width > 0 && height > 0 && (width !== viewportWidth || height !== viewportHeight)) {
      viewportWidth = width
      viewportHeight = height
      const position = !fullscreenReturnPending && !opts.isTracking() ? opts.onViewportResize?.() : undefined
      if (position) {
        restoration = position
        restoreTop = position.top
        restoreGeometry = ""
        stableRestoreFrames = 0
        restoreStartedAt = performance.now()
        restoreStableSince = null
      }
    }
    syncFollowLockAttribute()
    if (!opts.isTracking() && restoreTop === null) return
    // A caller reports content after Solid has replaced or resized the
    // transcript DOM. Browsers may clamp or re-anchor scrollTop immediately
    // but dispatch the resulting scroll event later. Rebase to that current
    // layout position before the event arrives so content growth cannot be
    // mistaken for operator upward scrolling and release follow mode.
    expectedTop = el.scrollTop
    programScrollTarget = null
    // Every content mutation must rebase the expected position, including
    // mutations coalesced behind an already queued correction frame.
    if (rafPending) return
    rafPending = true
    requestAnimationFrame(() => {
      rafPending = false
      if (disposed || pauseCoveredViewport() || !fullscreenViewportRestored()) return
      syncFollowLockAttribute()
      if (restoreTop !== null) {
        const resolved = restoreReadingPosition()
        if (resolved && restoreTop !== null) scheduleFollowScroll()
        return
      }
      if (!opts.isTracking()) return
      pinToBottom()
      // Post-pin correction frame. Late-painting content — images and
      // <video> without explicit dimensions, syntax-highlighted code
      // blocks whose tokenisation runs after first paint, web-font
      // FOUT swaps, and short `transition: max-height` animations on
      // descendants — grows `scrollHeight` AFTER the rAF above set
      // `scrollTop = scrollHeight`. With `data-follow-lock="true"` we
      // explicitly disable the browser's `overflow-anchor` (so the
      // controller owns all anchoring), so without this follow-up
      // frame the user sees the conversation drift upward by exactly
      // the height the late layout gained. The existing content observer
      // also reports resized direct content boxes; this single extra rAF
      // catches a late layout before another notification arrives.
      // Gated on `isTracking()` so a user who has
      // scrolled away never gets yanked back.
      requestAnimationFrame(() => {
        if (disposed || pauseCoveredViewport() || !fullscreenViewportRestored() || !opts.isTracking()) return
        if (distanceFromBottom() > BOTTOM_TOLERANCE) pinToBottom()
      })
    })
  }

  el.addEventListener("wheel", onWheel, { passive: true })
  el.addEventListener(TRANSCRIPT_READING_EVENT, onReadingIntent)
  el.addEventListener(TRANSCRIPT_ACTION_EVENT, onTranscriptAction)
  el.addEventListener("focusin", onFocusIn)
  // Record reading intent before a caller handles and prevents the key's default
  // action. Controller recreation must not change that ordering.
  el.addEventListener("keydown", onKeyDown, true)
  el.addEventListener("pointerdown", onPointerDown)
  el.addEventListener("touchstart", onTouchStart, { passive: true })
  el.addEventListener("touchmove", onTouchMove, { passive: true })
  el.addEventListener("touchend", clearTouchIntent, { passive: true })
  el.addEventListener("touchcancel", clearTouchIntent, { passive: true })
  el.addEventListener("scroll", onScroll, { passive: true })
  window.addEventListener("pointerup", clearPointerScrollIntent)
  window.addEventListener("pointercancel", clearPointerScrollIntent)
  const stopObservingFullscreen = observeReadingViewport(el, (beforeRequest, focusTarget) => {
    if (beforeRequest) pauseCoveredViewport(true)
    else if (focusTarget && ownsTranscriptInput(focusTarget)) releaseFollowForReading()
    scheduleFollowScroll()
  })
  syncObservedContentElements()

  requestAnimationFrame(() => {
    if (disposed || pauseCoveredViewport() || !fullscreenViewportRestored()) return
    syncFollowLockAttribute()
    if (opts.initialPosition.kind === "bottom" && opts.isTracking()) pinToBottom()
    else scheduleFollowScroll()
  })

  return {
    readingRevision: () => readingRevision,
    readingPosition: () => ({
      top: restoreTop ?? el.scrollTop,
      following: opts.isTracking(),
      atBottom: distanceFromBottom() <= BOTTOM_TOLERANCE,
    }),
    hasScrollInput: () => isReadingViewportVisible(el) && (pointerScrollIntent || Boolean(inputIntent && performance.now() <= inputIntent.expiresAt)),
    hasViewportResize: () => el.clientWidth !== viewportWidth || el.clientHeight !== viewportHeight,
    canCaptureReading: () => !disposed && !fullscreenReturnPending && isReadingViewportVisible(el),
    cleanup: () => {
      disposed = true
      stopObservingFullscreen()
      retirePositionRestore()
      el.removeEventListener("wheel", onWheel)
      el.removeEventListener(TRANSCRIPT_READING_EVENT, onReadingIntent)
      el.removeEventListener(TRANSCRIPT_ACTION_EVENT, onTranscriptAction)
      el.removeEventListener("focusin", onFocusIn)
      el.removeEventListener("keydown", onKeyDown, true)
      el.removeEventListener("pointerdown", onPointerDown)
      el.removeEventListener("touchstart", onTouchStart)
      el.removeEventListener("touchmove", onTouchMove)
      el.removeEventListener("touchend", clearTouchIntent)
      el.removeEventListener("touchcancel", clearTouchIntent)
      el.removeEventListener("scroll", onScroll)
      window.removeEventListener("pointerup", clearPointerScrollIntent)
      window.removeEventListener("pointercancel", clearPointerScrollIntent)
      contentFrame.cancel()
      contentResizeObserver.disconnect()
      observedContentElements.clear()
      delete el.dataset.followLock
    },
    contentChanged: contentFrame.schedule,
    scrollToBottom: () => {
      if (pauseCoveredViewport()) return
      retirePositionRestore()
      syncObservedContentElements()
      syncFollowLockAttribute()
      pinToBottom()
    },
  }
}

/**
 * Resize the chat textarea to fit its current content.
 * The height is set to "auto" first so that scrollHeight reflects the natural
 * content height, then clamped between `--ui-chat-min-height` (default 72 px)
 * and `--ui-chat-max-height` (default 180 px) from the document root's
 * computed style.
 * When a `textarea` argument is provided it is resized directly; otherwise
 * the function queries `#chatTextarea` from the live DOM.
 */
export function sizeChat(textarea?: HTMLTextAreaElement): void {
  const el = textarea ?? (document.getElementById("chatTextarea") as HTMLTextAreaElement | null)
  if (!el) return

  el.style.height = "auto"

  const style = getComputedStyle(document.documentElement)
  const min = Number.parseFloat(style.getPropertyValue("--ui-chat-min-height")) || 72
  const max = Number.parseFloat(style.getPropertyValue("--ui-chat-max-height")) || 180

  const h = Math.min(el.scrollHeight, max)
  el.style.height = `${Math.max(h, min)}px`
}
