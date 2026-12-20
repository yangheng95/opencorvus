import { extractAssistantHabitGuardReview, extractUserHabitGuardReview } from "./habit-guard"
import {
  decodeProviderStreamError,
  isConversationDisplayMessagePartType,
  isConversationRenderableMessagePartType,
} from "@opencorvus-ai/transport-protocol"
import { requireTimelineOrderKey } from "./timeline-order"

/** Pending delivery belongs to each canonical user input, not its Session's activity. */
export function countPendingUserInputs(messages: Iterable<{ role?: unknown; pendingDelivery?: unknown }>): number {
  let count = 0
  for (const message of messages) {
    if (message.role === "user" && message.pendingDelivery === true) count += 1
  }
  return count
}

export function messagePartType(part: any): string {
  return String(part?.type || "")
}

export function toolAttachments(part: any): any[] {
  return Array.isArray(part?.state?.attachments)
    ? part.state.attachments
    : Array.isArray(part?.attachments)
      ? part.attachments
      : []
}

/** A Markdown label can select a known name for these bytes, never supply a new one. */
export function cardAttachmentFilename(parts: readonly any[], url: string, label: string): string | undefined {
  let name: string | undefined
  let ambiguous = false
  for (const part of parts) {
    const files = part.type === "file" ? [part] : part.type === "tool" ? toolAttachments(part) : undefined
    if (!files) continue
    for (const file of files) {
      if (file?.url !== url) continue
      if (typeof file.filename !== "string" || !file.filename) {
        ambiguous = true
        continue
      }
      if (file.filename === label) return file.filename
      if (name && name !== file.filename) ambiguous = true
      name = file.filename
    }
  }
  return ambiguous ? undefined : name
}

export function isBoundaryMessagePart(part: any): boolean {
  return messagePartType(part) === "boundary"
}

export function isCardRenderableMessagePartType(type: string): boolean {
  return isConversationRenderableMessagePartType(type)
}

export function isCardBodyMessagePart(part: any): boolean {
  const type = messagePartType(part)
  return Boolean(type && isConversationDisplayMessagePartType(type))
}

export function messagePartHasDisplayContent(part: any): boolean {
  if (!isCardBodyMessagePart(part)) return false
  const type = messagePartType(part)
  // Reasoning remains in the protocol/store for runtime evidence but is not
  // user-facing message-card content.
  if (type === "reasoning") return false
  if (type === "text") return Boolean(String(part?.text || "").trim())
  return true
}

export function messageFailurePresentation(reason: string, responseBody?: string): { reason: string; details?: string } {
  const packet = decodeProviderStreamError(reason)
  const details = responseBody?.trim() || (packet ? reason : undefined)
  return { reason: packet?.message ?? packet?.code ?? packet?.type ?? reason, details }
}

/** Canonical message cancellation, independent of translated reason text. */
export function isMessageAbortedError(error: unknown): boolean {
  if (!error || typeof error !== "object" || !("name" in error) || error.name !== "MessageAbortedError") return false
  if (!("data" in error) || !error.data || typeof error.data !== "object") return false
  return "message" in error.data && typeof error.data.message === "string"
}

export function assistantMessageFailure(info: any): { reason: string; details?: string; cancelled: boolean } | undefined {
  if (String(info?.role || "") !== "assistant" || !info?.error) return undefined
  const error = info.error
  if (typeof error === "object") {
    const reason = [error?.data?.message, error?.message, error?.name]
      .find((value) => typeof value === "string" && value.trim())?.trim()
    if (reason) {
      const cancelled = isMessageAbortedError(error)
      return {
        ...messageFailurePresentation(reason, JSON.stringify(error, null, 2)),
        cancelled,
      }
    }
  }
  throw new Error(`assistant message ${String(info.id || "")} has an error without a displayable reason`)
}

/** Read the canonical assistant result without inventing a message or Part. */
export function assistantStructuredResponseText(info: any): string | undefined {
  if (info?.role !== "assistant" || info.structured === undefined) return undefined
  return JSON.stringify(info.structured, null, 2)
}

export function structuredResponseDisplayKey(messageID: string): string {
  return JSON.stringify(["structured-response", messageID])
}

export function hasHabitGuardReview(info: unknown): boolean {
  return !!info && typeof info === "object" &&
    Boolean(extractAssistantHabitGuardReview(info) || extractUserHabitGuardReview(info))
}

export function conversationMessageHasDisplayContent(message: { info?: unknown; parts?: unknown } | null | undefined): boolean {
  return Boolean(
    hasHabitGuardReview(message?.info) ||
      assistantMessageFailure(message?.info) ||
      assistantStructuredResponseText(message?.info) !== undefined ||
      (Array.isArray(message?.parts) && message.parts.some(messagePartHasDisplayContent)),
  )
}

/** Parts rendered inside chronological collapsed execution disclosures. */
export function isCollapsedExecutionMessagePart(part: any): boolean {
  const type = messagePartType(part)
  if (type === "patch") return Array.isArray(part?.files) && part.files.length > 0
  return type === "tool"
}

/** Visible message content that forms a narrative section outside execution details. */
export function messagePartHasNarrativeContent(part: any): boolean {
  if (messagePartType(part) === "patch") return false
  return messagePartHasDisplayContent(part) && !isCollapsedExecutionMessagePart(part)
}

export interface MessagePartRenderRun {
  kind: "body" | "execution"
  parts: any[]
  startIndex: number
}

/** Stable task user-interface identity for one adjacent execution run.
 * Later tool or reasoning parts may extend the run, so only its canonical
 * first part owns the key. */
export function executionDisclosureKey(parts: any[]): string {
  const first = Array.isArray(parts) ? parts[0] : undefined
  const id = String(first?.id || "")
  const orderKey = requireTimelineOrderKey(first?.orderKey, `execution disclosure first part ${id}`)
  return executionDisclosureStorageKey(orderKey)
}

export function executionDisclosureStorageKey(orderKey: string): string {
  // A streamed draft and its admitted tool request share the Part ID but
  // have different timestamps. Protocol events still need their sequence.
  const [, , , , domain, id] = orderKey.split(":")
  return domain === "part" && id ? `execution:v2:part:${id}` : `execution:${orderKey}`
}

/** Whether a non-execution part produces visible content in the collapsed
 * transcript. Tool-only message boundaries and empty display parts are
 * transparent so they cannot fragment one visually consecutive execution run. */
function messagePartHasCollapsedBodyContent(parts: any[], index: number): boolean {
  const part = parts[index]
  const type = messagePartType(part)
  if (isBoundaryMessagePart(part)) return boundaryMessageHasNarrativeContent(parts, index)
  if (type === "reasoning" || type === "text") return messagePartHasDisplayContent(part)
  if (type === "patch") return false
  return true
}

/**
 * Partition one turn into chronological body/execution runs. Rendering owns
 * the single disclosure; this projection never moves a part from its source
 * position relative to narrative or message boundaries.
 */
export function partitionMessagePartRenderRuns(parts: any[], collapseWorkDetails: boolean): MessagePartRenderRun[] {
  const source = Array.isArray(parts) ? parts : []
  if (source.length === 0) return []
  if (!collapseWorkDetails) return [{ kind: "body", parts: source, startIndex: 0 }]

  const runs: MessagePartRenderRun[] = []
  for (const [index, part] of source.entries()) {
    const kind: MessagePartRenderRun["kind"] = isCollapsedExecutionMessagePart(part) ? "execution" : "body"
    if (kind === "body" && !messagePartHasCollapsedBodyContent(source, index)) continue
    const previous = runs.at(-1)
    if (previous?.kind === kind) previous.parts.push(part)
    else runs.push({ kind, parts: [part], startIndex: index })
  }
  return runs
}

/** A flattened boundary has collapsed body meaning only when its message
 * segment contains visible non-execution content. */
export function boundaryMessageHasNarrativeContent(parts: any[], boundaryIndex: number): boolean {
  const source = Array.isArray(parts) ? parts : []
  if (!isBoundaryMessagePart(source[boundaryIndex])) return false
  for (let index = boundaryIndex + 1; index < source.length; index += 1) {
    const part = source[index]
    if (isBoundaryMessagePart(part)) break
    if (messagePartHasNarrativeContent(part)) return true
  }
  return false
}
