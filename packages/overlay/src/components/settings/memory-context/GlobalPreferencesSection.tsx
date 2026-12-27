import { Feedback } from "../../ui/Feedback"
import { createEffect, createMemo, createSignal, For, onCleanup, Show, untrack } from "solid-js"
import { estimateTokenCount } from "@opencorvus-ai/util/token-throughput"
import { GLOBAL_USER_MEMORY_NOTE_MAX_LENGTH } from "@opencorvus-ai/transport-protocol"
import { preferenceNoteDraft, preferenceNoteExcerpt } from "../../../utils/global-preference"
import { ApiError, captureApiAuthority, isApiAuthorityCurrent } from "../../../services/api"
import {
  addGlobalUserMemoryNote, deleteGlobalUserMemoryNote, fetchGlobalUserMemory, isGlobalMemoryClearIntent,
  isGlobalMemoryDraftDirty, latestGlobalMemory, normalizeGlobalMemoryContent, organizeGlobalUserMemory,
  updateGlobalUserMemory, type GlobalUserMemoryDocument,
} from "../../../services/project-memory"
import { showAppDialog } from "../../../services/app-dialog"
import { formatErrorDetails } from "../../../utils/error-details"
import { localeTag, t, tc } from "../../../utils/i18n"
import { guardNativeFormEnter, isFormSubmitShortcut } from "../../../utils/keyboard"
import { ArmedConfirmButton } from "../../ui/ArmedConfirmButton"
import { AutoGrowTextarea } from "../../ui/AutoGrowTextarea"
import { Button } from "../../ui/Button"
import { Icon } from "../../ui/Icon"
import { TextField } from "../../ui/TextField"
import { SettingsEmpty, SettingsGroup } from "../layout"
import { handleInlineFormEscape } from "../inline-form-escape"

type GlobalDocumentState =
  | { status: "loading" }
  | { status: "error" | "retrying"; cause: unknown }
  | { status: "ready"; value: GlobalUserMemoryDocument }

interface RetainedGlobalEditDraft {
  authorityRevision: number
  baseRevision: number
  initial: string
  draft: string
}

interface RetainedGlobalNoteDraft {
  authorityRevision: number
  draft: string
}

const [retainedGlobalEdit, setRetainedGlobalEdit] = createSignal<RetainedGlobalEditDraft>()
const [retainedGlobalNote, setRetainedGlobalNote] = createSignal<RetainedGlobalNoteDraft>()

function parseCapacityExceeded(cause: unknown): { used: number; limit: number } | undefined {
  if (!(cause instanceof ApiError) || cause.status !== 400 || !cause.body || typeof cause.body !== "object") return
  const record = cause.body as { error?: Array<{ code?: unknown; message?: unknown }>; data?: { message?: unknown } }
  const issue = Array.isArray(record.error)
    ? record.error.find((entry) => entry?.code === "global_user_memory_capacity_exceeded")
    : undefined
  const message =
    typeof issue?.message === "string"
      ? issue.message
      : typeof record.data?.message === "string"
        ? record.data.message
        : undefined
  if (!message) return
  const match = /\((\d+)\s*>\s*(\d+)/.exec(message)
  if (!match) return
  const used = Number(match[1])
  const limit = Number(match[2])
  return Number.isFinite(used) && Number.isFinite(limit) ? { used, limit } : undefined
}

export function createGlobalMemoryDocument() {
  const [globalState, setGlobalState] = createSignal<GlobalDocumentState>({ status: "loading" })
  const [globalRefreshToken, setGlobalRefreshToken] = createSignal(0)
  const refreshGlobal = () => setGlobalRefreshToken((v) => v + 1)
  const globalValue = createMemo(() => {
    const state = globalState()
    return state.status === "ready" ? state.value : undefined
  })
  return { globalState, setGlobalState, globalValue, globalRefreshToken, refreshGlobal }
}

export function GlobalPreferencesSection(props: {
  memory: ReturnType<typeof createGlobalMemoryDocument>
  number: (value: number) => string
}) {
  const { globalState, setGlobalState, globalValue, globalRefreshToken, refreshGlobal } = props.memory
  const number = props.number
  const [organizingGlobal, setOrganizingGlobal] = createSignal(false)
  const [globalOrganizeError, setGlobalOrganizeError] = createSignal<unknown>()
  const [editingGlobal, setEditingGlobal] = createSignal(false)
  const [globalEditInitial, setGlobalEditInitial] = createSignal("")
  const [globalEditDraft, setGlobalEditDraft] = createSignal("")
  const [globalEditBaseRevision, setGlobalEditBaseRevision] = createSignal(0)
  const [savingGlobalEdit, setSavingGlobalEdit] = createSignal(false)
  const [globalEditError, setGlobalEditError] = createSignal<unknown>()
  const globalEditDirty = createMemo(() => isGlobalMemoryDraftDirty(globalEditDraft(), globalEditInitial()))
  const clearingGlobalEdit = createMemo(() => isGlobalMemoryClearIntent(globalEditDraft(), globalEditInitial()))
  const displayedTokenCount = createMemo(() =>
    editingGlobal() ? estimateTokenCount(normalizeGlobalMemoryContent(globalEditDraft())) : (globalValue()?.tokenCount ?? 0),
  )
  const draftOverBudget = createMemo(() => {
    const limit = globalValue()?.tokenLimit
    return Boolean(editingGlobal() && limit && displayedTokenCount() > limit)
  })
  const [globalNoteDraft, setGlobalNoteDraft] = createSignal("")
  const noteDraft = createMemo(() => preferenceNoteDraft(globalNoteDraft()))
  const noteLimitMessage = () => t("dialog.input_too_long", { max: number(GLOBAL_USER_MEMORY_NOTE_MAX_LENGTH) })
  function noteErrorMessage(cause: unknown) {
    if (cause instanceof ApiError && cause.status === 400 && cause.body && typeof cause.body === "object") {
      const { error, data } = cause.body as { error?: { code?: string; message?: unknown }[]; data?: { message?: unknown } }
      const issue = Array.isArray(error) ? error[0] : undefined
      if (issue?.code === "too_big") return noteLimitMessage()
      const message = issue?.message ?? data?.message
      if (typeof message === "string" && message.trim()) return message
    }
    return t("memory.global_note_failed")
  }
  const [addingGlobalNote, setAddingGlobalNote] = createSignal(false)
  const [globalNoteError, setGlobalNoteError] = createSignal<unknown>()
  const [deletingGlobalNotes, setDeletingGlobalNotes] = createSignal<ReadonlySet<string>>(new Set())
  let disposed = false
  let editGlobalButtonRef: HTMLButtonElement | undefined
  let editGlobalFormRef: HTMLFormElement | undefined
  let editGlobalTextareaRef: HTMLTextAreaElement | undefined
  let noteFormRef: HTMLFormElement | undefined
  let noteInputRef: HTMLInputElement | undefined
  let noteListRef: HTMLDivElement | undefined
  onCleanup(() => {
    disposed = true
  })

  const globalFailure = createMemo(() => {
    const state = globalState()
    return state.status === "error" || state.status === "retrying" ? state : undefined
  })

  createEffect(() => {
    const authority = captureApiAuthority()
    const retained = untrack(retainedGlobalEdit)
    const restoreRetained = retained && retained.authorityRevision === authority.revision
    setGlobalState({ status: "loading" })
    if (restoreRetained) {
      setGlobalEditInitial(retained.initial)
      setGlobalEditDraft(retained.draft)
      setGlobalEditBaseRevision(retained.baseRevision)
      setEditingGlobal(true)
    } else {
      if (retained) setRetainedGlobalEdit(undefined)
      setGlobalEditInitial("")
      setGlobalEditDraft("")
      setGlobalEditBaseRevision(0)
      setEditingGlobal(false)
    }
    const retainedNote = untrack(retainedGlobalNote)
    if (retainedNote && retainedNote.authorityRevision === authority.revision) {
      setGlobalNoteDraft(retainedNote.draft)
    } else {
      if (retainedNote) setRetainedGlobalNote(undefined)
      setGlobalNoteDraft("")
    }
    setSavingGlobalEdit(false)
    setAddingGlobalNote(false)
    setOrganizingGlobal(false)
    setDeletingGlobalNotes(new Set<string>())
    setGlobalEditError(undefined)
    setGlobalNoteError(undefined)
    setGlobalOrganizeError(undefined)
  })

  function publishGlobal(document: GlobalUserMemoryDocument) {
    setGlobalState(previous => ({
      status: "ready",
      value: latestGlobalMemory(previous.status === "ready" ? previous.value : undefined, document),
    }))
  }

  // Load Global USER_MEMORY.MD
  createEffect(() => {
    globalRefreshToken()
    const authority = captureApiAuthority()
    const controller = new AbortController()
    onCleanup(() => controller.abort())
    const owns = () => !disposed && !controller.signal.aborted && isApiAuthorityCurrent(authority)
    setGlobalState((prev) =>
      prev.status === "ready"
        ? prev
        : prev.status === "error" || prev.status === "retrying"
          ? { status: "retrying", cause: prev.cause }
          : { status: "loading" },
    )
    void (async () => {
      try {
        const doc = await fetchGlobalUserMemory({ authority, signal: controller.signal })
        if (!owns()) return
        publishGlobal(doc)
      } catch (cause) {
        if (!owns()) return
        setGlobalState(previous => previous.status === "ready" ? previous : { status: "error", cause })
      }
    })()
  })

  async function handleOrganizeGlobal() {
    if (disposed || organizingGlobal() || savingGlobalEdit() || editingGlobal()) return
    const authority = captureApiAuthority()
    const owns = () => !disposed && isApiAuthorityCurrent(authority)
    setOrganizingGlobal(true)
    setGlobalOrganizeError(undefined)
    try {
      const response = await organizeGlobalUserMemory({ authority })
      if (!owns()) return
      publishGlobal(response.document)
    } catch (cause) {
      if (owns()) setGlobalOrganizeError(cause)
    } finally {
      if (owns()) setOrganizingGlobal(false)
    }
  }

  function beginEditGlobal() {
    const doc = globalValue()
    if (disposed || !doc) return
    const authority = captureApiAuthority()
    const retained = untrack(retainedGlobalEdit)
    const reuseRetained =
      retained !== undefined &&
      retained.authorityRevision === authority.revision &&
      retained.baseRevision === doc.revision &&
      isGlobalMemoryDraftDirty(retained.draft, retained.initial)
    const initial = reuseRetained ? retained.initial : doc.content
    const draft = reuseRetained ? retained.draft : doc.content
    setGlobalEditError(undefined)
    setGlobalEditInitial(initial)
    setGlobalEditDraft(draft)
    setGlobalEditBaseRevision(doc.revision)
    setEditingGlobal(true)
    setRetainedGlobalEdit({
      authorityRevision: authority.revision,
      baseRevision: doc.revision,
      initial,
      draft,
    })
    queueMicrotask(() => {
      if (disposed || !isApiAuthorityCurrent(authority) || !editingGlobal() || !editGlobalTextareaRef?.isConnected) return
      if (document.activeElement === document.body || !editGlobalFormRef?.contains(document.activeElement)) {
        editGlobalTextareaRef.focus({ preventScroll: true })
      }
    })
  }

  function collapseEditGlobal() {
    if (disposed || savingGlobalEdit()) return
    const restoreFocus = Boolean(editGlobalFormRef?.contains(document.activeElement))
    setGlobalEditError(undefined)
    if (!globalEditDirty()) setRetainedGlobalEdit(undefined)
    setEditingGlobal(false)
    if (restoreFocus) {
      queueMicrotask(() => {
        if (!disposed && !editingGlobal() && editGlobalButtonRef?.isConnected) {
          editGlobalButtonRef.focus({ preventScroll: true })
        }
      })
    }
  }

  function cancelEditGlobal() {
    if (disposed || savingGlobalEdit()) return
    const restoreFocus = Boolean(editGlobalFormRef?.contains(document.activeElement))
    setGlobalEditError(undefined)
    setRetainedGlobalEdit(undefined)
    setEditingGlobal(false)
    if (restoreFocus) {
      queueMicrotask(() => {
        if (!disposed && !editingGlobal() && editGlobalButtonRef?.isConnected) {
          editGlobalButtonRef.focus({ preventScroll: true })
        }
      })
    }
  }

  async function handleSaveGlobalEdit(event?: Event) {
    event?.preventDefault()
    if (disposed || savingGlobalEdit() || !editingGlobal() || !globalEditDirty()) return
    const authority = captureApiAuthority()
    const owns = () => !disposed && isApiAuthorityCurrent(authority)
    const normalized = normalizeGlobalMemoryContent(globalEditDraft())
    if (clearingGlobalEdit()) {
      const confirmed = await showAppDialog({
        title: t("memory.global_clear_confirm_title"),
        message: t("memory.global_clear_confirm_message"),
        kind: "warning",
        cancel: true,
        okLabel: t("memory.global_clear_action"),
        okTone: "danger",
        openingGuard: owns,
      })
      if (!confirmed.confirmed || !owns() || !editingGlobal()) return
    }
    setSavingGlobalEdit(true)
    setGlobalEditError(undefined)
    try {
      const response = await updateGlobalUserMemory(normalized, globalEditBaseRevision(), { authority })
      if (!owns()) return
      const restoreFocus = Boolean(editGlobalFormRef?.contains(document.activeElement))
      publishGlobal(response.document)
      setRetainedGlobalEdit(undefined)
      setEditingGlobal(false)
      if (restoreFocus) {
        queueMicrotask(() => {
          if (!disposed && !editingGlobal() && editGlobalButtonRef?.isConnected) {
            editGlobalButtonRef.focus({ preventScroll: true })
          }
        })
      }
    } catch (cause) {
      if (owns()) setGlobalEditError(cause)
    } finally {
      if (owns()) setSavingGlobalEdit(false)
    }
  }

  async function handleAddGlobalNote(event?: Event) {
    event?.preventDefault()
    const { content, valid } = noteDraft()
    if (disposed || !valid || addingGlobalNote()) return
    const authority = captureApiAuthority()
    const owns = () => !disposed && isApiAuthorityCurrent(authority)
    const restoreFocus = Boolean(noteFormRef?.contains(document.activeElement))
    let added = false
    setAddingGlobalNote(true)
    setGlobalNoteError(undefined)
    try {
      const response = await addGlobalUserMemoryNote(content, { authority })
      if (!owns()) return
      if (globalNoteDraft().trim() === content) {
        setGlobalNoteDraft("")
        setRetainedGlobalNote(undefined)
      }
      publishGlobal(response.document)
      added = true
    } catch (cause) {
      if (owns()) setGlobalNoteError(cause)
    } finally {
      if (owns()) {
        setAddingGlobalNote(false)
        if (added && restoreFocus) {
          requestAnimationFrame(() => {
            if (disposed || !owns() || addingGlobalNote() || !noteInputRef?.isConnected || noteInputRef.disabled) return
            if (
              !document.activeElement ||
              document.activeElement === document.body ||
              noteFormRef?.contains(document.activeElement)
            ) {
              noteInputRef.focus({ preventScroll: true })
            }
          })
        }
      }
    }
  }

  async function handleDeleteGlobalNote(noteID: string) {
    if (disposed || deletingGlobalNotes().has(noteID)) return
    const authority = captureApiAuthority()
    const owns = () => !disposed && isApiAuthorityCurrent(authority)
    const row = noteListRef?.querySelector<HTMLElement>(`[data-note-id="${CSS.escape(noteID)}"]`)
    const restoreFocus = Boolean(row?.contains(document.activeElement))
    const existingNotes = globalValue()?.notes ?? []
    const deletedIndex = existingNotes.findIndex((item) => item.id === noteID)
    const preferredNextIDs =
      deletedIndex >= 0
        ? [
            ...existingNotes.slice(deletedIndex + 1).map((item) => item.id),
            ...existingNotes.slice(0, deletedIndex).reverse().map((item) => item.id),
          ]
        : []
    setDeletingGlobalNotes((prev) => new Set([...prev, noteID]))
    try {
      const response = await deleteGlobalUserMemoryNote(noteID, { authority })
      if (!owns()) return
      publishGlobal(response.document)
      if (restoreFocus) {
        requestAnimationFrame(() => {
          if (disposed || !owns()) return
          if (document.activeElement && document.activeElement !== document.body) return
          for (const candidateID of preferredNextIDs) {
            const button = noteListRef?.querySelector<HTMLButtonElement>(
              `[data-note-id="${CSS.escape(candidateID)}"] [data-ui="delete-global-note"]:not(:disabled)`,
            )
            if (button?.isConnected) {
              button.focus({ preventScroll: true })
              return
            }
          }
          if (noteInputRef?.isConnected && !noteInputRef.disabled) {
            noteInputRef.focus({ preventScroll: true })
          }
        })
      }
    } catch (cause) {
      if (owns()) setGlobalNoteError(cause)
    } finally {
      if (owns()) setDeletingGlobalNotes((prev) => {
        const next = new Set(prev)
        next.delete(noteID)
        return next
      })
    }
  }

  // Load project list

  return (
    <SettingsGroup
      id="globalUserPreferencesSection"
      title={t("memory.global_document")}
      description={t("memory.global_document_description")}
      aria-label={t("memory.global_document")}
      class="memory-global-document"
      actions={(
        <div class="memory-global-actions">
          <Show when={globalValue() && !editingGlobal()}>
            <Button
              ref={(element) => {
                editGlobalButtonRef = element
              }}
              type="button"
              variant="outline"
              size="sm"
              tone="neutral"
              data-ui="global-memory-edit"
              disabled={organizingGlobal() || globalState().status === "loading"}
              onClick={beginEditGlobal}
            >
              <Icon name="edit" />
              {t("memory.global_edit")}
            </Button>
          </Show>
          <Button
            type="button"
            variant="outline"
            size="sm"
            tone="neutral"
            data-ui="global-memory-organize"
            disabled={savingGlobalEdit() || editingGlobal() || globalState().status === "loading"}
            aria-disabled={organizingGlobal() || undefined}
            aria-busy={organizingGlobal() || undefined}
            onClick={() => void handleOrganizeGlobal()}
          >
            <Icon name="refresh" />
            {t(organizingGlobal() ? "memory.banner_organizing" : "memory.banner_organize")}
          </Button>
        </div>
      )}
      contentInset
    >
      <Show when={globalState().status === "loading"}>
        <Feedback>{t("common.loading")}</Feedback>
      </Show>
      <Show when={globalFailure()}>
        {(failure) => (
          <Feedback
            tone="error"
            details={formatErrorDetails(failure().cause)}
            actions={(
              <Button
                type="button"
                variant="outline"
                size="sm"
                tone="neutral"
                data-ui="global-memory-retry"
                aria-disabled={failure().status === "retrying" || undefined}
                aria-busy={failure().status === "retrying" || undefined}
                onClick={() => {
                  if (failure().status !== "retrying") refreshGlobal()
                }}
              >
                <Icon name="refresh" />{t(failure().status === "retrying" ? "common.retrying" : "common.retry")}
              </Button>
            )}
          >
            {t("memory.global_document_failed")}
          </Feedback>
        )}
      </Show>
      <Show when={globalOrganizeError()}>
        {(cause) => (
          <Feedback tone="error" details={formatErrorDetails(cause())}>
            {t("memory.global_organize_failed")}
          </Feedback>
        )}
      </Show>
      <Show when={globalValue()}>
        {(value) => (
          <>
            <Show when={value().content || value().revision > 0 || editingGlobal()}>
              <div class="memory-project-meta">
                <span>{t("memory.project_revision", { value: number(value().revision) })}</span>
                <span
                  data-ui="global-memory-token-budget"
                  data-over-budget={draftOverBudget() ? "true" : undefined}
                  style={draftOverBudget() ? { color: "var(--bad)", "font-weight": "600" } : undefined}
                >
                  {value().tokenLimit
                    ? t("memory.global_tokens_budget", {
                        used: number(displayedTokenCount()),
                        limit: number(value().tokenLimit!),
                      })
                    : tc("memory.project_tokens", displayedTokenCount(), { value: number(displayedTokenCount()) })}
                </span>
                <Show when={value().timeUpdated > 0}>
                  <span>{t("memory.updated", { value: new Date(value().timeUpdated).toLocaleString(localeTag()) })}</span>
                </Show>
              </div>
            </Show>
            <Show when={value().pendingChanges > 0 && !editingGlobal()}>
              <Feedback>{tc("memory.global_pending", value().pendingChanges, { value: number(value().pendingChanges) })}</Feedback>
            </Show>
            <Show
              when={editingGlobal()}
              fallback={
                <Show when={value().content} fallback={<SettingsEmpty>{t("memory.global_document_empty")}</SettingsEmpty>}>
                  <pre class="memory-project-content" tabIndex={0} aria-label={t("memory.global_document")}>
                    {value().content}
                  </pre>
                </Show>
              }
            >
              <form
                ref={(element) => {
                  editGlobalFormRef = element
                }}
                class="memory-global-editor"
                onKeyDown={(event) => handleInlineFormEscape(event, collapseEditGlobal, savingGlobalEdit())}
                onSubmit={(event) => void handleSaveGlobalEdit(event)}
              >
                <TextField.Root>
                  <AutoGrowTextarea
                    ref={(element) => {
                      editGlobalTextareaRef = element
                    }}
                    value={globalEditDraft()}
                    maxLines={16}
                    rows={6}
                    placeholder={t("memory.global_edit_placeholder")}
                    aria-label={t("memory.global_document")}
                    data-ui="global-memory-editor-input"
                    disabled={savingGlobalEdit()}
                    onKeyDown={(event) => {
                      if (isFormSubmitShortcut(event, true)) {
                        event.preventDefault()
                        void handleSaveGlobalEdit()
                      }
                    }}
                    onInput={(event) => {
                      const nextDraft = event.currentTarget.value
                      setGlobalEditDraft(nextDraft)
                      setRetainedGlobalEdit({
                        authorityRevision: captureApiAuthority().revision,
                        baseRevision: globalEditBaseRevision(),
                        initial: globalEditInitial(),
                        draft: nextDraft,
                      })
                      if (globalEditError() !== undefined) setGlobalEditError(undefined)
                    }}
                  />
                </TextField.Root>
                <Show when={globalEditError()}>
                  {(cause) => {
                    const capacity = () => parseCapacityExceeded(cause())
                    return (
                      <Feedback tone="error" details={formatErrorDetails(cause())}>
                        {capacity()
                          ? `${t("memory.global_edit_failed")} (${t("memory.global_tokens_budget", {
                              used: number(capacity()!.used),
                              limit: number(capacity()!.limit),
                            })})`
                          : t("memory.global_edit_failed")}
                      </Feedback>
                    )
                  }}
                </Show>
                <Show when={clearingGlobalEdit()}>
                  <Feedback tone="warning" data-ui="global-memory-clear-warning">
                    {t("memory.global_clear_hint")}
                  </Feedback>
                </Show>
                <div class="memory-global-editor-actions">
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    tone="neutral"
                    data-ui="global-memory-edit-cancel"
                    disabled={savingGlobalEdit()}
                    onClick={cancelEditGlobal}
                  >
                    {t("memory.global_edit_cancel")}
                  </Button>
                  <Button
                    type="submit"
                    variant="solid"
                    size="sm"
                    tone={clearingGlobalEdit() ? "danger" : "accent"}
                    data-ui="global-memory-edit-save"
                    disabled={!globalEditDirty()}
                    aria-disabled={savingGlobalEdit() || undefined}
                    aria-busy={savingGlobalEdit() || undefined}
                  >
                    <Icon name={clearingGlobalEdit() ? "delete" : "check"} />
                    {t(
                      savingGlobalEdit()
                        ? "memory.global_edit_saving"
                        : clearingGlobalEdit()
                          ? "memory.global_clear_action"
                          : "memory.global_edit_save",
                    )}
                  </Button>
                </div>
              </form>
            </Show>
            <div class="memory-global-notes-block">
              <p class="memory-global-notes-title">{t("memory.global_notes_heading")}</p>
              <form
                ref={(element) => {
                  noteFormRef = element
                }}
                class="memory-global-note-form"
                onSubmit={(event) => void handleAddGlobalNote(event)}
              >
                <TextField.Root size="sm" invalid={noteDraft().overLimit}>
                  <TextField.Input
                    ref={(element) => {
                      noteInputRef = element
                    }}
                    type="text"
                    autocomplete="off"
                    value={globalNoteDraft()}
                    placeholder={t("memory.global_note_add")}
                    aria-label={t("memory.global_notes_heading")}
                    data-ui="global-memory-note-input"
                    disabled={addingGlobalNote()}
                    onKeyDown={(event) => {
                      if (guardNativeFormEnter(event)) return
                      if (globalNoteDraft().length > 0 || addingGlobalNote()) {
                        handleInlineFormEscape(
                          event,
                          () => {
                            setGlobalNoteDraft("")
                            setRetainedGlobalNote(undefined)
                            setGlobalNoteError(undefined)
                          },
                          addingGlobalNote(),
                        )
                      }
                    }}
                    onInput={(event) => {
                      const nextNote = event.currentTarget.value
                      setGlobalNoteDraft(nextNote)
                      setRetainedGlobalNote(
                        nextNote
                          ? { authorityRevision: captureApiAuthority().revision, draft: nextNote }
                          : undefined,
                      )
                      if (globalNoteError() !== undefined) setGlobalNoteError(undefined)
                    }}
                  />
                  <TextField.Description class="memory-global-note-description">
                    <span>{t("memory.global_note_placeholder")}</span>
                    <span class="memory-global-note-counter">
                      {number(noteDraft().content.length)} / {number(GLOBAL_USER_MEMORY_NOTE_MAX_LENGTH)}
                    </span>
                  </TextField.Description>
                  <Show when={noteDraft().overLimit}>
                    <TextField.ErrorMessage role="alert">{noteLimitMessage()}</TextField.ErrorMessage>
                  </Show>
                </TextField.Root>
                <Button
                  type="submit"
                  variant="outline"
                  size="sm"
                  tone="neutral"
                  data-ui="global-memory-note-add"
                  disabled={!noteDraft().valid}
                  aria-disabled={addingGlobalNote() || undefined}
                  aria-busy={addingGlobalNote() || undefined}
                >
                  <Icon name="plus" />
                  {t(addingGlobalNote() ? "memory.global_note_adding" : "memory.global_note_add")}
                </Button>
              </form>
              <Show when={globalNoteError()}>
                {(cause) => (
                  <Feedback tone="error" details={formatErrorDetails(cause())}>
                    {noteErrorMessage(cause())}
                  </Feedback>
                )}
              </Show>
              <Show when={value().notes.length > 0}>
                <div
                  ref={(element) => {
                    noteListRef = element
                  }}
                  class="memory-global-note-list"
                >
                  <For each={value().notes}>
                    {(note) => (
                      <div class="memory-global-note-row" data-note-id={note.id}>
                        <span class="memory-global-note-text">{note.content}</span>
                        <ArmedConfirmButton
                          type="button"
                          variant="outline"
                          size="icon"
                          tone="danger"
                          data-chrome="icon-action"
                          data-ui="delete-global-note"
                          label={t("memory.delete_button_title", { title: preferenceNoteExcerpt(note.content) })}
                          armedDescription={t("memory.delete_confirm", { title: preferenceNoteExcerpt(note.content) })}
                          disabled={deletingGlobalNotes().has(note.id)}
                          onConfirm={() => void handleDeleteGlobalNote(note.id)}
                          confirmChildren={<Icon name="check" size="compact" />}
                        >
                          <Icon name="delete" />
                        </ArmedConfirmButton>
                      </div>
                    )}
                  </For>
                </div>
              </Show>
            </div>
          </>
        )}
      </Show>
    </SettingsGroup>
  )
}
