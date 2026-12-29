export interface RightDockCloseOpener {
  element?: WeakRef<HTMLElement>
  selector?: string
  fallbackSelectors?: readonly string[]
}

const DEFAULT_RIGHT_DOCK_CLOSE_SELECTORS = ['[data-ui="chat-header-right-dock-toggle"]'] as const

let activeRightDockCloseOpener: RightDockCloseOpener | undefined

export function rememberRightDockCloseOpener(input: {
  element?: HTMLElement | null
  selector?: string
  fallbackSelectors?: readonly string[]
}): void {
  activeRightDockCloseOpener = {
    ...(input.element ? { element: new WeakRef(input.element) } : {}),
    ...(input.selector ? { selector: input.selector } : {}),
    ...(input.fallbackSelectors ? { fallbackSelectors: input.fallbackSelectors } : {}),
  }
}

export function clearRightDockCloseOpener(): void {
  activeRightDockCloseOpener = undefined
}

function isUsableCloseReturnTarget(el: HTMLElement | null | undefined, dock: HTMLElement | null): el is HTMLElement {
  if (!el || !el.isConnected) return false
  if (dock?.contains(el)) return false
  if ((el as HTMLButtonElement).disabled === true || el.getAttribute("aria-disabled") === "true") return false
  if (el.closest('[inert], [hidden], [aria-hidden="true"]')) return false
  return el.getClientRects().length > 0
}

export function resolveRightDockCloseFocusTarget(
  dock: HTMLElement | null,
  opener: RightDockCloseOpener | undefined = activeRightDockCloseOpener,
  root: ParentNode = document,
): HTMLElement | null {
  const candidates: Array<HTMLElement | null> = []
  const direct = opener?.element?.deref()
  if (direct) candidates.push(direct)
  if (opener?.selector) candidates.push(root.querySelector<HTMLElement>(opener.selector))
  for (const selector of opener?.fallbackSelectors ?? []) {
    candidates.push(root.querySelector<HTMLElement>(selector))
  }
  for (const selector of DEFAULT_RIGHT_DOCK_CLOSE_SELECTORS) {
    candidates.push(root.querySelector<HTMLElement>(selector))
  }
  for (const candidate of candidates) {
    if (isUsableCloseReturnTarget(candidate, dock)) return candidate
  }
  return null
}

export function focusRightDockCloseTarget(dock: HTMLElement | null): boolean {
  const target = resolveRightDockCloseFocusTarget(dock)
  if (!target) return false
  if (target.tabIndex < 0 && !target.hasAttribute("tabindex")) {
    target.setAttribute("tabindex", "-1")
  }
  target.focus({ preventScroll: true })
  activeRightDockCloseOpener = undefined
  return true
}

/** Return a completed Dock action to its current visible controls. */
export function restoreRightDockFocus(dock: HTMLElement, origin: Element): void {
  if (!dock.isConnected || dock.inert || dock.dataset.open !== "true") return
  if (document.activeElement !== origin && document.activeElement !== document.body) return

  const target = dock.querySelector('.right-dock-tab-shell[data-open="true"]')
    ? dock.querySelector<HTMLButtonElement>('.right-dock-tab[aria-selected="true"]:enabled')
    : dock.querySelector<HTMLButtonElement>(".right-dock-add")
  if (
    target &&
    !target.disabled &&
    !target.closest('[inert], [hidden], [aria-hidden="true"]') &&
    target.getClientRects().length
  ) {
    target.focus({ preventScroll: true })
  }
}
