import { createEffect, createMemo, createSignal, onCleanup, Show, untrack } from "solid-js"
import { documentChatTarget, formatDocumentContextForChat, sendContextToChat } from "../services/right-dock-chat-bridge"
import {
  computeSelectionToolbarBottomOffset,
  type DocumentSelection,
  type VerticalBounds,
} from "../utils/document-selection"
import { localeTag, t } from "../utils/i18n"
import { isFormSubmitShortcut, isImeKeyboardEvent, isPlainEscapeKey } from "../utils/keyboard"
import { serializeQuotationRange } from "../utils/quotation-selection"
import { Button } from "./ui/Button"
import { Icon } from "./ui/Icon"
import { TextField } from "./ui/TextField"
import "./DocumentTools.css"

export function createDocumentSelection(owner: () => unknown) {
  const scope = createMemo(() => ({ owner: owner(), target: documentChatTarget() }))
  type Snapshot = {
    selection: DocumentSelection
    scope: ReturnType<typeof scope>
    region: HTMLElement
    origin: HTMLElement
    bottomInset: number
    getSelectionRect?: () => VerticalBounds | undefined
  }
  const [snapshot, setSnapshot] = createSignal<Snapshot>()
  const [commenting, setCommenting] = createSignal(false)
  const [comment, setComment] = createSignal("")
  const [error, setError] = createSignal("")
  let locked = false
  let controls: HTMLElement | undefined
  let disposed = false
  const clear = (restore = false) => {
    const previous = untrack(snapshot)
    locked = false
    setSnapshot(undefined)
    setCommenting(false)
    setComment("")
    setError("")
    if (restore && previous) {
      const target = previous.origin.isConnected
        ? previous.origin
        : previous.region.isConnected
          ? previous.region
          : undefined
      target?.focus({ preventScroll: true })
    }
  }
  createEffect(() => {
    const current = scope()
    const previous = untrack(snapshot)
    if (previous && previous.scope !== current) {
      clear()
      setError("document.stale")
    }
  })
  onCleanup(() => { disposed = true })
  function capture(
    selection: DocumentSelection | undefined,
    region: HTMLElement,
    options?: { bottomInset?: number; getSelectionRect?: () => VerticalBounds | undefined },
  ) {
    if (disposed) return
    if (!selection) {
      if (!locked && untrack(snapshot)?.region === region) clear()
      return
    }
    const current = untrack(scope)
    if (!current.owner || !region.isConnected || !region.getClientRects().length || region.closest("[hidden],[inert]")) return
    const focus = region.ownerDocument.activeElement
    if (locked && !region.contains(focus)) return
    const bottomInset = Math.max(0, Math.ceil(options?.bottomInset ?? 0))
    clear()
    setSnapshot({
      selection,
      scope: current,
      region,
      origin: focus instanceof HTMLElement && region.contains(focus) ? focus : region,
      bottomInset,
      getSelectionRect: options?.getSelectionRect,
    })
  }
  const lock = () => { locked = true }
  const send = (withComment = false) => {
    const snap = snapshot()
    if (!snap || disposed || snap.scope !== scope() || !snap.region.isConnected ||
      !snap.region.getClientRects().length || snap.region.closest("[inert],[hidden]")) {
      clear()
      setError("document.stale")
      return
    }
    if (withComment && !comment().trim()) return
    const formatted = formatDocumentContextForChat(snap.selection, withComment ? comment() : "", t, localeTag())
    if (!snap.scope.target || !sendContextToChat(formatted, snap.scope.target)) {
      setError("document.unavailable")
      return
    }
    clear()
  }
  createEffect(() => {
    const snap = snapshot()
    if (!snap) return
    const doc = snap.region.ownerDocument
    const controller = new AbortController()
    const options = { capture: true, signal: controller.signal }
    doc.addEventListener("pointerdown", event => {
      const node = event.target as Element
      if (controls?.contains(node) || node.closest?.('[data-ui="file-editor-add-to-chat"]')?.closest(".file-editor-pane")?.contains(snap.region)) lock()
      else if (!snap.region.contains(node) || locked) clear()
    }, options)
    doc.addEventListener("keydown", event => {
      if (isImeKeyboardEvent(event) || event.defaultPrevented) return
      if (
        event.key === "Tab" &&
        !event.altKey &&
        !event.ctrlKey &&
        !event.metaKey &&
        !event.shiftKey &&
        !locked &&
        (snap.region.contains(event.target as Node) || event.target === doc.body)
      ) {
        lock()
        event.preventDefault()
        controls?.querySelector("button")?.focus()
      } else if (isPlainEscapeKey(event) && (locked || snap.region.contains(event.target as Node))) {
        event.preventDefault()
        event.stopPropagation()
        clear(true)
      } else if ((event.ctrlKey || event.metaKey) && event.shiftKey && !event.altKey && event.key.toLowerCase() === "l" &&
        (controls?.contains(event.target as Node) || snap.region.contains(event.target as Node) || event.target === doc.body)) {
        event.preventDefault()
        event.stopPropagation()
        send(commenting())
      }
    }, options)
    onCleanup(() => controller.abort())
  })
  return {
    capture, clear, lock, send, snapshot, commenting, comment, setComment, error, setError,
    bind: (el: HTMLElement) => { controls = el },
    begin: () => { lock(); setCommenting(true) },
  }
}

export type DocumentSelectionController = ReturnType<typeof createDocumentSelection>

export function DocumentSelectionActions(props: { controller: DocumentSelectionController }) {
  const state = props.controller
  const [bottomOffset, setBottomOffset] = createSignal(0)
  let anchorEl: HTMLDivElement | undefined
  let toolbarEl: HTMLDivElement | undefined

  const recalcPlacement = () => {
    const snap = state.snapshot()
    if (!snap) {
      setBottomOffset(0)
      return
    }
    const baseBottomOffset = snap.bottomInset
    if (!snap.getSelectionRect || !anchorEl?.isConnected || !toolbarEl?.isConnected) {
      setBottomOffset(baseBottomOffset)
      return
    }
    const containerEl = anchorEl.parentElement ?? snap.region
    const containerRect = containerEl.getBoundingClientRect()
    const toolbarRect = toolbarEl.getBoundingClientRect()
    const selectionRect = snap.getSelectionRect()
    const computedBottom = Number.parseFloat(getComputedStyle(toolbarEl).bottom || "")
    const currentOffset = Number.parseFloat(getComputedStyle(anchorEl).getPropertyValue("--document-selection-bottom-offset") || "0")
    const gap = Number.isFinite(computedBottom) ? Math.max(0, computedBottom - (Number.isFinite(currentOffset) ? currentOffset : 0)) : 12
    setBottomOffset(
      computeSelectionToolbarBottomOffset({
        container: { top: containerRect.top, bottom: containerRect.bottom },
        selection: selectionRect,
        toolbarHeight: toolbarRect.height,
        baseBottomOffset,
        gap,
      }),
    )
  }

  createEffect(() => {
    const snap = state.snapshot()
    state.commenting()
    if (!snap) {
      setBottomOffset(0)
      return
    }
    setBottomOffset(snap.bottomInset)
    let raf = requestAnimationFrame(recalcPlacement)
    const schedule = () => {
      cancelAnimationFrame(raf)
      raf = requestAnimationFrame(recalcPlacement)
    }
    const doc = snap.region.ownerDocument
    const win = doc.defaultView
    const ac = new AbortController()
    const scrollTargets = new Set<EventTarget>([snap.region])
    for (let node: HTMLElement | null = snap.region.parentElement; node; node = node.parentElement) {
      scrollTargets.add(node)
    }
    for (const target of scrollTargets) {
      target.addEventListener("scroll", schedule, { passive: true, signal: ac.signal })
    }
    win?.addEventListener("resize", schedule, { passive: true, signal: ac.signal })
    const ro = typeof ResizeObserver === "function" ? new ResizeObserver(schedule) : undefined
    if (ro) {
      ro.observe(snap.region)
      if (toolbarEl) ro.observe(toolbarEl)
    }
    onCleanup(() => {
      cancelAnimationFrame(raf)
      ac.abort()
      ro?.disconnect()
    })
  })

  const anchorStyle = () => {
    const inset = bottomOffset()
    return inset > 0 ? ({ "--document-selection-bottom-offset": `${inset}px` } as const) : undefined
  }
  return <Show when={state.snapshot() || state.error()}>
    <div class="document-selection-anchor" ref={anchorEl} style={anchorStyle()}>
      <div
        class="document-tools document-selection-actions"
        ref={(el) => {
          toolbarEl = el
          state.bind(el)
        }}
        onFocusIn={state.lock}
        onPointerDown={state.lock}
        onKeyDown={(event) => {
          if (!event.defaultPrevented && !isImeKeyboardEvent(event) && isPlainEscapeKey(event)) {
            event.preventDefault()
            event.stopPropagation()
            state.clear(true)
          }
        }}
      >
        <Show when={state.snapshot()}>
          <Show when={state.commenting()} fallback={<>
            <Button type="button" variant="ghost" size="sm" tone="neutral" class="document-selection-actions__primary" data-ui="document-selection-quote"
              onClick={() => state.send()}>
              <Icon name="quotation" size="compact" />
              <span>{t("document.quote")}</span>
            </Button>
            <Button type="button" variant="ghost" size="sm" tone="neutral" data-ui="document-selection-comment"
              onClick={state.begin}>
              <Icon name="message" size="compact" />
              <span>{t("document.comment")}</span>
            </Button>
          </>}>
            <TextField.Root size="sm" class="document-tools__field">
              <TextField.Input
                data-ui="document-selection-comment-input"
                autocomplete="off"
                value={state.comment()}
                aria-label={t("document.comment")}
                placeholder={t("document.comment")}
                ref={el => queueMicrotask(() => el.isConnected && el.focus())}
                onInput={event => state.setComment(event.currentTarget.value)}
                onKeyDown={event => {
                  if (isFormSubmitShortcut(event, false) && state.comment().trim()) {
                    event.preventDefault()
                    state.send(true)
                  }
                }}
              />
            </TextField.Root>
            <Button type="button" variant="outline" size="sm" tone="accent" data-ui="document-selection-comment-submit"
              disabled={!state.comment().trim()} onClick={() => state.send(true)}>{t("document.add")}</Button>
          </Show>
        </Show>
        <Show when={state.error()}><span class="document-tools__alert" role="alert">{t(state.error())}</span></Show>
        <Button type="button" variant="ghost" size="icon" tone="neutral" aria-label={t("common.cancel")} title={t("common.cancel")} onClick={() => state.clear(true)}>
          <Icon name="close" size="compact" />
        </Button>
      </div>
    </div>
  </Show>
}

function rangeVerticalBounds(range: Range): VerticalBounds | undefined {
  const rect = range.getBoundingClientRect()
  if (rect.width > 0 || rect.height > 0) return { top: rect.top, bottom: rect.bottom }
  const rects = Array.from(range.getClientRects()).filter((item) => item.width > 0 || item.height > 0)
  if (!rects.length) return undefined
  return {
    top: Math.min(...rects.map((item) => item.top)),
    bottom: Math.max(...rects.map((item) => item.bottom)),
  }
}

export function observeSelection(region: HTMLElement, root: HTMLElement, controller: DocumentSelectionController,
  read: (range: Range, text: string) => DocumentSelection | undefined) {
  const doc = root.ownerDocument
  const change = () => {
    const selection = doc.defaultView?.getSelection()
    const range = selection && selection.rangeCount === 1 && !selection.isCollapsed && selection.getRangeAt(0)
    if (!range || !root.contains(range.startContainer) || !root.contains(range.endContainer)) {
      controller.capture(undefined, region)
      return
    }
    const text = selection.toString()
    const parsed = text.trim() ? read(range, text) : undefined
    if (!parsed) {
      controller.capture(undefined, region)
      return
    }
    const savedRange = range.cloneRange()
    const getSelectionRect = (): VerticalBounds | undefined => {
      const live = doc.defaultView?.getSelection()
      if (live && live.rangeCount === 1 && !live.isCollapsed) {
        const liveRange = live.getRangeAt(0)
        if (root.contains(liveRange.startContainer) && root.contains(liveRange.endContainer)) {
          const liveBounds = rangeVerticalBounds(liveRange)
          if (liveBounds) return liveBounds
        }
      }
      if (savedRange.startContainer.isConnected && savedRange.endContainer.isConnected) {
        return rangeVerticalBounds(savedRange)
      }
      return undefined
    }
    controller.capture(parsed, region, { getSelectionRect })
  }
  doc.addEventListener("selectionchange", change)
  onCleanup(() => {
    doc.removeEventListener("selectionchange", change)
    if (untrack(controller.snapshot)?.region === region) controller.clear()
  })
}

export function observeMarkdownSelection(region: HTMLElement, controller: DocumentSelectionController,
  name: string, onActive?: () => void) {
  const root = region.querySelector<HTMLElement>(":scope > [data-markdown-owner]")
  if (!root) return
  observeSelection(region, root, controller, (range, text) => {
    const first = range.startContainer instanceof Element ? range.startContainer : range.startContainer.parentElement
    const last = range.endContainer instanceof Element ? range.endContainer : range.endContainer.parentElement
    if (!first || !last || root.dataset.markdownRendering ||
        [first, last].some(el => el.closest("[data-markdown-owner]") !== root || el.closest("button,input,textarea,[hidden]")) ||
        Array.from(root.querySelectorAll("button,[data-markdown-owner]")).some(el => range.intersectsNode(el))) return
    const heading = Array.from(root.querySelectorAll<HTMLElement>("[data-markdown-heading]")).reverse()
      .find(el => el.closest("[data-markdown-owner]") === root &&
        (el.contains(first) || !!(el.compareDocumentPosition(first) & Node.DOCUMENT_POSITION_FOLLOWING)))
    const a = first.closest<HTMLElement>("[data-source-line]")?.dataset
    const b = last.closest<HTMLElement>("[data-source-line]")?.dataset
    // A partial paragraph can span many source lines. Only assert proven endpoints.
    const lines = a && b && a.sourceLine === a.sourceEnd && b.sourceLine === b.sourceEnd
      ? [Number(a.sourceLine), Number(b.sourceEnd)] as const : undefined
    onActive?.()
    return { kind: "markdown", name, text: serializeQuotationRange(range, text), heading: heading?.textContent?.trim(), lines }
  })
}
