import { Feedback } from "../../ui/Feedback"
import { createEffect, createMemo, createSignal, For, onCleanup, Show } from "solid-js"
import { captureApiAuthority, isApiAuthorityCurrent } from "../../../services/api"
import {
  addGlobalUserMemoryNote, deleteGlobalUserMemoryNote, fetchGlobalUserMemory, isGlobalMemoryDraftDirty,
  latestGlobalMemory, organizeGlobalUserMemory, updateGlobalUserMemory, type GlobalUserMemoryDocument,
} from "../../../services/project-memory"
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
  const [globalNoteDraft, setGlobalNoteDraft] = createSignal("")
  const [addingGlobalNote, setAddingGlobalNote] = createSignal(false)
  const [globalNoteError, setGlobalNoteError] = createSignal<unknown>()
  const [deletingGlobalNotes, setDeletingGlobalNotes] = createSignal<ReadonlySet<string>>(new Set())
  let disposed = false
  let editGlobalButtonRef: HTMLButtonElement | undefined
  let editGlobalFormRef: HTMLFormElement | undefined
  let editGlobalTextareaRef: HTMLTextAreaElement | undefined
  onCleanup(() => {
    disposed = true
  })

  const globalFailure = createMemo(() => {
    const state = globalState()
    return state.status === "error" || state.status === "retrying" ? state : undefined
  })

  createEffect(() => {
    captureApiAuthority()
    setGlobalState({ status: "loading" })
    setGlobalEditInitial("")
    setGlobalEditDraft("")
    setGlobalEditBaseRevision(0)
    setGlobalNoteDraft("")
    setEditingGlobal(false)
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
    setGlobalEditError(undefined)
    setGlobalEditInitial(doc.content)
    setGlobalEditDraft(doc.content)
    setGlobalEditBaseRevision(doc.revision)
    setEditingGlobal(true)
    queueMicrotask(() => {
      if (disposed || !isApiAuthorityCurrent(authority) || !editingGlobal() || !editGlobalTextareaRef?.isConnected) return
      if (document.activeElement === document.body || !editGlobalFormRef?.contains(document.activeElement)) {
        editGlobalTextareaRef.focus({ preventScroll: true })
      }
    })
  }

  function cancelEditGlobal() {
    if (disposed || savingGlobalEdit()) return
    const restoreFocus = Boolean(editGlobalFormRef?.contains(document.activeElement))
    setGlobalEditError(undefined)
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
    setSavingGlobalEdit(true)
    setGlobalEditError(undefined)
    try {
      const response = await updateGlobalUserMemory(globalEditDraft(), globalEditBaseRevision(), { authority })
      if (!owns()) return
      const restoreFocus = Boolean(editGlobalFormRef?.contains(document.activeElement))
      publishGlobal(response.document)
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
    const content = globalNoteDraft().trim()
    if (disposed || !content || addingGlobalNote()) return
    const authority = captureApiAuthority()
    const owns = () => !disposed && isApiAuthorityCurrent(authority)
    setAddingGlobalNote(true)
    setGlobalNoteError(undefined)
    try {
      const response = await addGlobalUserMemoryNote(content, { authority })
      if (!owns()) return
      if (globalNoteDraft().trim() === content) setGlobalNoteDraft("")
      publishGlobal(response.document)
    } catch (cause) {
      if (owns()) setGlobalNoteError(cause)
    } finally {
      if (owns()) setAddingGlobalNote(false)
    }
  }

  async function handleDeleteGlobalNote(noteID: string) {
    if (disposed || deletingGlobalNotes().has(noteID)) return
    const authority = captureApiAuthority()
    const owns = () => !disposed && isApiAuthorityCurrent(authority)
    setDeletingGlobalNotes((prev) => new Set([...prev, noteID]))
    try {
      const response = await deleteGlobalUserMemoryNote(noteID, { authority })
      if (!owns()) return
      publishGlobal(response.document)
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
            <Show when={value().content || value().revision > 0}>
              <div class="memory-project-meta">
                <span>{t("memory.project_revision", { value: number(value().revision) })}</span>
                <span>
                  {value().tokenLimit
                    ? t("memory.global_tokens_budget", {
                        used: number(value().tokenCount),
                        limit: number(value().tokenLimit!),
                      })
                    : tc("memory.project_tokens", value().tokenCount, { value: number(value().tokenCount) })}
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
                onKeyDown={(event) => handleInlineFormEscape(event, cancelEditGlobal, savingGlobalEdit())}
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
                      setGlobalEditDraft(event.currentTarget.value)
                      if (globalEditError() !== undefined) setGlobalEditError(undefined)
                    }}
                  />
                </TextField.Root>
                <Show when={globalEditError()}>
                  {(cause) => (
                    <Feedback tone="error" details={formatErrorDetails(cause())}>
                      {t("memory.global_edit_failed")}
                    </Feedback>
                  )}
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
                    tone="accent"
                    data-ui="global-memory-edit-save"
                    disabled={!globalEditDirty()}
                    aria-disabled={savingGlobalEdit() || undefined}
                    aria-busy={savingGlobalEdit() || undefined}
                  >
                    <Icon name="check" />
                    {t(savingGlobalEdit() ? "memory.global_edit_saving" : "memory.global_edit_save")}
                  </Button>
                </div>
              </form>
            </Show>
            <div class="memory-global-notes-block">
              <p class="memory-global-notes-title">{t("memory.global_notes_heading")}</p>
              <form class="memory-global-note-form" onSubmit={(event) => void handleAddGlobalNote(event)}>
                <TextField.Root size="sm">
                  <TextField.Input
                    type="text"
                    autocomplete="off"
                    value={globalNoteDraft()}
                    placeholder={t("memory.global_note_placeholder")}
                    aria-label={t("memory.global_note_placeholder")}
                    data-ui="global-memory-note-input"
                    disabled={addingGlobalNote()}
                    onKeyDown={(event) => {
                      if (guardNativeFormEnter(event)) return
                      if (globalNoteDraft().length > 0 || addingGlobalNote()) {
                        handleInlineFormEscape(
                          event,
                          () => {
                            setGlobalNoteDraft("")
                            setGlobalNoteError(undefined)
                          },
                          addingGlobalNote(),
                        )
                      }
                    }}
                    onInput={(event) => {
                      setGlobalNoteDraft(event.currentTarget.value)
                      if (globalNoteError() !== undefined) setGlobalNoteError(undefined)
                    }}
                  />
                </TextField.Root>
                <Button
                  type="submit"
                  variant="outline"
                  size="sm"
                  tone="neutral"
                  data-ui="global-memory-note-add"
                  disabled={!globalNoteDraft().trim()}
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
                    {t("memory.global_note_failed")}
                  </Feedback>
                )}
              </Show>
              <Show when={value().notes.length > 0}>
                <div class="memory-global-note-list">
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
                          label={t("memory.delete_button_title", { title: note.content })}
                          armedDescription={t("memory.delete_confirm", { title: note.content })}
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
