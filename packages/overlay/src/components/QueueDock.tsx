import { createEffect, createMemo, createSignal, createUniqueId, For, Show } from "solid-js"
import { ApiError, captureApiAuthority } from "../services/api"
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
  sessionInboxView,
  sessionPendingInboxSubmissions,
  type SessionInboxEntry,
} from "../store/session-inbox"
import { localeTag, t, tc } from "../utils/i18n"
import { Badge } from "./ui/Badge"
import { Button } from "./ui/Button"
import { Icon } from "./ui/Icon"
import { Tooltip } from "./ui/Tooltip"

export interface QueueDockProps {
  sessionID: string
  directory: string
  busy: boolean
  disabled?: boolean
}

function entryEditableText(entry: SessionInboxEntry): string {
  const texts: string[] = []
  for (const part of entry.parts) {
    if (part?.type === "text" && typeof part.text === "string") {
      texts.push(part.text)
    }
  }
  return texts.join("\n\n") || entry.textPreview
}

function describeInboxError(error: unknown, fallback: string): string {
  if (error instanceof ApiError) {
    if (error.status === 409) return t("queue.error_already_admitted")
    if (error.summary) return error.summary
  }
  if (error instanceof Error && error.message) return error.message
  return fallback
}

export function QueueDock(props: QueueDockProps) {
  const listID = createUniqueId()
  const [collapsed, setCollapsed] = createSignal(true)
  const [editing, setEditing] = createSignal<{ id: string; text: string } | null>(null)
  const [mutatingID, setMutatingID] = createSignal<string | null>(null)
  const [bulkBusy, setBulkBusy] = createSignal<"resume" | "clear" | null>(null)
  const [errorMessage, setErrorMessage] = createSignal<string | null>(null)

  const view = createMemo(() => sessionInboxView(props.sessionID))
  const nextStep = createMemo(() => view()?.nextStep ?? [])
  const nextTurn = createMemo(() => view()?.nextTurn ?? [])
  const pendingSubmissions = createMemo(() => {
    const admittedRequestIDs = new Set<string>()
    for (const item of nextStep()) {
      if (item.requestID) admittedRequestIDs.add(item.requestID)
    }
    for (const item of nextTurn()) {
      if (item.requestID) admittedRequestIDs.add(item.requestID)
    }
    return sessionPendingInboxSubmissions(props.sessionID).filter(
      (submission) => !admittedRequestIDs.has(submission.requestID),
    )
  })

  const totalCount = createMemo(() => nextStep().length + nextTurn().length + pendingSubmissions().length)
  const parked = createMemo(() => Boolean(view()?.parked && (nextStep().length > 0 || nextTurn().length > 0)))
  const running = createMemo(() => props.busy && !parked())
  const canMutate = createMemo(() => !props.disabled && Boolean(props.sessionID && props.directory))
  const anyActionBusy = createMemo(() => mutatingID() !== null || bulkBusy() !== null)

  // Reset local editor/collapse state cleanly when items disappear or session changes.
  createEffect(() => {
    const count = totalCount()
    if (count === 0) {
      setCollapsed(true)
      setEditing(null)
      setErrorMessage(null)
      return
    }
    const currentEditing = editing()
    if (currentEditing) {
      const stillPresent =
        nextStep().some((item) => item.id === currentEditing.id) ||
        nextTurn().some((item) => item.id === currentEditing.id)
      if (!stillPresent) setEditing(null)
    }
  })

  // Auto-expand whenever the queue becomes parked so the operator immediately sees paused items.
  createEffect(() => {
    if (parked()) setCollapsed(false)
  })

  const interactionActive = createMemo(() => editing() !== null || anyActionBusy())
  const expanded = createMemo(() => !collapsed() || interactionActive())
  const showHeader = createMemo(() => parked() || totalCount() > 1)
  const listVisible = createMemo(() => totalCount() === 1 || expanded())

  const formattedCount = createMemo(() => new Intl.NumberFormat(localeTag()).format(totalCount()))

  async function refreshOnConflict() {
    if (!props.sessionID || !props.directory) return
    try {
      await getSessionInbox({ sessionID: props.sessionID, directory: props.directory })
    } catch {
      // Retain original error message if refresh also fails.
    }
  }

  async function runRowAction(
    itemID: string,
    fn: () => Promise<unknown>,
    fallbackError: string,
  ): Promise<boolean> {
    if (!canMutate()) return false
    setMutatingID(itemID)
    setErrorMessage(null)
    try {
      await fn()
      return true
    } catch (error) {
      setErrorMessage(describeInboxError(error, fallbackError))
      if (error instanceof ApiError && error.status === 409) {
        void refreshOnConflict()
      }
      return false
    } finally {
      setMutatingID((current) => (current === itemID ? null : current))
    }
  }

  async function saveEdit() {
    const current = editing()
    if (!current) return
    const text = current.text
    if (!text.trim()) return
    const ok = await runRowAction(
      current.id,
      () =>
        editSessionInboxItem({
          sessionID: props.sessionID,
          directory: props.directory,
          itemID: current.id,
          text,
          authority: captureApiAuthority(),
        }),
      t("queue.error_edit_failed"),
    )
    if (ok) setEditing(null)
  }

  async function handleResumeAll() {
    if (!canMutate() || anyActionBusy()) return
    setBulkBusy("resume")
    setErrorMessage(null)
    try {
      await resumeSessionInbox({
        sessionID: props.sessionID,
        directory: props.directory,
        authority: captureApiAuthority(),
      })
    } catch (error) {
      setErrorMessage(describeInboxError(error, t("queue.error_resume_failed")))
    } finally {
      setBulkBusy(null)
    }
  }

  async function handleClearAll() {
    if (!canMutate() || anyActionBusy()) return
    setBulkBusy("clear")
    setErrorMessage(null)
    try {
      await clearSessionInbox({
        sessionID: props.sessionID,
        directory: props.directory,
        authority: captureApiAuthority(),
      })
      setEditing(null)
    } catch (error) {
      setErrorMessage(describeInboxError(error, t("queue.error_clear_failed")))
    } finally {
      setBulkBusy(null)
    }
  }

  function renderEntryRow(entry: SessionInboxEntry, lane: "next_step" | "next_turn", indexInLane: number, laneLength: number) {
    const isEditing = () => editing()?.id === entry.id
    const showSteerAction = () => lane === "next_turn" && running() && Boolean(view()?.capabilities.steer)
    const showSendNowAction = () => parked()
    const showMoveActions = () => lane === "next_turn" && laneLength > 1
    const isSingleStrip = () => !showHeader()

    return (
      <li
        class="oc-queue-dock__row"
        data-lane={lane}
        data-editing={isEditing() ? "true" : undefined}
        data-ui="queue-dock-row"
      >
        <Show when={lane === "next_step"}>
          <Badge tone="accent" size="sm" class="oc-queue-dock__lane-badge" title={t("queue.steer_lane_hint")}>
            {t("queue.lane_steer")}
          </Badge>
        </Show>
        <Show when={lane === "next_turn" && isSingleStrip()}>
          <span class="oc-queue-dock__lead" aria-hidden="true">
            <Icon name="inbox" size="compact" />
          </span>
        </Show>

        <Show
          when={isEditing()}
          fallback={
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
              <span class="oc-queue-dock__preview" title={entryEditableText(entry)}>
                {entry.textPreview || t("queue.attachment_only_preview")}
              </span>
            </div>
          }
        >
          <textarea
            rows={3}
            class="oc-queue-dock__editor"
            data-ui="queue-dock-inline-editor"
            aria-label={t("queue.edit_input_aria")}
            value={editing()?.text ?? ""}
            disabled={anyActionBusy()}
            ref={(el) => {
              queueMicrotask(() => {
                if (el.isConnected) {
                  el.focus()
                  el.setSelectionRange(el.value.length, el.value.length)
                }
              })
            }}
            onInput={(event) => {
              setEditing({ id: entry.id, text: event.currentTarget.value })
            }}
            onKeyDown={(event) => {
              if (event.key === "Enter" && !event.shiftKey && !event.isComposing) {
                event.preventDefault()
                void saveEdit()
              } else if (event.key === "Escape") {
                event.preventDefault()
                setEditing(null)
              }
            }}
          />
        </Show>

        <Show when={canMutate()}>
          <div class="oc-queue-dock__actions">
            <Show
              when={isEditing()}
              fallback={
                <>
                  <Show when={showMoveActions()}>
                    <Tooltip.Root openDelay={320} placement="top" gutter={6} fitViewport disabled={indexInLane === 0}>
                      <Tooltip.Trigger
                        as={Button}
                        type="button"
                        variant="ghost"
                        size="icon"
                        tone="neutral"
                        class="oc-queue-dock__action"
                        data-ui="queue-dock-move-up"
                        aria-label={t("queue.move_up")}
                        disabled={anyActionBusy() || indexInLane === 0}
                        onClick={() =>
                          void runRowAction(
                            entry.id,
                            () =>
                              moveSessionInboxItem({
                                sessionID: props.sessionID,
                                directory: props.directory,
                                itemID: entry.id,
                                toIndex: Math.max(0, indexInLane - 1),
                                authority: captureApiAuthority(),
                              }),
                            t("queue.error_reorder_failed"),
                          )
                        }
                      >
                        <Icon name="chevron-up" size="compact" />
                      </Tooltip.Trigger>
                      <Tooltip.Portal>
                        <Tooltip.Content>{t("queue.move_up")}</Tooltip.Content>
                      </Tooltip.Portal>
                    </Tooltip.Root>
                    <Tooltip.Root
                      openDelay={320}
                      placement="top"
                      gutter={6}
                      fitViewport
                      disabled={indexInLane >= laneLength - 1}
                    >
                      <Tooltip.Trigger
                        as={Button}
                        type="button"
                        variant="ghost"
                        size="icon"
                        tone="neutral"
                        class="oc-queue-dock__action"
                        data-ui="queue-dock-move-down"
                        aria-label={t("queue.move_down")}
                        disabled={anyActionBusy() || indexInLane >= laneLength - 1}
                        onClick={() =>
                          void runRowAction(
                            entry.id,
                            () =>
                              moveSessionInboxItem({
                                sessionID: props.sessionID,
                                directory: props.directory,
                                itemID: entry.id,
                                toIndex: Math.min(laneLength - 1, indexInLane + 1),
                                authority: captureApiAuthority(),
                              }),
                            t("queue.error_reorder_failed"),
                          )
                        }
                      >
                        <Icon name="chevron-down" size="compact" />
                      </Tooltip.Trigger>
                      <Tooltip.Portal>
                        <Tooltip.Content>{t("queue.move_down")}</Tooltip.Content>
                      </Tooltip.Portal>
                    </Tooltip.Root>
                  </Show>

                  <Tooltip.Root openDelay={320} placement="top" gutter={6} fitViewport disabled={!entry.editable}>
                    <Tooltip.Trigger
                      as={Button}
                      type="button"
                      variant="ghost"
                      size="icon"
                      tone="neutral"
                      class="oc-queue-dock__action"
                      data-ui="queue-dock-edit"
                      aria-label={t("queue.edit")}
                      title={!entry.editable ? t("queue.edit_unsupported") : undefined}
                      disabled={anyActionBusy() || !entry.editable}
                      onClick={() => {
                        if (entry.editable) setEditing({ id: entry.id, text: entryEditableText(entry) })
                      }}
                    >
                      <Icon name="edit" size="compact" />
                    </Tooltip.Trigger>
                    <Tooltip.Portal>
                      <Tooltip.Content>{t("queue.edit")}</Tooltip.Content>
                    </Tooltip.Portal>
                  </Tooltip.Root>

                  <Show when={showSteerAction()}>
                    <Tooltip.Root openDelay={320} placement="top" gutter={6} fitViewport>
                      <Tooltip.Trigger
                        as={Button}
                        type="button"
                        variant="ghost"
                        size="icon"
                        tone="accent"
                        class="oc-queue-dock__action"
                        data-ui="queue-dock-steer"
                        aria-label={t("queue.steer_now")}
                        disabled={anyActionBusy()}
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
                            t("queue.error_steer_failed"),
                          )
                        }
                      >
                        <Icon name="arrow-up-right" size="compact" />
                      </Tooltip.Trigger>
                      <Tooltip.Portal>
                        <Tooltip.Content>{t("queue.steer_now_hint")}</Tooltip.Content>
                      </Tooltip.Portal>
                    </Tooltip.Root>
                  </Show>

                  <Show when={showSendNowAction()}>
                    <Tooltip.Root openDelay={320} placement="top" gutter={6} fitViewport>
                      <Tooltip.Trigger
                        as={Button}
                        type="button"
                        variant="ghost"
                        size="icon"
                        tone="accent"
                        class="oc-queue-dock__action"
                        data-ui="queue-dock-send-now"
                        aria-label={t("queue.send_now")}
                        disabled={anyActionBusy()}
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
                            t("queue.error_send_now_failed"),
                          )
                        }
                      >
                        <Icon name="run" size="compact" />
                      </Tooltip.Trigger>
                      <Tooltip.Portal>
                        <Tooltip.Content>{t("queue.send_now_hint")}</Tooltip.Content>
                      </Tooltip.Portal>
                    </Tooltip.Root>
                  </Show>

                  <Tooltip.Root openDelay={320} placement="top" gutter={6} fitViewport>
                    <Tooltip.Trigger
                      as={Button}
                      type="button"
                      variant="ghost"
                      size="icon"
                      tone="neutral"
                      class="oc-queue-dock__action"
                      data-ui="queue-dock-remove"
                      aria-label={t("queue.remove")}
                      disabled={anyActionBusy()}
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
                          t("queue.error_remove_failed"),
                        )
                      }
                    >
                      <Icon name="delete" size="compact" />
                    </Tooltip.Trigger>
                    <Tooltip.Portal>
                      <Tooltip.Content>{t("queue.remove")}</Tooltip.Content>
                    </Tooltip.Portal>
                  </Tooltip.Root>
                </>
              }
            >
              <Tooltip.Root openDelay={320} placement="top" gutter={6} fitViewport>
                <Tooltip.Trigger
                  as={Button}
                  type="button"
                  variant="ghost"
                  size="icon"
                  tone="accent"
                  class="oc-queue-dock__action"
                  data-ui="queue-dock-edit-save"
                  aria-label={t("queue.save_edit")}
                  disabled={anyActionBusy() || !(editing()?.text.trim())}
                  onClick={() => void saveEdit()}
                >
                  <Icon name="check" size="compact" />
                </Tooltip.Trigger>
                <Tooltip.Portal>
                  <Tooltip.Content>{t("queue.save_edit")}</Tooltip.Content>
                </Tooltip.Portal>
              </Tooltip.Root>
              <Tooltip.Root openDelay={320} placement="top" gutter={6} fitViewport>
                <Tooltip.Trigger
                  as={Button}
                  type="button"
                  variant="ghost"
                  size="icon"
                  tone="neutral"
                  class="oc-queue-dock__action"
                  data-ui="queue-dock-edit-cancel"
                  aria-label={t("queue.cancel_edit")}
                  disabled={anyActionBusy()}
                  onClick={() => setEditing(null)}
                >
                  <Icon name="close" size="compact" />
                </Tooltip.Trigger>
                <Tooltip.Portal>
                  <Tooltip.Content>{t("queue.cancel_edit")}</Tooltip.Content>
                </Tooltip.Portal>
              </Tooltip.Root>
            </Show>
          </div>
        </Show>
      </li>
    )
  }

  return (
    <Show when={totalCount() > 0}>
      <section
        class="oc-queue-dock"
        data-ui="queue-dock"
        data-parked={parked() ? "true" : undefined}
        aria-label={t("queue.region_label")}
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
                    {t("queue.steer_count", {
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
                <div class="oc-queue-dock__parked-actions">
                  <Button
                    type="button"
                    variant="outline"
                    size="mini"
                    tone="accent"
                    data-ui="queue-dock-resume-all"
                    disabled={anyActionBusy()}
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
                    disabled={anyActionBusy()}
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

          <ul id={listID} class="oc-queue-dock__list" hidden={!listVisible()}>
            <Show when={listVisible()}>
              <For each={nextStep()}>
                {(entry, index) => renderEntryRow(entry, "next_step", index(), nextStep().length)}
              </For>
              <For each={nextTurn()}>
                {(entry, index) => renderEntryRow(entry, "next_turn", index(), nextTurn().length)}
              </For>
              <For each={pendingSubmissions()}>
                {(pending) => (
                  <li class="oc-queue-dock__row oc-queue-dock__row--pending" data-lane={pending.lane}>
                    <Show
                      when={pending.lane === "next_step"}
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
