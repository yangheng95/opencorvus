import { t } from "../utils/i18n"
import { ComposerCommandError } from "./composer-command"
import { batch } from "solid-js"
import { clearBoard, setBoardStore, setSelectedSource, boardStore, type BoardSource } from "../store/board"
import type { ConversationStopTarget } from "./work-ledger"
import { messageStore, abortChatRequest, retireChatRequestProjection, setChatAttachments } from "../store/messages"
import {
  conversationSessionStore,
  setConversationStore,
  beginSessionAction,
  type ConversationExperience,
  type ConversationSessionInfo,
} from "../store/conversation-session"
import { retireConversationSource, hydrateConversation, resetConversationProjection } from "./conversation"
import { startSSE, stopSSE } from "./sse"
import { resetSelectedLiveCursor } from "./selected-stream-cursor"
import { loadConversationUiStateForSource } from "../store/conversation-ui"
import { settleArchiveState, requestDeletion, type ArchiveDeletionOptions } from "./archive-state"
import {
  apiJson, ApiError, serverSettledRequest, ApiAuthorityChangedError, captureApiAuthority,
  isApiAuthorityCurrent, assertApiAuthorityCurrent, type ApiAuthority,
} from "./api"
import { workspaceAdmissionSequence } from "./workspace/selection"
import { applyDirectory, ownsWorkspaceSelection } from "./workspace"
import { AppLog } from "../utils/log"
import { randomUUID } from "../utils/random-id"
import { formatErrorDetails } from "./diagnostics"
import type { WorkLedgerStreamEvent } from "./sse"
import { clearComposerModelProjection, restoreDraftComposerModel, projectComposerModelFromSession } from "./composer-model"
import { settingsStore } from "../store/settings"
import {
  initialSelectionWorkspaceLocation,
  pushWorkspaceLocation,
  replaceWorkspaceLocation,
} from "./workspace-location"
import {
  captureComposerDraftRevision,
  composerSubmission,
  forgetComposerSubmission,
  moveComposerDraft,
  workspaceComposerDraftKey,
} from "./composer-draft"
import { projectDirectoryKey } from "../utils/project-directory"
import {
  assertConfirmedConversationArchive,
  canonicalSessionPath,
  claimConversationSessionForSelection,
  conversationSessionPath,
  isStandaloneConversationTarget,
  isWorkLedgerConversationSession,
  readConversationSession,
  setSessionRow,
  type ConversationSessionActionTarget,
  type ConversationSessionResponse,
} from "./conversation-session.selection"
export {
  assertConfirmedConversationArchive,
  canonicalSessionPath,
  isStandaloneConversationTarget,
  isWorkLedgerConversationSession,
  readStandaloneConversationSelection,
  standaloneConversationWorkLedgerRow,
  validateConversationSelectionSession,
  type ConversationSessionActionTarget,
} from "./conversation-session.selection"

export type SelectConversationSessionOptions = ConversationSessionActionTarget & {
  signal?: AbortSignal
  selectionEpoch: number
  preserveComposerAttachments?: boolean
}

export type ActiveConversationHandoff = {
  sessionID: string
  directory: string
  experience: "work"
  callerSessionID: string
  callerExperience: ConversationExperience
}

export function activeConversationHandoff(
  event: WorkLedgerStreamEvent,
  selectedSource: BoardSource | null,
): ActiveConversationHandoff | null {
  if (event.type !== "work-ledger.conversation-handoff") return null
  if (
    selectedSource?.kind !== "session" ||
    selectedSource.sessionKind !== "conversation" ||
    selectedSource.id !== event.callerSessionID ||
    selectedSource.experience !== event.callerExperience
  ) {
    return null
  }
  return {
    sessionID: event.sessionID,
    directory: event.directory,
    experience: event.experience,
    callerSessionID: event.callerSessionID,
    callerExperience: event.callerExperience,
  }
}

function assertNotAborted(signal?: AbortSignal): void {
  if (!signal?.aborted) return
  throw signal.reason ?? new DOMException("Coding assistant activation aborted", "AbortError")
}

function sessionIDFromResponse(value: ConversationSessionResponse): string {
  const id = String(value?.session?.id || "").trim()
  if (!id) throw new Error("Coding assistant session response missing session.id")
  return id
}

function removeSessionRow(sessionID: string): void {
  setConversationStore("sessions", (current) => current.filter((session) => session.id !== sessionID))
}

function reconcileSessionAfterCommit(sessionID: string, operation: "archive" | "delete" | "restore", run: () => void) {
  try {
    run()
  } catch (error) {
    AppLog.error("conversation-session", t("committed.refresh"), {
      sessionID,
      operation,
      error: formatErrorDetails(error),
      diagnosticID: `conversation-session:${operation}-projection-reconcile-failed:${sessionID}`,
      diagnosticTitle: error instanceof Error ? error.message : String(error),
      diagnosticMessage: error instanceof Error ? error.message : String(error),
      diagnosticDetails: formatErrorDetails(error),
    })
  }
}

export function isConversationSource(source: BoardSource | null = boardStore.selectedSource): boolean {
  return source?.kind === "session" && source.sessionKind === "conversation"
}

export function conversationSourceExperience(
  source: BoardSource | null = boardStore.selectedSource,
): ConversationExperience | undefined {
  if (source?.kind !== "session" || source.sessionKind !== "conversation") return undefined
  return source.experience
}

async function createConversationSessionFromPath(options: {
  authority?: ApiAuthority
  selectionEpoch: number
  path: string
  experience: ConversationExperience
  signal?: AbortSignal
  body: () => Promise<Record<string, unknown>>
  composerDraftKey?: string
  onSessionCreated?: (sessionID: string) => void
}): Promise<string> {
  const authority = options.authority ?? captureApiAuthority()
  assertApiAuthorityCurrent(authority)
  const selectionEpoch = options.selectionEpoch
  if (!ownsWorkspaceSelection(selectionEpoch)) throw new DOMException("Conversation creation superseded", "AbortError")
  assertNotAborted(options.signal)
  const body = await options.body()
  const requestID = typeof body.requestID === "string" ? body.requestID : undefined
  assertApiAuthorityCurrent(authority)
  if (!ownsWorkspaceSelection(selectionEpoch)) throw new DOMException("Conversation creation superseded", "AbortError")
  assertNotAborted(options.signal)
  const response = await apiJson<ConversationSessionResponse>(options.path, serverSettledRequest({
    authority,
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
    signal: options.signal,
  }))
  const createdSessionID = sessionIDFromResponse(response)
  if (!isApiAuthorityCurrent(authority)) {
    if (options.composerDraftKey && requestID) forgetComposerSubmission(options.composerDraftKey, requestID)
    return createdSessionID
  }
  setSessionRow(response.session)
  if (!ownsWorkspaceSelection(selectionEpoch)) {
    if (options.composerDraftKey && requestID) forgetComposerSubmission(options.composerDraftKey, requestID)
    throw new DOMException("Conversation creation superseded", "AbortError")
  }
  if (options.signal?.aborted) {
    if (options.composerDraftKey && requestID) forgetComposerSubmission(options.composerDraftKey, requestID)
    assertNotAborted(options.signal)
  }
  if (options.composerDraftKey) {
    if (requestID) forgetComposerSubmission(options.composerDraftKey, requestID)
    moveComposerDraft(options.composerDraftKey, workspaceComposerDraftKey("", createdSessionID, ""))
  }
  options.onSessionCreated?.(createdSessionID)
  try {
    return await selectConversationSession({
      authority,
      sessionID: createdSessionID,
      directory: String(response.session.directory || ""),
      experience: options.experience,
      signal: options.signal,
      selectionEpoch,
      preserveComposerAttachments: Boolean(options.composerDraftKey),
    })
  } catch (error) {
    // Creation already has its canonical receipt; retired view hydration does not undo it.
    if (!isApiAuthorityCurrent(authority) && error instanceof ApiAuthorityChangedError)
      return createdSessionID
    throw error
  }
}

async function conversationCreationRequestBody(scope: readonly string[], options: {
  experience: ConversationExperience
  composerDraftKey?: string
  model?: string
  variant?: string
}): Promise<Record<string, unknown>> {
  const model = options.model?.trim() || undefined
  const variant = options.variant?.trim() || undefined
  const draftKey = options.composerDraftKey
  const draft = draftKey ? captureComposerDraftRevision(draftKey) : undefined
  const requestID = draftKey && draft
    ? (
        await composerSubmission(
          draftKey,
          JSON.stringify([
            ...scope,
            options.experience,
            model ?? null,
            variant ?? null,
            draft.entry.draftEpoch ?? null,
            draft.entry.text,
            draft.entry.quotation
              ? [draft.entry.quotation.sessionID, draft.entry.quotation.messageID, draft.entry.quotation.text]
              : null,
            draft.entry.attachments?.map((item) => item.attachmentRevision ?? `${item.filename}:${item.url}`) ?? [],
          ]),
        )
      ).messageID
    : randomUUID()
  return { requestID, ...(model ? { model } : {}), ...(variant ? { variant } : {}) }
}

export async function createConversationSession(options: {
  authority?: ApiAuthority
  selectionEpoch: number
  directory: string
  experience: ConversationExperience
  model?: string
  variant?: string
  composerDraftKey?: string
  onSessionCreated?: (sessionID: string) => void
  signal?: AbortSignal
}): Promise<string> {
  const directory = options.directory.trim()
  if (!directory) throw new Error("createConversationSession: directory is required")
  const params = new URLSearchParams({ directory })
  return createConversationSessionFromPath({
    authority: options.authority,
    selectionEpoch: options.selectionEpoch,
    path: `coding/${options.experience}/session?${params.toString()}`,
    experience: options.experience,
    signal: options.signal,
    body: () => conversationCreationRequestBody(["project-conversation-creation-v1", directory], options),
    composerDraftKey: options.composerDraftKey,
    onSessionCreated: options.onSessionCreated,
  })
}

export async function createGlobalConversationSession(options: {
  authority?: ApiAuthority
  selectionEpoch: number
  experience: ConversationExperience
  model?: string
  variant?: string
  composerDraftKey?: string
  onSessionCreated?: (sessionID: string) => void
  signal?: AbortSignal
}): Promise<string> {
  return createConversationSessionFromPath({
    authority: options.authority,
    selectionEpoch: options.selectionEpoch,
    path: `global/${options.experience}`,
    experience: options.experience,
    signal: options.signal,
    body: () => conversationCreationRequestBody(["global-conversation-creation-v1"], options),
    composerDraftKey: options.composerDraftKey,
    onSessionCreated: options.onSessionCreated,
  })
}

export async function compactConversationSession(input: {
  sessionID: string
  directory: string
  model: string
  authority?: ApiAuthority
  signal?: AbortSignal
}): Promise<boolean> {
  const sessionID = input.sessionID.trim()
  const directory = input.directory.trim()
  const rawModel = input.model.trim()
  const slash = rawModel.indexOf("/")
  const providerID = slash > 0 ? rawModel.slice(0, slash).trim() : ""
  const modelID = slash > 0 ? rawModel.slice(slash + 1).trim() : ""
  if (!sessionID || !directory) {
    throw new ComposerCommandError({
      code: "failed",
      command: "compact",
      message: t("chat.compact.unavailable"),
    })
  }
  if (!providerID || !modelID) {
    throw new ComposerCommandError({
      code: "failed",
      command: "compact",
      message: t("chat.compact.model_required"),
    })
  }
  const params = new URLSearchParams({ directory })
  return apiJson<boolean>(`session/${encodeURIComponent(sessionID)}/summarize?${params.toString()}`, {
    authority: input.authority ?? captureApiAuthority(),
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ providerID, modelID, auto: false }),
    signal: input.signal,
  })
}

export async function selectConversationSession(options: SelectConversationSessionOptions): Promise<string> {
  const authority = options.authority ?? captureApiAuthority()
  assertApiAuthorityCurrent(authority)
  const requestedSessionID = String(options.sessionID || "").trim()
  if (!requestedSessionID) throw new Error("selectConversationSession: sessionID is required")
  const inputDirectory = String(options.directory || "").trim()
  if (!inputDirectory) throw new Error("selectConversationSession: session directory is required")
  const selectionEpoch = options.selectionEpoch
  if (!ownsWorkspaceSelection(selectionEpoch)) {
    throw new DOMException("Coding assistant selection superseded", "AbortError")
  }
  const initialSource: BoardSource = {
    kind: "session",
    id: requestedSessionID,
    directory: inputDirectory,
    sessionKind: "conversation",
    experience: options.experience,
  }
  let transitionedWorkspace = false
  const currentActivation = (async () => {
    const sessionID = requestedSessionID
    const stale = () => !isApiAuthorityCurrent(authority) || !ownsWorkspaceSelection(selectionEpoch)
    assertNotAborted(options.signal)
    // Claim the target session before clearing the originating conversation so
    // a failed switch leaves the user's current transcript and draft intact.
    const claimed = await claimConversationSessionForSelection({
      sessionID, directory: inputDirectory, experience: options.experience, authority,
    }, options.signal)
    if (stale()) throw new DOMException("Coding assistant selection superseded", "AbortError")
    if (claimed?.session) setSessionRow(claimed.session)
    const directory = String(claimed?.session?.directory || "").trim()
    if (!directory) throw new Error("selectConversationSession: session directory is required")
    assertNotAborted(options.signal)
    retireChatRequestProjection()
    clearComposerModelProjection()
    retireConversationSource()
    if (!options.preserveComposerAttachments) setChatAttachments([])
    stopSSE()
    resetSelectedLiveCursor()
    batch(() => {
      loadConversationUiStateForSource(initialSource, authority)
      clearBoard()
      resetConversationProjection({ scrollIntent: "bottom", cause: "conversation-session-switch" })
      setSelectedSource(initialSource)
      setBoardStore("taskSwitching", true)
    })
    transitionedWorkspace = true
    const immediateLocation = initialSelectionWorkspaceLocation(initialSource)
    if (immediateLocation) pushWorkspaceLocation(immediateLocation)
    const applied = await applyDirectory(directory, {
      authority,
      save: true,
      restoreWorkspace: false,
      preserveSelection: true,
      selectionEpoch,
      signal: options.signal,
    })
    if (!applied || stale()) throw new DOMException("Coding assistant selection superseded", "AbortError")
    assertNotAborted(options.signal)
    const standalone = !isWorkLedgerConversationSession(claimed.session)
    const source: BoardSource = {
      kind: "session",
      id: sessionID,
      directory,
      sessionKind: "conversation",
      experience: options.experience,
      ...(standalone ? { standalone: true } : {}),
    }
    setSelectedSource(source)
    void projectComposerModelFromSession(
      { sessionID, directory, authority },
      () => !stale() && boardStore.selectedSource?.kind === "session" && boardStore.selectedSource.id === sessionID,
    )
    try {
      await hydrateConversation(source, {
        authority,
        signal: options.signal,
        scrollIntent: "bottom",
        resetCause: "conversation-session-hydrate",
        directory,
      })
      assertNotAborted(options.signal)
      if (!stale() && isConversationSource(source)) {
        startSSE(source, 0, { directory, authority, refreshComposerModelOnConnect: false })
        replaceWorkspaceLocation({ kind: "conversation", sessionID, directory, experience: options.experience })
      }
      return sessionID
    } finally {
      if (!stale()) setBoardStore("taskSwitching", false)
    }
  })()
  try {
    return await currentActivation
  } catch (error) {
    if (
      transitionedWorkspace &&
      isApiAuthorityCurrent(authority) &&
      ownsWorkspaceSelection(selectionEpoch) &&
      boardStore.selectedSource?.kind === "session" &&
      boardStore.selectedSource.id === requestedSessionID
    ) {
      batch(() => {
        clearBoard()
        resetConversationProjection({ scrollIntent: "bottom", cause: "conversation-session-switch-failed" })
        setSelectedSource(null)
        restoreDraftComposerModel()
      })
    }
    throw error
  } finally {
    if (transitionedWorkspace && isApiAuthorityCurrent(authority) && ownsWorkspaceSelection(selectionEpoch))
      setBoardStore("taskSwitching", false)
  }
}

export async function renameConversationSession(
  target: ConversationSessionActionTarget,
  title: string,
): Promise<boolean> {
  const authority = target.authority ?? captureApiAuthority()
  assertApiAuthorityCurrent(authority)
  const id = target.sessionID.trim()
  const trimmed = title.trim()
  if (!id || !target.directory.trim() || !trimmed || trimmed.length > 200) {
    throw new Error("renameConversationSession: sessionID, directory, and 1-200 character title are required")
  }
  const { owns, finish } = beginSessionAction(target, authority)
  const cached = conversationSessionStore.sessions.find((item) => item.id === id)
  const standalone = isStandaloneConversationTarget(target, cached, boardStore.selectedSource)
  try {
    const response: ConversationSessionResponse = standalone
      ? {
          session: await apiJson<ConversationSessionInfo>(canonicalSessionPath(target), {
            authority,
            method: "PATCH",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ title: trimmed }),
          }),
        }
      : await apiJson<ConversationSessionResponse>(conversationSessionPath(target), {
          authority,
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ title: trimmed }),
        })
    if (!owns()) return true
    setSessionRow(response.session)
    if (isConversationSource() && boardStore.selectedSource?.id === id && boardStore.board) {
      setBoardStore("board", "title", response.session.title || trimmed)
    }
    return true
  } catch (error) {
    if (owns()) console.error("[conversation-session] rename failed", { sessionID: id, error })
    throw error
  } finally {
    finish()
  }
}

export async function stopConversationSession(target: ConversationStopTarget & { authority?: ApiAuthority }): Promise<boolean> {
  const authority = target.authority ?? captureApiAuthority()
  assertApiAuthorityCurrent(authority)
  const id = target.sessionID.trim()
  if (!id || !target.directory.trim()) throw new Error("stopConversationSession: sessionID and directory are required")
  const { owns, finish } = beginSessionAction(target, authority)
  try {
    const request = messageStore.chatRequest
    const body = target.stopKind === "foreground"
      ? { stopKind: target.stopKind, expectedInputMessageID: target.expectedInputMessageID }
      : { stopKind: target.stopKind, expectedUpdatedAt: target.expectedUpdatedAt }
    const accepted = await apiJson<boolean>(conversationSessionPath(target, "/abort"), {
      method: "POST", authority, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
    })
    if (accepted !== true) return false
    if (target.stopKind === "foreground" && request?.target.kind === "session" && request.target.sessionID === id &&
        request.messageID === target.expectedInputMessageID && request.requestID === messageStore.chatRequest?.requestID)
      abortChatRequest()
    return true
  } catch (error) {
    if (owns()) console.error("[conversation-session] stop failed", { sessionID: id, error })
    throw error
  } finally {
    finish()
  }
}

export async function deleteConversationSession(target: ConversationSessionActionTarget & ArchiveDeletionOptions): Promise<boolean> {
  const authority = target.authority ?? captureApiAuthority()
  assertApiAuthorityCurrent(authority)
  const id = target.sessionID.trim()
  if (!id || !target.directory.trim()) {
    throw new Error("deleteConversationSession: sessionID and directory are required")
  }
  const { owns, finish } = beginSessionAction(target, authority)
  const selection = captureArchiveSelection({ ...target, kind: "conversation", authority })
  const cached = conversationSessionStore.sessions.find((item) => item.id === id)
  const standalone = isStandaloneConversationTarget(target, cached, boardStore.selectedSource)
  try {
    try {
      await requestDeletion(standalone ? canonicalSessionPath(target) : conversationSessionPath(target), authority, target)
    } catch (error) {
      if (!(error instanceof ApiError && error.status === 404)) throw error
    }
    if (!owns()) return true
    reconcileSessionAfterCommit(id, "delete", () => {
      const epoch = selection.cleanupEpoch()
      if (epoch !== undefined) retireSelectedConversation(epoch, "delete")
      removeSessionRow(id)
    })
    return true
  } catch (error) {
    if (owns()) console.error("[conversation-session] delete failed", { sessionID: id, error })
    throw error
  } finally {
    finish()
  }
}

function retireSelectedConversation(epoch: number, action: "archive" | "delete") {
  abortChatRequest()
  retireConversationSource()
  stopSSE()
  resetSelectedLiveCursor()
  batch(() => {
    clearBoard()
    resetConversationProjection({ scrollIntent: "bottom", cause: `conversation-session-${action}` })
    setSelectedSource(null)
    setBoardStore("selectEpoch", epoch)
    setBoardStore("taskSwitching", false)
    restoreDraftComposerModel()
  })
}

type ArchiveTarget = { directory: string; authority: ApiAuthority } & (
  | { kind: "task"; taskID: string }
  | { kind: "mission"; sessionID: string }
  | { kind: "conversation"; sessionID: string; experience: ConversationExperience }
)

/** Snapshot the selection before dispatch, including navigation still in preflight. */
export function captureArchiveSelection(target: ArchiveTarget) {
  const selectionEpoch = boardStore.selectEpoch
  const admissionSequence = workspaceAdmissionSequence
  const directory = projectDirectoryKey(target.directory)
  const id = (target.kind === "task" ? target.taskID : target.sessionID).trim()
  const savedTask = settingsStore.workspaceTaskID.trim()
  const savedDirectory = projectDirectoryKey(settingsStore.workspaceDirectory)
  const selected = () => {
    const source = boardStore.selectedSource
    if (source?.id !== id || !source.directory || projectDirectoryKey(source.directory) !== directory) return false
    if (target.kind === "task") return source.kind === "task"
    return source.kind === "session" && source.sessionKind === target.kind &&
      (target.kind === "mission" || source.experience === target.experience)
  }
  const wasSelected = selected()
  const occurrenceCurrent = () => isApiAuthorityCurrent(target.authority) &&
    selectionEpoch === boardStore.selectEpoch && admissionSequence === workspaceAdmissionSequence
  return {
    admissionSequence,
    occurrenceCurrent,
    cleanupEpoch: () => wasSelected && occurrenceCurrent() && selected() ? selectionEpoch + 1 : undefined,
    ownsSavedTask: () => target.kind === "task" && occurrenceCurrent() && savedTask === id &&
      savedDirectory === directory && savedTask === settingsStore.workspaceTaskID.trim() &&
      savedDirectory === projectDirectoryKey(settingsStore.workspaceDirectory),
  }
}

export async function setConversationSessionArchived(
  target: ConversationSessionActionTarget,
  archived: boolean,
): Promise<{ settled: boolean; admissionSequence: number; cleanupEpoch?: number }> {
  const authority = target.authority ?? captureApiAuthority()
  assertApiAuthorityCurrent(authority)
  const id = target.sessionID.trim()
  if (!id || !target.directory.trim()) {
    throw new Error("setConversationSessionArchived: sessionID and directory are required")
  }
  const { owns, finish } = beginSessionAction(target, authority)
  const selection = captureArchiveSelection({ ...target, kind: "conversation", authority })
  const { admissionSequence } = selection
  const cached = conversationSessionStore.sessions.find((item) => item.id === id)
  const standalone = isStandaloneConversationTarget(target, cached, boardStore.selectedSource)
  let cleanupEpoch: number | undefined
  try {
    const request = {
      authority,
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(standalone ? { time: { archived: archived ? Date.now() : null } } : { archived }),
    } satisfies Parameters<typeof apiJson>[1]
    const path = standalone ? canonicalSessionPath(target) : conversationSessionPath(target, "/archive")
    const response = await settleArchiveState({
      authority,
      write: async () => assertConfirmedConversationArchive(
        standalone
          ? { session: await apiJson<ConversationSessionInfo>(path, archived ? serverSettledRequest(request) : request) }
          : await apiJson<ConversationSessionResponse>(path, archived ? serverSettledRequest(request) : request),
        target,
        archived,
        standalone,
      ),
      verify: async () => assertConfirmedConversationArchive(
        standalone
          ? await claimConversationSessionForSelection({ ...target, authority })
          : await readConversationSession({ ...target, authority }),
        target,
        archived,
        standalone,
      ),
    })
    if (!owns()) return { settled: false, admissionSequence }
    reconcileSessionAfterCommit(id, archived ? "archive" : "restore", () => {
      if (!archived) {
        setSessionRow(response.session)
        return
      }
      cleanupEpoch = selection.cleanupEpoch()
      if (cleanupEpoch !== undefined) retireSelectedConversation(cleanupEpoch, "archive")
      removeSessionRow(id)
    })
    return { settled: true, admissionSequence, cleanupEpoch }
  } catch (error) {
    if (owns()) console.error("[conversation-session] archive update failed", { sessionID: id, archived, error })
    throw error
  } finally {
    finish()
  }
}
