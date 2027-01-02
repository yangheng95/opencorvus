import { createSignal, createMemo, createEffect, onCleanup, on } from "solid-js"
import { t } from "../utils/i18n"
import { type AcceptedSessionInput } from "../store/messages"
import { publishedCardTreeVersion } from "../store/card-tree"
import { hasConfirmedSessionInboxRequest, hasSettledSessionReply } from "../services/tree-writer"
import { createComposerPrediction } from "../services/composer-prediction"
import { boardStore } from "../store/board"
import { refreshWorkLedgerViews } from "../app/composer-runtime"
import { ApiError, captureApiAuthority, isApiAuthorityCurrent } from "../services/api"
import { readStoredFolderPath } from "../services/attachment-reference"
import { checkWorkspaceDirectory, readWorkspaceDirectoryFailure } from "../services/workspace"
import { formatErrorDetails } from "../services/diagnostics"
import { fileEditorReserved } from "../services/file-workbench"
import {
  reportDraftFailure, acceptComposerPrediction, captureComposerDraftRevision, clearComposerDraftRevision,
  type ComposerDraftRevision, composerDraftText, composerQuotation, draftStorageUpgrade, normalizeComposerDraftKey,
  sameComposerDraftRevision, sameDraftAttachments, settleAcceptedComposerDraft,
} from "../services/composer-draft"
import {
  busyEnterBehavior, entryEditableText, laneForBusyEnterBehavior, sessionInboxEdits,
  sessionInboxHasPending, sessionInboxView, type SessionInboxLane,
} from "../store/session-inbox"
import { appStore } from "../store/app"
import { composerModelBlockReason, composerModelCatalogStatus, loadedConnectedModelIDs, resolveComposerModelState } from "../services/composer-model"
import { composerPrimaryAction } from "../services/composer-primary-action"
import { parseComposerCommand } from "../utils/composer-command"
import { ComposerCommandError } from "../services/composer-command"
import { isPlainEscapeKey } from "../utils/keyboard"
import { isComposerImeKeyboardEvent } from "../services/composer-keyboard"
import {
  ComposerMentionDirectiveError,
  composerMentionQueryKey,
  resolveComposerMentionDirectives,
  setComposerMentionDirectiveSelected,
} from "../services/composer-mention"
import { formatQuotation, quotedPrompt } from "../services/quotation"
import {
  handleComposerSlashKeyDown, isComposerSubmissionActiveForScope, planAcceptedComposerCleanup,
  shouldClearComposerSubmissionErrorOnTextEdit,
  type ActiveComposerSubmission, type ComposerSubmissionCallbacks, type ComposerSubmissionError,
  COMPOSER_STOP_COPY, type ChatComposerProps,
} from "./ChatComposer.contract"
import { showComposerMessage, utf8ByteLength, REQUEST_PERFORMANCE_WARNING_BYTES } from "./ChatComposer.shared"
import type { createComposerCatalog } from "./ChatComposer.catalog"
import type { createComposerAttachments } from "./ChatComposer.attachments"

export function createComposerSubmission(
  props: ChatComposerProps,
  catalog: ReturnType<typeof createComposerCatalog>,
  files: ReturnType<typeof createComposerAttachments>,
) {
  const {
    busy, text, composerEnabled, composerContext, mentionMenuOpen, focused, updateCaretFromTextarea, writeDraftText,
    mentionCatalog, writeText, setCaretPosition, resetMentionInteraction, activeMentionQuery,
    moveMentionHighlight, selectedMentionOption, selectMentionOption, setDismissedMentionQueryKey,
    slashMenuOpen, resetSlashInteraction,
    applyAtomicMentionEdit, applyAtomicMentionNavigation, elements,
  } = catalog
  const { attachments, uploadingCount, clearStagedAttachmentsOnly } = files

  const parkedInbox = createMemo(() => {
    const target = props.sessionInbox
    if (!target) return
    const view = sessionInboxView(target.sessionID)
    if (view?.parked && (view.nextTurn.length || view.nextStep.length)) return view
  })
  // A new submission also resumes a parked queue. Edits retained for copying
  // after an item left the queue are independent of the current pending items.
  const parkedEditPending = createMemo(() => {
    const view = parkedInbox()
    if (!view) return false
    return sessionInboxEdits(view.sessionID).some((edit) => {
      const entry = view.nextTurn.find((item) => item.id === edit.id) ?? view.nextStep.find((item) => item.id === edit.id)
      return entry && entryEditableText(entry) !== edit.text
    })
  })
  const busyQueueModeActive = createMemo(() => Boolean(props.sessionInbox && busy()))
  const activeBusyLane = createMemo<SessionInboxLane>(() => laneForBusyEnterBehavior(busyEnterBehavior(), false))
  let pendingSubmitLane: SessionInboxLane | undefined

  const [submissionError, setSubmissionError] = createSignal<ComposerSubmissionError>()
  const [draftClearPending, setDraftClearPending] = createSignal(false)
  createEffect(() => {
    const failure = submissionError()
    if (!failure) return
    if (failure.outcome === "accepted" && failure.acceptedInput) {
      publishedCardTreeVersion()
      if (hasSettledSessionReply(failure.acceptedInput)) setSubmissionError(undefined)
      return
    }
    if (failure.outcome === "receipt_unconfirmed" && failure.unconfirmedRequest) {
      const { sessionID, requestID } = failure.unconfirmedRequest
      publishedCardTreeVersion()
      const view = sessionInboxView(sessionID)
      const inInbox = Boolean(
        view?.nextTurn.some((entry) => entry.requestID === requestID) ||
        view?.nextStep.some((entry) => entry.requestID === requestID),
      )
      if (inInbox || hasConfirmedSessionInboxRequest(sessionID, requestID)) {
        setSubmissionError(undefined)
      }
    }
  })
  createEffect(
    on(
      text,
      (currentText) => {
        if (shouldClearComposerSubmissionErrorOnTextEdit(submissionError(), currentText)) {
          setSubmissionError(undefined)
        }
      },
      { defer: true },
    ),
  )
  createEffect(
    on(
      () => props.draftKey,
      () => setSubmissionError(undefined),
    ),
  )
  createEffect(on(() => composerContext()?.kind, kind => {
    const cause = submissionError()?.cause
    if (kind === "chat" && cause instanceof ComposerCommandError && cause.code === "unavailable")
      setSubmissionError(undefined)
  }, { defer: true }))
  const [activeSubmission, setActiveSubmission] = createSignal<ActiveComposerSubmission | undefined>(undefined)
  const submitting = createMemo(() =>
    isComposerSubmissionActiveForScope(
      activeSubmission(),
      normalizeComposerDraftKey(props.draftKey),
      boardStore.selectEpoch,
    ),
  )
  let submissionGeneration = 0
  onCleanup(() => { submissionGeneration += 1 })
  createEffect(
    on(
      () => captureApiAuthority().revision,
      () => {
        submissionGeneration += 1
        setActiveSubmission(undefined)
        setSubmissionError(undefined)
      },
    ),
  )

  const modelState = createMemo(
    () =>
      resolveComposerModelState({
        selectedSource: Boolean(boardStore.selectedSource),
        composerModel: appStore.composerModel,
        config: appStore.config,
        modelLoading: boardStore.taskSwitching || appStore.composerModelLoading,
        catalogStatus: composerModelCatalogStatus(),
        connectedModelIDs: loadedConnectedModelIDs(),
      }),
  )
  const blockedLocalCommand = createMemo(() => {
    const command = parseComposerCommand(text())
    const hasExtraContext = Boolean(composerQuotation(props.draftKey)) || attachments().length > 0
    if (!hasExtraContext) return undefined
    if (command.kind === "side" || command.kind === "fork") return command
    if (command.kind === "compact" && props.onCompactConversation) return command
    return undefined
  })
  const localCommand = createMemo(() => {
    const command = parseComposerCommand(text())
    if (command.kind === "goal" && props.onGoal) return command
    if (command.kind === "side" && !composerQuotation(props.draftKey) && attachments().length === 0)
      return command
    if (
      command.kind === "fork" &&
      !composerQuotation(props.draftKey) &&
      attachments().length === 0
    )
      return command
    if (
      command.kind === "compact" &&
      !composerQuotation(props.draftKey) &&
      attachments().length === 0
    )
      return command
    return undefined
  })

  const [composing, setComposing] = createSignal(false)
  const stopping = () => props.stopping === true
  const prediction = createComposerPrediction({
    target: () => props.activeComposerContext?.kind === "chat" ? props.sessionInbox : undefined,
    draftKey: () => props.draftKey ?? "",
    busy,
    available: () => composerEnabled() && !submitting() && !stopping() && !fileEditorReserved() &&
      !submissionError() && !composing() && !mentionMenuOpen() && !slashMenuOpen() && !text() && !attachments().length &&
      !uploadingCount() && !composerQuotation(props.draftKey),
  })

  function takePrediction() {
    const value = prediction.text()
    const owner = prediction.current()
    const key = props.draftKey
    if (!owner || !value || !key || elements.textareaRef.value || !focused()) return false
    prediction.dismiss()
    void acceptComposerPrediction(key, value, () => owner === prediction.current() && !elements.textareaRef.value, props.composerIntent)
      .then((accepted) => {
        if (!accepted || props.draftKey !== key || text() !== value || !elements.textareaRef?.isConnected) return
        elements.textareaRef.setSelectionRange(value.length, value.length)
        updateCaretFromTextarea()
      }).catch(reportDraftFailure)
    return true
  }

  const hasDraft = createMemo(() => {
    if (text().trim()) return true
    const kind = composerContext()?.kind
    return (kind === "chat" || kind === "task") && attachments().length > 0
  })
  const showLargeRequestWarning = createMemo(() => utf8ByteLength(text()) > REQUEST_PERFORMANCE_WARNING_BYTES)
  const uninstalledSquadIDs = createMemo(() => {
    const selection = props.expertSquadSelection
    return !props.conversationActive && selection.status === "ready" ? selection.unavailableIDs : []
  })
  function removeUninstalledSquads() {
    let next = text()
    for (const id of uninstalledSquadIDs()) {
      next = setComposerMentionDirectiveSelected(next, "squad", id, false)
    }
    if (next !== text()) writeDraftText(next)
  }

  async function handleSubmit(e: SubmitEvent) {
    const requestedLane = pendingSubmitLane
    pendingSubmitLane = undefined
    e.preventDefault()
    if (fileEditorReserved()) return
    if (submitting()) return
    if (uploadingCount() > 0) return
    if (!composerEnabled()) return
    if (parkedEditPending() && !localCommand() && !blockedLocalCommand()) return
    if (!modelState().available && !localCommand() && !blockedLocalCommand()) return
    if (uninstalledSquadIDs().length > 0 && !localCommand() && !blockedLocalCommand()) return
    if (!hasDraft()) return
    const blockedCommand = blockedLocalCommand()
    if (blockedCommand) {
      showComposerMessage(
        "local-command-incompatible-context",
        blockedCommand.kind === "side" && !props.onSideChat
          ? t("side_chat.source_required")
          : blockedCommand.kind === "fork" && !props.onForkConversation
            ? t("fork.error.chat_required")
            : t("chat.local_command_remove_context", { command: `/${blockedCommand.kind}` }),
        {
          title: `/${blockedCommand.kind}`,
          kind: "warning",
        },
      )
      return
    }
    // Session creation can disable both controls. Give the existing editor
    // focus restoration path the same starting point as an Enter submission.
    if (e.submitter && document.activeElement === e.submitter)
      elements.textareaRef?.focus({ preventScroll: true })
    const authoredText = text()
    const trimmed = authoredText.trim()
    const sentAttachments = attachments().map((attachment) => ({ ...attachment }))
    const submittedDraftKey = props.draftKey
    const authored = captureComposerDraftRevision(submittedDraftKey)
    const authority = captureApiAuthority()
    const generation = ++submissionGeneration
    const owns = () => generation === submissionGeneration && isApiAuthorityCurrent(authority)
    const quote = composerQuotation(submittedDraftKey)
    const quotation = quote ? { ...quote } : undefined
    let scope = { key: normalizeComposerDraftKey(submittedDraftKey), epoch: boardStore.selectEpoch }
    let dispatched = false
    let dispatchedRequest: { sessionID: string; requestID: string } | undefined
    let clearedAtDispatch = false
    let accepted = false
    let acceptedInput: AcceptedSessionInput | undefined
    let revision: ComposerDraftRevision | undefined
    const ownsScope = () => owns() && normalizeComposerDraftKey(props.draftKey) === scope.key && boardStore.selectEpoch === scope.epoch
    setSubmissionError(undefined)
    if (!props.conversationActive) setDraftClearPending(true)
    setActiveSubmission({ generation, key: scope.key, epoch: scope.epoch })
    const clearOwnActiveSubmission = () => {
      setActiveSubmission((current) => {
        if (current?.generation !== generation) return current
        setDraftClearPending(false)
        return undefined
      })
    }
    const syncOwnActiveSubmission = () => {
      setActiveSubmission((current) =>
        current?.generation === generation ? { generation, key: scope.key, epoch: scope.epoch } : current,
      )
    }
    try {
      const command = localCommand()
      if (command?.kind === "goal" && props.onGoal) {
        writeDraftText(command.text)
        elements.textareaRef?.focus()
        props.onGoal()
        return
      }
      if (command?.kind === "side") {
        if (!props.onSideChat) {
          throw new ComposerCommandError({
            code: "source_required",
            command: "side",
            message: "side_chat.source_required",
          })
        }
        await props.onSideChat(command.text, captureComposerDraftRevision(submittedDraftKey))
        return
      }
      if (command?.kind === "fork") {
        if (!props.onForkConversation) {
          throw new ComposerCommandError({
            code: "chat_required",
            command: "fork",
            message: "fork.error.chat_required",
          })
        }
        await props.onForkConversation(command.text, captureComposerDraftRevision(submittedDraftKey))
        return
      }
      if (command?.kind === "compact" && props.onCompactConversation) {
        const draftRevision = captureComposerDraftRevision(submittedDraftKey)
        await props.onCompactConversation()
        if (draftRevision) await clearComposerDraftRevision(draftRevision)
        return
      }
      if (parseComposerCommand(trimmed).kind === "compact") {
        throw new ComposerCommandError({
          code: "compact_unavailable",
          command: "compact",
          message: "chat.compact.unavailable",
        })
      }
      const parsedCommand = parseComposerCommand(trimmed)
      const slashCommand =
        parsedCommand.kind === "slash"
          ? {
              name: parsedCommand.name,
              arguments: parsedCommand.arguments,
              quotationText: quotation && formatQuotation(quotation),
            }
          : undefined
      const directives = resolveComposerMentionDirectives(trimmed, mentionCatalog())
      const requestKey = props.referenceCatalogKey
      const canResume = () => {
        if (!ownsScope() || props.referenceCatalogKey !== requestKey || text() !== authoredText) return false
        const current = captureComposerDraftRevision(submittedDraftKey)
        return authored && current && sameComposerDraftRevision(authored, current) &&
          composerEnabled() && !fileEditorReserved() && !uploadingCount() && modelState().available && !parkedEditPending()
      }
      // A stored manifest survives moves and deletions of its local folder.
      // Check before clearing a draft, creating a session, or enqueueing input.
      const folders = sentAttachments.flatMap((item, index) => item.kind === "folder" ? [{ item, index }] : [])
      if (folders.length) {
        const checks = await Promise.allSettled(folders.map(async ({ item }) => {
          const path = await readStoredFolderPath(item.url, authority)
          await checkWorkspaceDirectory(path, authority)
        }))
        if (!canResume()) return
        for (const [position, check] of checks.entries()) {
          if (check.status === "fulfilled") continue
          const { item, index } = folders[position]!
          const failure = readWorkspaceDirectoryFailure(check.reason)
          const name = files.attachmentDisplayLabel(item, index)
          const message = failure && "directory" in failure
            ? t("chat.attach_folder_unavailable", { name, path: failure.directory })
            : t("chat.attach_folder_check_failed", { name })
          showComposerMessage("folder-check", message, {
            title: t("chat.send_failed_title"), kind: "error", details: formatErrorDetails(check.reason),
          })
          return
        }
      }
      if (directives.squadIDs.length) {
        const selection = props.expertSquadSelection
        if (selection.status === "pending") {
          if (!selection.promise) return
          const resolved = await selection.promise
          // Only this draft's own completion may resume the original submit.
          if (!resolved || resolved !== props.expertSquadSelection || !canResume()) return
        }
        const result = props.expertSquadSelection
        if (result.status !== "ready" || authored?.entry.text !== authoredText) return
        if (result.unavailableIDs.length) {
          if (props.conversationActive) throw new ComposerMentionDirectiveError("unknown_squad", result.unavailableIDs[0]!)
          return
        }
      }

      const queueLane: SessionInboxLane | undefined =
        props.sessionInbox && (busy() || stopping() || sessionInboxHasPending(props.sessionInbox.sessionID))
          ? requestedLane ?? (busy() ? activeBusyLane() : "next_turn")
          : undefined
      if (props.conversationActive && ownsScope()) {
        clearedAtDispatch = true
        writeText("")
        setCaretPosition(0)
        resetMentionInteraction()
        resetSlashInteraction()
        if (elements.textareaRef?.isConnected) elements.textareaRef.setSelectionRange(0, 0)
      }
      const submission: ComposerSubmissionCallbacks = {
        onScope: (key, epoch) => {
          if (!owns()) throw new DOMException("Composer submission retired", "AbortError")
          scope = { key: normalizeComposerDraftKey(key), epoch }
          syncOwnActiveSubmission()
        },
        onDispatch: (info) => {
          if (!owns() || normalizeComposerDraftKey(props.draftKey) !== scope.key)
            throw new DOMException("Composer submission source superseded", "AbortError")
          dispatchedRequest =
            info && typeof info === "object"
              ? info
              : typeof info === "string" && props.sessionInbox
                ? { sessionID: props.sessionInbox.sessionID, requestID: info }
                : undefined
          scope.epoch = boardStore.selectEpoch
          syncOwnActiveSubmission()
          // The launcher may have moved to a session and gained a retry identity.
          // Keep the original authored epochs even if the user has already edited that session.
          const dispatchedDraft = captureComposerDraftRevision(scope.key)
          if (authored) {
            revision = {
              key: scope.key,
              entry: {
                ...authored.entry,
                text: authoredText,
                attachments: sameDraftAttachments(authored.entry.attachments, sentAttachments)
                  ? authored.entry.attachments : undefined,
                submission: dispatchedDraft?.entry.submission,
              },
            }
          }
          dispatched = true
          if (!clearedAtDispatch && ownsScope()) {
            clearedAtDispatch = true
            setDraftClearPending(false)
            writeText("")
            setCaretPosition(0)
            resetMentionInteraction()
            resetSlashInteraction()
            if (elements.textareaRef?.isConnected) elements.textareaRef.setSelectionRange(0, 0)
          }
        },
        onAccepted: (input) => {
          if (!dispatched || accepted) return
          accepted = true
          acceptedInput = input
          const current = ownsScope()
          const cleanup = planAcceptedComposerCleanup({
            ownsCurrentScope: current,
            authorityCurrent: isApiAuthorityCurrent(authority),
            authoredText,
            revision,
            currentRevision: captureComposerDraftRevision(scope.key),
            currentAttachments: attachments(),
            sentAttachments,
          })
          clearOwnActiveSubmission()
          if (cleanup.clearSentAttachments) clearStagedAttachmentsOnly()
          if (current) props.onAcceptedSubmit()
          if (!revision || !isApiAuthorityCurrent(authority)) return
          void settleAcceptedComposerDraft(revision).then((cleared) => {
            if (!cleared || !cleanup.clearDraftRevision) return
            if (
              !current ||
              !ownsScope() ||
              composerDraftText(scope.key) ||
              composerQuotation(scope.key)
            ) return
            writeText("")
            setCaretPosition(0)
            resetMentionInteraction()
            resetSlashInteraction()
            if (elements.textareaRef?.isConnected) elements.textareaRef.setSelectionRange(0, 0)
          }).catch(reportDraftFailure)
        },
      }
      await props.onSubmit(
        slashCommand ? trimmed : quotedPrompt(trimmed, quotation),
        sentAttachments,
        false,
        {
          expertSquadIDs: directives.squadIDs,
          missionSkillNames: directives.missionSkillNames,
          queueLane,
          slashCommand,
        },
        submission,
        authority,
      )
      if (!dispatched) throw new Error("Composer submission completed without crossing the dispatch boundary")
    } catch (error) {
      if (!ownsScope()) return
      if (clearedAtDispatch && !accepted && !text() && composerDraftText(scope.key) === authoredText) {
        writeText(authoredText)
        setCaretPosition(authoredText.length)
        if (elements.textareaRef?.isConnected) {
          elements.textareaRef.setSelectionRange(authoredText.length, authoredText.length)
        }
      }
      if (error instanceof DOMException && error.name === "AbortError") return
      const expectedSubmissionFailure =
        error instanceof ComposerMentionDirectiveError ||
        error instanceof ComposerCommandError ||
        (error instanceof ApiError && error.status >= 400 && error.status < 500) ||
        (error instanceof TypeError && !navigator.onLine)
      if (!expectedSubmissionFailure) {
        console.error("[ChatComposer] submit failed", error)
      }
      if (accepted || dispatched) {
        refreshWorkLedgerViews()
      }
      const errorBodyName =
        error instanceof ApiError && error.body && typeof error.body === "object" && "name" in error.body && typeof error.body.name === "string"
          ? error.body.name
          : undefined
      const definiteRejection =
        error instanceof ComposerCommandError ||
        (error instanceof ApiError &&
          (error.status === 400 ||
            error.status === 401 ||
            error.status === 403 ||
            error.status === 404 ||
            error.status === 413 ||
            error.status === 422 ||
            error.status === 429 ||
            (error.status === 409 &&
              (errorBodyName === "TaskExecutionIneligibleError" ||
                errorBodyName === "MissionSessionAuthorityError" ||
                errorBodyName === "RootSessionExecutionAuthorityError" ||
                errorBodyName === "SessionArchivedError" ||
                errorBodyName === "ArchivedSessionMutationError"))))
      setSubmissionError({
        cause: error,
        authoredText,
        acceptedInput,
        unconfirmedRequest: !accepted && dispatched && !definiteRejection ? dispatchedRequest : undefined,
        outcome: accepted
          ? "accepted"
          : definiteRejection
            ? "preparation_failed"
            : dispatched
              ? "receipt_unconfirmed"
              : "preparation_failed",
      })
    } finally {
      clearOwnActiveSubmission()
    }
  }

  // ── Keyboard: Enter to send, Shift+Enter for newline ──

  function handleKeyDown(e: KeyboardEvent) {
    if (draftStorageUpgrade()) return
    if (isComposerImeKeyboardEvent(e)) return
    if (slashMenuOpen() && handleComposerSlashKeyDown(e, catalog)) return
    if (mentionMenuOpen()) {
      const query = activeMentionQuery()
      const unmodified = !e.altKey && !e.ctrlKey && !e.metaKey && !e.shiftKey
      if (unmodified && (e.key === "ArrowDown" || e.key === "ArrowUp")) {
        e.preventDefault()
        moveMentionHighlight(e.key === "ArrowDown" ? 1 : -1)
        return
      }
      const confirmOption = selectedMentionOption()
      if (unmodified && (e.key === "Enter" || e.key === "Tab")) {
        if (confirmOption) {
          e.preventDefault()
          selectMentionOption(confirmOption)
          return
        }
        if (query) setDismissedMentionQueryKey(composerMentionQueryKey(query))
        if (e.key === "Enter") {
          e.preventDefault()
        }
        return
      }
      if (isPlainEscapeKey(e)) {
        e.preventDefault()
        e.stopPropagation()
        if (query) setDismissedMentionQueryKey(composerMentionQueryKey(query))
        return
      }
    }
    if (!mentionMenuOpen() && !e.defaultPrevented && !e.repeat && !e.shiftKey && !e.ctrlKey && !e.altKey && !e.metaKey) {
      if (e.key === "Tab" && takePrediction()) {
        e.preventDefault()
        return
      }
      if (e.key === "Escape" && prediction.text()) {
        e.preventDefault()
        e.stopPropagation()
        prediction.dismiss()
        return
      }
    }
    if ((e.key === "Backspace" || e.key === "Delete") && applyAtomicMentionEdit(e.key)) {
      e.preventDefault()
      return
    }
    if (
      !e.shiftKey &&
      !e.altKey &&
      !e.ctrlKey &&
      !e.metaKey &&
      (e.key === "ArrowLeft" || e.key === "ArrowRight") &&
      applyAtomicMentionNavigation(e.key === "ArrowLeft" ? "left" : "right")
    ) {
      e.preventDefault()
      return
    }
    if (e.key === "Enter" && !e.shiftKey && !e.altKey) {
      const hasPrimaryModifier = e.ctrlKey || e.metaKey
      if (hasPrimaryModifier && !busyQueueModeActive()) return
      e.preventDefault()
      if (!composerEnabled() || primaryAction() === "stop") return
      if (busyQueueModeActive()) {
        pendingSubmitLane = laneForBusyEnterBehavior(busyEnterBehavior(), hasPrimaryModifier)
      } else if (parkedInbox()) {
        pendingSubmitLane = "next_turn"
      } else {
        pendingSubmitLane = undefined
      }
      try {
        elements.formRef?.requestSubmit()
      } finally {
        pendingSubmitLane = undefined
      }
    }
  }

  const primaryAction = createMemo(() =>
    composerPrimaryAction({
      activeWork: busy(),
      hasDraft: hasDraft() && !(submitting() && draftClearPending()),
    }),
  )
  const stopMode = createMemo(() => primaryAction() === "stop")
  const stopCopy = () => props.stopAction && COMPOSER_STOP_COPY[props.stopAction.scope]
  const stopLabel = () => {
    const copy = stopCopy()
    return copy && t(copy.label)
  }
  const stopDescription = () => {
    const copy = stopCopy()
    return copy ? t(copy.description) : ""
  }

  const sendDisabledReason = createMemo(() => {
    if (stopMode()) return stopping() ? "stopping" : undefined
    if (submitting() || props.availability === "submitting") return "submitting"
    if (uploadingCount() > 0) return "uploading"
    if (!composerEnabled()) return "unavailable"
    if (parkedEditPending() && !localCommand() && !blockedLocalCommand()) return "queue-edit"
    if (!modelState().available && !localCommand() && !blockedLocalCommand()) return "model-required"
    if (uninstalledSquadIDs().length > 0 && !localCommand() && !blockedLocalCommand()) return "uninstalled-squad"
    if (!localCommand() && !blockedLocalCommand()) {
      const selection = props.expertSquadSelection
      if (selection.status === "failed") return "catalog-unavailable"
      if (selection.status === "pending" && !selection.promise) return "submitting"
    }
    if (!hasDraft()) return "empty"
    return undefined
  })
  const sendDisabled = () => sendDisabledReason() !== undefined

  // Explain the same state that owns Send availability.
  const sendTitle = () => {
    if (stopMode()) return undefined
    const reason = sendDisabledReason()
    if (reason === "submitting") return t("chat.disabled_submitting")
    if (reason === "uploading") return t("chat.attachment_loader.uploading", { count: uploadingCount() })
    if (draftStorageUpgrade()) return t("chat.draft_upgrade_reload")
    if (reason === "unavailable") return props.unavailableReason ?? t("chat.disabled_unavailable")
    if (reason === "queue-edit") return t("queue.finish_edit")
    if (reason === "model-required") return composerModelBlockReason(modelState())
    if (reason === "catalog-unavailable") return t("chat.references.catalog_unavailable")
    if (reason === "uninstalled-squad") {
      return t("chat.disabled_uninstalled_squad", { ids: uninstalledSquadIDs().join(", ") })
    }
    if (reason === "empty") return t("chat.disabled_empty")
    if (localCommand()?.kind === "goal") return t("continuous_goal.open")
    if (busyQueueModeActive()) {
      return t(activeBusyLane() === "next_step" ? "chat.busy_send_steer_title" : "chat.busy_send_queue_title")
    }
    return t("chat.send_title")
  }
  const sendAriaLabel = () => {
    if (stopMode()) return stopLabel()
    if (localCommand()?.kind === "goal") return t("continuous_goal.open")
    if (busyQueueModeActive()) {
      return t(activeBusyLane() === "next_step" ? "chat.busy_send_steer_label" : "chat.busy_send_queue_label")
    }
    return t("chat.send_label")
  }
  const sendLabel = sendAriaLabel

  return {
    composerContext, parkedEditPending, busyQueueModeActive, submissionError, setSubmissionError,
    setComposing, prediction, showLargeRequestWarning, uninstalledSquadIDs, removeUninstalledSquads,
    stopping, handleSubmit, handleKeyDown, primaryAction,
    stopMode, stopLabel, stopDescription, sendDisabled, sendTitle, sendAriaLabel, sendLabel,
  }
}
