import { createEffect, createMemo, createSignal, onCleanup, Show, untrack } from "solid-js"
import { documentChatTarget, formatDocumentContextForChat, sendContextToChat } from "../services/right-dock-chat-bridge"
import type { DocumentSelection } from "../utils/document-selection"
import { localeTag, t } from "../utils/i18n"
import { isFormSubmitShortcut, isImeKeyboardEvent, isPlainEscapeKey } from "../utils/keyboard"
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
  function capture(selection: DocumentSelection | undefined, region: HTMLElement, options?: { bottomInset?: number }) {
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
  const anchorStyle = () => {
    const inset = state.snapshot()?.bottomInset ?? 0
    return inset > 0 ? ({ "--document-selection-bottom-offset": `${inset}px` } as const) : undefined
  }
  return <Show when={state.snapshot() || state.error()}>
    <div class="document-selection-anchor" style={anchorStyle()}>
      <div
        class="document-tools document-selection-actions"
        ref={state.bind}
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
    controller.capture(text.trim() ? read(range, text) : undefined, region)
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
    return { kind: "markdown", name, text, heading: heading?.textContent?.trim(), lines }
  })
}
