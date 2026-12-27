const VIEWPORT_COVERAGE_TRANSITION_EVENT = "opencorvus:viewport-coverage-transition"
const pendingRequests = new Set<{ element: HTMLElement }>()
type ViewportCoverageTransition = { beforeRequest: boolean; focusTarget?: Node }

function closeWorkspaceOnFocusOut(event: FocusEvent): void {
  const workspace = event.currentTarget as HTMLElement
  if (event.relatedTarget instanceof Node && !workspace.contains(event.relatedTarget)) {
    closeArtifactWorkspace(workspace)
    workspace.ownerDocument.dispatchEvent(new CustomEvent<ViewportCoverageTransition>(
      VIEWPORT_COVERAGE_TRANSITION_EVENT,
      { detail: { beforeRequest: false, focusTarget: event.relatedTarget } },
    ))
  }
}

/** Selector covering mounted dialog and expanded modal menu/select overlays. */
const BLOCKING_MODAL_LAYER_SELECTOR =
  '.dialog, [role="alertdialog"], .oc-menu[role="menu"][data-expanded], .oc-select-content[data-expanded]'

/** Single source of truth for whether a modal dialog or Kobalte modal menu/select currently owns focus/pointer events. */
export function hasBlockingModalLayer(
  doc: Pick<Document, "querySelector"> & { body?: { style?: { pointerEvents?: string } } | null } = document,
): boolean {
  return Boolean(
    doc.querySelector(BLOCKING_MODAL_LAYER_SELECTOR) ||
    doc.body?.style?.pointerEvents === "none",
  )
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

/** Expand the original mounted artifact inside the application viewport. */
export function openArtifactWorkspace(element: HTMLElement): void {
  const request = { element }
  const doc = element.ownerDocument
  pendingRequests.add(request)
  doc.dispatchEvent(new CustomEvent<ViewportCoverageTransition>(VIEWPORT_COVERAGE_TRANSITION_EVENT, { detail: { beforeRequest: true } }))
  try {
    const slot = element.parentElement
    if (slot?.classList.contains("msg-artifact-slot")) {
      slot.style.setProperty("--artifact-inline-height", `${element.getBoundingClientRect().height}px`)
    }
    element.setAttribute("data-artifact-workspace", "")
    element.setAttribute("tabindex", "-1")
    element.setAttribute("popover", "manual")
    element.showPopover()
    element.addEventListener("focusout", closeWorkspaceOnFocusOut)
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented || hasBlockingModalLayer(doc)) return
      if (!element.matches(":popover-open")) return
      event.preventDefault()
      event.stopPropagation()
      event.stopImmediatePropagation()
      closeArtifactWorkspace(element)
    }
    const onPointerDown = (event: PointerEvent) => {
      if (event.defaultPrevented || hasBlockingModalLayer(doc)) return
      if (!element.matches(":popover-open")) return
      const target = event.target
      if (target instanceof Node && element.contains(target)) return
      closeArtifactWorkspace(element)
    }
    doc.addEventListener("keydown", onKeyDown)
    doc.addEventListener("pointerdown", onPointerDown, true)
    workspaceDismissListeners.set(element, () => {
      doc.removeEventListener("keydown", onKeyDown)
      doc.removeEventListener("pointerdown", onPointerDown, true)
    })
  } finally {
    pendingRequests.delete(request)
    doc.dispatchEvent(new CustomEvent<ViewportCoverageTransition>(VIEWPORT_COVERAGE_TRANSITION_EVENT, { detail: { beforeRequest: false } }))
  }
}

export function closeArtifactWorkspace(element: HTMLElement): void {
  workspaceDismissListeners.get(element)?.()
  workspaceDismissListeners.delete(element)
  element.removeEventListener("focusout", closeWorkspaceOnFocusOut)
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
