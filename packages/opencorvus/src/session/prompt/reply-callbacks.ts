import { type PromptState, existingStateEntryForSession } from "./state-directory"
import { partition } from "remeda"
import { Message } from "../message"
import type { ResultMode } from "./state-directory"

export function attachedReplyTargets(sessionID: string, directory?: string): string[] {
  const match = existingStateEntryForSession(sessionID, directory).promptState?.[sessionID]
  return (
    match?.callbacks.flatMap((callback) =>
      callback.resultMode === "reply" && callback.replyToMessageID !== undefined ? [callback.replyToMessageID] : [],
    ) ?? []
  )
}

export function hasAttachedPromptWork(sessionID: string, directory?: string): boolean {
  return (existingStateEntryForSession(sessionID, directory).promptState?.[sessionID]?.callbacks.length ?? 0) > 0
}

function callbackMatchesResult(
  callback: PromptState[string]["callbacks"][number],
  result: Message.WithParts,
  resultMode: ResultMode,
  summaryControlID?: string,
): boolean {
  if (callback.resultMode !== resultMode) return false
  if (resultMode === "summary") return callback.summaryControlID === summaryControlID
  return (
    result.info.role === "assistant" &&
    (callback.replyToMessageID === undefined || Message.acceptsInputMessage(result.info, callback.replyToMessageID))
  )
}

export function hasCallbacksBeyondResult(
  sessionID: string,
  result: Message.WithParts,
  directory: string | undefined,
  resultMode: ResultMode,
  summaryControlID?: string,
): boolean {
  const s = existingStateEntryForSession(sessionID, directory).promptState?.[sessionID]
  return s?.callbacks.some((callback) => !callbackMatchesResult(callback, result, resultMode, summaryControlID)) ?? false
}

export function hasCallbacksBeyondSummaryControl(
  sessionID: string,
  directory: string | undefined,
  summaryControlID: string,
): boolean {
  const s = existingStateEntryForSession(sessionID, directory).promptState?.[sessionID]
  return (
    s?.callbacks.some(
      (callback) => !(callback.resultMode === "summary" && callback.summaryControlID === summaryControlID),
    ) ?? false
  )
}

export function flushCallbacks(
  sessionID: string,
  result: Message.WithParts,
  directory?: string,
  resultMode: ResultMode = "reply",
  summaryControlID?: string,
): number {
  const s = existingStateEntryForSession(sessionID, directory).promptState?.[sessionID]
  if (!s) return 0
  s.timeUpdated = Date.now()
  const matches = (callback: (typeof s.callbacks)[number]) =>
    callbackMatchesResult(callback, result, resultMode, summaryControlID)
  const [matching, remaining] = partition(s.callbacks, matches)
  s.callbacks = remaining
  for (const callback of matching) callback.resolve(result)
  return matching.length
}

export function rejectAttachedCallbacks(
  sessionID: string,
  error: unknown,
  directory: string | undefined,
  resultMode: ResultMode,
  replyToMessageID: string | undefined,
  summaryControlID?: string,
): number {
  const s = existingStateEntryForSession(sessionID, directory).promptState?.[sessionID]
  if (!s) return 0
  const matches = (callback: (typeof s.callbacks)[number]) =>
    callback.resultMode === resultMode &&
    callback.replyToMessageID === replyToMessageID &&
    callback.summaryControlID === summaryControlID
  const [matching, remaining] = partition(s.callbacks, matches)
  s.callbacks = remaining
  for (const callback of matching) callback.reject(error)
  return matching.length
}
