import { t } from "../utils/i18n"
import { ComposerCommandError } from "./composer-command"
import { batch } from "solid-js"
import { clearBoard, setBoardStore, setSelectedSource, boardStore, type BoardSource } from "../store/board"
import type { ConversationStopTarget, WorkLedgerSelectionRead } from "./work-ledger"
import type { WorkLedgerChatRow } from "@opencorvus-ai/transport-protocol"
import { messageStore, abortChatRequest, retireChatRequestProjection, setChatAttachments } from "../store/messages"
import {
  setConversationStore,
  beginSessionAction,
  type ConversationExperience,
  type ConversationSessionInfo,
} from "../store/conversation-session"
import { retireConversationSource, hydrateConversation, resetConversationProjection } from "./conversation"
import { startSSE, stopSSE } from "./sse"
import { resetSelectedLiveCursor } from "./selected-stream-cursor"
import { loadConversationUiStateForSource } from "../store/conversation-ui"
import { apiJson, ApiError, serverSettledRequest } from "./api"
import { matchesArchiveState, settleArchiveState, requestDeletion, type ArchiveDeletionOptions } from "./archive-state"
import {
  ApiAuthorityChangedError,
  captureApiAuthority,
  isApiAuthorityCurrent,
  assertApiAuthorityCurrent,
  type ApiAuthority,
} from "./api"
import { applyDirectory, ownsWorkspaceSelection } from "./workspace"
import { AppLog } from "../utils/log"
import { randomUUID } from "../utils/random-id"
import { formatErrorDetails } from "./diagnostics"
import type { WorkLedgerStreamEvent } from "./sse"
import { clearComposerModelProjection, projectComposerModelFromSession } from "./composer-model"
import { replaceWorkspaceLocation } from "./workspace-location"
import { captureComposerDraftRevision, composerSubmission, moveComposerDraft, workspaceComposerDraftKey } from "./composer-draft"
import { projectDirectoryKey } from "../utils/project-directory"

type ConversationSessionResponse = {
  session: ConversationSessionInfo
}

export type SelectConversationSessionOptions = {
  authority?: ApiAuthority
  sessionID: string
  directory: string
  experience: ConversationExperience
  signal?: AbortSignal
  selectionEpoch: number
  preserveComposerAttachments?: boolean
}

export type ConversationSessionActionTarget = {
  authority?: ApiAuthority
  sessionID: string
  directory: string
  experience: ConversationExperience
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

function setSessionRow(session: ConversationSessionInfo): void {
  if (!session.id) return
  setConversationStore("sessions", (current) => [...current.filter(item => item.id !== session.id), session])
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

function conversationSessionPath(target: ConversationSessionActionTarget, suffix = ""): string {
  const sessionID = target.sessionID.trim()
  const directory = target.directory.trim()
  if (!sessionID || !directory) throw new Error("conversationSessionSessionPath: sessionID and directory are required")
  const params = new URLSearchParams({ directory })
  return `coding/${target.experience}/session/${encodeURIComponent(sessionID)}${suffix}?${params.toString()}`
}

function readConversationSession(target: ConversationSessionActionTarget, signal?: AbortSignal) {
  return apiJson<ConversationSessionResponse>(conversationSessionPath(target), { authority: target.authority, signal })
}

/**
 * Validates that a canonical `GET /session/:id` record can be opened on the
 * requested conversation surface (`chat` or `work`), accepting both right-sidebar
 * conversations and standalone top-level assistant sessions while rejecting
 * missions and cross-experience mismatches.
 */
export function validateConversationSelectionSession(
  session: ConversationSessionInfo,
  target: Pick<ConversationSessionActionTarget, "sessionID" | "experience">,
): ConversationSessionInfo {
  const expectedID = target.sessionID.trim()
  if (session.id !== expectedID) {
    throw new Error(`Conversation session mismatch: expected ${expectedID}, received ${session.id}`)
  }
  const metadata = session.metadata && typeof session.metadata === "object" ? session.metadata : undefined
  if (session.kind === "mission" || (metadata && "mission" in metadata && metadata.mission)) {
    throw new Error(`Session ${expectedID} is a Mission and cannot open as a conversation`)
  }
  const conversation =
    metadata && "conversation" in metadata && metadata.conversation && typeof metadata.conversation === "object"
      ? (metadata.conversation as { experience?: unknown })
      : undefined
  if (conversation?.experience === "chat" || conversation?.experience === "work") {
    if (conversation.experience !== target.experience) {
      throw new Error(`Session ${expectedID} belongs to ${conversation.experience}, not ${target.experience}`)
    }
    return session
  }
  const parentID = "parentID" in session ? (session as { parentID?: unknown }).parentID : undefined
  if (target.experience === "chat" && (session.kind === "assistant" || session.kind === "root") && !parentID) {
    return session
  }
  throw new Error(`Session ${expectedID} is not a ${target.experience} conversation`)
}

export function isWorkLedgerConversationSession(session: ConversationSessionInfo): boolean {
  const conversation =
    session.metadata && typeof session.metadata === "object" && !Array.isArray(session.metadata)
      ? (session.metadata.conversation as { experience?: unknown })
      : undefined
  return conversation?.experience === "chat" || conversation?.experience === "work"
}

export function standaloneConversationWorkLedgerRow(
  session: ConversationSessionInfo,
  fallbackDirectory: string,
): WorkLedgerChatRow {
  const created = typeof session.time?.created === "number" ? session.time.created : 0
  const updated = typeof session.time?.updated === "number" ? session.time.updated : created
  const directory = String(session.directory || fallbackDirectory).trim()
  return {
    kind: "chat",
    experience: "chat",
    id: session.id,
    sessionID: session.id,
    title: String(session.title ?? "").trim(),
    directory,
    created,
    started: created,
    updated,
    pinned: session.time?.pinned !== undefined,
    ...(session.time?.archived !== undefined ? { archived: session.time.archived } : {}),
    status: "idle",
  }
}

export async function readStandaloneConversationSelection(
  input: {
    id: string
    directory: string
    authority: ApiAuthority
    key: string
    signal?: AbortSignal
  },
  previous: WorkLedgerSelectionRead | undefined,
): Promise<WorkLedgerSelectionRead> {
  const { key } = input
  try {
    const claimed = await claimConversationSessionForSelection(
      { sessionID: input.id, directory: input.directory, experience: "chat", authority: input.authority },
      input.signal,
    )
    setSessionRow(claimed.session)
    return { kind: "current", key, row: standaloneConversationWorkLedgerRow(claimed.session, input.directory) }
  } catch (cause) {
    const temporary =
      (cause instanceof ApiError && (cause.status >= 500 || cause.status === 408 || cause.status === 429)) ||
      cause instanceof TypeError ||
      (cause instanceof DOMException && cause.name === "TimeoutError")
    const row = previous?.key === key && temporary ? previous.row : null
    return { kind: "unavailable", key, row, cause }
  }
}

async function claimConversationSessionForSelection(
  target: ConversationSessionActionTarget,
  signal?: AbortSignal,
): Promise<ConversationSessionResponse> {
  const sessionID = target.sessionID.trim()
  const directory = target.directory.trim()
  if (!sessionID || !directory) throw new Error("claimConversationSessionForSelection: sessionID and directory are required")
  const params = new URLSearchParams({ directory })
  const session = await apiJson<ConversationSessionInfo>(
    `session/${encodeURIComponent(sessionID)}?${params.toString()}`,
    { authority: target.authority, signal },
  )
  return { session: validateConversationSelectionSession(session, target) }
}

function confirmedConversationArchive(
  response: ConversationSessionResponse,
  target: ConversationSessionActionTarget,
  archived: boolean,
): ConversationSessionResponse {
  const session = response?.session
  const conversation = session?.metadata?.conversation
  if (
    session?.id !== target.sessionID.trim() ||
    session.kind !== "assistant" ||
    !session.directory ||
    projectDirectoryKey(session.directory) !== projectDirectoryKey(target.directory) ||
    !conversation || typeof conversation !== "object" ||
    !("experience" in conversation) || conversation.experience !== target.experience ||
    !("surface" in conversation) || conversation.surface !== "right-sidebar" ||
    typeof session.time?.updated !== "number"
  ) {
    throw new Error("The archive result returned a different or incomplete conversation identity.")
  }
  if (!matchesArchiveState(session.time.archived, archived)) {
    throw new Error("The selected conversation has not reached the requested archive state.")
  }
  return response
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
  if (!isApiAuthorityCurrent(authority)) return sessionIDFromResponse(response)
  if (!ownsWorkspaceSelection(selectionEpoch)) {
    throw new DOMException("Conversation creation superseded", "AbortError")
  }
  assertNotAborted(options.signal)
  if (options.composerDraftKey)
    moveComposerDraft(options.composerDraftKey, workspaceComposerDraftKey("", sessionIDFromResponse(response), ""))
  options.onSessionCreated?.(sessionIDFromResponse(response))
  setSessionRow(response.session)
  try {
    return await selectConversationSession({
      authority,
      sessionID: sessionIDFromResponse(response),
      directory: String(response.session.directory || ""),
      experience: options.experience,
      signal: options.signal,
      selectionEpoch,
      preserveComposerAttachments: Boolean(options.composerDraftKey),
    })
  } catch (error) {
    // Creation already has its canonical receipt; retired view hydration does not undo it.
    if (!isApiAuthorityCurrent(authority) && error instanceof ApiAuthorityChangedError)
      return sessionIDFromResponse(response)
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
  const requestID = draftKey && captureComposerDraftRevision(draftKey)
    ? (await composerSubmission(draftKey, JSON.stringify([...scope, options.experience, model ?? null, variant ?? null]))).messageID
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
  const currentActivation = (async () => {
    const sessionID = requestedSessionID
    const stale = () => !isApiAuthorityCurrent(authority) || !ownsWorkspaceSelection(selectionEpoch)
    assertNotAborted(options.signal)
    const claimed = await claimConversationSessionForSelection({
      sessionID, directory: inputDirectory, experience: options.experience, authority,
    }, options.signal)
    if (stale()) throw new DOMException("Coding assistant selection superseded", "AbortError")
    if (claimed?.session) setSessionRow(claimed.session)
    const directory = String(claimed?.session?.directory || "").trim()
    if (!directory) throw new Error("selectConversationSession: session directory is required")
    assertNotAborted(options.signal)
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
      isApiAuthorityCurrent(authority) &&
      ownsWorkspaceSelection(selectionEpoch) &&
      boardStore.selectedSource?.kind === "session" &&
      boardStore.selectedSource.id === requestedSessionID
    ) {
      clearComposerModelProjection()
      batch(() => {
        clearBoard()
        resetConversationProjection({ scrollIntent: "bottom", cause: "conversation-session-switch-failed" })
        setSelectedSource(null)
      })
    }
    throw error
  } finally {
    if (isApiAuthorityCurrent(authority) && ownsWorkspaceSelection(selectionEpoch))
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
  try {
    const response = (await apiJson(conversationSessionPath(target), {
      authority,
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ title: trimmed }),
    })) as ConversationSessionResponse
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
  const selectionEpoch = boardStore.selectEpoch
  const wasSelected = isConversationSource() && boardStore.selectedSource?.id === id
  try {
    try {
      await requestDeletion(conversationSessionPath(target), authority, target)
    } catch (error) {
      if (!(error instanceof ApiError && error.status === 404)) throw error
    }
    if (!owns()) return true
    reconcileSessionAfterCommit(id, "delete", () => {
      if (wasSelected && selectionEpoch === boardStore.selectEpoch) {
        abortChatRequest()
        retireConversationSource()
        stopSSE()
        resetSelectedLiveCursor()
        batch(() => {
          clearBoard()
          resetConversationProjection({ scrollIntent: "bottom", cause: "conversation-session-delete" })
          setSelectedSource(null)
          setBoardStore("selectEpoch", (value: number) => value + 1)
          setBoardStore("taskSwitching", false)
        })
      }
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

export async function setConversationSessionArchived(
  target: ConversationSessionActionTarget,
  archived: boolean,
): Promise<void> {
  const authority = target.authority ?? captureApiAuthority()
  assertApiAuthorityCurrent(authority)
  const id = target.sessionID.trim()
  if (!id || !target.directory.trim()) {
    throw new Error("setConversationSessionArchived: sessionID and directory are required")
  }
  const { owns, finish } = beginSessionAction(target, authority)
  const selectionEpoch = boardStore.selectEpoch
  const wasSelected = isConversationSource() && boardStore.selectedSource?.id === id
  try {
    const request = {
      authority,
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ archived }),
    } satisfies Parameters<typeof apiJson>[1]
    const path = conversationSessionPath(target, "/archive")
    const response = await settleArchiveState({
      authority,
      write: async () => confirmedConversationArchive(
        await apiJson<ConversationSessionResponse>(path, archived ? serverSettledRequest(request) : request),
        target,
        archived,
      ),
      verify: async () => confirmedConversationArchive(
        await readConversationSession({ ...target, authority }),
        target,
        archived,
      ),
    })
    if (!owns()) return
    reconcileSessionAfterCommit(id, archived ? "archive" : "restore", () => {
      if (!archived) {
        setSessionRow(response.session)
        return
      }
      if (wasSelected && selectionEpoch === boardStore.selectEpoch) {
        abortChatRequest()
        retireConversationSource()
        stopSSE()
        resetSelectedLiveCursor()
        batch(() => {
          clearBoard()
          resetConversationProjection({ scrollIntent: "bottom", cause: "conversation-session-archive" })
          setSelectedSource(null)
          setBoardStore("selectEpoch", (value: number) => value + 1)
          setBoardStore("taskSwitching", false)
        })
      }
      removeSessionRow(id)
    })
  } catch (error) {
    if (owns()) console.error("[conversation-session] archive update failed", { sessionID: id, archived, error })
    throw error
  } finally {
    finish()
  }
}
