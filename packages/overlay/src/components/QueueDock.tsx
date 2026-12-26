import { boardStore } from "../store/board"
import { createEffect, createMemo, createSignal, createUniqueId, For, onCleanup, Show } from "solid-js"
import { ApiAuthorityChangedError, ApiError, captureApiAuthority, isApiAuthorityCurrent } from "../services/api"
import {
  clearSessionInbox,
  editSessionInboxItem,
  getSessionInbox,
  moveSessionInboxItem,
  promoteSessionInboxItemToSteer,
  removeSessionInboxItem,
  resumeSessionInbox,
  sendNowSessionInboxItem,
} from "../services/session-inbox"
import {
  discardInboxEdit,
  editInboxDraft,
  entryEditableText,
  inboxContent,
  sessionInboxEdits,
  sessionInboxView,
  sessionPendingInboxSubmissions,
  type InboxEdit,
  type SessionInboxEntry,
} from "../store/session-inbox"
import { sizeChat } from "../utils/dom-utils"
import { isStoredAttachmentUrl } from "../utils/attachment-resource"
import { duplicateAttachmentLabel, FilePart, isImageFilePart } from "./FilePart"
import { createClipboardCopy } from "./ui/clipboard-copy"
import { localeTag, t, tc } from "../utils/i18n"
import { isFormSubmitShortcut, isPlainEscapeKey } from "../utils/keyboard"
import { Badge } from "./ui/Badge"
import { Button } from "./ui/Button"
import { Icon, type IconName } from "./ui/Icon"
import { createTooltipInputPriority } from "./ui/createTooltipInputPriority"
import { Tooltip } from "./ui/Tooltip"

export interface QueueDockProps {
  sessionID: string
  directory: string
  busy: boolean
  parkedEditPending: boolean
  disabled?: boolean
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

export function QueueDock(props: QueueDockProps) {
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
  })
  let disposed = false
  onCleanup(() => {
    disposed = true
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

  async function saveEdit(current: InboxEdit | undefined, expectedText = current?.original) {
    if (!current || expectedText === undefined || anyActionBusy()) return
    const sessionID = props.sessionID
    const text = current.text
    if (!text.trim()) return
    const owner = occurrence()
    const ok = await runRowAction(
      current.id,
      () =>
        editSessionInboxItem({
          sessionID,
          directory: props.directory,
          itemID: current.id,
          expectedText,
          text,
          authority: captureApiAuthority(),
        }),
      "queue.error_edit_failed",
    )
    if (ok && !disposed && owner === occurrence()) discardInboxEdit(sessionID, { id: current.id, text })
  }

  async function handleResumeAll() {
    if (!canMutate() || resumeDisabled()) return
    const sessionID = props.sessionID
    const authority = captureApiAuthority()
    const owner = occurrence()
    const owns = () => !disposed && occurrence() === owner && isApiAuthorityCurrent(authority)
    setBulkBusy("resume")
    setErrorMessage(null)
    try {
      await resumeSessionInbox({
        sessionID,
        directory: props.directory,
        authority,
      })
    } catch (error) {
      if (owns() && !(error instanceof ApiAuthorityChangedError)) {
        setErrorMessage({ error, key: "queue.error_resume_failed" })
      }
    } finally {
      if (owns()) setBulkBusy((current) => (current === "resume" ? null : current))
    }
  }

  async function handleClearAll() {
    if (!canMutate() || anyActionBusy()) return
    const sessionID = props.sessionID
    const authority = captureApiAuthority()
    const owner = occurrence()
    const owns = () => !disposed && occurrence() === owner && isApiAuthorityCurrent(authority)
    setBulkBusy("clear")
    setErrorMessage(null)
    try {
      await clearSessionInbox({
        sessionID,
        directory: props.directory,
        authority,
      })
    } catch (error) {
      if (owns() && !(error instanceof ApiAuthorityChangedError)) {
        setErrorMessage({ error, key: "queue.error_clear_failed" })
      }
    } finally {
      if (owns()) setBulkBusy((current) => (current === "clear" ? null : current))
    }
  }

  const tooltipInput = createTooltipInputPriority()
  function RowAction(action: {
    id: string
    icon: IconName
    label: string
    hint?: string
    title?: string
    accent?: boolean
    disabled?: boolean
    busy?: boolean
    onClick: () => void
  }) {
    const unavailable = () => Boolean(action.disabled)
    const busy = () => Boolean(action.busy)
    return (
      <Tooltip.Root
        openDelay={320}
        placement="top"
        gutter={6}
        fitViewport
        disabled={unavailable() || busy()}
        triggerOnFocusOnly={tooltipInput.focusOnly()}
      >
        <Tooltip.Trigger
          as={Button}
          type="button"
          variant="ghost"
          size="icon"
          tone={action.accent ? "accent" : "neutral"}
          class="oc-queue-dock__action"
          data-ui={action.id}
          aria-label={action.label}
          title={action.title}
          disabled={unavailable()}
          aria-disabled={busy() || undefined}
          aria-busy={busy() || undefined}
          onPointerEnter={tooltipInput.trackPointer}
          onClick={() => {
            if (!unavailable() && !busy()) action.onClick()
          }}
        >
          <Icon name={action.icon} size="compact" />
        </Tooltip.Trigger>
        <Tooltip.Portal>
          <Tooltip.Content>{action.hint ?? action.label}</Tooltip.Content>
        </Tooltip.Portal>
      </Tooltip.Root>
    )
  }

  function renderEntryRow(entry: SessionInboxEntry, index: () => number) {
    const lane = entry.lane
    const editing = () => edits().find((item) => item.id === entry.id)
    const isEditing = () => Boolean(editing())
    const conflict = createMemo(() => {
      const edit = editing()
      return edit && edit.original !== entryEditableText(entry)
    })
    const cancelEdit = () => {
      const edit = editing()
      if (edit) discardInboxEdit(entry.sessionID, edit)
    }
    const showSteerAction = () => lane === "next_turn" && running() && Boolean(view()?.capabilities.steer)
    const showSendNowAction = () => parked()
    const showMoveActions = () => (parked() || lane === "next_turn") && movable().length > 1
    const moveIndex = () => index() - (parked() ? 0 : nextStep().length)
    function moveBy(offset: -1 | 1) {
      const toIndex = moveIndex() + offset
      const neighbor = movable()[toIndex]
      if (!neighbor || anyActionBusy()) return
      void runRowAction(
        entry.id,
        () =>
          moveSessionInboxItem({
            sessionID: props.sessionID,
            directory: props.directory,
            itemID: entry.id,
            toIndex,
            expectedNeighborID: neighbor.id,
            authority: captureApiAuthority(),
          }),
        "queue.error_reorder_failed",
      )
    }
    const isSingleStrip = () => !showHeader()
    const notice = createMemo(() => {
      const result = inboxContent(entry)
      if (result.kind === "message") return
      const child = result.kind === "subagent"
      const label = child ? t("queue.background_agent")
        : result.kind === "persistent_shell" ? t("queue.background_command") : t("queue.background_process")
      const state = child ? t(result.status === "completed" ? "agent_rail.status.completed" : "agent_rail.status.error")
        : result.exitCode === null ? t("artifact.terminal.exit_unknown")
        : t("tool.command_exit_code", { code: result.exitCode.toLocaleString(localeTag(), { useGrouping: false }) })
      const icon: IconName = child ? "config-agent-models" : "terminal"
      return { icon, label, state, id: result.id, ok: child ? result.status === "completed" : result.exitCode === 0 }
    })
    const files = createMemo(() => {
      const parts = entry.parts.filter((part) => part.type === "file")
      return parts.map((part, index) => ({ ...part, displayLabel: duplicateAttachmentLabel(parts, index) ?? part.filename }))
    })
    const fileNames = createMemo(() => files().map((file) => file.displayLabel).filter(Boolean).join(t("card.meta_separator")))
    const preview = () => entry.textPreview || fileNames() || t("queue.attachment_only_preview")
    const images = createMemo(() => files().filter((part) =>
      isImageFilePart(part) && typeof part.url === "string" && isStoredAttachmentUrl(part.url),
    ))
    const visibleFiles = () => isEditing() ? files() : images()

    return (
      <li
        class="oc-queue-dock__row"
        data-lane={lane}
        data-editing={isEditing() ? "true" : undefined}
        data-ui="queue-dock-row"
      >
        <Show when={!parked() && lane === "next_step"}>
          <Badge tone="accent" size="sm" class="oc-queue-dock__lane-badge" title={t("queue.steer_lane_hint")}>
            {t("queue.lane_steer")}
          </Badge>
        </Show>
        <Show when={lane === "next_turn" && isSingleStrip()}>
          <span class="oc-queue-dock__lead" aria-hidden="true">
            <Icon name={notice()?.icon ?? "inbox"} size="compact" />
          </span>
        </Show>

        <div class="oc-queue-dock__body">
          <Show when={!isEditing() || entry.attachmentCount > 0}>
            <div class="oc-queue-dock__content">
              <Show when={entry.attachmentCount > 0}>
                <Badge tone="muted" size="sm" class="oc-queue-dock__attachment-badge">
                  <Icon name="attach" size="compact" />
                  <span>
                    {tc("queue.attachments_count", entry.attachmentCount, {
                      count: new Intl.NumberFormat(localeTag()).format(entry.attachmentCount),
                    })}
                  </span>
                </Badge>
              </Show>
              <Show when={visibleFiles().length > 0}>
                <div class="oc-queue-dock__files">
                  <For each={visibleFiles()}>
                    {(part) => (
                      <Show when={images().includes(part)} fallback={
                        <span class="oc-queue-dock__preview" title={part.displayLabel}>
                          {part.displayLabel || part.mime || t("queue.attachment_only_preview")}
                        </span>
                      }>
                        <FilePart
                          part={part}
                          imageGroup={images()}
                          presentation="composer-thumbnail"
                          displayLabel={part.displayLabel || t("queue.attachment_only_preview")}
                        />
                      </Show>
                    )}
                  </For>
                </div>
              </Show>
              <Show when={notice()}>{(result) => (
                <details class="oc-queue-dock__notice">
                  <summary title={t("queue.notice_details")}>
                    {result().label}{" "}
                    <Badge tone={result().ok ? "ok" : "warn"} size="sm">{result().state}</Badge>{" "}
                    <code>{result().id}</code>
                  </summary>
                  <div tabindex="0" class="oc-queue-dock__saved-text">{entryEditableText(entry)}</div>
                </details>
              )}</Show>
              <Show when={!isEditing() && !notice()}>
                <span class="oc-queue-dock__preview" title={[entryEditableText(entry), fileNames()].filter(Boolean).join("\n")}>
                  {preview()}
                </span>
              </Show>
            </div>
          </Show>
          <Show when={isEditing()}>
            <Show when={conflict()}>
              <div class="oc-queue-dock__comparison">
                <div class="oc-queue-dock__comparison-heading">
                  <span role="status">{t("queue.edit_conflict")}</span>
                  <div class="oc-queue-dock__choices">
                    <Button
                      type="button"
                      variant="ghost"
                      size="mini"
                      tone="neutral"
                      aria-disabled={anyActionBusy() || undefined}
                      aria-busy={anyActionBusy() || undefined}
                      onClick={() => {
                        if (!anyActionBusy()) cancelEdit()
                      }}
                    >
                      {t("queue.keep_saved")}
                    </Button>
                    <Button
                      type="button"
                      variant="ghost"
                      size="mini"
                      tone="accent"
                      disabled={!editing()?.text.trim()}
                      aria-disabled={anyActionBusy() || undefined}
                      aria-busy={mutatingID() === entry.id || undefined}
                      onClick={() => {
                        if (!anyActionBusy() && editing()?.text.trim()) void saveEdit(editing(), entryEditableText(entry))
                      }}
                    >
                      {t("queue.save_mine")}
                    </Button>
                  </div>
                </div>
                <div class="oc-queue-dock__saved-text" tabindex="0">{entryEditableText(entry)}</div>
              </div>
            </Show>
            <textarea
              id={`${listID}-edit-${entry.id}`}
              rows={3}
              class="oc-queue-dock__editor"
              data-ui="queue-dock-inline-editor"
              aria-label={t("queue.edit_input_aria")}
              value={editing()?.text ?? ""}
              readOnly={anyActionBusy()}
              aria-busy={mutatingID() === entry.id || undefined}
              ref={(el) => {
                queueMicrotask(() => {
                  if (!el.isConnected) return
                  sizeChat(el)
                  if (focusEditorID === entry.id) {
                    focusEditorID = undefined
                    el.focus()
                    el.setSelectionRange(el.value.length, el.value.length)
                  }
                })
              }}
              onInput={(event) => {
                editInboxDraft(entry, event.currentTarget.value)
                sizeChat(event.currentTarget)
              }}
              onKeyDown={(event) => {
                if (isFormSubmitShortcut(event, false)) {
                  event.preventDefault()
                  if (!conflict() && !anyActionBusy() && editing()?.text.trim()) void saveEdit(editing())
                } else if (isPlainEscapeKey(event)) {
                  event.preventDefault()
                  event.stopPropagation()
                  if (!anyActionBusy()) cancelEdit()
                }
              }}
            />
          </Show>
        </div>

        <Show when={canMutate() && !conflict()}>
          <div class="oc-queue-dock__actions">
            <Show
              when={isEditing()}
              fallback={
                <>
                  <Show when={showMoveActions()}>
                    <RowAction
                      id="queue-dock-move-up"
                      icon="chevron-up"
                      label={t("queue.move_up")}
                      disabled={moveIndex() === 0}
                      busy={anyActionBusy()}
                      onClick={() => moveBy(-1)}
                    />
                    <RowAction
                      id="queue-dock-move-down"
                      icon="chevron-down"
                      label={t("queue.move_down")}
                      disabled={moveIndex() >= movable().length - 1}
                      busy={anyActionBusy()}
                      onClick={() => moveBy(1)}
                    />
                  </Show>

                  <Show when={!notice()}>
                    <RowAction
                      id="queue-dock-edit"
                      icon="edit"
                      label={t("queue.edit")}
                      title={!entry.editable ? t("queue.edit_unsupported") : undefined}
                      disabled={!entry.editable}
                      busy={anyActionBusy()}
                      onClick={() => {
                        if (entry.editable) {
                          focusEditorID = entry.id
                          editInboxDraft(entry)
                        }
                      }}
                    />
                  </Show>

                  <Show when={showSteerAction()}>
                    <RowAction
                      id="queue-dock-steer"
                      icon="arrow-up-right"
                      label={t(notice() ? "queue.steer_notice" : "queue.steer_now")}
                      hint={t(notice() ? "queue.steer_notice_hint" : "queue.steer_now_hint")}
                      accent
                      busy={anyActionBusy()}
                      onClick={() =>
                        void runRowAction(
                          entry.id,
                          () =>
                            promoteSessionInboxItemToSteer({
                              sessionID: props.sessionID,
                              directory: props.directory,
                              itemID: entry.id,
                              authority: captureApiAuthority(),
                            }),
                          "queue.error_steer_failed",
                        )
                      }
                    />
                  </Show>

                  <Show when={showSendNowAction()}>
                    <RowAction
                      id="queue-dock-send-now"
                      icon="run"
                      label={t(totalCount() > 1 ? "queue.send_now_hint" : "queue.send_now")}
                      accent
                      disabled={props.parkedEditPending}
                      busy={anyActionBusy()}
                      onClick={() =>
                        void runRowAction(
                          entry.id,
                          () =>
                            sendNowSessionInboxItem({
                              sessionID: props.sessionID,
                              directory: props.directory,
                              itemID: entry.id,
                              authority: captureApiAuthority(),
                            }),
                          "queue.error_send_now_failed",
                        )
                      }
                    />
                  </Show>

                  <RowAction
                    id="queue-dock-remove"
                    icon="delete"
                    label={t(notice() ? "queue.remove_notice" : "queue.remove")}
                    busy={anyActionBusy()}
                    onClick={() =>
                      void runRowAction(
                        entry.id,
                        () =>
                          removeSessionInboxItem({
                            sessionID: props.sessionID,
                            directory: props.directory,
                            itemID: entry.id,
                            authority: captureApiAuthority(),
                          }),
                        "queue.error_remove_failed",
                      )
                    }
                  />
                </>
              }
            >
              <RowAction
                id="queue-dock-edit-save"
                icon="check"
                label={t("queue.save_edit")}
                accent
                disabled={!(editing()?.text.trim())}
                busy={anyActionBusy()}
                onClick={() => void saveEdit(editing())}
              />
              <RowAction
                id="queue-dock-edit-cancel"
                icon="close"
                label={t("queue.cancel_edit")}
                busy={anyActionBusy()}
                onClick={cancelEdit}
              />
            </Show>
          </div>
        </Show>
      </li>
    )
  }

  return (
    <Show when={totalCount() > 0 || unsent().length > 0}>
      <section
        class="oc-queue-dock"
        data-ui="queue-dock"
        data-parked={parked() ? "true" : undefined}
        aria-label={t("queue.region_label")}
        on:keydown={tooltipInput.preferFocus}
        onPointerMove={tooltipInput.trackPointer}
        onPointerDown={tooltipInput.trackPointer}
      >
        <div class="oc-queue-dock__panel">
          <Show when={showHeader()}>
            <div class="oc-queue-dock__header-bar">
              <button
                type="button"
                class="oc-queue-dock__header-toggle"
                data-ui="queue-dock-toggle"
                aria-controls={listID}
                aria-expanded={expanded()}
                disabled={interactionActive()}
                onClick={() => setCollapsed((value) => !value)}
              >
                <span class="oc-queue-dock__lead" aria-hidden="true">
                  <Icon name={parked() ? "status-queued" : "inbox"} size="compact" />
                </span>
                <span class="oc-queue-dock__count">
                  {t("queue.count", { count: formattedCount() })}
                </span>
                <Show when={parked()}>
                  <Badge tone="warn" size="sm" class="oc-queue-dock__parked-badge">
                    {t("queue.parked_badge")}
                  </Badge>
                </Show>
                <Show when={!parked() && nextStep().length > 0}>
                  <Badge tone="accent" size="sm" class="oc-queue-dock__lane-badge">
                    {tc("queue.steer_count", nextStep().length, {
                      count: new Intl.NumberFormat(localeTag()).format(nextStep().length),
                    })}
                  </Badge>
                </Show>
                <Show when={!listVisible() && pendingSubmissions().length > 0}>
                  <span class="oc-queue-dock__status" role="status">
                    {t("queue.sending")}
                  </span>
                </Show>
                <span class="oc-queue-dock__chevron" aria-hidden="true">
                  <Icon name={expanded() ? "chevron-down" : "chevron-up"} size="compact" />
                </span>
              </button>

              <Show when={parked() && canMutate()}>
                <Show when={props.parkedEditPending}>
                  <span class="oc-queue-dock__edit-hint" role="status">{t("queue.finish_edit")}</span>
                </Show>
                <div class="oc-queue-dock__choices">
                  <Button
                    type="button"
                    variant="outline"
                    size="mini"
                    tone="accent"
                    data-ui="queue-dock-resume-all"
                    disabled={props.parkedEditPending}
                    aria-disabled={anyActionBusy() || undefined}
                    aria-busy={bulkBusy() === "resume" || undefined}
                    onClick={() => void handleResumeAll()}
                  >
                    <Icon name="run" size="compact" />
                    <span>{t("queue.resume_all")}</span>
                  </Button>
                  <Button
                    type="button"
                    variant="ghost"
                    size="mini"
                    tone="neutral"
                    data-ui="queue-dock-clear-all"
                    aria-disabled={anyActionBusy() || undefined}
                    aria-busy={bulkBusy() === "clear" || undefined}
                    onClick={() => void handleClearAll()}
                  >
                    <span>{t("queue.clear_all")}</span>
                  </Button>
                </div>
              </Show>
            </div>
          </Show>

          <Show when={errorMessage()}>
            {(message) => (
              <div class="oc-queue-dock__error" role="alert" data-ui="queue-dock-error">
                <Icon name="error-reason" size="compact" />
                <span>{message()}</span>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  tone="neutral"
                  class="oc-queue-dock__action"
                  aria-label={t("common.close")}
                  onClick={() => setErrorMessage(null)}
                >
                  <Icon name="close" size="compact" />
                </Button>
              </div>
            )}
          </Show>

          <ul ref={list} id={listID} class="oc-queue-dock__list" hidden={!listVisible()}>
            <Show when={listVisible()}>
              <For each={unsent()}>
                {(edit) => {
                  const clipboard = createClipboardCopy({
                    text: () => edit.text,
                    label: () => t("common.copy"),
                    diagnosticID: "queue-unsent-edit",
                  })
                  return (
                    <li class="oc-queue-dock__row">
                      <div class="oc-queue-dock__unsent">
                        <span role="status">{t("queue.unsent_edit")}</span>
                        <textarea
                          rows={2}
                          class="oc-queue-dock__editor"
                          readOnly
                          aria-label={t("queue.unsent_edit")}
                          value={edit.text}
                          ref={(el) => queueMicrotask(() => { if (el.isConnected) sizeChat(el) })}
                        />
                        <Show when={clipboard.failure()}>
                          {(failure) => <span role="alert">{t("clipboard.copy_failed")} {failure().message}</span>}
                        </Show>
                      </div>
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        tone="neutral"
                        aria-disabled={clipboard.pending() || undefined}
                        aria-busy={clipboard.pending() || undefined}
                        onClick={() => {
                          if (!clipboard.pending()) void clipboard.copy()
                        }}
                      >
                        {clipboard.copied() ? t("common.copied") : t("common.copy")}
                      </Button>
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        tone="neutral"
                        onClick={() => discardInboxEdit(props.sessionID, edit)}
                      >
                        {t("queue.discard_edit")}
                      </Button>
                    </li>
                  )
                }}
              </For>
              <For each={entries()}>{renderEntryRow}</For>
              <For each={pendingSubmissions()}>
                {(pending) => (
                  <li class="oc-queue-dock__row oc-queue-dock__row--pending" data-lane={pending.lane}>
                    <Show
                      when={!parked() && pending.lane === "next_step"}
                      fallback={
                        <Show when={!showHeader()}>
                          <span class="oc-queue-dock__lead" aria-hidden="true">
                            <Icon name="inbox" size="compact" />
                          </span>
                        </Show>
                      }
                    >
                      <Badge tone="accent" size="sm" class="oc-queue-dock__lane-badge">
                        {t("queue.lane_steer")}
                      </Badge>
                    </Show>
                    <div class="oc-queue-dock__content">
                      <Show when={pending.attachmentCount > 0}>
                        <Badge tone="muted" size="sm" class="oc-queue-dock__attachment-badge">
                          <Icon name="attach" size="compact" />
                          <span>
                            {tc("queue.attachments_count", pending.attachmentCount, {
                              count: new Intl.NumberFormat(localeTag()).format(pending.attachmentCount),
                            })}
                          </span>
                        </Badge>
                      </Show>
                      <span class="oc-queue-dock__preview">{pending.textPreview}</span>
                    </div>
                    <span class="oc-queue-dock__status" role="status">
                      {t("queue.sending")}
                    </span>
                  </li>
                )}
              </For>
            </Show>
          </ul>
        </div>
      </section>
    </Show>
  )
}
