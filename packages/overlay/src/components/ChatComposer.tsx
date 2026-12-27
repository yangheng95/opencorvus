import { draftPersistenceError, reportDraftFailure, retryDraftPersistence } from "../services/composer-draft"
import { batch, createEffect, createMemo, createSignal, For, on, Show } from "solid-js"
import { DropdownMenu } from "./ui/DropdownMenu"
import { Popover } from "./ui/Popover"
import { Tooltip } from "./ui/Tooltip"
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
import { ComposerModelSelector } from "./ComposerModelSelector"
import { ComposerReasoningSelector } from "./ComposerReasoningSelector"
import { ComposerPermissionControl } from "./ComposerPermissionControl"
import { ComposerAttachmentName, ComposerAttachmentPreview } from "./ComposerAttachmentPreview"
import { FloatingStatusHud } from "./FloatingStatusHud"
import { QueueDock } from "./QueueDock"
import { busyEnterBehavior } from "../store/session-inbox"
import { appStore } from "../store/app"
import { refreshActiveComposerModelFromSession } from "../services/composer-model"
import { composerMentionDirectiveRanges, ComposerMentionDirectiveError } from "../services/composer-mention"
import { ComposerCommandError } from "../services/composer-command"
import { hasMoreExpertSquads } from "../services/composer-expert-squad-catalog"
import { ComposerMentionMenu } from "./ComposerMentionMenu"
import { ComposerCommandMenu } from "./ComposerCommandMenu"
import { ComposerReferenceSelector } from "./ComposerReferenceSelector"
import { COMPOSER_FILE_ATTACHMENT_LIMIT, COMPOSER_FOLDER_ATTACHMENT_LIMIT } from "@opencorvus-ai/transport-protocol"
import { composerQuotation, setComposerQuotation } from "../services/composer-draft"
import { QuotationChip } from "./QuotationChip"
import { createChatComposerController, type ChatComposerController } from "./ChatComposer.controller"
import { ComposerAttachmentLoaders } from "./ChatComposer.loaders"
import { type ChatComposerProps } from "./ChatComposer.contract"

export type {
  ComposerStopAction,
  ChatComposerProps,
} from "./ChatComposer.contract"

export function ChatComposer(props: ChatComposerProps) {
  const {
    composer: {
      busy, parkedEditPending, busyQueueModeActive, composerEnabled, toolbarLayout, overflowOpen, setOverflowOpen,
      launchModes, references, permissions, models, reasoning, text, attachments, attachmentDisplayLabel, attachmentParts,
      dragover, setFocused, setCaretPosition, setHighlightedMentionKey, submissionError, setSubmissionError,
      uploadingCount, attachmentCounts, savingRunControl, parallelismFailure, runControlState, mentionCatalog,
      activeSquadMentionQuery, squadMentionLoading, activeMentionOptions, mentionMenuOpen, selectedMentionOption,
      slashMenuOpen, activeSlashOptions, selectedSlashOption, slashCatalogLoading, slashCatalogError,
      setHighlightedSlashKey,
      mentionPresentation, hasMentionPresentation, setComposing, prediction,
    },
    attachments: {
      setUnattended, setParallelism, showLargeRequestWarning, stopping, syncMentionPresentationScroll,
      writeDraftText, resetMentionInteraction, resetSlashInteraction, retrySlashCommands,
      updateCaretFromTextarea, selectMentionOption, selectSlashOption, removeAttachment,
      pickerTarget, addFiles, addFolder,
    },
    submission: {
      submitErrorMessage, handleSubmit, handleKeyDown, handleDragOver, handleDragLeave, handleDrop, handlePaste,
      textareaResizeBounds, currentTextareaResizeHeight, handleResizePointerDown, handleResizePointerMove,
      handleResizePointerEnd, handleResizeKeyDown, primaryAction, stopMode, stopLabel, stopDescription, sendDisabled,
      sendTitle, sendAriaLabel, sendLabel, launchModeOptions, selectedLaunchMode, activeLaunchModeOption,
      pickLaunchMode, toolbarContextLabel, uninstalledSquadIDs, removeUninstalledSquads,
    },
    refs,
  }: ChatComposerController = createChatComposerController(props)
  const [loaderAnchor, setLoaderAnchor] = createSignal<HTMLElement>()
  const [loaderTrigger, setLoaderTrigger] = createSignal<HTMLButtonElement>()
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
  const activeExpertSquadPackage = () =>
    props.launchContext.origin === "task-request" ? props.activeExpertSquadPackage : null
  const draftLaunchReferences = createMemo(() => visibleComposerReferences(text()))
  const selectedReferenceCount = createMemo(() => {
    const selected = draftLaunchReferences()
    return new Set([
      ...selected.skillNames.map((name) => `skill:${name}`),
      ...selected.missionSkillNames.map((name) => `mission-skill:${name}`),
      ...selected.expertSquadIDs.map((id) => `squad:${id}`),
    ]).size
  })
  const referencesDisabled = () => !props.conversationActive && (!composerEnabled() || busy())
  const renderToolbarOptions = () => (
    <div class="composer-toolbar-options" data-presentation={toolbarLayout() === "overflow" ? "menu" : toolbarLayout()}>
      <Show when={!props.conversationActive}>
        <DropdownMenu.Root
          open={launchModes.open()}
          onOpenChange={launchModes.set}
          placement="top-start"
          gutter={6}
          fitViewport
        >
          <DropdownMenu.Trigger
            as={Button}
            variant="outline"
            size="sm"
            tone="neutral"
            type="button"
            class="composer-launch-mode-trigger"
            data-ui="composer-launch-modes"
            data-selected-mode={selectedLaunchMode()}
            disabled={!composerEnabled() || busy()}
            title={`${activeLaunchModeOption().label} — ${activeLaunchModeOption().description}`}
            aria-label={`${t("chat.composer_mode_aria_label")}: ${activeLaunchModeOption().label}`}
          >
            <Icon name={activeLaunchModeOption().icon} size="compact" />
            <span class="composer-launch-mode-label">{activeLaunchModeOption().label}</span>
            <Icon class="composer-launch-mode-chevron" name="chevron-down" size="compact" aria-hidden="true" />
          </DropdownMenu.Trigger>
          <DropdownMenu.Portal>
            <DropdownMenu.Content class="composer-attachment-menu composer-launch-mode-menu">
              <DropdownMenu.RadioGroup
                value={selectedLaunchMode()}
                onChange={pickLaunchMode}
                aria-label={t("chat.composer_mode_aria_label")}
              >
                <For each={launchModeOptions()}>
                  {(option) => (
                    <DropdownMenu.RadioItem
                      as="button"
                      type="button"
                      class="composer-attachment-menu-item composer-runtime-menu-item composer-permission-menu-item composer-launch-mode-menu-item"
                      data-ui={`composer-mode-${option.value}`}
                      value={option.value}
                      textValue={option.label}
                      title={option.description}
                    >
                      <Icon class="composer-runtime-menu-icon" name={option.icon} size="medium" />
                      <span class="composer-launch-mode-menu-copy">
                        <span class="composer-launch-mode-menu-title">{option.label}</span>
                        <span class="composer-launch-mode-menu-desc">{option.description}</span>
                      </span>
                      <Show when={selectedLaunchMode() === option.value}>
                        <Icon class="composer-permission-check" name="check" size="compact" aria-hidden="true" />
                      </Show>
                    </DropdownMenu.RadioItem>
                  )}
                </For>
              </DropdownMenu.RadioGroup>
            </DropdownMenu.Content>
          </DropdownMenu.Portal>
        </DropdownMenu.Root>
      </Show>
      <ComposerPermissionControl disclosure={permissions} disabled={!composerEnabled()} />
      <ComposerModelSelector disclosure={models} disabled={!composerEnabled()} />
      <ComposerReasoningSelector disclosure={reasoning} disabled={!composerEnabled()} />
    </div>
  )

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
                onClick={() => setSubmissionError(undefined)}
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
      <Show when={canAcceptComposerAttachment() && attachments().length > 0}>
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
                  aria-label={t("chat.attachment.remove", { name: attachmentDisplayLabel(att, index()) })}
                  onClick={(event) => removeAttachment(index(), event.currentTarget)}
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
              title={t("chat.tip")}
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

        {/* Compose meta. The drag/resize tip is now a
         * native title on the textarea — appears only on hover so the row
         * stays clean. */}
        <div ref={refs.toolbarRef} class="chat-compose-meta" data-layout={toolbarLayout()}>
          <div class="chat-compose-meta-left">
            <ComposerAttachmentLoaders
              draftTarget={!busy() && !attachments().length && !text() ? props.draftKey : undefined}
              disabled={!props.conversationActive && !composerEnabled()}
              attachmentsDisabled={!canAcceptComposerAttachment() || uploadingCount() > 0}
              goalDisabled={!composerEnabled()}
              referencesDisabled={referencesDisabled()}
              referencesReadOnly={Boolean(props.conversationActive)}
              referenceCount={selectedReferenceCount()}
              referenceContextLabel={toolbarContextLabel()}
              referenceActivePackageName={activeExpertSquadPackage()?.name}
              anchorRef={setLoaderAnchor}
              triggerRef={setLoaderTrigger}
              parallelism={runControlState().parallelism}
              unattended={runControlState().unattended}
              runControlBusy={savingRunControl() !== null || !runControlState().writable}
              parallelismFailure={parallelismFailure()}
              onFiles={addFiles}
              pickerTarget={pickerTarget}
              onFolder={addFolder}
              onOpenReferences={() => references.openIt()}
              onParallelismChange={setParallelism}
              onUnattendedChange={setUnattended}
              onGoal={props.onGoal}
            />
            <ComposerReferenceSelector
              disclosure={references}
              anchorRef={loaderAnchor}
              returnFocusRef={loaderTrigger}
              text={props.conversationActive ? "" : text()}
              onTextChange={(next) => {
                writeDraftText(next)
                setCaretPosition(next.length)
                queueMicrotask(() => refs.textareaRef?.setSelectionRange(next.length, next.length))
              }}
              skills={props.skills}
              missionSkills={props.missionSkills}
              expertSquads={props.expertSquads}
              expertSquadSearch={props.expertSquadSearch}
              referenceCatalogKey={props.referenceCatalogKey}
              referenceCatalogScopeKey={props.referenceCatalogScopeKey}
              catalogError={props.referenceCatalogError}
              onCatalogRetry={props.onReferenceCatalogRetry}
              onExpertSquadQuery={props.onExpertSquadQuery}
              onInstallMoreExpertSquads={props.onInstallMoreExpertSquads}
              onMarketExpertSquadQuery={props.onMarketExpertSquadQuery}
              onInstallMarketExpertSquad={props.onInstallMarketExpertSquad}
              launchReferences={props.conversationActive ? props.launchContext.references : draftLaunchReferences()}
              readOnly={Boolean(props.conversationActive)}
              activePackage={activeExpertSquadPackage()}
              referenceOrigin={props.launchContext.origin}
              contextLabel={toolbarContextLabel()}
              disabled={referencesDisabled()}
            />
            <Show when={toolbarLayout() === "overflow"} fallback={renderToolbarOptions()}>
              <Popover.Root
                open={overflowOpen()}
                onOpenChange={(open) => {
                  if (!open) {
                    permissions.close()
                    models.close()
                    reasoning.close()
                  }
                  setOverflowOpen(open)
                }}
                placement="top-start"
                gutter={8}
                fitViewport
              >
                <Popover.Trigger
                  as={Button}
                  ref={(element: HTMLButtonElement) => {
                    refs.overflowTrigger = element
                  }}
                  type="button"
                  variant="ghost"
                  size="icon"
                  tone="neutral"
                  class="composer-overflow-trigger"
                  aria-label={t("chat.composer_more_controls")}
                  title={t("chat.composer_more_controls")}
                >
                  <Icon name="more-horizontal" size="medium" />
                </Popover.Trigger>
                <Popover.Portal>
                  <Popover.Content
                    ref={(element) => {
                      refs.overflowContent = element
                    }}
                    class="composer-toolbar-popover"
                    aria-label={t("chat.composer_more_controls")}
                  >
                    <strong class="composer-toolbar-popover-heading">{t("chat.composer_more_controls")}</strong>
                    {renderToolbarOptions()}
                  </Popover.Content>
                </Popover.Portal>
              </Popover.Root>
            </Show>
          </div>
          <div class="chat-compose-meta-right">
            <Show when={busy() && !stopMode()}>
              <Tooltip.Root openDelay={160} placement="top" gutter={8} fitViewport disabled={!stopDescription()}>
                <Tooltip.Trigger
                  as={Button}
                  id={props.stopID ?? "btnTaskInterrupt"}
                  variant="ghost"
                  size="icon"
                  tone="danger"
                  type="button"
                  data-ui="composer-active-stop"
                  data-busy="true"
                  aria-disabled={stopping() || undefined}
                  aria-busy={stopping() || undefined}
                  aria-label={stopLabel()}
                  onClick={(event) => {
                    event.preventDefault()
                    if (!stopping()) props.stopAction?.run()
                  }}
                >
                  <span class="chat-send-icon" aria-hidden="true">
                    <Icon name="stop" size="medium" />
                  </span>
                  <span class="chat-send-label">{stopLabel()}</span>
                </Tooltip.Trigger>
                <Tooltip.Portal>
                  <Tooltip.Content>{stopDescription()}</Tooltip.Content>
                </Tooltip.Portal>
              </Tooltip.Root>
            </Show>
            {/* Send / Stop button */}
            <Tooltip.Root openDelay={160} placement="top" gutter={8} fitViewport disabled={!stopMode() || !stopDescription()}>
              <Tooltip.Trigger
                as={Button}
                id={stopMode() ? (props.stopID ?? "btnTaskInterrupt") : (props.sendID ?? "chatSend")}
                variant="solid"
                size="icon"
                tone={stopMode() ? "danger" : "neutral"}
                type={stopMode() ? "button" : "submit"}
                data-ui={props.sendDataUI}
                data-busy={stopMode() ? "true" : undefined}
                data-mode={primaryAction()}
                disabled={!stopMode() && sendDisabled()}
                aria-disabled={(stopMode() && stopping()) || undefined}
                aria-busy={(stopMode() && stopping()) || undefined}
                title={sendTitle()}
                aria-label={sendAriaLabel()}
                onClick={(e) => {
                  if (stopMode()) {
                    e.preventDefault()
                    if (!stopping()) props.stopAction?.run()
                  }
                }}
              >
                <span class="chat-send-icon" aria-hidden="true">
                  <Show when={stopMode()} fallback={<Icon name="arrow-up" size="medium" />}>
                    <Icon name="stop" size="medium" />
                  </Show>
                </span>
                <span class="chat-send-label">{sendLabel()}</span>
              </Tooltip.Trigger>
              <Tooltip.Portal>
                <Tooltip.Content>{stopDescription()}</Tooltip.Content>
              </Tooltip.Portal>
            </Tooltip.Root>
          </div>
        </div>
      </form>
      <FloatingStatusHud variant="composer" goalHud={props.goalHud} />
    </div>
  )
}
