import { createSignal, createMemo, createEffect, onCleanup, onMount, on, untrack } from "solid-js"
import { useDisclosure } from "../solid/disclosure"
import { settingsStore } from "../store/settings"
import { t } from "../utils/i18n"
import { expertSquadDescription } from "../utils/expert-squad-description"
import { missionSkillDescription } from "../utils/mission-skill-description"
import { formatErrorDetails, reportError } from "../services/diagnostics"
import { messageStore, setChatAttachments, type AcceptedSessionInput } from "../store/messages"
import { publishedCardTreeVersion } from "../store/card-tree"
import { hasSettledSessionReply } from "../services/tree-writer"
import { createComposerPrediction } from "../services/composer-prediction"
import { boardStore } from "../store/board"
import { createComposerUploadLifetime, type ComposerUploadToken } from "../services/composer-upload-lifetime"
import { ownsWorkspaceSelection } from "../services/workspace"
import {
  canAcceptComposerAttachment, setComposerAttachmentInputEnabled,
} from "../services/composer-attachment-acceptance"
import {
  captureComposerFile, uploadComposerBytes, uploadComposerDirectoryReference,
} from "../services/attachment-upload"
import { captureApiAuthority, isApiAuthorityCurrent } from "../services/api"
import { fileEditorReserved } from "../services/file-workbench"
import { type IconName } from "./ui/Icon"
import { duplicateAttachmentLabel } from "./FilePart"
import {
  clampComposerTextareaHeight, composerTextareaResizeBounds, nextComposerTextareaKeyboardHeight,
} from "./composer-resizer"
import {
  DraftPersistenceError, reportDraftFailure, acceptComposerPrediction, captureComposerDraftRevision, clearComposerDraftRevision, type ComposerDraftRevision,
  composerDraftText, normalizeComposerDraftKey, setComposerDraft,
} from "../services/composer-draft"
import { currentUIScale } from "../utils/layout-tokens"
import {
  busyEnterBehavior, entryEditableText, laneForBusyEnterBehavior, sessionInboxEdits, sessionInboxHasPending,
  sessionInboxView, type SessionInboxLane,
} from "../store/session-inbox"
import { appStore } from "../store/app"
import { currentProjectConfigRequestOptions, patchConfig } from "../services/config"
import {
  composerRunControlState, parallelismConfigPatch, unattendedConfigPatch,
} from "../services/composer-run-controls"
import { composerPrimaryAction } from "../services/composer-primary-action"
import { parseComposerCommand } from "../utils/composer-command"
import { isComposerImeKeyboardEvent } from "../services/composer-keyboard"
import {
  applyComposerMentionOption, composerMentionAtomicCaret, composerMentionAtomicEdit, composerMentionAtomicNavigation,
  composerMentionAtomicSelection, composerMentionDirectiveRanges, ComposerMentionDirectiveError,
  composerMentionOptions, composerMentionPresentationSegments, composerMentionQueryKey, findComposerMentionQuery,
  resolveComposerMentionDirectives, type ComposerMentionCatalog, type ComposerMentionEntity,
  type ComposerMentionOption,
} from "../services/composer-mention"
import { pickDirectory } from "../services/workspace"
import { activeProjectDirectory } from "../services/project-directory"
import { composerAttachmentCapacity, composerAttachmentCounts } from "../services/composer-attachment-capacity"
import {
  COMPOSER_FILE_ATTACHMENT_LIMIT, COMPOSER_FOLDER_ATTACHMENT_LIMIT, DIRECTORY_REFERENCE_MIME,
} from "@opencorvus-ai/transport-protocol"
import type { ComposerIntent } from "@opencorvus-ai/transport-protocol"
import { composerQuotation } from "../services/composer-draft"
import { quotedPrompt } from "../services/quotation"
import {
  type ChatAttachment, sameAttachmentReferences, type ComposerSubmissionCallbacks, COMPOSER_STOP_COPY,
  type ComposerLaunchModeOption, type ComposerLaunchMode, type ChatComposerProps,
} from "./ChatComposer.contract"
import {
  utf8ByteLength, REQUEST_PERFORMANCE_WARNING_BYTES, showComposerMessage, chooseAttachmentFilename,
  composerDialogErrorMessage,
} from "./ChatComposer.shared"

export function createChatComposerController(props: ChatComposerProps) {
  const busy = () => props.stopAction !== undefined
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
  const composerEnabled = createMemo(() => props.availability === "ready")
  let textareaRef!: HTMLTextAreaElement
  let mentionPresentationRef: HTMLDivElement | undefined
  let formRef!: HTMLFormElement
  let toolbarRef!: HTMLDivElement
  let overflowTrigger: HTMLButtonElement | undefined
  let overflowContent: HTMLDivElement | undefined
  const [toolbarLayout, setToolbarLayout] = createSignal<"full" | "icons" | "overflow">("full")
  const [overflowOpen, setOverflowOpen] = createSignal(false)
  const launchModes = useDisclosure()
  const references = useDisclosure()
  const permissions = useDisclosure()
  const models = useDisclosure()
  const [toolbarWidth, setToolbarWidth] = createSignal(0)

  const measureToolbar = () => {
    if (!toolbarRef) return
    const width = toolbarRef.getBoundingClientRect().width / currentUIScale()
    if (width > 0) setToolbarWidth(width)
  }
  createEffect(() => {
    const width = toolbarWidth()
    if (!width || overflowOpen()) return
    // Moving the controls into the overflow panel destroys their popovers.
    // Keep the current anchor until dismissal, even during a transient resize.
    const folded = toolbarLayout() === "overflow"
    const keepInline = !folded && (launchModes.open() || references.open() || permissions.open() || models.open())
    const overflowBreakpoint = props.conversationActive ? 400 : 420
    const iconsBreakpoint = props.conversationActive ? 480 : 520
    const next = width < overflowBreakpoint && !keepInline ? "overflow" : width < iconsBreakpoint ? "icons" : "full"
    const relocated = (next === "overflow") !== folded
    const restoreFocus =
      relocated && (toolbarRef.contains(document.activeElement) || overflowContent?.contains(document.activeElement))
    setToolbarLayout(next)
    if (restoreFocus)
      queueMicrotask(() => {
        const target =
          next === "overflow"
            ? overflowTrigger
            : toolbarRef.querySelector<HTMLButtonElement>(".composer-toolbar-options button")
        if (target?.isConnected) target.focus()
      })
  })
  onMount(() => {
    const observer = new ResizeObserver(measureToolbar)
    observer.observe(toolbarRef)
    measureToolbar()
    onCleanup(() => observer.disconnect())
  })
  createEffect(() => {
    settingsStore.zoom
    measureToolbar()
  })

  const [text, setText] = createSignal("")
  let loadedDraftKey: string | null = null
  // The message store is the single source for staged attachments. Every
  // manual file/folder/image add, remove and clear operation uses it.
  const attachments = () => messageStore.chatAttachments as ChatAttachment[]
  const attachmentDisplayLabel = (attachment: ChatAttachment, position: number) =>
    duplicateAttachmentLabel(attachments(), position) ?? attachment.filename
  const attachmentParts = createMemo(() => attachments().map((att, index) => ({
    type: "file" as const, ...att, displayLabel: attachmentDisplayLabel(att, index),
  })))
  const setAttachments = (next: ChatAttachment[] | ((prev: ChatAttachment[]) => ChatAttachment[])) => {
    const nextValue =
      typeof next === "function" ? (next as (prev: ChatAttachment[]) => ChatAttachment[])(attachments()) : next
    if (!sameAttachmentReferences(nextValue, attachments())) {
      const draft = composerDraftText(props.draftKey)
      if (draft) setComposerDraft(props.draftKey, draft)
    }
    setChatAttachments(nextValue)
  }
  const [dragover, setDragover] = createSignal(false)
  const [focused, setFocused] = createSignal(false)
  const [caretPosition, setCaretPosition] = createSignal(0)
  const [dismissedMentionQueryKey, setDismissedMentionQueryKey] = createSignal("")
  const [highlightedMentionKey, setHighlightedMentionKey] = createSignal("")
  const [submissionError, setSubmissionError] = createSignal<{
    cause: unknown
    outcome: "preparation_failed" | "receipt_unconfirmed" | "accepted"
    acceptedInput?: AcceptedSessionInput
  }>()
  createEffect(() => {
    const failure = submissionError()
    if (failure?.outcome !== "accepted" || !failure.acceptedInput) return
    publishedCardTreeVersion()
    if (hasSettledSessionReply(failure.acceptedInput)) setSubmissionError(undefined)
  })
  createEffect(
    on(
      () => props.draftKey,
      () => setSubmissionError(undefined),
    ),
  )
  const [submitting, setSubmitting] = createSignal(false)
  let submissionGeneration = 0
  onCleanup(() => { submissionGeneration += 1 })
  createEffect(
    on(
      () => captureApiAuthority().revision,
      () => {
        submissionGeneration += 1
        setSubmitting(false)
        setSubmissionError(undefined)
      },
    ),
  )
  const uploads = createComposerUploadLifetime()
  const uploadingCount = uploads.count
  onCleanup(uploads.dispose)
  const modelAvailable = createMemo(() => Boolean(appStore.composerModel.trim()) || !boardStore.selectedSource)
  const localCommand = createMemo(() => {
    const command = parseComposerCommand(text())
    if (command.kind === "goal" && props.onGoal) return command
    if (command.kind === "side" && props.onSideChat && !composerQuotation(props.draftKey) && attachments().length === 0)
      return command
    if (
      command.kind === "fork" &&
      props.onForkConversation &&
      !composerQuotation(props.draftKey) &&
      attachments().length === 0
    )
      return command
    return undefined
  })
  const attachmentCounts = createMemo(() => composerAttachmentCounts(attachments()))
  const [savingRunControl, setSavingRunControl] = createSignal<"parallelism" | "unattended" | null>(null)
  const [parallelismFailure, setParallelismFailure] = createSignal<{ cause: unknown }>()
  createEffect(
    on(
      () => [captureApiAuthority().revision, boardStore.selectEpoch],
      () => {
        setSavingRunControl(null)
        setParallelismFailure(undefined)
      },
    ),
  )
  const [textareaResizeHeight, setTextareaResizeHeight] = createSignal<number | null>(null)
  const runControlState = createMemo(() => composerRunControlState(appStore.config))
  const mentionCatalog = createMemo<ComposerMentionCatalog>(() => ({
    categories: [
      {
        kind: "skill",
        label: t("chat.mention.category_skill"),
        description: t("chat.mention.category_skill_description"),
      },
      {
        kind: "mission-skill",
        label: t("mission_skill.label"),
        description: t("chat.mention.category_mission_skill_description"),
      },
      {
        kind: "squad",
        label: t("chat.mention.category_squad"),
        description: t("chat.mention.category_squad_description"),
      },
    ],
    skills: props.skills.map(
      (skill): ComposerMentionEntity => ({
        kind: "skill",
        id: skill.name,
        label: skill.name,
        description: skill.description,
      }),
    ),
    missionSkills: props.missionSkills.map(
      (skill): ComposerMentionEntity => ({
        kind: "mission-skill",
        id: skill.name,
        label: skill.name,
        description: missionSkillDescription(skill),
        sourceDescription: skill.description,
      }),
    ),
    squadSearch: props.expertSquadSearch,
    squads: props.expertSquads.map(
      (squad): ComposerMentionEntity => ({
        kind: "squad",
        id: squad.id,
        label: squad.name,
        description: expertSquadDescription(squad),
      }),
    ),
  }))
  const activeMentionQuery = createMemo(() => {
    if (!focused() || !composerEnabled() || busy()) return null
    return findComposerMentionQuery(text(), caretPosition())
  })
  const activeSquadMentionQuery = createMemo(() => {
    const mention = activeMentionQuery()
    return mention && (mention.stage === "category" || mention.kind === "squad") ? mention : null
  })
  const squadMentionLoading = () => {
    const mention = activeSquadMentionQuery()
    return Boolean(mention && (
      props.expertSquadSearch.status === "pending" || props.expertSquadSearch.query !== mention.query.trim()
    ))
  }
  createEffect<string>((previousQuery) => {
    const mention = activeSquadMentionQuery()
    if (!mention) return ""
    const query = mention.query
    const key = JSON.stringify([props.referenceCatalogKey, query])
    if (key !== previousQuery) {
      const selectedExpertSquadIDs = composerMentionDirectiveRanges(text())
        .filter((directive) => directive.kind === "squad")
        .map((directive) => directive.value)
      props.onExpertSquadQuery?.(query, selectedExpertSquadIDs)
    }
    return key
  }, "")
  const activeMentionOptions = createMemo(() => {
    const query = activeMentionQuery()
    return query ? composerMentionOptions(query, mentionCatalog()) : []
  })
  const mentionMenuOpen = createMemo(() => {
    const query = activeMentionQuery()
    if (!query || composerMentionQueryKey(query) === dismissedMentionQueryKey()) return false
    return true
  })
  const selectedMentionOption = createMemo<ComposerMentionOption | null>(() => {
    const options = activeMentionOptions()
    return (
      options.find((option) => option.key === highlightedMentionKey() && !option.disabled) ??
      options.find((option) => !option.disabled) ??
      null
    )
  })
  const mentionPresentation = createMemo(() => composerMentionPresentationSegments(text()))
  const hasMentionPresentation = createMemo(() => mentionPresentation().some((segment) => segment.kind !== undefined))
  const [composing, setComposing] = createSignal(false)
  const prediction = createComposerPrediction({
    target: () => props.activeComposerContext?.kind === "chat" ? props.sessionInbox : undefined,
    draftKey: () => props.draftKey ?? "",
    busy,
    available: () => composerEnabled() && !submitting() && !stopping() && !fileEditorReserved() &&
      !submissionError() && !composing() && !mentionMenuOpen() && !text() && !attachments().length &&
      !uploadingCount() && !composerQuotation(props.draftKey),
  })

  function takePrediction() {
    const value = prediction.text()
    const owner = prediction.current()
    const key = props.draftKey
    if (!owner || !value || !key || textareaRef.value || !focused()) return false
    prediction.dismiss()
    void acceptComposerPrediction(key, value, () => owner === prediction.current() && !textareaRef.value)
      .then((accepted) => {
        if (!accepted || props.draftKey !== key || text() !== value || !textareaRef?.isConnected) return
        textareaRef.setSelectionRange(value.length, value.length)
        updateCaretFromTextarea()
      }).catch(reportDraftFailure)
    return true
  }

  async function saveRunControl(owner: "parallelism" | "unattended", diff: Record<string, unknown>) {
    if (savingRunControl()) return
    const authority = captureApiAuthority()
    const selectionEpoch = boardStore.selectEpoch
    const directory = activeProjectDirectory()
    const owns = () =>
      isApiAuthorityCurrent(authority) &&
      boardStore.selectEpoch === selectionEpoch &&
      activeProjectDirectory() === directory
    setSavingRunControl(owner)
    setParallelismFailure(undefined)
    try {
      await patchConfig(diff, { ...currentProjectConfigRequestOptions(), authority, ownsResponse: owns })
    } catch (error) {
      if (!owns()) return
      if (owner === "parallelism") setParallelismFailure({ cause: error })
      reportError({
        id: `composer-run-control:${owner}`,
        title: t("chat.run_control_save_failed"),
        message: submitErrorMessage(error),
        details: formatErrorDetails(error),
      })
    } finally {
      if (owns()) setSavingRunControl(null)
    }
  }

  function setUnattended(enabled: boolean) {
    const current = runControlState().unattended
    if (current === null || current === enabled) return
    void saveRunControl("unattended", unattendedConfigPatch(enabled))
  }

  function setParallelism(value: number) {
    const current = runControlState().parallelism
    if (current === null || current === value) return
    void saveRunControl("parallelism", parallelismConfigPatch(value))
  }
  let resizeSession: { pointerID: number; startY: number; startHeight: number } | undefined

  const composerContext = createMemo(() => props.conversationActive
    ? props.activeComposerContext
    : { kind: props.composerIntent.conversationTarget, productPillar: props.composerIntent.productPillar })
  const hasDraft = createMemo(() => {
    if (text().trim()) return true
    const kind = composerContext()?.kind
    return (kind === "chat" || kind === "task") && attachments().length > 0
  })
  const showLargeRequestWarning = createMemo(() => utf8ByteLength(text()) > REQUEST_PERFORMANCE_WARNING_BYTES)
  const stopping = () => props.stopping === true

  createEffect(() => {
    setComposerAttachmentInputEnabled(composerEnabled())
  })
  onCleanup(() => setComposerAttachmentInputEnabled(false))

  function writeText(next: string): void {
    setText(next)
    if (textareaRef && textareaRef.value !== next) textareaRef.value = next
    queueMicrotask(syncMentionPresentationScroll)
  }

  function syncMentionPresentationScroll(): void {
    if (!textareaRef || !mentionPresentationRef) return
    mentionPresentationRef.scrollTop = textareaRef.scrollTop
    mentionPresentationRef.scrollLeft = textareaRef.scrollLeft
  }

  function writeDraftText(next: string): void {
    if (fileEditorReserved()) return
    const key = normalizeComposerDraftKey(props.draftKey)
    if (key) setComposerDraft(key, next)
    writeText(next)
  }

  function resetMentionInteraction(): void {
    setDismissedMentionQueryKey("")
    setHighlightedMentionKey("")
  }

  function updateCaretFromTextarea(): void {
    if (!textareaRef) {
      setCaretPosition(text().length)
      return
    }
    const start = textareaRef.selectionStart ?? text().length
    const end = textareaRef.selectionEnd ?? start
    if (start !== end) {
      const selection = composerMentionAtomicSelection(text(), start, end)
      if (selection.start !== start || selection.end !== end) {
        textareaRef.setSelectionRange(selection.start, selection.end)
      }
      setCaretPosition(selection.start)
      return
    }
    const atomicCaret = composerMentionAtomicCaret(text(), start, "nearest")
    if (atomicCaret !== start) textareaRef.setSelectionRange(atomicCaret, atomicCaret)
    setCaretPosition(atomicCaret)
  }

  function applyAtomicMentionEdit(key: "Backspace" | "Delete"): boolean {
    if (!textareaRef) return false
    const edit = composerMentionAtomicEdit(
      text(),
      textareaRef.selectionStart ?? text().length,
      textareaRef.selectionEnd ?? text().length,
      key,
    )
    if (!edit) return false
    writeDraftText(edit.text)
    setCaretPosition(edit.caret)
    resetMentionInteraction()
    queueMicrotask(() => textareaRef?.setSelectionRange(edit.caret, edit.caret))
    return true
  }

  function applyAtomicMentionNavigation(direction: "left" | "right"): boolean {
    if (!textareaRef) return false
    const start = textareaRef.selectionStart ?? text().length
    const end = textareaRef.selectionEnd ?? start
    if (start !== end) return false
    const caret = composerMentionAtomicNavigation(text(), start, direction)
    if (caret === null) return false
    setCaretPosition(caret)
    textareaRef.setSelectionRange(caret, caret)
    return true
  }

  function selectMentionOption(option: ComposerMentionOption): void {
    if (option.disabled) return
    const query = activeMentionQuery()
    if (!query) return
    const inserted = applyComposerMentionOption(text(), query, option)
    writeDraftText(inserted.text)
    setCaretPosition(inserted.caret)
    resetMentionInteraction()
    textareaRef?.setSelectionRange(inserted.caret, inserted.caret)
    queueMicrotask(() => {
      textareaRef?.focus()
      textareaRef?.setSelectionRange(inserted.caret, inserted.caret)
    })
  }

  function moveMentionHighlight(delta: number): void {
    const options = activeMentionOptions()
    if (options.length === 0) return
    const current = selectedMentionOption()
    const enabledOptions = options.filter((option) => !option.disabled)
    if (enabledOptions.length === 0) return
    const currentIndex = current ? enabledOptions.findIndex((option) => option.key === current.key) : 0
    const nextIndex = (currentIndex + delta + enabledOptions.length) % enabledOptions.length
    setHighlightedMentionKey(enabledOptions[nextIndex]!.key)
  }

  createEffect(() => {
    const key = normalizeComposerDraftKey(props.draftKey)
    const draft = key ? composerDraftText(key) : ""
    const currentText = untrack(text)
    if (loadedDraftKey === key && draft === currentText) return
    loadedDraftKey = key
    writeText(draft)
  })

  // ── Auto-grow textarea ──
  // Content-driven height (capped, then scroll) is owned by the shared
  // <AutoGrowTextarea> primitive. The drag handle below still sets
  // `--chat-textarea-height` as a min-height floor on the wrap, so manual
  // resize remains a hard floor while the primitive handles content height.

  onMount(() => {
    if (!textareaRef) return
    // Park the caret at the start of the input. Click-focus uses the click
    // position, so this only matters for keyboard-driven focus.
    try {
      textareaRef.setSelectionRange(0, 0)
    } catch {
      /* ignore — selection APIs throw on detached elements in some hosts */
    }
  })

  // ── Attachment handling ──

  async function addAttachment(file: File, displayName?: string) {
    const authority = captureApiAuthority()
    if (fileEditorReserved()) return
    if (!canAcceptComposerAttachment()) return
    if (!file) return
    if (composerAttachmentCapacity(attachments(), "file") === 0) {
      showComposerMessage(
        "attachment-file-limit",
        t("chat.attachment_limit.files", { count: COMPOSER_FILE_ATTACHMENT_LIMIT }),
        {
          title: t("chat.attachment_limit.title"),
          kind: "warning",
        },
      )
      return
    }
    const sourceName = displayName || file.name
    const mime = file.type || "application/octet-stream"
    const filename = chooseAttachmentFilename(sourceName, mime)
    let token: ComposerUploadToken | undefined
    try {
      const originEpoch = boardStore.selectEpoch
      const capturedInput = captureComposerFile(file)
      const operation = props.resolveAttachmentDirectory(originEpoch, authority)
      token = uploads.register(operation, authority)
      const [captured, resolution] = await Promise.all([capturedInput, operation.promise])
      if (!uploads.isCurrent(token)) throw new DOMException("Attachment input superseded", "AbortError")
      const { directory } = resolution
      const reference = await uploadComposerBytes({ ...captured, filename, directory, authority })
      await uploads.waitForEarlierUploads(token)
      if (!uploads.isCurrent(token)) return
      if (composerAttachmentCapacity(attachments(), "file") === 0) {
        showComposerMessage(
          "attachment-file-limit",
          t("chat.attachment_limit.files", { count: COMPOSER_FILE_ATTACHMENT_LIMIT }),
          {
            title: t("chat.attachment_limit.title"),
            kind: "warning",
          },
        )
        return
      }
      setAttachments((prev) => [...prev, { ...reference, kind: "file" }])
    } catch (err) {
      if (!isApiAuthorityCurrent(authority)) return
      if (err instanceof DOMException && err.name === "AbortError") return
      if (token && (!uploads.has(token) || !ownsWorkspaceSelection(token.operation.selectionEpoch()))) return
      console.warn("[ChatComposer] attachment upload failed for", sourceName, err)
      showComposerMessage(
        "attachment-upload-failed",
        t("chat.attach_upload_failed", { name: sourceName, error: composerDialogErrorMessage(err) }),
        {
          title: t("chat.attach_upload_failed_title"),
          kind: "error",
          details: formatErrorDetails(err),
        },
      )
    } finally {
      if (token) uploads.finish(token)
    }
  }

  function removeAttachment(index: number, origin: HTMLButtonElement) {
    const restoreFocus = document.activeElement === origin
    const epoch = boardStore.selectEpoch
    const authority = captureApiAuthority()
    const draftKey = normalizeComposerDraftKey(props.draftKey)
    const strip = origin.closest(".chat-attachments")
    setAttachments((prev) => prev.filter((_, i) => i !== index))
    if (!restoreFocus) return
    queueMicrotask(() => {
      if (!isApiAuthorityCurrent(authority) || boardStore.selectEpoch !== epoch ||
        normalizeComposerDraftKey(props.draftKey) !== draftKey) return
      if (document.activeElement !== origin && document.activeElement !== document.body) return
      const controls = strip?.isConnected
        ? strip.querySelectorAll<HTMLButtonElement>('[data-ui="chat-attachment-remove"]')
        : undefined
      const target = controls?.[Math.min(index, controls.length - 1)] ?? textareaRef
      if (target?.isConnected && !target.disabled && target.getClientRects().length &&
        !target.closest("[inert], [hidden]")) target.focus({ preventScroll: true })
    })
  }

  async function addFiles(files: readonly File[]): Promise<void> {
    const capacity = composerAttachmentCapacity(attachments(), "file")
    const accepted = files.slice(0, capacity)
    if (files.length > accepted.length) {
      showComposerMessage(
        "attachment-file-limit",
        t("chat.attachment_limit.files", { count: COMPOSER_FILE_ATTACHMENT_LIMIT }),
        {
          title: t("chat.attachment_limit.title"),
          kind: "warning",
        },
      )
    }
    // Start every transient clipboard read before any Project activation or upload can suspend the batch.
    await Promise.all(accepted.map((file) => addAttachment(file)))
  }

  async function addFolder(): Promise<void> {
    const authority = captureApiAuthority()
    if (fileEditorReserved()) return
    if (composerAttachmentCapacity(attachments(), "folder") === 0) {
      showComposerMessage(
        "attachment-folder-limit",
        t("chat.attachment_limit.folders", { count: COMPOSER_FOLDER_ATTACHMENT_LIMIT }),
        {
          title: t("chat.attachment_limit.title"),
          kind: "warning",
        },
      )
      return
    }
    const pickerEpoch = boardStore.selectEpoch
    const pickerDirectory = activeProjectDirectory()
    let token: ComposerUploadToken | undefined
    try {
      const selectedPath = await pickDirectory(pickerDirectory || undefined)
      if (!selectedPath || !ownsWorkspaceSelection(pickerEpoch) || !isApiAuthorityCurrent(authority)) return
      const operation = props.resolveAttachmentDirectory(pickerEpoch, authority)
      token = uploads.register(operation, authority)
      const { directory } = await operation.promise
      if (!uploads.isCurrent(token)) throw new DOMException("Directory attachment superseded", "AbortError")
      const reference = await uploadComposerDirectoryReference(selectedPath, directory, authority)
      await uploads.waitForEarlierUploads(token)
      if (!uploads.isCurrent(token)) return
      if (composerAttachmentCapacity(attachments(), "folder") === 0) {
        showComposerMessage(
          "attachment-folder-limit",
          t("chat.attachment_limit.folders", { count: COMPOSER_FOLDER_ATTACHMENT_LIMIT }),
          {
            title: t("chat.attachment_limit.title"),
            kind: "warning",
          },
        )
        return
      }
      setAttachments((prev) => [...prev, { ...reference, kind: "folder", mime: DIRECTORY_REFERENCE_MIME }])
    } catch (err) {
      if (!isApiAuthorityCurrent(authority)) return
      if (err instanceof DOMException && err.name === "AbortError") return
      if (token && (!uploads.has(token) || !ownsWorkspaceSelection(token.operation.selectionEpoch()))) return
      showComposerMessage(
        "attachment-folder-failed",
        t("chat.attach_folder_failed", { error: composerDialogErrorMessage(err) }),
        {
          title: t("chat.attach_upload_failed_title"),
          kind: "error",
          details: formatErrorDetails(err),
        },
      )
    } finally {
      if (token) uploads.finish(token)
    }
  }

  // ── Submit ──

  function submitErrorMessage(error: unknown): string {
    if (error instanceof DraftPersistenceError) return t("chat.draft_storage_failed")
    if (error instanceof ComposerMentionDirectiveError) {
      if (error.code === "malformed_reference") return t("chat.mention.error_malformed_reference")
      if (error.code === "unknown_skill") return t("chat.mention.error_unknown_skill", { name: error.entity })
      if (error.code === "unknown_mission_skill") {
        return t("chat.mention.error_unknown_mission_skill", {
          missionSkill: t("mission_skill.label"),
          name: error.entity,
        })
      }
      if (error.code === "unknown_squad") return t("chat.mention.error_unknown_squad", { name: error.entity })
      return error.entity
    }
    if (error instanceof Error && error.message) return error.message
    return String(error)
  }

  async function handleSubmit(e: SubmitEvent) {
    const requestedLane = pendingSubmitLane
    pendingSubmitLane = undefined
    e.preventDefault()
    if (fileEditorReserved()) return
    if (submitting()) return
    if (uploadingCount() > 0) return
    if (!composerEnabled()) return
    if (parkedEditPending() && !localCommand()) return
    if (!modelAvailable() && !localCommand()) return
    if (!hasDraft()) return
    const authoredText = text()
    const trimmed = authoredText.trim()
    const sentAttachments = attachments().map((attachment) => ({ ...attachment }))
    const submittedDraftKey = props.draftKey
    const authority = captureApiAuthority()
    const generation = ++submissionGeneration
    const owns = () => generation === submissionGeneration && isApiAuthorityCurrent(authority)
    const quote = composerQuotation(submittedDraftKey)
    const quotation = quote ? { ...quote } : undefined
    let scope = { key: normalizeComposerDraftKey(submittedDraftKey), epoch: boardStore.selectEpoch }
    let dispatched = false
    let accepted = false
    let acceptedInput: AcceptedSessionInput | undefined
    let revision: ComposerDraftRevision | undefined
    const ownsScope = () => owns() && normalizeComposerDraftKey(props.draftKey) === scope.key && boardStore.selectEpoch === scope.epoch
    setSubmissionError(undefined)
    setSubmitting(true)
    try {
      const command = localCommand()
      if (command?.kind === "goal" && props.onGoal) {
        writeDraftText(command.text)
        textareaRef?.focus()
        props.onGoal()
        return
      }
      if (command?.kind === "side" && props.onSideChat) {
        await props.onSideChat(command.text, captureComposerDraftRevision(submittedDraftKey))
        return
      }
      if (command?.kind === "fork" && props.onForkConversation) {
        await props.onForkConversation(command.text, captureComposerDraftRevision(submittedDraftKey))
        return
      }
      const directives = resolveComposerMentionDirectives(trimmed, mentionCatalog())

      const queueLane: SessionInboxLane | undefined =
        props.sessionInbox && (busy() || stopping() || sessionInboxHasPending(props.sessionInbox.sessionID))
          ? requestedLane ?? (busy() ? activeBusyLane() : "next_turn")
          : undefined
      const submission: ComposerSubmissionCallbacks = {
        onScope: (key, epoch) => {
          if (!owns()) throw new DOMException("Composer submission retired", "AbortError")
          scope = { key: normalizeComposerDraftKey(key), epoch }
        },
        onDispatch: () => {
          if (!owns() || normalizeComposerDraftKey(props.draftKey) !== scope.key)
            throw new DOMException("Composer submission source superseded", "AbortError")
          scope.epoch = boardStore.selectEpoch
          const currentQuotation = composerQuotation(scope.key)
          if (
            composerDraftText(scope.key) === authoredText &&
            currentQuotation?.text === quotation?.text &&
            currentQuotation?.sessionID === quotation?.sessionID &&
            currentQuotation?.messageID === quotation?.messageID &&
            sameAttachmentReferences(attachments(), sentAttachments)
          ) revision = captureComposerDraftRevision(scope.key)
          dispatched = true
        },
        onAccepted: (input) => {
          if (!dispatched || accepted) return
          accepted = true
          acceptedInput = input
          const current = ownsScope()
          if (current) {
            setSubmitting(false)
            props.onAcceptedSubmit()
          }
          if (!isApiAuthorityCurrent(authority) || !revision || revision.entry.text !== authoredText) return
          if (current && !sameAttachmentReferences(attachments(), sentAttachments)) return
          void clearComposerDraftRevision(revision).then((cleared) => {
            if (
              !cleared ||
              !current ||
              !ownsScope() ||
              composerDraftText(scope.key) ||
              composerQuotation(scope.key) ||
              !sameAttachmentReferences(attachments(), sentAttachments)
            ) return
            writeText("")
            setCaretPosition(0)
            resetMentionInteraction()
            setAttachments([])
            if (textareaRef?.isConnected) {
              try { textareaRef.setSelectionRange(0, 0) } catch { /* detached native input */ }
            }
          }).catch(reportDraftFailure)
        },
      }
      await props.onSubmit(
        quotedPrompt(trimmed, quotation),
        sentAttachments,
        false,
        {
          expertSquadIDs: directives.squadIDs,
          missionSkillNames: directives.missionSkillNames,
          queueLane,
        },
        submission,
        authority,
      )
      if (!dispatched) throw new Error("Composer submission completed without crossing the dispatch boundary")
    } catch (error) {
      if (!ownsScope()) return
      if (error instanceof DOMException && error.name === "AbortError") return
      console.error("[ChatComposer] submit failed", error)
      setSubmissionError({
        cause: error,
        acceptedInput,
        outcome: accepted ? "accepted" : dispatched ? "receipt_unconfirmed" : "preparation_failed",
      })
    } finally {
      if (owns()) setSubmitting(false)
    }
  }

  // ── Keyboard: Enter to send, Shift+Enter for newline ──

  function handleKeyDown(e: KeyboardEvent) {
    if (isComposerImeKeyboardEvent(e)) return
    if (mentionMenuOpen()) {
      const query = activeMentionQuery()
      if (e.key === "ArrowDown" || e.key === "ArrowUp") {
        e.preventDefault()
        moveMentionHighlight(e.key === "ArrowDown" ? 1 : -1)
        return
      }
      const confirmOption = selectedMentionOption()
      if ((e.key === "Enter" || e.key === "Tab") && confirmOption) {
        e.preventDefault()
        selectMentionOption(confirmOption)
        return
      }
      if (e.key === "Escape") {
        e.preventDefault()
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
        formRef?.requestSubmit()
      } finally {
        pendingSubmitLane = undefined
      }
    }
  }

  // ── Drag-and-drop ──

  function handleDragOver(e: DragEvent) {
    e.preventDefault()
    if (!canAcceptComposerAttachment()) {
      setDragover(false)
      return
    }
    setDragover(true)
  }

  function handleDragLeave(e: DragEvent) {
    if (!(formRef as HTMLElement).contains(e.relatedTarget as Node)) {
      setDragover(false)
    }
  }

  async function handleDrop(e: DragEvent) {
    e.preventDefault()
    setDragover(false)
    if (!canAcceptComposerAttachment()) return
    const files = e.dataTransfer?.files
    if (!files) return
    await addFiles(Array.from(files))
  }

  // ── Paste images ──

  async function handlePaste(e: ClipboardEvent) {
    const files = e.clipboardData?.files
    if (!files || !files.length) return
    e.preventDefault()
    if (!canAcceptComposerAttachment()) return
    await addFiles(Array.from(files))
  }

  // ── Composer resize ──

  function textareaResizeBounds() {
    return composerTextareaResizeBounds(currentUIScale())
  }

  function currentTextareaResizeHeight(): number {
    const bounds = textareaResizeBounds()
    const height = textareaResizeHeight()
    return clampComposerTextareaHeight(height ?? bounds.min, bounds)
  }

  function applyTextareaResizeHeight(height: number) {
    if (!formRef) return
    const nextHeight = clampComposerTextareaHeight(height, textareaResizeBounds())
    setTextareaResizeHeight(nextHeight)
    formRef.style.setProperty("--chat-textarea-height", `${nextHeight}px`)
  }

  function handleResizePointerDown(e: PointerEvent) {
    if (e.button !== 0 || !textareaRef) return
    const handle = e.currentTarget as HTMLElement
    resizeSession = {
      pointerID: e.pointerId,
      startY: e.clientY,
      startHeight: textareaRef.getBoundingClientRect().height,
    }
    handle.setPointerCapture(e.pointerId)
    e.preventDefault()
  }

  function handleResizePointerMove(e: PointerEvent) {
    if (!resizeSession || resizeSession.pointerID !== e.pointerId || !formRef) return
    applyTextareaResizeHeight(resizeSession.startHeight + resizeSession.startY - e.clientY)
  }

  function handleResizePointerEnd(e: PointerEvent) {
    if (!resizeSession || resizeSession.pointerID !== e.pointerId) return
    const handle = e.currentTarget as HTMLElement
    if (handle.hasPointerCapture(e.pointerId)) handle.releasePointerCapture(e.pointerId)
    resizeSession = undefined
  }

  function handleResizeKeyDown(e: KeyboardEvent) {
    const nextHeight = nextComposerTextareaKeyboardHeight(currentTextareaResizeHeight(), e.key, textareaResizeBounds())
    if (nextHeight === undefined) return
    e.preventDefault()
    applyTextareaResizeHeight(nextHeight)
  }

  // ── Send/Stop button rendering (mirrors renderChatComposer SVG logic) ──

  const primaryAction = createMemo(() =>
    composerPrimaryAction({
      activeWork: busy(),
      hasDraft: hasDraft(),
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
    if (parkedEditPending() && !localCommand()) return "queue-edit"
    if (!modelAvailable() && !localCommand()) return "model-required"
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
    if (reason === "unavailable") return props.unavailableReason ?? t("chat.disabled_unavailable")
    if (reason === "queue-edit") return t("queue.finish_edit")
    if (reason === "model-required") return t("chat.disabled_model_required")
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
  const launchModeOptions = createMemo<ComposerLaunchModeOption[]>(() => [
    {
      value: "work",
      label: t("chat.composer_mode_work"),
      description: t("chat.composer_mode_work_description"),
      icon: "work",
    },
    {
      value: "code",
      label: t("chat.composer_mode_code"),
      description: t("chat.composer_mode_code_description"),
      icon: "terminal",
    },
    {
      value: "mission",
      label: t("chat.composer_target_mission"),
      description: t("chat.composer_target_mission_description"),
      icon: "mission",
    },
  ])
  const selectedLaunchMode = createMemo<ComposerLaunchMode>(() =>
    props.composerIntent.conversationTarget === "mission"
      ? "mission"
      : props.composerIntent.productPillar === "work"
        ? "work"
        : "code",
  )
  const activeLaunchModeOption = createMemo<ComposerLaunchModeOption>(
    () => launchModeOptions().find((option) => option.value === selectedLaunchMode()) ?? launchModeOptions()[0]!,
  )

  function selectLaunchMode(mode: ComposerLaunchMode): void {
    if (!composerEnabled() || busy()) return
    const next: ComposerIntent =
      mode === "mission"
        ? { productPillar: props.composerIntent.productPillar, conversationTarget: "mission" }
        : { productPillar: mode, conversationTarget: "chat" }
    if (
      next.productPillar === props.composerIntent.productPillar &&
      next.conversationTarget === props.composerIntent.conversationTarget
    ) {
      return
    }
    props.onComposerIntentChange(next)
  }

  function pickLaunchMode(value: string): void {
    if (value !== "work" && value !== "code" && value !== "mission") return
    selectLaunchMode(value)
  }

  const toolbarContextLabel = () => {
    if (!props.conversationActive) return undefined
    const context = composerContext()
    if (!context) return undefined
    if (context.kind === "mission") return t("chat.composer_target_mission")
    if (context.kind === "task") return t("work_ledger.kind.task")
    return t(context.productPillar === "work" ? "chat.composer_mode_work" : "chat.composer_mode_code")
  }
  const toolbarContextIcon = (): IconName | undefined => {
    if (!props.conversationActive) return undefined
    const context = composerContext()
    if (!context) return undefined
    if (context.kind === "mission") return "mission"
    if (context.kind === "task") return "tasks"
    return context.productPillar === "work" ? "work" : "terminal"
  }
  return {
    composer: {
      busy, parkedEditPending, busyQueueModeActive, composerEnabled, toolbarLayout, overflowOpen, setOverflowOpen,
      launchModes, references, permissions, models, text, attachments, attachmentDisplayLabel, attachmentParts,
      dragover, setFocused, setCaretPosition, setHighlightedMentionKey, submissionError, setSubmissionError,
      uploadingCount, attachmentCounts, savingRunControl, parallelismFailure, runControlState, mentionCatalog,
      activeSquadMentionQuery, squadMentionLoading, activeMentionOptions, mentionMenuOpen, selectedMentionOption,
      mentionPresentation, hasMentionPresentation, setComposing, prediction,
    },
    attachments: {
      setUnattended, setParallelism, showLargeRequestWarning, stopping, syncMentionPresentationScroll,
      writeDraftText, resetMentionInteraction, updateCaretFromTextarea, selectMentionOption, removeAttachment,
      addFiles, addFolder,
    },
    submission: {
      submitErrorMessage, handleSubmit, handleKeyDown, handleDragOver, handleDragLeave, handleDrop, handlePaste,
      textareaResizeBounds, currentTextareaResizeHeight, handleResizePointerDown, handleResizePointerMove,
      handleResizePointerEnd, handleResizeKeyDown, primaryAction, stopMode, stopLabel, stopDescription, sendDisabled,
      sendTitle, sendAriaLabel, sendLabel, launchModeOptions, selectedLaunchMode, activeLaunchModeOption,
      pickLaunchMode, toolbarContextLabel, toolbarContextIcon,
    },
    refs: {
      get textareaRef() { return textareaRef },
      set textareaRef(value: typeof textareaRef) { textareaRef = value },
      get mentionPresentationRef() { return mentionPresentationRef },
      set mentionPresentationRef(value: typeof mentionPresentationRef) { mentionPresentationRef = value },
      get formRef() { return formRef },
      set formRef(value: typeof formRef) { formRef = value },
      get toolbarRef() { return toolbarRef },
      set toolbarRef(value: typeof toolbarRef) { toolbarRef = value },
      get overflowTrigger() { return overflowTrigger },
      set overflowTrigger(value: typeof overflowTrigger) { overflowTrigger = value },
      get overflowContent() { return overflowContent },
      set overflowContent(value: typeof overflowContent) { overflowContent = value },
    }
  }
}

export type ChatComposerController = ReturnType<typeof createChatComposerController>
