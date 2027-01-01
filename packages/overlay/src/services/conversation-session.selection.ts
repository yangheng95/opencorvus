import type { WorkLedgerChatRow } from "@opencorvus-ai/transport-protocol"
import { setConversationStore, type ConversationExperience, type ConversationSessionInfo } from "../store/conversation-session"
import { projectDirectoryKey } from "../utils/project-directory"
import { apiJson, ApiError, type ApiAuthority } from "./api"
import { matchesArchiveState } from "./archive-state"
import type { WorkLedgerSelectionRead } from "./work-ledger"

export type ConversationSessionResponse = {
  session: ConversationSessionInfo
}

export type ConversationSessionActionTarget = {
  authority?: ApiAuthority
  sessionID: string
  directory: string
  experience: ConversationExperience
  standalone?: boolean
}

export function canonicalSessionPath(target: Pick<ConversationSessionActionTarget, "sessionID" | "directory">): string {
  const sessionID = target.sessionID.trim()
  const directory = target.directory.trim()
  if (!sessionID || !directory) throw new Error("canonicalSessionPath: sessionID and directory are required")
  const params = new URLSearchParams({ directory })
  return `session/${encodeURIComponent(sessionID)}?${params.toString()}`
}

export function isStandaloneConversationTarget(
  target: ConversationSessionActionTarget,
  session: ConversationSessionInfo | undefined,
  selectedSource: { kind?: string; id?: string; standalone?: boolean } | null | undefined,
): boolean {
  if (target.standalone === true) return true
  if (session) return !isWorkLedgerConversationSession(session)
  return (
    selectedSource?.kind === "session" &&
    selectedSource.id === target.sessionID.trim() &&
    Boolean(selectedSource.standalone)
  )
}

export function assertConfirmedConversationArchive(
  response: ConversationSessionResponse,
  target: ConversationSessionActionTarget,
  archived: boolean,
  standalone = false,
): ConversationSessionResponse {
  const session = response?.session
  const conversation = session?.metadata?.conversation
  if (
    !session ||
    session.id !== target.sessionID.trim() ||
    typeof session.directory !== "string" ||
    !session.directory ||
    projectDirectoryKey(session.directory) !== projectDirectoryKey(target.directory) ||
    typeof session.time?.updated !== "number"
  ) {
    throw new Error("The archive result returned a different or incomplete conversation identity.")
  }
  const identityValid = standalone
    ? session.kind === "assistant" || session.kind === "root"
    : session.kind === "assistant" &&
      Boolean(conversation) &&
      typeof conversation === "object" &&
      "experience" in conversation &&
      conversation.experience === target.experience &&
      "surface" in conversation &&
      conversation.surface === "right-sidebar"
  if (!identityValid) {
    throw new Error("The archive result returned a different or incomplete conversation identity.")
  }
  if (!matchesArchiveState(session.time.archived, archived)) {
    throw new Error("The selected conversation has not reached the requested archive state.")
  }
  return response
}

export function setSessionRow(session: ConversationSessionInfo): void {
  if (!session.id) return
  setConversationStore("sessions", (current) => [...current.filter(item => item.id !== session.id), session])
}

export function conversationSessionPath(target: ConversationSessionActionTarget, suffix = ""): string {
  const sessionID = target.sessionID.trim()
  const directory = target.directory.trim()
  if (!sessionID || !directory) throw new Error("conversationSessionSessionPath: sessionID and directory are required")
  const params = new URLSearchParams({ directory })
  return `coding/${target.experience}/session/${encodeURIComponent(sessionID)}${suffix}?${params.toString()}`
}

export function readConversationSession(target: ConversationSessionActionTarget, signal?: AbortSignal) {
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
    pendingInteractions: 0,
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

export async function claimConversationSessionForSelection(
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
