import { createMemo, For, Match, Show, Switch } from "solid-js"
import { DIRECTORY_REFERENCE_MIME, LOCAL_DIRECTORY_REFERENCE_MIME } from "@opencorvus-ai/transport-protocol"
import { captureApiAuthority } from "../services/api"
import {
  moveSessionInboxItem, promoteSessionInboxItemToSteer, removeSessionInboxItem, sendNowSessionInboxItem,
} from "../services/session-inbox"
import {
  discardInboxEdit, editInboxDraft, entryEditableText, inboxContent, type SessionInboxEntry,
} from "../store/session-inbox"
import { sizeChat } from "../utils/dom-utils"
import { isStoredAttachmentUrl } from "../utils/attachment-resource"
import { duplicateAttachmentLabel, FilePart, isImageFilePart } from "./FilePart"
import { ComposerAttachmentPreview } from "./ComposerAttachmentPreview"
import { createClipboardCopy } from "./ui/clipboard-copy"
import { localeTag, t, tc } from "../utils/i18n"
import { isFormSubmitShortcut, isPlainEscapeKey } from "../utils/keyboard"
import { Badge } from "./ui/Badge"
import { Button } from "./ui/Button"
import { Icon, type IconName } from "./ui/Icon"
import { createTooltipInputPriority } from "./ui/createTooltipInputPriority"
import { Tooltip } from "./ui/Tooltip"
import { createQueueState, type QueueDockProps } from "./QueueDock.state"

export type { QueueDockProps } from "./QueueDock.state"

export function QueueDock(props: QueueDockProps) {
  const queue = createQueueState(props)
  const {
    listID, setCollapsed, mutatingID, bulkBusy, setErrorMessage, errorMessage, view, nextStep, entries, edits,
    unsent, pendingSubmissions, totalCount, parked, movable, running, canMutate, anyActionBusy, interactionActive,
    expanded, showHeader, listVisible, formattedCount, runRowAction, saveEdit, handleResumeAll, handleClearAll,
  } = queue

  const tooltipInput = createTooltipInputPriority()
  function RowAction(action: {
    id: string
    icon: IconName
    label: string
    ariaLabel?: string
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
          aria-label={action.ariaLabel ?? action.label}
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
      if (!edit) return
      const restoreFocus = queue.captureEditFocus(entry.id)
      discardInboxEdit(entry.sessionID, edit)
      restoreFocus?.()
    }
    const showSteerAction = () => lane === "next_turn" && running() && Boolean(view()?.capabilities.steer)
    const showSendNowAction = () => parked()
    const showMoveActions = () => (parked() || lane === "next_turn") && movable().length > 1
    const moveIndex = () => index() - (parked() ? 0 : nextStep().length)
    function moveBy(offset: -1 | 1) {
      const toIndex = moveIndex() + offset
      const neighbor = movable()[toIndex]
      if (!neighbor || anyActionBusy()) return
      const restoreFocus = queue.captureRowActionFocus(
        entry.id,
        offset < 0 ? "move_up" : "move_down",
      )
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
      ).finally(() => restoreFocus?.())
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
    const actionTargetSummary = createMemo(() => {
      const text = preview().replace(/\s+/g, " ").trim()
      const duplicateCount = entries().filter(
        (candidate) => (candidate.textPreview || "").replace(/\s+/g, " ").trim() === text,
      ).length
      if (duplicateCount > 1) {
        return `${text} (${(index() + 1).toLocaleString(localeTag(), { useGrouping: false })})`
      }
      return text
    })
    const rowActionAriaLabel = (label: string) => `${label}: ${actionTargetSummary()}`
    const images = createMemo(() => files().filter((part) =>
      isImageFilePart(part) && typeof part.url === "string" && isStoredAttachmentUrl(part.url),
    ))

    return (
      <li
        data-queue-item-id={entry.id}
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
              <Show when={files().length > 0}>
                <div class="oc-queue-dock__files">
                  <For each={files()}>
                    {(part) => (
                      <Switch fallback={
                        <span class="oc-queue-dock__preview" title={part.displayLabel}>
                          {part.displayLabel || part.mime || t("queue.attachment_only_preview")}
                        </span>
                      }>
                        <Match when={images().includes(part)}>
                          <FilePart
                            part={part}
                            imageGroup={images()}
                            presentation="composer-thumbnail"
                            displayLabel={part.displayLabel || t("queue.attachment_only_preview")}
                          />
                        </Match>
                        <Match when={isStoredAttachmentUrl(part.url) &&
                          part.mime !== DIRECTORY_REFERENCE_MIME && part.mime !== LOCAL_DIRECTORY_REFERENCE_MIME}>
                          <ComposerAttachmentPreview
                            attachment={part}
                            displayLabel={part.displayLabel || part.mime || t("queue.attachment_only_preview")}
                            siblings={files()}
                          />
                        </Match>
                      </Switch>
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
              <Show when={!isEditing() && !notice() && (entry.textPreview || !files().length)}>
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
              aria-label={rowActionAriaLabel(t("queue.edit_input_aria"))}
              value={editing()?.text ?? ""}
              readOnly={anyActionBusy()}
              aria-busy={mutatingID() === entry.id || undefined}
              ref={(el) => {
                queueMicrotask(() => {
                  if (!el.isConnected) return
                  sizeChat(el)
                  if (queue.focusEditorID === entry.id) {
                    queue.focusEditorID = undefined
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
                      ariaLabel={rowActionAriaLabel(t("queue.move_up"))}
                      disabled={moveIndex() === 0}
                      busy={anyActionBusy()}
                      onClick={() => moveBy(-1)}
                    />
                    <RowAction
                      id="queue-dock-move-down"
                      icon="chevron-down"
                      label={t("queue.move_down")}
                      ariaLabel={rowActionAriaLabel(t("queue.move_down"))}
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
                      ariaLabel={rowActionAriaLabel(t("queue.edit"))}
                      title={!entry.editable ? t("queue.edit_unsupported") : undefined}
                      disabled={!entry.editable}
                      busy={anyActionBusy()}
                      onClick={() => {
                        if (entry.editable) {
                          queue.focusEditorID = entry.id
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
                      ariaLabel={rowActionAriaLabel(t(notice() ? "queue.steer_notice" : "queue.steer_now"))}
                      hint={t(notice() ? "queue.steer_notice_hint" : "queue.steer_now_hint")}
                      accent
                      busy={anyActionBusy()}
                      onClick={() => {
                        const restoreFocus = queue.captureRowActionFocus(entry.id, "queue-dock-steer")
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
                        ).finally(() => restoreFocus?.())
                      }}
                    />
                  </Show>

                  <Show when={showSendNowAction()}>
                    <RowAction
                      id="queue-dock-send-now"
                      icon="run"
                      label={t(totalCount() > 1 ? "queue.send_now_hint" : "queue.send_now")}
                      ariaLabel={rowActionAriaLabel(t(totalCount() > 1 ? "queue.send_now_hint" : "queue.send_now"))}
                      accent
                      disabled={props.parkedEditPending}
                      busy={anyActionBusy()}
                      onClick={() => {
                        const restoreFocus = queue.captureRowActionFocus(entry.id, "queue-dock-send-now")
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
                        ).finally(() => restoreFocus?.())
                      }}
                    />
                  </Show>

                  <RowAction
                    id="queue-dock-remove"
                    icon="delete"
                    label={t(notice() ? "queue.remove_notice" : "queue.remove")}
                    ariaLabel={rowActionAriaLabel(t(notice() ? "queue.remove_notice" : "queue.remove"))}
                    busy={anyActionBusy()}
                    onClick={() => {
                      const restoreFocus = queue.captureRowActionFocus(entry.id, "queue-dock-remove")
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
                      ).finally(() => restoreFocus?.())
                    }}
                  />
                </>
              }
            >
              <RowAction
                id="queue-dock-edit-save"
                icon="check"
                label={t("queue.save_edit")}
                ariaLabel={rowActionAriaLabel(t("queue.save_edit"))}
                accent
                disabled={!(editing()?.text.trim())}
                busy={anyActionBusy()}
                onClick={() => void saveEdit(editing())}
              />
              <RowAction
                id="queue-dock-edit-cancel"
                icon="close"
                label={t("queue.cancel_edit")}
                ariaLabel={rowActionAriaLabel(t("queue.cancel_edit"))}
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
                    disabled={queue.clearRevision() === undefined}
                    aria-disabled={anyActionBusy() || undefined}
                    aria-busy={bulkBusy() === "clear" || undefined}
                    onClick={(event) => void handleClearAll(event.currentTarget)}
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

          <ul ref={queue.list} id={listID} class="oc-queue-dock__list" hidden={!listVisible()}>
            <Show when={listVisible()}>
              <For each={unsent()}>
                {(edit, unsentIndex) => {
                  const statusID = `${listID}-unsent-status-${edit.id}`
                  const targetSummary = createMemo(() => {
                    const base = (edit.original || "").replace(/\s+/g, " ").trim() || t("queue.unsent_edit")
                    const duplicateCount = unsent().filter(
                      (candidate) => ((candidate.original || "").replace(/\s+/g, " ").trim() || t("queue.unsent_edit")) === base,
                    ).length
                    if (duplicateCount > 1) {
                      return `${base} (${(unsentIndex() + 1).toLocaleString(localeTag(), { useGrouping: false })})`
                    }
                    return base
                  })
                  const clipboard = createClipboardCopy({
                    text: () => edit.text,
                    label: () => `${t("common.copy")}: ${targetSummary()}`,
                    diagnosticID: "queue-unsent-edit",
                  })
                  return (
                    <li
                      class="oc-queue-dock__row"
                      data-queue-unsent-id={edit.id}
                      data-ui="queue-dock-unsent-row"
                    >
                      <div class="oc-queue-dock__unsent">
                        <span id={statusID} role="status">{t("queue.unsent_edit")}</span>
                        <textarea
                          rows={2}
                          class="oc-queue-dock__editor"
                          readOnly
                          aria-label={`${t("queue.edit_input_aria")}: ${targetSummary()}`}
                          aria-describedby={statusID}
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
                        aria-label={`${clipboard.copied() ? t("common.copied") : t("common.copy")}: ${targetSummary()}`}
                        aria-describedby={statusID}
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
                        data-ui="queue-dock-unsent-discard"
                        aria-label={`${t("queue.discard_edit")}: ${targetSummary()}`}
                        aria-describedby={statusID}
                        onClick={() => {
                          const restoreFocus = queue.captureUnsentDiscardFocus(edit.id)
                          discardInboxEdit(props.sessionID, edit)
                          restoreFocus?.()
                        }}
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
