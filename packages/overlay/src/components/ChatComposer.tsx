import { draftPersistenceError, reportDraftFailure, retryDraftPersistence } from "../services/composer-draft"
import { batch, createEffect, createMemo, For, on, Show } from "solid-js"
import { t } from "../utils/i18n"
import { formatErrorDetails } from "../services/diagnostics"
import { canAcceptComposerAttachment } from "../services/composer-attachment-acceptance"
import { fileEditorReserved } from "../services/file-workbench"
import { visibleComposerReferences } from "@opencorvus-ai/transport-protocol"
import { Icon } from "./ui/Icon"
import { AutoGrowTextarea } from "./ui/AutoGrowTextarea"
import { Feedback } from "./ui/Feedback"
import { Button } from "./ui/Button"
import { FilePart } from "./FilePart"
import { ComposerAttachmentName, ComposerAttachmentPreview } from "./ComposerAttachmentPreview"
import { FloatingStatusHud } from "./FloatingStatusHud"
import { QueueDock } from "./QueueDock"
import { busyEnterBehavior } from "../store/session-inbox"
import { appStore } from "../store/app"
import {
  clearComposerSelectionWriteIssue,
  composerSelectionWriteIssue,
  refreshActiveComposerModelFromSession,
  retryComposerSelectionWrite,
} from "../services/composer-model"
import { clearComposerStopIssue, composerStopIssue } from "../services/chat"
import { composerMentionDirectiveRanges, ComposerMentionDirectiveError } from "../services/composer-mention"
import { ComposerCommandError, slashOptionRunsOnEnter } from "../services/composer-command"
import { hasMoreExpertSquads } from "../services/composer-expert-squad-catalog"
import { ComposerMentionMenu } from "./ComposerMentionMenu"
import { ComposerCommandMenu } from "./ComposerCommandMenu"
import { COMPOSER_FILE_ATTACHMENT_LIMIT, COMPOSER_FOLDER_ATTACHMENT_LIMIT } from "@opencorvus-ai/transport-protocol"
import { composerQuotation, setComposerQuotation } from "../services/composer-draft"
import { QuotationChip } from "./QuotationChip"
import {
  canRetrySecurityWrite,
  clearPermissionModeWriteIssue,
  permissionModeWriteIssue,
  retryPermissionModeWrite,
} from "../services/permission-mode"
import { createChatComposerController } from "./ChatComposer.controller"
import { ChatComposerToolbar } from "./ChatComposer.toolbar"
import { type ChatComposerProps } from "./ChatComposer.contract"

export type {
  ComposerStopAction,
  ChatComposerProps,
} from "./ChatComposer.contract"

export function ChatComposer(props: ChatComposerProps) {
  const controller = createChatComposerController(props)
  const {
    composer: {
      busy, parkedEditPending, busyQueueModeActive, composerEnabled, text, attachments, attachmentDisplayLabel, attachmentParts,
      dragover, setFocused, setCaretPosition, setHighlightedMentionKey, submissionError, setSubmissionError,
      uploadingCount, attachmentCounts, mentionCatalog,
      activeSquadMentionQuery, squadMentionLoading, activeMentionOptions, mentionMenuOpen, selectedMentionOption,
      slashMenuOpen, activeSlashQuery, activeSlashOptions, selectedSlashOption, slashCatalogLoading, slashCatalogError,
      setHighlightedSlashKey,
      mentionPresentation, hasMentionPresentation, setComposing, prediction,
    },
    attachments: {
      showLargeRequestWarning, syncMentionPresentationScroll,
      writeDraftText, resetMentionInteraction, resetSlashInteraction, retrySlashCommands,
      updateCaretFromTextarea, selectMentionOption, selectSlashOption, removeAttachment,
    },
    submission: {
      submitErrorMessage, handleSubmit, handleKeyDown, handleDragOver, handleDragLeave, handleDrop, handlePaste,
      textareaResizeBounds, currentTextareaResizeHeight, handleResizePointerDown, handleResizePointerMove,
      handleResizePointerEnd, handleResizeKeyDown, uninstalledSquadIDs, removeUninstalledSquads,
    },
    refs,
  } = controller
  let focusSnapshotBeforeDisable: { start: number | null; end: number | null } | undefined
  createEffect(
    on(
      () => !composerEnabled() || fileEditorReserved(),
      (isDisabled, wasDisabled) => {
        const el = refs.textareaRef
        if (!el) return
        if (isDisabled && wasDisabled === false) {
          if (document.activeElement === el) {
            focusSnapshotBeforeDisable = { start: el.selectionStart, end: el.selectionEnd }
          }
          return
        }
        if (!isDisabled && wasDisabled === true && focusSnapshotBeforeDisable) {
          const snapshot = focusSnapshotBeforeDisable
          focusSnapshotBeforeDisable = undefined
          queueMicrotask(() => {
            const current = refs.textareaRef
            if (!current || !current.isConnected || current.disabled) return
            const active = document.activeElement
            if (active && active !== document.body && active !== document.documentElement && active !== current) return
            if (current.closest('[inert], [hidden], [aria-hidden="true"]')) return
            current.focus({ preventScroll: true })
            if (snapshot.start !== null && snapshot.end !== null) {
              const limit = current.value.length
              current.setSelectionRange(Math.min(snapshot.start, limit), Math.min(snapshot.end, limit))
            }
          })
        }
      },
    ),
  )
  const draftLaunchReferences = createMemo(() => visibleComposerReferences(text()))

  return (
    <div class="chat-composer-stack">
      <Show when={appStore.composerModelIssue}>
        {(issue) => (
          <Feedback
            tone="warning"
            title={t("chat.model_config_failed_title")}
            details={formatErrorDetails(issue().error)}
            actions={
              <Button
                type="button"
                variant="ghost"
                size="sm"
                tone="neutral"
                aria-disabled={issue().retrying || undefined}
                aria-busy={issue().retrying || undefined}
                onClick={() => {
                  if (!issue().retrying) void refreshActiveComposerModelFromSession()
                }}
              >
                {t(issue().retrying ? "common.retrying" : "common.retry")}
              </Button>
            }
          >
            {t("chat.model_config_failed_inline")}
          </Feedback>
        )}
      </Show>
      <Show when={composerSelectionWriteIssue()}>
        {(issue) => (
          <Feedback
            tone="error"
            data-ui="composer-model-write-error"
            title={t(issue().kind === "variant" ? "reasoning.label" : "chat.run_control_save_failed")}
            details={
              issue().attemptedValue
                ? `${issue().attemptedValue}\n\n${formatErrorDetails(issue().error)}`
                : formatErrorDetails(issue().error)
            }
            actions={
              <>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  tone="neutral"
                  data-ui="composer-model-write-error-retry"
                  aria-disabled={issue().retrying || undefined}
                  aria-busy={issue().retrying || undefined}
                  onClick={() => {
                    if (!issue().retrying) void retryComposerSelectionWrite(issue())
                  }}
                >
                  {t(issue().retrying ? "common.retrying" : "common.retry")}
                </Button>
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  tone="neutral"
                  data-ui="composer-model-write-error-dismiss"
                  onClick={() => clearComposerSelectionWriteIssue(issue())}
                >
                  {t("common.dismiss")}
                </Button>
              </>
            }
          >
            {t("chat.run_control_save_failed_inline")}
          </Feedback>
        )}
      </Show>
      <Show when={composerStopIssue()}>
        {(issue) => (
          <Feedback
            tone="error"
            data-ui="composer-stop-error"
            title={t(
              issue().scope === "mission"
                ? "chat.stop_mission"
                : issue().scope === "task"
                  ? "chat.stop_task"
                  : "chat.stop_conversation",
            )}
            details={formatErrorDetails(issue().cause)}
            actions={
              <>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  tone="neutral"
                  data-ui="composer-stop-error-retry"
                  aria-disabled={issue().retrying || undefined}
                  aria-busy={issue().retrying || undefined}
                  onClick={() => {
                    if (!issue().retrying) issue().retry()
                  }}
                >
                  {t(issue().retrying ? "common.retrying" : "common.retry")}
                </Button>
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  tone="neutral"
                  data-ui="composer-stop-error-dismiss"
                  onClick={() => clearComposerStopIssue(issue().scopeKey)}
                >
                  {t("common.dismiss")}
                </Button>
              </>
            }
          >
            {t("chat.stop_unconfirmed")}
          </Feedback>
        )}
      </Show>
      <Show when={composerQuotation(props.draftKey)}>
        {(quote) => (
          <QuotationChip
            quotation={quote()}
            onRemove={() => {
              if (fileEditorReserved()) return
              setComposerQuotation(props.draftKey, undefined)
              if (refs.textareaRef?.isConnected && !refs.textareaRef.disabled && refs.textareaRef.getClientRects().length &&
                !refs.textareaRef.closest('[inert], [hidden], [aria-hidden="true"]')) refs.textareaRef.focus({ preventScroll: true })
            }}
          />
        )}
      </Show>
      <Show when={draftPersistenceError()}>
        {failure => (
          <Feedback tone="warning" details={formatErrorDetails(failure().cause)}
            actions={<Button type="button" variant="outline" size="sm" tone="neutral"
              onClick={() => void retryDraftPersistence().catch(reportDraftFailure)}>{t("common.retry")}</Button>}>
            {t("chat.draft_storage_failed")}
          </Feedback>
        )}
      </Show>
      <Show when={permissionModeWriteIssue()}>
        {(issue) => {
          const restorePermissionFocus = (origin: HTMLButtonElement) => {
            if (document.activeElement !== origin) return
            queueMicrotask(() => {
              const control =
                origin.closest(".chat-composer-stack")?.querySelector<HTMLElement>('[data-ui="composer-permission-control"]:not([disabled])') ??
                document.querySelector<HTMLElement>('[data-ui="composer-permission-control"]:not([disabled])') ??
                refs.textareaRef
              if (control?.isConnected && control.getClientRects().length > 0) {
                control.focus({ preventScroll: true })
              }
            })
          }
          return (
            <Feedback
              tone={issue().message === "permissions.security.save_failed" ? "error" : "warning"}
              data-ui="composer-permission-error"
              title={t("permissions.title")}
              details={formatErrorDetails(issue().cause)}
              actions={
                <>
                  <Show when={canRetrySecurityWrite(issue())}>
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      tone="neutral"
                      data-ui="composer-permission-error-retry"
                      onClick={(event) => {
                        const origin = event.currentTarget
                        retryPermissionModeWrite(issue())
                        restorePermissionFocus(origin)
                      }}
                    >
                      {t("common.retry")}
                    </Button>
                  </Show>
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    tone="neutral"
                    data-ui="composer-permission-error-dismiss"
                    onClick={(event) => {
                      const origin = event.currentTarget
                      clearPermissionModeWriteIssue(issue())
                      restorePermissionFocus(origin)
                    }}
                  >
                    {t("common.dismiss")}
                  </Button>
                </>
              }
            >
              {t(issue().message)}
            </Feedback>
          )
        }}
      </Show>
      <Show when={submissionError()}>
        {(failure) => (
          <Feedback
            tone={failure().outcome === "preparation_failed" ? "error" : "warning"}
            title={t(
              failure().cause instanceof ComposerCommandError
                ? "chat.command.error_title"
                : failure().outcome === "accepted"
                  ? "chat.send_accepted_title"
                  : failure().outcome === "receipt_unconfirmed"
                    ? "chat.send_unconfirmed_title"
                    : "chat.send_failed_title",
            )}
            details={
              failure().cause instanceof ComposerMentionDirectiveError ||
              failure().cause instanceof ComposerCommandError
                ? undefined
                : submitErrorMessage(failure().cause)
            }
            actions={
              <Button
                type="button"
                variant="ghost"
                size="sm"
                tone="neutral"
                onClick={(event) => {
                  const trigger = event.currentTarget
                  const hadFocus = document.activeElement === trigger || trigger.contains(document.activeElement)
                  setSubmissionError(undefined)
                  if (!hadFocus) return
                  window.requestAnimationFrame(() => {
                    const active = document.activeElement
                    if (active && active !== document.body && active !== document.documentElement && active.isConnected) return
                    const textarea = document.querySelector<HTMLTextAreaElement>("#chatTextarea:not(:disabled)")
                    if (textarea?.isConnected && textarea.getClientRects().length > 0) {
                      textarea.focus({ preventScroll: true })
                      return
                    }
                    const fallback = document.querySelector<HTMLElement>(
                      "#solidChatComposer button:not(:disabled), #chatMessagePane .conversation-read-retry:not(:disabled)",
                    )
                    if (fallback?.isConnected && fallback.getClientRects().length > 0) {
                      fallback.focus({ preventScroll: true })
                    }
                  })
                }}
              >
                {t("common.dismiss")}
              </Button>
            }
          >
            {failure().cause instanceof ComposerMentionDirectiveError ||
            failure().cause instanceof ComposerCommandError
              ? submitErrorMessage(failure().cause)
              : t(
                  failure().outcome === "accepted"
                    ? "chat.send_accepted_inline"
                    : failure().outcome === "receipt_unconfirmed"
                      ? "chat.send_unconfirmed_inline"
                      : "chat.send_failed_inline",
                )}
          </Feedback>
        )}
      </Show>
      {/* Attachments strip */}
      <Show when={attachments().length > 0}>
        <div class="chat-attachments" id="chatAttachments">
          <For each={attachments()}>
            {(att, index) => (
              <div
                class="chat-attachment-item"
                role="group"
                title={attachmentDisplayLabel(att, index())}
                aria-label={attachmentDisplayLabel(att, index())}
              >
                <Show
                  when={att.kind === "file" && !att.mime.startsWith("image/")}
                  fallback={
                    <>
                      <Show
                        when={att.kind === "folder"}
                        fallback={
                          <FilePart
                            part={attachmentParts()[index()]!}
                            imageGroup={attachmentParts()}
                            presentation="composer-thumbnail"
                            displayLabel={attachmentDisplayLabel(att, index())}
                          />
                        }
                      >
                        <span class="chat-attachment-icon">
                          <Icon name="folder-open" size="medium" />
                        </span>
                      </Show>
                      <ComposerAttachmentName displayLabel={attachmentDisplayLabel(att, index())} siblings={attachments()} />
                    </>
                  }
                >
                  <ComposerAttachmentPreview attachment={att} displayLabel={attachmentDisplayLabel(att, index())} siblings={attachments()} />
                </Show>
                <Button
                  variant="ghost"
                  size="icon"
                  tone="neutral"
                  type="button"
                  data-ui="chat-attachment-remove"
                  data-chrome="icon-action"
                  disabled={!canAcceptComposerAttachment()}
                  aria-label={t("chat.attachment.remove", { name: attachmentDisplayLabel(att, index()) })}
                  onClick={(event) => {
                    if (!canAcceptComposerAttachment()) return
                    removeAttachment(index(), event.currentTarget)
                  }}
                >
                  <Icon name="close" size="compact" />
                </Button>
              </div>
            )}
          </For>
        </div>
      </Show>
      <Show when={uploadingCount() > 0 || attachmentCounts().files > 0 || attachmentCounts().folders > 0}>
        <div class="composer-attachment-loader-count" role="status" aria-live="polite">
          <Show
            when={uploadingCount() > 0}
            fallback={t("chat.attachment_loader.count", {
              files: attachmentCounts().files,
              fileLimit: COMPOSER_FILE_ATTACHMENT_LIMIT,
              folders: attachmentCounts().folders,
              folderLimit: COMPOSER_FOLDER_ATTACHMENT_LIMIT,
            })}
          >
            {t("chat.attachment_loader.uploading", { count: uploadingCount() })}
          </Show>
        </div>
      </Show>

      <Show when={uninstalledSquadIDs().length > 0}>
        <Feedback
          tone="warning"
          data-ui="composer-uninstalled-squad-warning"
          actions={
            <Button
              type="button"
              variant="outline"
              size="mini"
              tone="neutral"
              data-ui="composer-remove-uninstalled-squad"
              onClick={removeUninstalledSquads}
            >
              {t("chat.references.remove_uninstalled")}
            </Button>
          }
        >
          {t("chat.references.uninstalled_draft_warning", { ids: uninstalledSquadIDs().join(", ") })}
        </Feedback>
      </Show>

      <Show when={props.sessionInbox}>
        {(inbox) => (
          <QueueDock
            sessionID={inbox().sessionID}
            directory={inbox().directory}
            busy={busy()}
            parkedEditPending={parkedEditPending()}
            disabled={!composerEnabled()}
          />
        )}
      </Show>

      <form
        ref={refs.formRef}
        id={props.formID ?? "chatForm"}
        class="chat-input"
        data-dragover={dragover() ? "true" : undefined}
        onSubmit={handleSubmit}
        onDragOver={handleDragOver}
        onDragLeave={handleDragLeave}
        onDrop={handleDrop}
      >
        <Show when={composerEnabled() && !fileEditorReserved()}>
          <div
            class="chat-resize-handle"
            role="separator"
            aria-orientation="horizontal"
            aria-controls={props.textareaID ?? "chatTextarea"}
            aria-label={t("chat.resize_handle")}
            aria-valuemin={Math.round(textareaResizeBounds().min)}
            aria-valuemax={Math.round(textareaResizeBounds().max)}
            aria-valuenow={currentTextareaResizeHeight()}
            tabIndex={0}
            title={t("chat.resize_handle")}
            onPointerDown={handleResizePointerDown}
            onPointerMove={handleResizePointerMove}
            onPointerUp={handleResizePointerEnd}
            onPointerCancel={handleResizePointerEnd}
            onKeyDown={handleResizeKeyDown}
          />
        </Show>

        {/* Compose row: textarea only; all actions live in the bottom toolbar. */}
        <div class="chat-compose-row">
          <div
            class="chat-textarea-wrap"
            data-prediction={prediction.text() ? "true" : undefined}
            data-has-mention={hasMentionPresentation() ? "true" : undefined}
            title={t("chat.tip")}
          >
            <Show when={hasMentionPresentation()}>
              <div
                ref={refs.mentionPresentationRef}
                class="chat-mention-presentation"
                data-ui="chat-mention-presentation"
                aria-hidden="true"
              >
                <For each={mentionPresentation()}>
                  {(segment) => (
                    <Show when={segment.kind} fallback={segment.text}>
                      {(kind) => (
                        <span class="chat-mention-pill" data-mention-kind={kind()}>
                          {segment.text}
                        </span>
                      )}
                    </Show>
                  )}
                </For>
              </div>
            </Show>
            <Show when={prediction.text()}>
              {(value) => (
                <div class="chat-prediction" id="composer-prediction" aria-live="polite">
                  {value()} <kbd aria-hidden="true">Tab</kbd>
                  <span class="chat-prediction-hint">{t("chat.prediction_hint")}</span>
                </div>
              )}
            </Show>
            <AutoGrowTextarea
              surface="composer"
              ref={(el) => {
                refs.textareaRef = el
              }}
              id={props.textareaID ?? "chatTextarea"}
              class="chat-textarea"
              rows={1}
              disabled={!composerEnabled() || fileEditorReserved()}
              placeholder={
                prediction.text() ? "" : props.availability === "submitting"
                  ? t("chat.placeholder_submitting")
                  : composerEnabled()
                    ? busyQueueModeActive()
                      ? t(
                          busyEnterBehavior() === "steer"
                            ? "chat.placeholder_busy_steer"
                            : "chat.placeholder_busy_queue",
                        )
                      : props.placeholder?.trim() || t("chat.placeholder")
                    : props.unavailableReason ?? t("chat.placeholder_disabled")
              }
              aria-label={props.placeholder?.trim() || t("chat.placeholder")}
              value={text()}
              data-ui={props.textareaDataUI}
              aria-autocomplete={prediction.text() ? "inline" : "list"}
              aria-describedby={prediction.text() ? "composer-prediction" : undefined}
              aria-controls={
                slashMenuOpen() && activeSlashOptions().length > 0
                  ? "composerSlashListbox"
                  : mentionMenuOpen() && activeMentionOptions().length > 0
                    ? "composerMentionListbox"
                    : undefined
              }
              aria-activedescendant={
                slashMenuOpen() && selectedSlashOption()
                  ? `composerSlashOption-${encodeURIComponent(selectedSlashOption()!.key)}`
                  : mentionMenuOpen() && selectedMentionOption()
                    ? `composerMentionOption-${encodeURIComponent(selectedMentionOption()!.key)}`
                    : undefined
              }
              aria-expanded={slashMenuOpen() || mentionMenuOpen() ? "true" : "false"}
              onCompositionStart={() => {
                prediction.dismiss()
                setComposing(true)
              }}
              onCompositionEnd={() => setComposing(false)}
              onInput={(e) => {
                // Removing the preview changes the placeholder. AutoGrowTextarea must
                // see the new draft in that same update or it restores the old value.
                const { value, selectionStart } = e.currentTarget
                batch(() => {
                  prediction.dismiss()
                  writeDraftText(value)
                  setCaretPosition(selectionStart ?? value.length)
                  resetMentionInteraction()
                  resetSlashInteraction()
                })
              }}
              onScroll={syncMentionPresentationScroll}
              onFocus={() => {
                setFocused(true)
                updateCaretFromTextarea()
              }}
              onBlur={() => setFocused(false)}
              onKeyDown={handleKeyDown}
              onKeyUp={updateCaretFromTextarea}
              onClick={updateCaretFromTextarea}
              onSelect={updateCaretFromTextarea}
              onPaste={handlePaste}
            />
            <Show when={slashMenuOpen()}>
              <ComposerCommandMenu
                options={activeSlashOptions()}
                selectedKey={selectedSlashOption()?.key ?? ""}
                enterRunsSelected={slashOptionRunsOnEnter(selectedSlashOption(), activeSlashQuery())}
                loading={slashCatalogLoading()}
                error={slashCatalogError()}
                onRetry={retrySlashCommands}
                onHighlight={(option) => setHighlightedSlashKey(option.key)}
                onSelect={selectSlashOption}
              />
            </Show>
            <Show when={mentionMenuOpen()}>
              <ComposerMentionMenu
                categories={mentionCatalog().categories}
                options={activeMentionOptions()}
                catalogCount={
                  mentionCatalog().skills.length +
                  mentionCatalog().missionSkills.length +
                  mentionCatalog().squads.length
                }
                selectedKey={selectedMentionOption()?.key ?? ""}
                error={props.referenceCatalogError}
                loading={squadMentionLoading()}
                loadingMoreExpertSquads={props.expertSquadSearch.loadingMoreExpertSquads}
                loadMoreExpertSquads={props.onExpertSquadQuery && activeSquadMentionQuery() &&
                  hasMoreExpertSquads(props.expertSquadSearch, activeSquadMentionQuery()!.query)
                  ? () => props.onExpertSquadQuery?.(
                    props.expertSquadSearch.query, draftLaunchReferences().expertSquadIDs, props.expertSquadSearch.nextCursor,
                  ) : undefined}
                onRetry={props.onReferenceCatalogRetry ? () => props.onReferenceCatalogRetry?.(
                  activeSquadMentionQuery()?.query ?? "",
                  composerMentionDirectiveRanges(text())
                    .filter((directive) => directive.kind === "squad")
                    .map((directive) => directive.value),
                ) : undefined}
                onHighlight={(option) => setHighlightedMentionKey(option.key)}
                onSelect={selectMentionOption}
              />
            </Show>
          </div>
        </div>

        <Show when={showLargeRequestWarning()}>
          <div class="chat-input-warning" role="status" aria-live="polite">
            <Icon name="info-circle" />
            <span>{t("chat.large_input_warning")}</span>
          </div>
        </Show>

        <ChatComposerToolbar composerProps={props} controller={controller} draftLaunchReferences={draftLaunchReferences} />
      </form>
      <FloatingStatusHud variant="composer" goalHud={props.goalHud} />
    </div>
  )
}
