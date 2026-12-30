import { sessionExecution } from "@/application/execution"
import { runWithInitializedIndependentProject } from "@/project/independent-project-execution"
import { Instance } from "@/project/instance"
import { Filesystem } from "@/util/filesystem"
import { MessageStore } from "./message-store"
import type { ExecutionCancellationOrigin } from "./prompt/cancellation"
import { SessionPromptOwner } from "./prompt/owner"
import { SessionPromptState } from "./prompt/state"

export type OwnerlessCancellationTarget = {
  readonly id: string
  readonly directory: string
}

/**
 * Single-source cancellation settlement for Sessions that have no live local or
 * remote Prompt owner (e.g., cold-recovered pending `question` or `permission`
 * tool waits). Settles unfinished assistant messages and their open tool parts
 * with explicit `MessageAbortedError` cancellation provenance in each Session's
 * owning project directory before pending interaction queues are cleared.
 */
export async function settleOwnerlessCancelledSessions(
  sessions: readonly OwnerlessCancellationTarget[],
  options: {
    readonly reason: string
    readonly cancellation?: ExecutionCancellationOrigin
    readonly signal?: AbortSignal
    readonly expectedInputMessageID?: string
  },
): Promise<number> {
  if (sessions.length === 0) return 0
  const unique = [...new Map(sessions.map((session) => [session.id, session])).values()]
  let settledCount = 0
  for (const session of unique) {
    options.signal?.throwIfAborted()
    if (SessionPromptState.hasOwnedPromptInAnyDirectory(session.id)) continue
    const owner = SessionPromptOwner.current(session.id)
    if (owner && SessionPromptOwner.observation(owner) !== "dead_or_reused") continue

    const unfinishedIDs = SessionPromptOwner.unfinishedAssistantMessageIDs(session.id)
    if (unfinishedIDs.length === 0) {
      if (owner) SessionPromptOwner.stopHandoff(session.id, { authority: owner, observation: "dead_or_reused" })
      continue
    }

    let exactMessages: { messageID: string; completedAt: number }[] | undefined
    if (options.expectedInputMessageID !== undefined) {
      const now = Date.now()
      const matching: { messageID: string; completedAt: number }[] = []
      for (const messageID of unfinishedIDs) {
        const message = await MessageStore.get({ sessionID: session.id, messageID })
        if (message.info.role === "assistant" && message.info.parentID === options.expectedInputMessageID) {
          matching.push({ messageID, completedAt: now })
        }
      }
      if (matching.length === 0) continue
      exactMessages = matching
    }

    const settleInProject = async () =>
      sessionExecution.get().terminalize(session.id, options.signal, exactMessages, undefined, {
        cancelled: {
          reason: options.reason,
          ...(options.cancellation ? { cancellation: options.cancellation } : {}),
        },
      })

    const inSameDirectory = (() => {
      try {
        return Filesystem.resolve(Instance.directory) === Filesystem.resolve(session.directory)
      } catch {
        return false
      }
    })()

    const settled = inSameDirectory
      ? await settleInProject()
      : await runWithInitializedIndependentProject({
          directory: session.directory,
          signal: options.signal,
          fn: settleInProject,
        })

    if (!options.expectedInputMessageID) {
      if (owner) SessionPromptOwner.stopHandoff(session.id, { authority: owner, observation: "dead_or_reused" })
      else SessionPromptOwner.stopHandoff(session.id)
    }
    if (settled) settledCount += 1
  }
  return settledCount
}
