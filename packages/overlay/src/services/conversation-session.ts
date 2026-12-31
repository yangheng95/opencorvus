import type { GlobalChatStartData, GlobalChatStartResponse } from "@opencorvus-ai/sdk"
import { t } from "../utils/i18n"
import { ComposerCommandError } from "./composer-command"
import { batch } from "solid-js"
import { clearBoard, setBoardStore, setSelectedSource, boardStore, type BoardSource } from "../store/board"
import { retireChatRequestProjection, setChatAttachments } from "../store/messages"
import { type ConversationExperience, type ConversationSessionInfo } from "../store/conversation-session"
import { retireConversationSource, hydrateConversation, resetConversationProjection } from "./conversation"
import { startSSE, stopSSE } from "./sse"
import { resetSelectedLiveCursor } from "./selected-stream-cursor"
import { loadConversationUiStateForSource } from "../store/conversation-ui"
import {
  apiJson,
  serverSettledRequest,
  ApiAuthorityChangedError,
  captureApiAuthority,
  isApiAuthorityCurrent,
  assertApiAuthorityCurrent,
  type ApiAuthority,
} from "./api"
import { applyDirectory, ownsWorkspaceSelection } from "./workspace"
import { randomUUID } from "../utils/random-id"
import type { WorkLedgerStreamEvent } from "./sse"
import { clearComposerModelProjection, restoreDraftComposerModel, projectComposerModelFromSession } from "./composer-model"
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
import {
  claimConversationSessionForSelection,
  isWorkLedgerConversationSession,
  setSessionRow,
  validateConversationSelectionSession,
  type ConversationSessionActionTarget,
  type ConversationSessionResponse,
} from "./conversation-session.selection"

import { isConversationSource } from "./conversation-session.actions"
export {
  isConversationSource, renameConversationSession, stopConversationSession, deleteConversationSession,
  captureArchiveSelection, setConversationSessionArchived,
} from "./conversation-session.actions"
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

type SelectConversationSessionOptions = ConversationSessionActionTarget & {
  signal?: AbortSignal
  selectionEpoch: number
  preserveComposerAttachments?: boolean
  /** Authoritative session just returned by creation API; skips redundant GET /session/:id. */
  initialSession?: ConversationSessionInfo
}

type ActiveConversationHandoff = {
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

export function conversationSourceExperience(
  source: BoardSource | null = boardStore.selectedSource,
): ConversationExperience | undefined {
  if (source?.kind !== "session" || source.sessionKind !== "conversation") return undefined
  return source.experience
}

function assertCreationCurrent(authority: ApiAuthority, selectionEpoch: number, signal?: AbortSignal): void {
  assertApiAuthorityCurrent(authority)
  if (!ownsWorkspaceSelection(selectionEpoch)) throw new DOMException("Conversation creation superseded", "AbortError")
  assertNotAborted(signal)
}

async function createConversationSessionFromPath(options: {
  authority?: ApiAuthority
  selectionEpoch: number
  path: string
  experience: ConversationExperience
  signal?: AbortSignal
  body: () => Promise<Record<string, unknown>>
  composerDraftKey?: string
  onSessionCreated?: (sessionID: string, directory?: string) => void
  allowBackgroundCompletion?: boolean
}): Promise<string> {
  const authority = options.authority ?? captureApiAuthority()
  const selectionEpoch = options.selectionEpoch
  assertCreationCurrent(authority, selectionEpoch, options.signal)
  const body = await options.body()
  const requestID = typeof body.requestID === "string" ? body.requestID : undefined
  assertCreationCurrent(authority, selectionEpoch, options.signal)
  const response = await apiJson<ConversationSessionResponse>(options.path, serverSettledRequest({
    authority,
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
    signal: options.signal,
  }))
  const createdSessionID = sessionIDFromResponse(response)
  const createdDirectory = String(response.session.directory || "")
  if (!isApiAuthorityCurrent(authority)) {
    if (options.composerDraftKey && requestID) forgetComposerSubmission(options.composerDraftKey, requestID)
    return createdSessionID
  }
  setSessionRow(response.session)
  if (!ownsWorkspaceSelection(selectionEpoch)) {
    if (options.composerDraftKey && requestID) forgetComposerSubmission(options.composerDraftKey, requestID)
    if (options.allowBackgroundCompletion && !options.signal?.aborted) {
      if (options.composerDraftKey) {
        moveComposerDraft(options.composerDraftKey, workspaceComposerDraftKey("", createdSessionID, ""))
      }
      options.onSessionCreated?.(createdSessionID, createdDirectory)
      return createdSessionID
    }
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
  options.onSessionCreated?.(createdSessionID, createdDirectory)
  try {
    return await selectConversationSession({
      authority,
      sessionID: createdSessionID,
      directory: createdDirectory,
      experience: options.experience,
      signal: options.signal,
      selectionEpoch,
      preserveComposerAttachments: Boolean(options.composerDraftKey),
      initialSession: response.session,
    })
  } catch (error) {
    // Creation already has its canonical receipt; retired view hydration does not undo it.
    if (!isApiAuthorityCurrent(authority) && error instanceof ApiAuthorityChangedError)
      return createdSessionID
    if (
      options.allowBackgroundCompletion &&
      isApiAuthorityCurrent(authority) &&
      !ownsWorkspaceSelection(selectionEpoch) &&
      error instanceof DOMException &&
      error.name === "AbortError"
    ) {
      return createdSessionID
    }
    throw error
  }
}

function conversationModelOptions(options: { model?: string; variant?: string }) {
  const model = options.model?.trim()
  const variant = options.variant?.trim()
  return { ...(model ? { model } : {}), ...(variant ? { variant } : {}) }
}

export async function startGlobalChat(options: {
  authority: ApiAuthority
  selectionEpoch: number
  composerDraftKey: string
  text: string
  model?: string
  variant?: string
  onDispatch: () => void
}): Promise<GlobalChatStartResponse> {
  const { authority, selectionEpoch, composerDraftKey } = options
  assertCreationCurrent(authority, selectionEpoch)
  const path: GlobalChatStartData["url"] = "/global/chat/start"
  const payload = { text: options.text, ...conversationModelOptions(options) }
  const { messageID: requestID } = await composerSubmission(composerDraftKey, JSON.stringify([path, payload]))
  assertCreationCurrent(authority, selectionEpoch)
  options.onDispatch()
  const receipt = await apiJson<GlobalChatStartResponse>(path, serverSettledRequest({
    authority,
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ requestID, ...payload } satisfies GlobalChatStartData["body"]),
  }))
  if (receipt?.requestID !== requestID || !receipt.messageID?.trim() ||
      !receipt.session?.id?.trim() || !receipt.session.directory?.trim()) {
    throw new Error(t("chat.send_unconfirmed_inline"))
  }
  return receipt
}

async function conversationCreationRequestBody(scope: readonly string[], options: {
  experience: ConversationExperience
  composerDraftKey?: string
  model?: string
  variant?: string
}): Promise<Record<string, unknown>> {
  const selection = conversationModelOptions(options)
  const draftKey = options.composerDraftKey
  const draft = draftKey ? captureComposerDraftRevision(draftKey) : undefined
  const requestID = draftKey && draft
    ? (
        await composerSubmission(
          draftKey,
          JSON.stringify([
            ...scope,
            options.experience,
            selection.model ?? null,
            selection.variant ?? null,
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
  return { requestID, ...selection }
}

export async function createConversationSession(options: {
  authority?: ApiAuthority
  selectionEpoch: number
  directory: string
  experience: ConversationExperience
  model?: string
  variant?: string
  composerDraftKey?: string
  onSessionCreated?: (sessionID: string, directory?: string) => void
  allowBackgroundCompletion?: boolean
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
    allowBackgroundCompletion: options.allowBackgroundCompletion,
  })
}

export async function createGlobalConversationSession(options: {
  authority?: ApiAuthority
  selectionEpoch: number
  experience: ConversationExperience
  model?: string
  variant?: string
  composerDraftKey?: string
  onSessionCreated?: (sessionID: string, directory?: string) => void
  allowBackgroundCompletion?: boolean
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
    allowBackgroundCompletion: options.allowBackgroundCompletion,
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
  return apiJson<boolean>(`session/${encodeURIComponent(sessionID)}/summarize?${params.toString()}`, serverSettledRequest({
    authority: input.authority ?? captureApiAuthority(),
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ providerID, modelID, auto: false }),
    signal: input.signal,
  }))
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
    const claimed = options.initialSession
      ? {
          session: validateConversationSelectionSession(options.initialSession, {
            sessionID,
            experience: options.experience,
          }),
        }
      : await claimConversationSessionForSelection({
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
