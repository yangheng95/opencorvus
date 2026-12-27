import { Feedback } from "../../ui/Feedback"
import { For, Show } from "solid-js"
import { GLOBAL_USER_MEMORY_NOTE_MAX_LENGTH } from "@opencorvus-ai/transport-protocol"
import { preferenceNoteExcerpt } from "../../../utils/global-preference"
import { captureApiAuthority } from "../../../services/api"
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
import { createGlobalMemoryDocument, createGlobalPreferencesController } from "./global-preferences-controller"

export { createGlobalMemoryDocument }

export function GlobalPreferencesSection(props: {
  memory: ReturnType<typeof createGlobalMemoryDocument>
  number: (value: number) => string
}) {
  const controller = createGlobalPreferencesController(props)
  const {
    globalState, refreshGlobal, globalValue, number, organizingGlobal, globalOrganizeError,
    editingGlobal, globalEditInitial, globalEditDraft, setGlobalEditDraft, globalEditBaseRevision,
    savingGlobalEdit, globalEditError, setGlobalEditError, globalEditDirty, clearingGlobalEdit,
    displayedTokenCount, draftOverBudget, globalNoteDraft, setGlobalNoteDraft, noteDraft, noteLimitMessage,
    noteErrorMessage, addingGlobalNote, globalNoteError, setGlobalNoteError, deletingGlobalNotes, globalFailure,
    handleOrganizeGlobal, beginEditGlobal, collapseEditGlobal, cancelEditGlobal, handleSaveGlobalEdit,
    handleAddGlobalNote, handleDeleteGlobalNote, setRetainedGlobalEdit, setRetainedGlobalNote,
    parseCapacityExceeded,
  } = controller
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
                controller.editGlobalButtonRef = element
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
                  controller.editGlobalFormRef = element
                }}
                class="memory-global-editor"
                onKeyDown={(event) => handleInlineFormEscape(event, collapseEditGlobal, savingGlobalEdit())}
                onSubmit={(event) => void handleSaveGlobalEdit(event)}
              >
                <TextField.Root>
                  <AutoGrowTextarea
                    ref={(element) => {
                      controller.editGlobalTextareaRef = element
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
                <Show when={globalEditDirty() && globalEditBaseRevision() !== value().revision}>
                  <Feedback tone="warning">
                    {t("rsi.draft.conflict")} {t("memory.project_revision", { value: number(globalEditBaseRevision()) })}
                    {" → "}{number(value().revision)}
                  </Feedback>
                </Show>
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
                  controller.noteFormRef = element
                }}
                class="memory-global-note-form"
                onSubmit={(event) => void handleAddGlobalNote(event)}
              >
                <TextField.Root size="sm" invalid={noteDraft().overLimit}>
                  <TextField.Input
                    ref={(element) => {
                      controller.noteInputRef = element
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
                    controller.noteListRef = element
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
