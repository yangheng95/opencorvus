import { isPlainEscapeKey } from "./keyboard"

const VIEWPORT_COVERAGE_TRANSITION_EVENT = "opencorvus:viewport-coverage-transition"
const pendingRequests = new Set<{ element: HTMLElement }>()
type ViewportCoverageTransition = { beforeRequest: boolean; focusTarget?: Node }

const WORKSPACE_TABBABLE_SELECTOR = [
  'a[href]',
  'area[href]',
  'button:not(:disabled):not([aria-disabled="true"])',
  'input:not(:disabled):not([type="hidden"])',
  'select:not(:disabled)',
  'textarea:not(:disabled)',
  'summary',
  'iframe',
  '[tabindex]',
  '[contenteditable="true"]',
].join(", ")

/** True when pointer coordinates fall outside an expanded workspace's border box (i.e. on its modal backdrop). */
function isBackdropPointerOutside(
  rect: Pick<DOMRectReadOnly, "left" | "right" | "top" | "bottom">,
  point: Pick<MouseEvent, "clientX" | "clientY">,
): boolean {
  return (
    point.clientX < rect.left ||
    point.clientX > rect.right ||
    point.clientY < rect.top ||
    point.clientY > rect.bottom
  )
}

function workspaceFocusAvailable(el: HTMLElement): boolean {
  return !el.closest('[hidden], [inert], [aria-hidden="true"]') &&
    !el.matches(':disabled, [disabled], [aria-disabled="true"]') &&
    el.getClientRects().length > 0 && getComputedStyle(el).visibility === "visible"
}

function findWorkspaceTabbableElements(container: HTMLElement): HTMLElement[] {
  return Array.from(container.querySelectorAll<HTMLElement>(WORKSPACE_TABBABLE_SELECTOR)).filter(
    (el) => el.tabIndex >= 0 && !el.hasAttribute("data-top-layer-focus-guard") && workspaceFocusAvailable(el),
  )
}

function activeWorkspaceSubmodal(container: HTMLElement): HTMLElement | undefined {
  const candidates = Array.from(container.querySelectorAll<HTMLElement>('[data-workspace-submodal="true"]')).filter(
    (el) => !el.closest('[hidden], [inert], [aria-hidden="true"]') && el.getClientRects().length > 0,
  )
  return candidates.at(-1)
}

// Tab inside a frame never reaches the parent keydown listener, and an
// expanded artifact can mount an iframe lazily (e.g. switching Code -> Preview).
// Always guard both edges of the expanded workspace so native Tab/Shift+Tab
// crossing out of any embedded document wraps cleanly back inside the workspace.
function installWorkspaceFocusGuards(element: HTMLElement) {
  const doc = element.ownerDocument
  const start = doc.createElement("span")
  const end = doc.createElement("span")
  start.tabIndex = end.tabIndex = 0
  start.setAttribute("aria-hidden", "true")
  end.setAttribute("aria-hidden", "true")
  start.dataset.topLayerFocusGuard = "start"
  end.dataset.topLayerFocusGuard = "end"
  const wrapFocus = (event: FocusEvent) => {
    if (hasBlockingModalLayer(doc, element) || !element.matches(":popover-open")) return
    const focusScope = activeWorkspaceSubmodal(element) ?? element
    const tabbable = findWorkspaceTabbableElements(focusScope)
    const target = event.currentTarget === start ? tabbable.at(-1) : tabbable[0]
    ;(target ?? focusScope).focus({ preventScroll: true })
  }
  start.addEventListener("focus", wrapFocus)
  end.addEventListener("focus", wrapFocus)
  element.prepend(start)
  element.append(end)
  return () => {
    start.removeEventListener("focus", wrapFocus)
    end.removeEventListener("focus", wrapFocus)
    start.remove()
    end.remove()
  }
}

/**
 * Resolve the initial focus target when expanding an artifact into an in-app
 * modal workspace. Prefer a visible, enabled `[data-workspace-initial-focus]`
 * keyboard surface when declared (e.g. interactive presentation deck),
 * otherwise fall back to focusing the first tabbable control only when focus is
 * currently outside the workspace.
 */
export function resolveWorkspaceInitialFocus(
  container: HTMLElement,
  activeElement: Element | null,
): HTMLElement | undefined {
  const preferred = Array.from(container.querySelectorAll<HTMLElement>("[data-workspace-initial-focus]")).find(
    workspaceFocusAvailable,
  )
  if (preferred) {
    return activeElement && preferred.contains(activeElement) ? undefined : preferred
  }
  if (!activeElement || !container.contains(activeElement)) {
    return findWorkspaceTabbableElements(container)[0] ?? container
  }
  return undefined
}

function isExternalEditorPortal(element: HTMLElement): boolean {
  return (
    element.id.includes("__INTERNAL_EDITOR__") ||
    element.matches('[data-u-comp="editor"]') ||
    Boolean(element.querySelector('[data-u-comp="editor"], [id*="__INTERNAL_EDITOR__"]'))
  )
}

/** Mark every sibling along the ancestor chain inert so the in-place top-layer workspace stays interactive while background chrome cannot receive hover, click, or Tab focus. */
function isolateWorkspaceBackground(element: HTMLElement): () => void {
  const applied: HTMLElement[] = []
  let current: HTMLElement | null = element
  const body = element.ownerDocument.body
  while (current && current !== body && current.parentElement) {
    const parent: HTMLElement = current.parentElement
    for (const sibling of Array.from(parent.children)) {
      if (!(sibling instanceof HTMLElement) || sibling === current) continue
      if (parent === body && isExternalEditorPortal(sibling)) continue
      if (sibling.hasAttribute("inert")) continue
      sibling.setAttribute("inert", "")
      applied.push(sibling)
    }
    current = parent
  }
  return () => {
    for (const node of applied) node.removeAttribute("inert")
  }
}

function swallowBackdropClickSequence(doc: Document): void {
  let cleared = false
  const block = (event: Event) => {
    event.preventDefault()
    event.stopPropagation()
    event.stopImmediatePropagation()
    if (event.type === "click") cleanup()
  }
  const cleanup = () => {
    if (cleared) return
    cleared = true
    doc.removeEventListener("mousedown", block, true)
    doc.removeEventListener("mouseup", block, true)
    doc.removeEventListener("click", block, true)
    doc.removeEventListener("pointerdown", cleanup, true)
  }
  doc.addEventListener("mousedown", block, true)
  doc.addEventListener("mouseup", block, true)
  doc.addEventListener("click", block, true)
  doc.addEventListener("pointerdown", cleanup, true)
  // Clear on the next macrotask if the gesture never produces a click (e.g. drag-out or pointercancel).
  setTimeout(cleanup, 400)
}

/** Selector covering mounted dialog and expanded modal menu/select overlays. */
const BLOCKING_MODAL_LAYER_SELECTOR =
  '.dialog, [role="alertdialog"], .oc-menu[role="menu"][data-expanded], .oc-select-content[data-expanded], section.univer-popup:is(.univer-popup-enter, .univer-popup-enter-active, .univer-popup-enter-done), [data-u-context-menu-submenu], [data-u-comp="rect-popup"]:not(.univer-hidden), [data-radix-popper-content-wrapper]:has([role="menu"], [role="listbox"])'

const ARTIFACT_WORKSPACE_LAYER_SELECTOR = "[data-artifact-workspace]:popover-open"

/** Single source of truth for whether a modal dialog, Kobalte modal menu/select, or expanded artifact workspace currently owns focus/pointer events. */
export function hasBlockingModalLayer(
  doc: Pick<Document, "querySelector" | "querySelectorAll"> & { body?: { style?: { pointerEvents?: string } } | null } = document,
  excludeWorkspace?: Element | null,
): boolean {
  // A workspace can be expanded inside an existing dialog. Only layers
  // outside that ancestry (including its own nested menus) supersede it.
  if (excludeWorkspace?.closest(BLOCKING_MODAL_LAYER_SELECTOR)) {
    for (const layer of doc.querySelectorAll(BLOCKING_MODAL_LAYER_SELECTOR)) {
      if (!layer.contains(excludeWorkspace) && !layer.closest("[inert]")) return true
    }
  } else if (doc.querySelector(BLOCKING_MODAL_LAYER_SELECTOR) || doc.body?.style?.pointerEvents === "none") {
    return true
  }
  if (!excludeWorkspace) return Boolean(doc.querySelector(ARTIFACT_WORKSPACE_LAYER_SELECTOR))
  for (const workspace of doc.querySelectorAll(ARTIFACT_WORKSPACE_LAYER_SELECTOR)) {
    if (workspace !== excludeWorkspace) return true
  }
  return false
}

/** Keep floating controls in their nearest dialog or page-owned top layer. */
export function topLayerPortalMount(anchor: Element | undefined): Element | undefined {
  const owner = anchor?.closest(
    '[role="dialog"], [data-artifact-workspace]:popover-open, .msg-artifact--mcp-pip:popover-open',
  )
  if (owner) return owner
  const fullscreen = anchor?.ownerDocument.fullscreenElement
  return fullscreen && anchor && fullscreen.contains(anchor) ? fullscreen : undefined
}

const workspaceDismissListeners = new WeakMap<HTMLElement, () => void>()

/** Expand the original mounted artifact inside the application viewport as a modal top-layer workspace. */
export function openArtifactWorkspace(element: HTMLElement): void {
  const request = { element }
  const doc = element.ownerDocument
  pendingRequests.add(request)
  doc.dispatchEvent(new CustomEvent<ViewportCoverageTransition>(VIEWPORT_COVERAGE_TRANSITION_EVENT, { detail: { beforeRequest: true } }))
  try {
    const previousActive = doc.activeElement instanceof HTMLElement ? doc.activeElement : undefined
    const opener = previousActive && previousActive !== doc.body && previousActive !== doc.documentElement
      ? previousActive
      : undefined
    const slot = element.parentElement
    if (slot?.classList.contains("msg-artifact-slot")) {
      slot.style.setProperty("--artifact-inline-height", `${element.getBoundingClientRect().height}px`)
    }
    element.setAttribute("data-artifact-workspace", "")
    element.setAttribute("tabindex", "-1")
    element.setAttribute("popover", "manual")
    element.showPopover()
    const releaseBackground = isolateWorkspaceBackground(element)
    const removeFocusGuards = installWorkspaceFocusGuards(element)
    const initialFocus = resolveWorkspaceInitialFocus(element, doc.activeElement)
    if (initialFocus) initialFocus.focus({ preventScroll: true })
    const onKeyDownCapture = (event: KeyboardEvent) => {
      if (hasBlockingModalLayer(doc, element) || !element.matches(":popover-open")) return
      if (event.key === "Tab" && !event.altKey && !event.ctrlKey && !event.metaKey) {
        const focusScope = activeWorkspaceSubmodal(element) ?? element
        const tabbable = findWorkspaceTabbableElements(focusScope)
        if (tabbable.length === 0) {
          event.preventDefault()
          focusScope.focus({ preventScroll: true })
          return
        }
        const active = doc.activeElement
        const first = tabbable[0]!
        const last = tabbable.at(-1)!
        const focusAndReveal = (target: HTMLElement) => {
          target.focus({ preventScroll: true })
          target.scrollIntoView({ block: "nearest", inline: "nearest" })
        }
        if (!active || !focusScope.contains(active) || active === focusScope) {
          event.preventDefault()
          focusAndReveal(event.shiftKey ? last : first)
          return
        }
        if (event.shiftKey && active === first) {
          event.preventDefault()
          focusAndReveal(last)
        } else if (!event.shiftKey && active === last) {
          event.preventDefault()
          focusAndReveal(first)
        }
      }
    }
    const onEscapeBubble = (event: KeyboardEvent) => {
      if (event.defaultPrevented || !isPlainEscapeKey(event)) return
      if (hasBlockingModalLayer(doc, element) || !element.matches(":popover-open")) return
      const submodal = activeWorkspaceSubmodal(element)
      if (submodal) {
        event.preventDefault()
        event.stopPropagation()
        event.stopImmediatePropagation()
        const dismiss = submodal.querySelector<HTMLElement>('[data-workspace-submodal-close="true"]')
        dismiss?.click()
        return
      }
      event.preventDefault()
      event.stopPropagation()
      event.stopImmediatePropagation()
      closeArtifactWorkspace(element)
    }
    const onPointerDown = (event: PointerEvent) => {
      if (event.defaultPrevented || hasBlockingModalLayer(doc, element)) return
      if (!element.matches(":popover-open")) return
      const target = event.target
      const insideElement = target instanceof Node && element.contains(target)
      const onBackdrop =
        !insideElement ||
        (target === element && isBackdropPointerOutside(element.getBoundingClientRect(), event))
      if (!onBackdrop) return
      event.preventDefault()
      event.stopPropagation()
      event.stopImmediatePropagation()
      swallowBackdropClickSequence(doc)
      closeArtifactWorkspace(element)
    }
    doc.addEventListener("keydown", onKeyDownCapture, true)
    doc.addEventListener("keydown", onEscapeBubble, false)
    doc.addEventListener("pointerdown", onPointerDown, true)
    workspaceDismissListeners.set(element, () => {
      doc.removeEventListener("keydown", onKeyDownCapture, true)
      doc.removeEventListener("keydown", onEscapeBubble, false)
      doc.removeEventListener("pointerdown", onPointerDown, true)
      removeFocusGuards?.()
      releaseBackground()
      if (opener?.isConnected && !element.dataset.artifactFocusHandoff) {
        const currentActive = doc.activeElement
        if (!currentActive || currentActive === doc.body || currentActive === doc.documentElement || element.contains(currentActive)) {
          queueMicrotask(() => {
            if (!opener.isConnected) return
            const settled = doc.activeElement
            if (!settled || settled === doc.body || settled === doc.documentElement || element.contains(settled)) {
              opener.focus({ preventScroll: true })
            }
          })
        }
      }
    })
  } finally {
    pendingRequests.delete(request)
    doc.dispatchEvent(new CustomEvent<ViewportCoverageTransition>(VIEWPORT_COVERAGE_TRANSITION_EVENT, { detail: { beforeRequest: false } }))
  }
}

export function closeArtifactWorkspace(element: HTMLElement): void {
  workspaceDismissListeners.get(element)?.()
  workspaceDismissListeners.delete(element)
  if (element.matches(":popover-open")) element.hidePopover()
  element.removeAttribute("popover")
  element.removeAttribute("data-artifact-workspace")
  element.removeAttribute("tabindex")
  if (element.parentElement?.classList.contains("msg-artifact-slot")) {
    element.parentElement.style.removeProperty("--artifact-inline-height")
  }
}

export function isReadingViewportVisible(viewport: HTMLElement): boolean {
  const document = viewport.ownerDocument
  if (document.fullscreenElement && !document.fullscreenElement.contains(viewport)) return false
  const workspace = document.querySelector("[data-artifact-workspace]:popover-open")
  if (workspace && !workspace.contains(viewport)) return false
  for (const { element } of pendingRequests) {
    if (element.ownerDocument === document && !element.contains(viewport)) return false
  }
  return true
}

export function observeReadingViewport(viewport: HTMLElement, changed: (beforeRequest: boolean, focusTarget?: Node) => void): () => void {
  const document = viewport.ownerDocument
  const transitionChanged = (event: Event) => {
    const { beforeRequest, focusTarget } = (event as CustomEvent<ViewportCoverageTransition>).detail
    changed(beforeRequest, focusTarget)
  }
  const fullscreenChanged = () => changed(false)
  const workspaceChanged = (event: Event) => {
    if (event.target instanceof Element && event.target.hasAttribute("data-artifact-workspace")) changed(false)
  }
  document.addEventListener(VIEWPORT_COVERAGE_TRANSITION_EVENT, transitionChanged)
  document.addEventListener("fullscreenchange", fullscreenChanged)
  document.addEventListener("toggle", workspaceChanged, true)
  return () => {
    document.removeEventListener(VIEWPORT_COVERAGE_TRANSITION_EVENT, transitionChanged)
    document.removeEventListener("fullscreenchange", fullscreenChanged)
    document.removeEventListener("toggle", workspaceChanged, true)
  }
}
