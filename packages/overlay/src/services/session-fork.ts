import { createSignal } from "solid-js"
import { apiJson, captureApiAuthority, type ApiAuthority } from "./api"
import { directoryScopedPath } from "./task-path"
import type { CardNode } from "../store/card-tree"
import { appStore } from "../store/app"
import { boardStore } from "../store/board"
import type { WorkLedgerChatRow } from "./work-ledger"
import { isImplicitProjectDirectory, projectDirectoryKey } from "../utils/project-directory"

const CONVERSATION_TURN_FORK_EVENT = "opencorvus:conversation-turn-fork"

const [turnForkEnabled, setTurnForkEnabledSignal] = createSignal(false)

export function setTurnForkEnabled(enabled: boolean): void {
  setTurnForkEnabledSignal(enabled)
}

export function isTurnForkEnabled(): boolean {
  return turnForkEnabled()
}

export type SessionForkIsolation = "shared" | "worktree"

export interface SessionForkRequest {
  sessionID: string
  directory: string
  requestID?: string
  messageID?: string
  throughMessageID?: string
  isolation?: SessionForkIsolation
  settledOnly?: boolean
  title?: string
  authority?: ApiAuthority
}

export interface ForkedSessionResponse {
  id: string
  slug: string
  projectID: string
  directory: string
  title: string
  kind: string
  metadata?: Record<string, unknown>
  time: {
    created: number
    updated: number
    archived?: number
    pinned?: number
  }
}

export interface TurnForkBoundary {
  mode: "before_message" | "through_message"
  sessionID: string
  messageID?: string
  throughMessageID?: string
  initialDraft?: string
}

interface TurnForkEventDetail extends TurnForkBoundary {
  handle: (result: void | Promise<void>) => void
}

export function compactWorktreeBranchLabel(branch: string): string {
  const trimmed = branch.trim()
  if (!trimmed) return ""
  const strippedFork = trimmed.replace(/^opencorvus\/fork-/i, "")
  if (strippedFork !== trimmed && strippedFork) return strippedFork
  const lastSlash = trimmed.lastIndexOf("/")
  if (lastSlash >= 0 && lastSlash < trimmed.length - 1) return trimmed.slice(lastSlash + 1)
  return trimmed
}

export function forkConversationSession(input: SessionForkRequest): Promise<ForkedSessionResponse> {
  return apiJson<ForkedSessionResponse>(
    directoryScopedPath(`session/${encodeURIComponent(input.sessionID)}/fork`, input.directory),
    {
      method: "POST",
      authority: input.authority,
      timeoutMilliseconds: input.isolation === "worktree" ? null : undefined,
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        ...(input.requestID ? { requestID: input.requestID } : {}),
        ...(input.messageID ? { messageID: input.messageID } : {}),
        ...(input.throughMessageID ? { throughMessageID: input.throughMessageID } : {}),
        ...(input.isolation ? { isolation: input.isolation } : {}),
        ...(input.settledOnly !== undefined ? { settledOnly: input.settledOnly } : {}),
        ...(input.title ? { title: input.title } : {}),
      }),
    },
  )
}

export function listConversationForks(input: {
  sessionID: string
  directory: string
  authority?: ApiAuthority
  signal?: AbortSignal
}): Promise<ForkedSessionResponse[]> {
  return apiJson<ForkedSessionResponse[]>(
    directoryScopedPath(`session/${encodeURIComponent(input.sessionID)}/forks`, input.directory),
    {
      authority: input.authority,
      signal: input.signal,
    },
  )
}

export function canForkChatInWorktree(
  row: Pick<WorkLedgerChatRow, "directory" | "projectDirectory" | "archived">,
): boolean {
  if (row.archived !== undefined) return false
  const baseDirectory = (row.projectDirectory || row.directory || "").trim()
  if (!baseDirectory || isImplicitProjectDirectory(baseDirectory)) return false
  if (
    appStore.connected &&
    boardStore.metadataAuthorityRevision === captureApiAuthority().revision &&
    !boardStore.vcsLoading &&
    !boardStore.vcsError &&
    (projectDirectoryKey(boardStore.vcsDirectory) === projectDirectoryKey(baseDirectory) ||
      projectDirectoryKey(boardStore.vcsDirectory) === projectDirectoryKey(row.directory || "")) &&
    boardStore.vcs?.initialized === false
  ) {
    return false
  }
  return true
}

export function resolveTurnForkBoundary(
  node: CardNode,
  isUser: boolean,
  answerText: string,
): TurnForkBoundary | undefined {
  if (!turnForkEnabled()) return undefined
  const selected = boardStore.selectedSource
  if (!selected || selected.kind !== "session") return undefined
  if (selected.sessionKind !== "conversation") return undefined
  if (node.parentSessionID) return undefined
  if (node.sessionID && node.sessionID !== selected.id) return undefined
  if (node.status === "running" || node.status === "pending") return undefined

  if (isUser) {
    let firstMessageID = typeof node.messageID === "string" && node.messageID.trim() ? node.messageID.trim() : ""
    if (!firstMessageID && Array.isArray(node.parts)) {
      for (const part of node.parts) {
        const candidate = typeof part?.messageID === "string" ? part.messageID.trim() : ""
        if (candidate) {
          firstMessageID = candidate
          break
        }
      }
    }
    if (!firstMessageID) return undefined
    const draft = answerText.trim()
    return {
      mode: "before_message",
      sessionID: selected.id,
      messageID: firstMessageID,
      ...(draft ? { initialDraft: draft } : {}),
    }
  }

  let lastMessageID = ""
  if (Array.isArray(node.parts)) {
    for (let index = node.parts.length - 1; index >= 0; index -= 1) {
      const candidate = typeof node.parts[index]?.messageID === "string" ? node.parts[index].messageID.trim() : ""
      if (candidate) {
        lastMessageID = candidate
        break
      }
    }
  }
  if (!lastMessageID && typeof node.messageID === "string" && node.messageID.trim()) {
    lastMessageID = node.messageID.trim()
  }
  if (!lastMessageID) return undefined
  return {
    mode: "through_message",
    sessionID: selected.id,
    throughMessageID: lastMessageID,
  }
}

export function requestTurnFork(request: TurnForkBoundary): Promise<void> {
  if (typeof window === "undefined") return Promise.resolve()
  return new Promise<void>((resolve, reject) => {
    let handled = false
    const detail: TurnForkEventDetail = {
      ...request,
      handle: (result) => {
        handled = true
        void Promise.resolve(result).then(resolve, reject)
      },
    }
    window.dispatchEvent(new CustomEvent(CONVERSATION_TURN_FORK_EVENT, { detail }))
    if (!handled) resolve()
  })
}

export function listenTurnFork(handler: (request: TurnForkBoundary) => void | Promise<void>): () => void {
  const listener = (event: Event) => {
    const detail = (event as CustomEvent<TurnForkEventDetail>).detail
    if (!detail?.sessionID || typeof detail.handle !== "function") return
    detail.handle(handler(detail))
  }
  window.addEventListener(CONVERSATION_TURN_FORK_EVENT, listener)
  return () => window.removeEventListener(CONVERSATION_TURN_FORK_EVENT, listener)
}
