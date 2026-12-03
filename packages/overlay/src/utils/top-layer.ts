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

/** Keep floating controls in their nearest dialog or page-owned top layer. */
export function topLayerPortalMount(anchor: Element | undefined): Element | undefined {
  const owner = anchor?.closest(
    '[role="dialog"], [data-artifact-workspace]:popover-open, .msg-artifact--mcp-pip:popover-open',
  )
  if (owner) return owner
  const fullscreen = anchor?.ownerDocument.fullscreenElement
  return fullscreen && anchor && fullscreen.contains(anchor) ? fullscreen : undefined
}

/** Expand the original mounted artifact inside the application viewport. */
export function openArtifactWorkspace(element: HTMLElement): void {
  const request = { element }
  const document = element.ownerDocument
  pendingRequests.add(request)
  document.dispatchEvent(new CustomEvent<ViewportCoverageTransition>(VIEWPORT_COVERAGE_TRANSITION_EVENT, { detail: { beforeRequest: true } }))
  try {
    const slot = element.parentElement
    if (slot?.classList.contains("msg-artifact-slot")) {
      slot.style.setProperty("--artifact-inline-height", `${element.getBoundingClientRect().height}px`)
    }
    element.setAttribute("data-artifact-workspace", "")
    element.setAttribute("tabindex", "-1")
    element.setAttribute("popover", "auto")
    element.showPopover()
    element.addEventListener("focusout", closeWorkspaceOnFocusOut)
  } finally {
    pendingRequests.delete(request)
    document.dispatchEvent(new CustomEvent<ViewportCoverageTransition>(VIEWPORT_COVERAGE_TRANSITION_EVENT, { detail: { beforeRequest: false } }))
  }
}

export function closeArtifactWorkspace(element: HTMLElement): void {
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
