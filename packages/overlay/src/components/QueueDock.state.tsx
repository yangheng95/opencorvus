import { boardStore } from "../store/board"
import { createEffect, createMemo, createSignal, createUniqueId, onCleanup } from "solid-js"
import { ApiAuthorityChangedError, ApiError, captureApiAuthority, isApiAuthorityCurrent } from "../services/api"
import { clearSessionInbox, editSessionInboxItem, getSessionInbox, resumeSessionInbox } from "../services/session-inbox"
import {
  discardInboxEdit, sessionInboxEdits, sessionInboxView, sessionPendingInboxSubmissions, type InboxEdit,
} from "../store/session-inbox"
import { localeTag, t } from "../utils/i18n"
import { showAppDialog } from "../services/app-dialog"

export interface QueueDockProps {
  sessionID: string
  directory: string
  busy: boolean
  parkedEditPending: boolean
  disabled?: boolean
}

type MoveAction = "move_up" | "move_down"
const moveUI = { move_up: "queue-dock-move-up", move_down: "queue-dock-move-down" } as const

export function queueReorderFocusTarget(action: MoveAction, enabled: readonly MoveAction[]) {
  if (enabled.includes(action)) return action
  const inverse = action === "move_up" ? "move_down" : "move_up"
  return enabled.includes(inverse) ? inverse : "row"
}

function inboxConflictName(error: ApiError) {
  const body = error.body
  return body && typeof body === "object" && "name" in body ? body.name : undefined
}

function describeInboxError(error: unknown, fallback: string): string {
  if (error instanceof ApiError) {
    if (error.status === 409) {
      const name = inboxConflictName(error)
      if (name === "SessionInboxEditConflictError") return t("queue.error_edit_refresh")
      if (name === "SessionInboxMoveConflictError") return t("queue.error_order_changed")
      if (name === "SessionInboxItemNotPendingError") return t("queue.error_left")
      return fallback
    }
    if (error.summary) return error.summary
  }
  if (error instanceof Error && error.message) return error.message
  return fallback
}
export function createQueueState(props: QueueDockProps) {
  const listID = createUniqueId()
  let list: HTMLUListElement | undefined
  const [collapsed, setCollapsed] = createSignal(true)
  let focusEditorID: string | undefined
  const [mutatingID, setMutatingID] = createSignal<string | null>(null)
  const [bulkBusy, setBulkBusy] = createSignal<"resume" | "clear" | null>(null)
  const [failure, setErrorMessage] = createSignal<{ error: unknown; key: string } | null>(null)
  const errorMessage = () => {
    const issue = failure()
    return issue && describeInboxError(issue.error, t(issue.key))
  }
  const occurrence = createMemo(() => JSON.stringify([
    captureApiAuthority().revision, boardStore.selectEpoch, props.sessionID, props.directory,
  ]))
  createEffect(() => {
    occurrence()
    setMutatingID(null)
    setBulkBusy(null)
    setErrorMessage(null)
    focusEditorID = undefined
    clearFocusedQueueRow()
    clearPendingDrainFocus()
    clearPendingBulkFocus()
  })
  let disposed = false
  let pendingFocus: AbortController | undefined
  let focusedQueueRow: { owner: string; itemID: string; priorIndex: number; doc: Document } | undefined
  let pendingDrainFocus:
    | { owner: string; itemID: string; priorIndex: number; doc: Document; intent: AbortController }
    | undefined
  let pendingBulkFocus:
    | { owner: string; doc: Document; intent: AbortController; kind: "resume" | "clear" }
    | undefined
  function clearFocusedQueueRow() {
    focusedQueueRow = undefined
  }
  function clearPendingDrainFocus() {
    pendingDrainFocus?.intent.abort()
    pendingDrainFocus = undefined
  }
  function clearPendingBulkFocus() {
    pendingBulkFocus?.intent.abort()
    pendingBulkFocus = undefined
  }
  const onDocumentFocusIn = (event: FocusEvent) => {
    if (disposed || !list?.isConnected) return
    const target = event.target instanceof Element ? event.target : null
    const rowEl = target?.closest<HTMLElement>("[data-queue-item-id], [data-queue-unsent-id]")
    const rowID = rowEl?.dataset.queueItemId ?? rowEl?.dataset.queueUnsentId
    if (rowEl && list.contains(rowEl) && rowID) {
      const allRows = Array.from(list.querySelectorAll<HTMLElement>("[data-queue-item-id], [data-queue-unsent-id]"))
      const idx = allRows.indexOf(rowEl)
      focusedQueueRow = {
        owner: occurrence(),
        itemID: rowID,
        priorIndex: idx >= 0 ? idx : 0,
        doc: list.ownerDocument,
      }
      return
    }
    if (target && target !== document.body && target !== document.documentElement) {
      clearFocusedQueueRow()
    }
  }
  document.addEventListener("focusin", onDocumentFocusIn, true)
  onCleanup(() => {
    disposed = true
    document.removeEventListener("focusin", onDocumentFocusIn, true)
    pendingFocus?.abort()
    clearFocusedQueueRow()
    clearPendingDrainFocus()
    clearPendingBulkFocus()
  })

  const view = createMemo(() => sessionInboxView(props.sessionID))
  const nextStep = createMemo(() => view()?.nextStep ?? [])
  const nextTurn = createMemo(() => view()?.nextTurn ?? [])
  const entries = createMemo(() => {
    // Reconciliation may detach even a keyed row during a swap. Capture
    // the focused range before the old order is replaced.
    onCleanup(preserveEditorSelection)
    return [...nextStep(), ...nextTurn()]
  })

  function preserveEditorSelection() {
    const container = list
    if (!container) return
    const doc = container.ownerDocument
    const editor = doc.activeElement
    if (!(editor instanceof HTMLTextAreaElement) || !container.contains(editor)) return
    const { id, selectionStart, selectionEnd, selectionDirection } = editor
    queueMicrotask(() => {
      if (!container.isConnected || doc.activeElement !== doc.body) return
      const current = doc.getElementById(id)
      if (!(current instanceof HTMLTextAreaElement) || !container.contains(current) || current.disabled) return
      current.focus({ preventScroll: true })
      current.setSelectionRange(selectionStart, selectionEnd, selectionDirection)
    })
  }

  const edits = () => sessionInboxEdits(props.sessionID)
  const unsent = createMemo(() => {
    const pending = new Set(entries().map((entry) => entry.id))
    return edits().filter((edit) => !pending.has(edit.id))
  })
  const pendingSubmissions = createMemo(() => {
    const admittedRequestIDs = new Set<string>()
    for (const item of entries()) {
      if (item.requestID) admittedRequestIDs.add(item.requestID)
    }
    return sessionPendingInboxSubmissions(props.sessionID).filter(
      (submission) => !admittedRequestIDs.has(submission.requestID),
    )
  })

  const totalCount = createMemo(() => entries().length + pendingSubmissions().length)
  const parked = createMemo(() => Boolean(view()?.parked && entries().length))
  const movable = createMemo(() => parked() ? entries() : nextTurn())
  const running = createMemo(() => props.busy && !parked())
  const canMutate = createMemo(() => !props.disabled && Boolean(props.sessionID && props.directory))
  const anyActionBusy = createMemo(() => mutatingID() !== null || bulkBusy() !== null)
  const resumeDisabled = () => anyActionBusy() || props.parkedEditPending
  const clearRevision = createMemo(() =>
    parked() && canMutate() && !props.parkedEditPending && !pendingSubmissions().length ? view()?.revision : undefined,
  )
  const clearScope = createMemo(() => {
    occurrence()
    const revision = clearRevision()
    if (revision === undefined) return
    const controller = new AbortController()
    onCleanup(() => controller.abort())
    return { revision, signal: controller.signal }
  })

  createEffect(() => {
    if (totalCount() === 0) {
      setCollapsed(true)
      setErrorMessage(null)
    }
  })

  // Auto-expand whenever the queue becomes parked so the operator immediately sees paused items.
  createEffect(() => {
    if (parked()) setCollapsed(false)
  })

  const interactionActive = createMemo(() => edits().length > 0 || anyActionBusy())
  const expanded = createMemo(() => !collapsed() || interactionActive())
  const showHeader = createMemo(() => parked() || totalCount() > 1)
  const listVisible = createMemo(() => totalCount() === 1 || expanded())

  const formattedCount = createMemo(() => new Intl.NumberFormat(localeTag()).format(totalCount()))

  async function runRowAction(
    itemID: string,
    fn: () => Promise<unknown>,
    fallbackError: string,
  ): Promise<boolean> {
    if (!canMutate()) return false
    const sessionID = props.sessionID
    const directory = props.directory
    const authority = captureApiAuthority()
    const owner = occurrence()
    const owns = () => !disposed && occurrence() === owner && isApiAuthorityCurrent(authority)
    setMutatingID(itemID)
    setErrorMessage(null)
    try {
      await fn()
      return owns()
    } catch (error) {
      if (!owns() || error instanceof ApiAuthorityChangedError) return false
      if (error instanceof ApiError && error.status === 409) {
        try {
          await getSessionInbox({ sessionID, directory, authority })
          // The refreshed row presents the actual versions for comparison.
          if (inboxConflictName(error) === "SessionInboxEditConflictError") return false
        } catch {
          // Keep the draft and report that the latest version could not be read.
        }
      }
      if (owns()) setErrorMessage({ error, key: fallbackError })
      return false
    } finally {
      if (owns()) setMutatingID((current) => (current === itemID ? null : current))
    }
  }

  function captureEditFocus(id: string) {
    const owner = occurrence()
    const row = () => list?.querySelector<HTMLElement>(`[data-queue-item-id="${CSS.escape(id)}"]`)
    const doc = list?.ownerDocument
    if (!doc || !row()?.contains(doc.activeElement)) return
    return () => queueMicrotask(() => {
      if (disposed || occurrence() !== owner || !list?.isConnected || list.ownerDocument !== doc ||
          doc.activeElement !== doc.body || edits().some(edit => edit.id === id)) return
      const current = row()
      const target = current?.querySelector<HTMLElement>('[data-ui="queue-dock-edit"]:not(:disabled)') ??
        current?.querySelector<HTMLElement>("button:not(:disabled)")
      target?.focus({ preventScroll: true })
    })
  }

  function captureUnsentDiscardFocus(id: string) {
    const owner = occurrence()
    const doc = list?.ownerDocument
    if (!doc || !list?.isConnected) return
    const allRows = Array.from(list.querySelectorAll<HTMLElement>("[data-queue-unsent-id], [data-queue-item-id]"))
    const rowEl = allRows.find((el) => el.dataset.queueUnsentId === id)
    if (!rowEl || !rowEl.contains(doc.activeElement)) return
    const priorIndex = Math.max(0, allRows.indexOf(rowEl))
    return () => {
      queueMicrotask(() => {
        if (disposed || occurrence() !== owner) return
        const nowActive = doc.activeElement
        const lostFocus =
          !nowActive ||
          nowActive === doc.body ||
          nowActive === doc.documentElement ||
          !nowActive.isConnected ||
          nowActive.matches(":disabled")
        if (!lostFocus) return
        focusQueueFallback(doc, priorIndex)
      })
    }
  }

  createEffect(() => {
    const currentEntries = entries()
    const currentUnsent = unsent()
    const currentTotal = totalCount()
    const isParked = parked()
    const pending = pendingDrainFocus
    if (pending) {
      if (pending.intent.signal.aborted || occurrence() !== pending.owner) {
        clearPendingDrainFocus()
      } else if (!currentEntries.some((entry) => entry.id === pending.itemID)) {
        pendingDrainFocus = undefined
        queueMicrotask(() => {
          if (pending.intent.signal.aborted || disposed || occurrence() !== pending.owner) return
          pending.intent.abort()
          const nowActive = pending.doc.activeElement
          if (nowActive && nowActive !== pending.doc.body && nowActive.isConnected && !nowActive.matches(":disabled")) return
          focusQueueFallback(pending.doc, pending.priorIndex)
        })
      }
    }
    const tracked = focusedQueueRow
    if (tracked) {
      if (occurrence() !== tracked.owner) {
        clearFocusedQueueRow()
      } else if (
        (currentTotal === 0 && currentUnsent.length === 0) ||
        (!currentEntries.some((entry) => entry.id === tracked.itemID) &&
          !currentUnsent.some((edit) => edit.id === tracked.itemID))
      ) {
        clearFocusedQueueRow()
        queueMicrotask(() => {
          window.requestAnimationFrame(() => {
            if (disposed || occurrence() !== tracked.owner) return
            const nowActive = tracked.doc.activeElement
            const lostFocus =
              !nowActive ||
              nowActive === tracked.doc.body ||
              nowActive === tracked.doc.documentElement ||
              !nowActive.isConnected ||
              nowActive.matches(":disabled")
            if (!lostFocus) return
            focusQueueFallback(tracked.doc, tracked.priorIndex)
          })
        })
      }
    }
    const bulk = pendingBulkFocus
    if (!bulk) return
    if (bulk.intent.signal.aborted || occurrence() !== bulk.owner) {
      clearPendingBulkFocus()
      return
    }
    const unmountedHeader = !isParked || currentTotal === 0
    if (!unmountedHeader) return
    const finished = currentTotal === 0
    if (finished) pendingBulkFocus = undefined
    queueMicrotask(() => {
      window.requestAnimationFrame(() => {
        if (bulk.intent.signal.aborted || disposed || occurrence() !== bulk.owner) return
        if (finished) bulk.intent.abort()
        const nowActive = bulk.doc.activeElement
        const lostFocus =
          !nowActive ||
          nowActive === bulk.doc.body ||
          nowActive === bulk.doc.documentElement ||
          !nowActive.isConnected ||
          nowActive.matches(":disabled")
        if (!lostFocus) return
        focusQueueFallback(bulk.doc, 0)
      })
    })
  })

  function focusQueueFallback(doc: Document, priorIndex: number) {
    if (list?.isConnected && list.ownerDocument === doc) {
      const remainingRows = Array.from(list.querySelectorAll<HTMLElement>("[data-queue-unsent-id], [data-queue-item-id]"))
      const fallbackRow =
        remainingRows[Math.min(Math.max(0, priorIndex), Math.max(0, remainingRows.length - 1))] ??
        remainingRows[0]
      const rowButton = fallbackRow?.querySelector<HTMLElement>('button:not(:disabled):not([aria-disabled="true"])')
      if (rowButton) {
        rowButton.focus({ preventScroll: true })
        return
      }
    }
    const fallbackTarget = doc.querySelector<HTMLElement>(
      '[data-ui="queue-dock-toggle"]:not(:disabled), #solidChatComposer textarea:not(:disabled), #chatTextarea:not(:disabled), [data-ui="chat-composer-input"]:not(:disabled), .chat-composer textarea:not(:disabled)',
    )
    fallbackTarget?.focus({ preventScroll: true })
  }

  function captureRowActionFocus(id: string, action: MoveAction | "queue-dock-steer" | "queue-dock-send-now" | "queue-dock-remove") {
    const owner = occurrence()
    const row = () => list?.querySelector<HTMLElement>(`[data-queue-item-id="${CSS.escape(id)}"]`)
    const doc = list?.ownerDocument
    const active = doc?.activeElement
    if (!doc || !row()?.contains(active ?? null)) return
    const move = action === "move_up" || action === "move_down" ? action : undefined
    const trackDrain =
      action === "queue-dock-steer" || action === "queue-dock-send-now" || action === "queue-dock-remove"
    pendingFocus?.abort()
    clearPendingDrainFocus()
    const intent = pendingFocus = new AbortController()
    const relinquishOnFocus = (event: FocusEvent) => {
      if (trackDrain && list?.isConnected && event.target instanceof Node && list.contains(event.target)) return
      intent.abort()
      if (pendingDrainFocus?.intent === intent) pendingDrainFocus = undefined
    }
    const relinquishOnPointer = () => {
      intent.abort()
      if (pendingDrainFocus?.intent === intent) pendingDrainFocus = undefined
    }
    doc.addEventListener("focusin", relinquishOnFocus, { capture: true, signal: intent.signal })
    doc.addEventListener("pointerdown", relinquishOnPointer, { capture: true, signal: intent.signal })
    const priorRows = list ? Array.from(list.querySelectorAll<HTMLElement>("[data-queue-item-id]")) : []
    const priorIndex = priorRows.findIndex((el) => el.dataset.queueItemId === id)
    if (trackDrain) {
      pendingDrainFocus = { owner, itemID: id, priorIndex, doc, intent }
    }
    return () => queueMicrotask(() => {
      if (intent.signal.aborted) return
      if (disposed || occurrence() !== owner) {
        intent.abort()
        if (pendingDrainFocus?.intent === intent) pendingDrainFocus = undefined
        return
      }
      const listConnected = Boolean(list?.isConnected && list.ownerDocument === doc)
      const nowActive = doc.activeElement
      const lostFocus = !nowActive || nowActive === doc.body || !nowActive.isConnected || nowActive.matches(":disabled")
      if (!listConnected) {
        intent.abort()
        if (pendingDrainFocus?.intent === intent) pendingDrainFocus = undefined
        if (lostFocus) focusQueueFallback(doc, priorIndex)
        return
      }
      if (!lostFocus) {
        if (!trackDrain) intent.abort()
        return
      }
      const current = row()
      const enabled = (name: string) =>
        current?.querySelector<HTMLElement>(`[data-ui="${name}"]:not(:disabled):not([aria-disabled="true"])`)
      const first = current?.querySelector<HTMLElement>('button:not(:disabled):not([aria-disabled="true"])')
      if (move) {
        intent.abort()
        const directions = (["move_up", "move_down"] as const).filter((key) => enabled(moveUI[key]))
        const choice = queueReorderFocusTarget(move, directions)
        const target = choice === "row" ? first : enabled(moveUI[choice])
        target?.focus({ preventScroll: true })
        return
      }
      const rowTarget = enabled(action) ?? first
      if (rowTarget) {
        rowTarget.focus({ preventScroll: true })
        if (!trackDrain) intent.abort()
        return
      }
      intent.abort()
      if (pendingDrainFocus?.intent === intent) pendingDrainFocus = undefined
      focusQueueFallback(doc, priorIndex)
    })
  }

  function canSaveEdit(current: InboxEdit | undefined) {
    if (!current) return false
    const entry = entries().find((item) => item.id === current.id)
    return Boolean(entry?.editable && (current.text.trim() || entry.attachmentCount > 0))
  }

  async function saveEdit(current: InboxEdit | undefined, expectedText = current?.original) {
    if (!current || expectedText === undefined || anyActionBusy() || !canSaveEdit(current)) return
    const sessionID = props.sessionID
    const { id, text } = current
    const restoreFocus = captureEditFocus(id)
    const owner = occurrence()
    const ok = await runRowAction(
      id,
      () =>
        editSessionInboxItem({
          sessionID,
          directory: props.directory,
          itemID: id,
          expectedText,
          text,
          authority: captureApiAuthority(),
        }),
      "queue.error_edit_failed",
    )
    if (ok && !disposed && owner === occurrence()) {
      discardInboxEdit(sessionID, { id, text })
      restoreFocus?.()
    }
  }

  function captureBulkActionFocus(kind: "resume" | "clear", opener?: HTMLElement) {
    const owner = occurrence()
    const doc = opener?.ownerDocument ?? list?.ownerDocument ?? document
    clearPendingBulkFocus()
    const intent = new AbortController()
    const relinquishOnFocus = (event: FocusEvent) => {
      const target = event.target
      if (target instanceof Node) {
        const dock = list?.closest('[data-ui="queue-dock"]') ?? opener?.closest('[data-ui="queue-dock"]')
        if (dock?.isConnected && dock.contains(target)) return
        if (opener?.isConnected && opener.contains(target)) return
      }
      if (pendingBulkFocus?.intent === intent) pendingBulkFocus = undefined
      intent.abort()
    }
    const relinquishOnPointer = () => {
      if (pendingBulkFocus?.intent === intent) pendingBulkFocus = undefined
      intent.abort()
    }
    doc.addEventListener("focusin", relinquishOnFocus, { capture: true, signal: intent.signal })
    doc.addEventListener("pointerdown", relinquishOnPointer, { capture: true, signal: intent.signal })
    pendingBulkFocus = { owner, doc, intent, kind }
    return {
      cancel: () => {
        if (pendingBulkFocus?.intent === intent) pendingBulkFocus = undefined
        intent.abort()
      },
      restore: () => {
        queueMicrotask(() => {
          window.requestAnimationFrame(() => {
            if (intent.signal.aborted || disposed || occurrence() !== owner) return
            const nowActive = doc.activeElement
            const lostFocus =
              !nowActive ||
              nowActive === doc.body ||
              nowActive === doc.documentElement ||
              !nowActive.isConnected ||
              nowActive.matches(":disabled")
            if (lostFocus) focusQueueFallback(doc, 0)
            if (totalCount() === 0) {
              if (pendingBulkFocus?.intent === intent) pendingBulkFocus = undefined
              intent.abort()
            }
          })
        })
      },
    }
  }

  async function handleResumeAll() {
    if (!canMutate() || resumeDisabled()) return
    const sessionID = props.sessionID
    const authority = captureApiAuthority()
    const owner = occurrence()
    const owns = () => !disposed && occurrence() === owner && isApiAuthorityCurrent(authority)
    const activeEl = document.activeElement instanceof HTMLElement ? document.activeElement : undefined
    const bulkFocus = captureBulkActionFocus("resume", activeEl)
    let succeeded = false
    setBulkBusy("resume")
    setErrorMessage(null)
    try {
      await resumeSessionInbox({
        sessionID,
        directory: props.directory,
        authority,
      })
      succeeded = true
    } catch (error) {
      if (owns() && !(error instanceof ApiAuthorityChangedError)) {
        setErrorMessage({ error, key: "queue.error_resume_failed" })
      }
    } finally {
      if (owns()) setBulkBusy((current) => (current === "resume" ? null : current))
      if (succeeded && owns()) bulkFocus.restore()
      else bulkFocus.cancel()
    }
  }

  async function handleClearAll(opener?: HTMLButtonElement) {
    const scope = clearScope()
    if (!scope || anyActionBusy()) return
    const sessionID = props.sessionID
    const directory = props.directory
    const countLabel = formattedCount()
    const authority = captureApiAuthority()
    const owner = occurrence()
    const owns = () => !disposed && occurrence() === owner && isApiAuthorityCurrent(authority)
    const confirmed = await showAppDialog({
      signal: scope.signal,
      title: t("queue.clear_all"),
      message: t("queue.count", { count: countLabel }),
      kind: "warning",
      cancel: true,
      okLabel: t("queue.clear_all"),
      okTone: "danger",
      openingGuard: () => owns() && scope === clearScope(),
      returnFocusTarget: () => (owns() && opener?.isConnected ? opener : null),
    })
    if (!owns()) return
    if (scope !== clearScope()) {
      if (totalCount()) setErrorMessage({ error: null, key: "queue.error_clear_changed" })
      return
    }
    if (!confirmed.confirmed) return
    const bulkFocus = captureBulkActionFocus("clear", opener)
    let succeeded = false
    setBulkBusy("clear")
    setErrorMessage(null)
    try {
      await clearSessionInbox({
        sessionID,
        directory,
        expectedRevision: scope.revision,
        authority,
      })
      succeeded = true
    } catch (error) {
      if (!owns() || error instanceof ApiAuthorityChangedError) return
      if (error instanceof ApiError && inboxConflictName(error) === "SessionInboxClearConflictError") {
        try {
          await getSessionInbox({ sessionID, directory, authority })
          if (owns() && totalCount()) setErrorMessage({ error: null, key: "queue.error_clear_changed" })
        } catch {
          if (owns()) setErrorMessage({ error: null, key: "queue.error_clear_refresh" })
        }
      } else {
        setErrorMessage({ error, key: "queue.error_clear_failed" })
      }
    } finally {
      if (owns()) setBulkBusy((current) => (current === "clear" ? null : current))
      if (succeeded && owns()) bulkFocus.restore()
      else bulkFocus.cancel()
    }
  }

  return {
    listID, setCollapsed, mutatingID, bulkBusy, setErrorMessage, errorMessage, view, nextStep, entries, edits,
    unsent, pendingSubmissions, totalCount, parked, movable, running, canMutate, anyActionBusy, interactionActive,
    expanded, showHeader, listVisible, formattedCount, runRowAction, captureEditFocus, captureRowActionFocus, captureUnsentDiscardFocus, canSaveEdit, saveEdit, handleResumeAll, handleClearAll, clearRevision,
    get list() { return list },
    set list(value: typeof list) { list = value },
    get focusEditorID() { return focusEditorID },
    set focusEditorID(value: typeof focusEditorID) { focusEditorID = value },
  }
}
