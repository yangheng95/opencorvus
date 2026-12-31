import {
  Content as KobalteDialogContent,
  Overlay as KobalteDialogOverlay,
  Portal as KobalteDialogPortal,
  Root as KobalteDialogRoot,
  Title as KobalteDialogTitle,
} from "@kobalte/core/dialog"
import { createEffect, createSignal, mergeProps, onCleanup, splitProps, type JSX } from "solid-js"
import { createAnimationFrameScheduler } from "../../utils/animation-frame"
import { isPlainEscapeKey } from "../../utils/keyboard"
import { closeArtifactWorkspace } from "../../utils/top-layer"
import type { DialogProps as BaseDialogProps } from "./Dialog.types"
import { ResolvedSlot } from "./ResolvedSlot"

export type DialogProps = BaseDialogProps & {
  role?: "dialog" | "alertdialog"
  mount?: Element
  /** Optional element getter focused whenever an open cycle settles with focus still on body/document. */
  initialFocusTarget?: () => HTMLElement | null | undefined
}

const DIALOG_VIEWPORT_MARGIN = 8
const DIALOG_DRAG_IGNORE_SELECTOR =
  'button, input, textarea, select, a, label, summary, [contenteditable="true"], [data-dialog-no-drag="true"]'

function isDialogDragIgnored(target: EventTarget | null): boolean {
  return target instanceof Element && Boolean(target.closest(DIALOG_DRAG_IGNORE_SELECTOR))
}

function clampOffset(value: number, min: number, max: number): number {
  return Math.min(Math.max(value, min), max)
}

const dialogFocusOwners = new WeakMap<HTMLElement, () => HTMLElement | undefined | null>()
const openModalDialogStack: HTMLElement[] = []
const modalBackgroundInertSet = new Set<HTMLElement>()
let pendingModalOpenerHandoff: HTMLElement | null = null

function isReusableModalOpener(element: HTMLElement | null | undefined): element is HTMLElement {
  if (!element?.isConnected) return false
  const doc = element.ownerDocument
  if (element === doc.body || element === doc.documentElement) return false
  if (element.closest('[role="dialog"], [role="alertdialog"]')) return false
  return true
}

export function hasActiveModalDialog(): boolean {
  return openModalDialogStack.some((element) => element.isConnected)
}

export function handoffClosingModalOpener(opener: HTMLElement | null | undefined): void {
  if (isReusableModalOpener(opener)) {
    pendingModalOpenerHandoff = opener
  }
}

export function clearPendingModalOpener(expected?: HTMLElement | null): void {
  if (!expected || pendingModalOpenerHandoff === expected) {
    pendingModalOpenerHandoff = null
  }
}

function resolveNonModalPopoverTrigger(element: HTMLElement | null | undefined): HTMLElement | null {
  const popover = element?.closest<HTMLElement>('[role="dialog"]')
  if (!popover || !popover.id || openModalDialogStack.includes(popover)) return null
  const escaped = typeof CSS !== "undefined" && typeof CSS.escape === "function" ? CSS.escape(popover.id) : popover.id
  const trigger = popover.ownerDocument.querySelector<HTMLElement>(`[aria-controls="${escaped}"]`)
  return isReusableModalOpener(trigger) ? trigger : null
}

export function captureModalOpener(explicit?: HTMLElement | null): HTMLElement | null {
  if (isReusableModalOpener(explicit)) {
    pendingModalOpenerHandoff = null
    return explicit
  }
  const activeElement = document.activeElement instanceof HTMLElement ? document.activeElement : null
  const active = activeElement ? dialogOpeningFocusTarget(activeElement) : null
  if (isReusableModalOpener(active)) {
    pendingModalOpenerHandoff = null
    return active
  }
  const popoverTrigger = resolveNonModalPopoverTrigger(activeElement)
  if (popoverTrigger) {
    pendingModalOpenerHandoff = null
    return popoverTrigger
  }
  if (isReusableModalOpener(pendingModalOpenerHandoff)) {
    const inherited = pendingModalOpenerHandoff
    pendingModalOpenerHandoff = null
    return inherited
  }
  return null
}

const DIALOG_TABBABLE_SELECTOR = [
  'a[href]',
  'area[href]',
  'button:not(:disabled):not([aria-disabled="true"])',
  'input:not(:disabled):not([type="hidden"])',
  'select:not(:disabled)',
  'textarea:not(:disabled)',
  'summary',
  '[tabindex]:not([tabindex="-1"])',
  '[contenteditable="true"]',
].join(", ")

function findDialogTabbableElements(container: HTMLElement): HTMLElement[] {
  return Array.from(container.querySelectorAll<HTMLElement>(DIALOG_TABBABLE_SELECTOR)).filter(
    (el) => !el.closest('[hidden], [inert], [aria-hidden="true"]') && el.getClientRects().length > 0,
  )
}

function syncModalDialogInertness() {
  for (const el of modalBackgroundInertSet) {
    el.removeAttribute("inert")
  }
  modalBackgroundInertSet.clear()

  const top = openModalDialogStack.at(-1)
  for (const element of openModalDialogStack) {
    if (element === top) element.removeAttribute("inert")
    else element.setAttribute("inert", "")
  }
  if (!top || !top.isConnected) return
  const body = top.ownerDocument.body
  if (!body) return
  for (const child of Array.from(body.children)) {
    if (!(child instanceof HTMLElement)) continue
    if (child === top || child.contains(top)) continue
    if (child.hasAttribute("inert")) continue
    child.setAttribute("inert", "")
    modalBackgroundInertSet.add(child)
  }
}

export function dialogOpeningFocusTarget(active: HTMLElement): HTMLElement {
  let target = active
  const visited = new Set<Element>()
  while (!visited.has(target)) {
    visited.add(target)
    const closingDialog = target.closest<HTMLElement>('[role="dialog"], [role="alertdialog"]')
    const inherited = closingDialog && dialogFocusOwners.get(closingDialog)?.()
    if (inherited) {
      target = inherited
      continue
    }
    const menu = target.closest('[role="menu"]')
    if (!menu) break
    const controller = (menu.getAttribute("aria-labelledby") || "")
      .split(/\s+/)
      .map((id) => target.ownerDocument.getElementById(id))
      .find((element): element is HTMLElement =>
        element instanceof HTMLElement && Boolean(element.getAttribute("aria-controls")?.split(/\s+/).includes(menu!.id)),
      )
    if (!controller) break
    target = controller
  }
  return target
}

function clampDialogOffset(form: HTMLElement, x: number, y: number): { x: number; y: number } {
  const rect = form.getBoundingClientRect()
  const viewport = document.documentElement
  const availableX = Math.max(0, (viewport.clientWidth - rect.width) / 2 - DIALOG_VIEWPORT_MARGIN)
  const availableY = Math.max(0, (viewport.clientHeight - rect.height) / 2 - DIALOG_VIEWPORT_MARGIN)
  return {
    x: clampOffset(x, -availableX, availableX),
    y: clampOffset(y, -availableY, availableY),
  }
}

export function Dialog(rawProps: DialogProps) {
  const merged = mergeProps(
    {
      wide: false,
      wider: false,
      fullscreen: false,
      titleAs: "h2" as const,
      backdropClose: true,
      modal: true,
      draggable: true,
    },
    rawProps,
  )
  const [local, rest] = splitProps(merged, [
    "open",
    "mount",
    "title",
    "headerActions",
    "footer",
    "headerClass",
    "wide",
    "wider",
    "fullscreen",
    "titleAs",
    "backdropClose",
    "modal",
    "draggable",
    "class",
    "overlayClass",
    "formClass",
    "ref",
    "onKeyDown",
    "onClose",
    "onOpenAutoFocus",
    "onCloseAutoFocus",
    "initialFocusTarget",
    "returnFocusTarget",
    "onFocusRestored",
    "children",
  ])

  let dialogRef: HTMLElement | undefined
  let focusReturnTarget: HTMLElement | undefined
  let formRef: HTMLDivElement | undefined
  let removeDragListeners: (() => void) | undefined
  let dialogDragFrame = 0
  let pendingDialogDrag:
    | {
        clientX: number
        clientY: number
        form: HTMLElement
        origin: { x: number; y: number }
        startX: number
        startY: number
      }
    | undefined
  const [dialogOffset, setDialogOffset] = createSignal({ x: 0, y: 0 })
  const [dialogForm, setDialogForm] = createSignal<HTMLDivElement>()
  const [dialogHeader, setDialogHeader] = createSignal<HTMLDivElement>()
  const [dialogFooter, setDialogFooter] = createSignal<HTMLDivElement>()
  const [dialogContent, setDialogContent] = createSignal<HTMLElement>()
  const [dragging, setDragging] = createSignal(false)

  function cancelPendingDialogDrag() {
    if (!dialogDragFrame) return
    cancelAnimationFrame(dialogDragFrame)
    dialogDragFrame = 0
  }

  function applyPendingDialogDrag() {
    dialogDragFrame = 0
    const pending = pendingDialogDrag
    pendingDialogDrag = undefined
    if (!pending) return
    setDialogOffset(
      clampDialogOffset(
        pending.form,
        pending.origin.x + pending.clientX - pending.startX,
        pending.origin.y + pending.clientY - pending.startY,
      ),
    )
  }

  function flushPendingDialogDrag() {
    cancelPendingDialogDrag()
    applyPendingDialogDrag()
  }

  function schedulePendingDialogDrag() {
    if (dialogDragFrame) return
    dialogDragFrame = requestAnimationFrame(applyPendingDialogDrag)
  }

  function applyDialogConstraint() {
    const form = formRef
    if (!form || !local.open || !dialogCanDrag()) return
    setDialogOffset((current) => {
      const next = clampDialogOffset(form, current.x, current.y)
      return next.x === current.x && next.y === current.y ? current : next
    })
  }

  const dialogCanDrag = () => local.draggable !== false && !local.fullscreen
  const dialogConstraintOnFrame = createAnimationFrameScheduler(applyDialogConstraint)

  function stopDragging() {
    flushPendingDialogDrag()
    setDragging(false)
    removeDragListeners?.()
    removeDragListeners = undefined
  }

  function startDialogDrag(event: PointerEvent) {
    const form = formRef
    if (!form || !dialogCanDrag() || event.button !== 0 || event.isPrimary === false) return
    if (isDialogDragIgnored(event.target)) return

    event.preventDefault()
    const origin = dialogOffset()
    const startX = event.clientX
    const startY = event.clientY

    const moveDialog = (moveEvent: PointerEvent) => {
      moveEvent.preventDefault()
      pendingDialogDrag = {
        clientX: moveEvent.clientX,
        clientY: moveEvent.clientY,
        form,
        origin,
        startX,
        startY,
      }
      schedulePendingDialogDrag()
    }

    const finishDialogDrag = () => stopDragging()
    stopDragging()
    setDragging(true)
    window.addEventListener("pointermove", moveDialog)
    window.addEventListener("pointerup", finishDialogDrag, { once: true })
    window.addEventListener("pointercancel", finishDialogDrag, { once: true })
    removeDragListeners = () => {
      cancelPendingDialogDrag()
      pendingDialogDrag = undefined
      window.removeEventListener("pointermove", moveDialog)
      window.removeEventListener("pointerup", finishDialogDrag)
      window.removeEventListener("pointercancel", finishDialogDrag)
    }
  }

  const dialogFormStyle = (): JSX.CSSProperties =>
    ({
      "--dialog-drag-x": `${dialogOffset().x}px`,
      "--dialog-drag-y": `${dialogOffset().y}px`,
    }) as JSX.CSSProperties

  function closeFromKobalte(nextOpen: boolean) {
    if (nextOpen) return
    stopDragging()
    handoffClosingModalOpener(local.returnFocusTarget ? local.returnFocusTarget() : focusReturnTarget)
    if (dialogRef) local.onClose?.(dialogRef)
  }

  function handleEscapeKeyDown(event: KeyboardEvent) {
    if (event.defaultPrevented) return
    if (!isPlainEscapeKey(event)) {
      event.preventDefault()
      return
    }
    const workspace = event.target instanceof Element
      ? event.target.closest<HTMLElement>("[data-artifact-workspace]:popover-open")
      : undefined
    if (!workspace || !dialogRef?.contains(workspace)) return
    event.preventDefault()
    closeArtifactWorkspace(workspace)
  }

  function handleOpenAutoFocus(event: Event) {
    if (!local.returnFocusTarget) {
      const active =
        document.activeElement instanceof HTMLElement ? dialogOpeningFocusTarget(document.activeElement) : null
      const activeParentDialog = active?.closest<HTMLElement>('[role="dialog"], [role="alertdialog"]')
      const insideLivingParentDialog = Boolean(
        active &&
          activeParentDialog &&
          activeParentDialog !== dialogRef &&
          openModalDialogStack.some(
            (openDialog) =>
              openDialog !== dialogRef &&
              openDialog.isConnected &&
              (openDialog === activeParentDialog || openDialog.contains(active) || activeParentDialog.contains(openDialog)),
          ),
      )
      const opener = insideLivingParentDialog ? active : captureModalOpener()
      if (opener && !dialogRef?.contains(opener)) {
        focusReturnTarget = opener
      }
    }
    local.onOpenAutoFocus?.(event)
  }

  function handleCloseAutoFocus(event: Event) {
    // FocusScope can remount while this controlled dialog is still open.
    // Retain its opener until the dialog itself closes.
    if (local.open) {
      event.preventDefault()
      return
    }
    const target = local.returnFocusTarget ? local.returnFocusTarget() : focusReturnTarget
    focusReturnTarget = undefined
    local.onCloseAutoFocus?.(event)
    if (event.defaultPrevented || !target?.isConnected) return
    const topParentDialog = [...openModalDialogStack].reverse().find((dialog) => dialog !== dialogRef && dialog.isConnected)
    const returningToLivingParent = Boolean(
      topParentDialog &&
        (topParentDialog.contains(target) ||
          target.closest('[role="dialog"], [role="alertdialog"]')?.contains(topParentDialog)),
    )
    if (hasActiveModalDialog() && !returningToLivingParent) {
      handoffClosingModalOpener(target)
      event.preventDefault()
      return
    }
    if (
      target.closest('[hidden], [inert], [aria-hidden="true"]') ||
      target.matches(':disabled, [aria-disabled="true"]') ||
      !target.getClientRects().length
    ) {
      event.preventDefault()
      clearPendingModalOpener(target)
      return
    }
    const active = document.activeElement
    if (active !== document.body && !dialogRef?.contains(active)) {
      event.preventDefault()
      clearPendingModalOpener(target)
      return
    }
    event.preventDefault()
    clearPendingModalOpener(target)
    target.focus({ preventScroll: true })
    if (document.activeElement === target) local.onFocusRestored?.(target)
  }

  function handleInteractOutside(event: Event) {
    if (local.backdropClose === false) event.preventDefault()
  }

  function handleBackdropPointerDown(event: PointerEvent) {
    if (local.backdropClose === false || event.button !== 0 || event.target !== event.currentTarget) return
    event.preventDefault()
    stopDragging()
    if (dialogRef) local.onClose?.(dialogRef)
  }

  const nonModalPointerPassthrough = () => !local.modal && !local.fullscreen

  const dialogContentStyle = (): JSX.CSSProperties | undefined =>
    nonModalPointerPassthrough() ? { "pointer-events": "none" } : undefined

  const dialogOverlayStyle = (): JSX.CSSProperties | undefined =>
    local.modal ? undefined : { "pointer-events": "none" }

  createEffect(() => {
    const element = dialogContent()
    if (!local.open || !local.modal || !element) return
    openModalDialogStack.push(element)
    syncModalDialogInertness()
    let activeOpenCycle = true
    const reclaimInitialFocus = () => {
      if (!activeOpenCycle || !local.open || !element.isConnected || openModalDialogStack.at(-1) !== element) return
      const doc = element.ownerDocument
      const active = doc.activeElement
      if (active && active !== doc.body && active !== doc.documentElement && element.contains(active)) return
      const declared = local.initialFocusTarget?.()
      const candidate =
        declared?.isConnected &&
        element.contains(declared) &&
        !declared.matches(":disabled, [aria-disabled='true']") &&
        declared.getClientRects().length > 0
          ? declared
          : findDialogTabbableElements(element)[0]
      candidate?.focus({ preventScroll: true })
    }
    queueMicrotask(reclaimInitialFocus)
    const rafID = requestAnimationFrame(reclaimInitialFocus)
    const containEscapedTab = (event: KeyboardEvent) => {
      if (event.key !== "Tab" || event.altKey || event.ctrlKey || event.metaKey) return
      if (openModalDialogStack.at(-1) !== element || !element.isConnected) return
      const active = element.ownerDocument.activeElement
      if (active && active !== element.ownerDocument.body && element.contains(active)) return
      event.preventDefault()
      const tabbable = findDialogTabbableElements(element)
      const target = (event.shiftKey ? tabbable.at(-1) : tabbable[0]) ?? element
      target.focus({ preventScroll: true })
    }
    element.ownerDocument.addEventListener("keydown", containEscapedTab, { capture: true })
    onCleanup(() => {
      activeOpenCycle = false
      cancelAnimationFrame(rafID)
      element.ownerDocument.removeEventListener("keydown", containEscapedTab, { capture: true })
      const idx = openModalDialogStack.lastIndexOf(element)
      if (idx >= 0) openModalDialogStack.splice(idx, 1)
      element.removeAttribute("inert")
      syncModalDialogInertness()
    })
  })

  createEffect(() => {
    if (local.open) {
      setDialogOffset({ x: 0, y: 0 })
      return
    }
    stopDragging()
  })

  createEffect(() => {
    if (dialogCanDrag()) return
    stopDragging()
    setDialogOffset((current) => (current.x === 0 && current.y === 0 ? current : { x: 0, y: 0 }))
  })

  createEffect(() => {
    const form = dialogForm()
    if (!local.open || !dialogCanDrag() || !form) return
    const observer = new ResizeObserver(dialogConstraintOnFrame.schedule)
    observer.observe(form)
    window.addEventListener("resize", dialogConstraintOnFrame.schedule)
    dialogConstraintOnFrame.schedule()
    onCleanup(() => {
      observer.disconnect()
      window.removeEventListener("resize", dialogConstraintOnFrame.schedule)
      dialogConstraintOnFrame.cancel()
    })
  })

  createEffect(() => {
    const form = dialogForm()
    if (!form) return
    if (!local.open || local.fullscreen) {
      form.style.removeProperty("--dialog-sticky-header-height")
      form.style.removeProperty("--dialog-sticky-footer-height")
      return
    }
    const header = dialogHeader()
    const footer = dialogFooter()
    const syncStickyScrollPadding = () => {
      const headerHeight = header?.isConnected ? Math.ceil(header.getBoundingClientRect().height) : 0
      const footerHeight = footer?.isConnected ? Math.ceil(footer.getBoundingClientRect().height) : 0
      form.style.setProperty("--dialog-sticky-header-height", `${headerHeight}px`)
      form.style.setProperty("--dialog-sticky-footer-height", `${footerHeight}px`)
    }
    syncStickyScrollPadding()
    const observer = new ResizeObserver(syncStickyScrollPadding)
    if (header) observer.observe(header)
    if (footer) observer.observe(footer)
    onCleanup(() => {
      observer.disconnect()
      form.style.removeProperty("--dialog-sticky-header-height")
      form.style.removeProperty("--dialog-sticky-footer-height")
    })
  })

  onCleanup(() => {
    stopDragging()
    dialogConstraintOnFrame.cancel()
  })

  return (
    <KobalteDialogRoot open={local.open} onOpenChange={closeFromKobalte} modal={local.modal}>
      <KobalteDialogPortal mount={local.mount}>
        <KobalteDialogOverlay
          class={["dialog-overlay", local.overlayClass].filter(Boolean).join(" ")}
          data-dialog-modal={local.modal ? "true" : "false"}
          style={dialogOverlayStyle()}
        />
        <KobalteDialogContent
          {...rest}
          class={[
            "dialog",
            local.wide ? "dialog-wide" : "",
            local.wider ? "dialog-wider" : "",
            local.fullscreen ? "dialog-fullscreen" : "",
            local.class,
          ]
            .filter(Boolean)
            .join(" ")}
          aria-modal={local.modal ? "true" : undefined}
          ref={(el) => {
            dialogRef = el
            setDialogContent(el)
            dialogFocusOwners.set(el, () => !local.open
              ? local.returnFocusTarget ? local.returnFocusTarget() : focusReturnTarget
              : undefined)
            if (typeof local.ref === "function") local.ref(el)
          }}
          onOpenAutoFocus={handleOpenAutoFocus}
          onCloseAutoFocus={handleCloseAutoFocus}
          onKeyDown={(event) => {
            local.onKeyDown?.(event)
            // Keep Solid's portal bubbling out of the underlying inspector.
            // Kobalte owns dismissal on the same document keydown event.
            if (rest.role === "alertdialog" && event.key === "Escape") event.stopPropagation()
          }}
          onEscapeKeyDown={handleEscapeKeyDown}
          onInteractOutside={handleInteractOutside}
          onFocusOutside={(event) => event.preventDefault()}
          onPointerDown={handleBackdropPointerDown}
          style={dialogContentStyle()}
        >
          <div
            class={["dialog-form", local.formClass].filter(Boolean).join(" ")}
            data-dialog-draggable={dialogCanDrag() ? "true" : undefined}
            data-dialog-dragging={dialogCanDrag() && dragging() ? "true" : undefined}
            ref={(el) => {
              formRef = el
              setDialogForm(el)
            }}
            style={dialogFormStyle()}
          >
            <div
              class={["dialog-header", local.headerClass].filter(Boolean).join(" ")}
              data-dialog-drag-handle={dialogCanDrag() ? "true" : undefined}
              ref={(el) => setDialogHeader(el)}
              onPointerDown={dialogCanDrag() ? startDialogDrag : undefined}
            >
              <KobalteDialogTitle as={local.titleAs} class="dialog-title">
                {local.title}
              </KobalteDialogTitle>
              <ResolvedSlot slot={local.headerActions}>
                {(content) => <div class="dialog-header-actions">{content()}</div>}
              </ResolvedSlot>
            </div>
            {local.children}
            <ResolvedSlot slot={local.footer}>
              {(content) => (
                <div class="dialog-actions" ref={(el) => setDialogFooter(el)}>
                  {content()}
                </div>
              )}
            </ResolvedSlot>
          </div>
        </KobalteDialogContent>
      </KobalteDialogPortal>
    </KobalteDialogRoot>
  )
}
