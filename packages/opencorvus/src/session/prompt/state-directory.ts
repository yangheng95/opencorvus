import { Instance } from "../../project/instance"
import { Filesystem } from "../../util/filesystem"
import { Message } from "../message"
import { ExecutionCancellationError } from "./cancellation"
import { type ManagedWorktreeSessionOwnerAuthority } from "@/worktree/managed-session-owner"
import { SessionPromptOwner } from "./owner"
import type { SessionWakeHub } from "../wake-hub"

export type ResultMode = "reply" | "summary"

// Sessions manage their exact prompt controller via explicit cancel(sessionID).
export type PromptState = Record<
  string,
  {
    abort: AbortController
    messageIDs: Set<string>
    latestMessageID?: string
    callbacks: {
      resolve(input: Message.WithParts): void
      reject(reason?: unknown): void
      resultMode: ResultMode
      replyToMessageID?: string
      summaryControlID?: string
    }[]
    finished: Promise<void>
    finish(error?: unknown): void
    reusable: Promise<void>
    reuse(error?: unknown): void
    standby?: { wait?: SessionWakeHub.IdleWait }
    terminating?: "closing" | "releasing"
    cancellationSettlementRequired?: boolean
    timeCreated: number
    timeUpdated: number
    timeCancelled?: number
    cancellation?: ExecutionCancellationError
    durableOwner: SessionPromptOwner.Authority
    directoryOwnership: Disposable
    ownerLifecycle?: Disposable
    worktreeOwnerAuthority: ManagedWorktreeSessionOwnerAuthority
  }
>

function createPromptState(): PromptState {
  return {}
}

export const statesByDirectory = new Map<string, PromptState>()
export const sessionDirectoryIndex = new Map<string, string>()

export function directoryKey(directory?: string) {
  return Filesystem.resolve(directory ?? Instance.directory)
}

export function stateEntry(directory?: string) {
  const key = directoryKey(directory)
  let promptState = statesByDirectory.get(key)
  if (!promptState) {
    promptState = createPromptState()
    statesByDirectory.set(key, promptState)
  }
  return { key, promptState }
}

export function existingStateEntry(directory?: string) {
  const key = directoryKey(directory)
  return { key, promptState: statesByDirectory.get(key) }
}

export function existingStateEntryBySessionID(sessionID: string) {
  const key = sessionDirectoryIndex.get(sessionID)
  if (key === undefined) return undefined
  const promptState = statesByDirectory.get(key)
  return promptState?.[sessionID] ? { key, promptState } : undefined
}

export function existingStateEntryByAbort(sessionID: string, abort: AbortSignal) {
  const entry = existingStateEntryBySessionID(sessionID)
  return entry?.promptState[sessionID]?.abort.signal === abort ? entry : undefined
}

export function existingStateEntryForSession(sessionID: string, directory?: string) {
  if (directory !== undefined) return existingStateEntry(directory)
  return existingStateEntryBySessionID(sessionID) ?? { key: undefined, promptState: undefined }
}

export function deleteDirectoryIfEmpty(key: string, promptState: PromptState) {
  if (Object.keys(promptState).length === 0 && statesByDirectory.get(key) === promptState) {
    statesByDirectory.delete(key)
  }
}
