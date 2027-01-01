import type { Part, FilePart } from "@opencorvus-ai/sdk"
import type { InteractionData } from "../services/interaction-reply"

export type InteractionPart = {
  type: "interaction-permission" | "interaction-question"
  phase: "pending" | "request" | "response"
  interaction: InteractionData
  orderKey?: string
  id?: string
  messageID?: string
  sessionID?: string
}

export type ReviewReasoningPart = Pick<Extract<Part, { type: "reasoning" }>, "type" | "text" | "orderKey"> & {
  partID: string
  id?: never
  sessionID?: never
  messageID?: never
}

export type CardPart =
  | ReviewReasoningPart
  | Exclude<Part, { type: "file" }>
  | (Extract<Part, { type: "file" }> & { fileMessageRole?: "user" | "assistant" })
  | InteractionPart
  | { type: "boundary"; messageID: string; role: string; roleLabel: string; time?: number; id?: string; sessionID?: string; orderKey?: string }

import { isRecord } from "../services/tree/event-identity"
import { extractAssistantHabitGuardReview, extractUserHabitGuardReview } from "./habit-guard"
import {
  decodeProviderStreamError,
  isConversationDisplayMessagePartType,
  isConversationRenderableMessagePartType,
} from "@opencorvus-ai/transport-protocol"
import { requireTimelineOrderKey } from "./timeline-order"

/** The persisted literal input, before command expansion or diagnostic truncation. */
export function sessionUserInput(info: { role?: unknown; extra?: unknown }, messageID: string) {
  if (info.role !== "user" || info.extra === undefined) return
  const label = `Session message ${messageID}.info.extra`
  if (!isRecord(info.extra)) throw new Error(`${label} must be an object`)
  const marker = info.extra.project_memory_user_input
  if (marker === undefined) return
  const path = `${label}.project_memory_user_input`
  if (!isRecord(marker)) throw new Error(`${path} must be an object`)
  if (marker.version !== 1) throw new Error(`${path}.version must be 1`)
  if (typeof marker.surface !== "string" || !marker.surface.trim()) {
    throw new Error(`${path}.surface must be a non-empty string`)
  }
  if (typeof marker.literalText !== "string") throw new Error(`${path}.literalText must be a string`)
  return { surface: marker.surface, literalText: marker.literalText }
}

/** Pending delivery belongs to each canonical user input, not its Session's activity. */
export function countPendingUserInputs(messages: Iterable<{ role?: unknown; pendingDelivery?: unknown }>): number {
  let count = 0
  for (const message of messages) {
    if (message.role === "user" && message.pendingDelivery === true) count += 1
  }
  return count
}

function messagePartType(part: unknown): string {
  return isRecord(part) && typeof part.type === "string" ? part.type : ""
}

export function toolAttachments(part: unknown): FilePart[] {
  if (!isRecord(part)) return []
  const files = isRecord(part.state) && Array.isArray(part.state.attachments) ? part.state.attachments : part.attachments
  return Array.isArray(files) ? files.filter((file): file is FilePart => isRecord(file) && typeof file.url === "string") : []
}

export function cardAttachmentFilename(parts: readonly CardPart[], url: string, label: string): string | undefined {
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

export function isBoundaryMessagePart(part: unknown): part is Extract<CardPart, { type: "boundary" }> {
  return messagePartType(part) === "boundary"
}

export function isCardRenderableMessagePartType(type: string): boolean {
  return isConversationRenderableMessagePartType(type)
}

export function isCardBodyMessagePart(part: unknown): boolean {
  const type = messagePartType(part)
  return Boolean(type && isConversationDisplayMessagePartType(type))
}

export function messagePartHasDisplayContent(part: unknown): boolean {
  if (!isCardBodyMessagePart(part)) return false
  const type = messagePartType(part)
  // Reasoning remains in the protocol/store for runtime evidence but is not
  // user-facing message-card content.
  if (type === "reasoning") return false
  if (type === "text") return isRecord(part) && typeof part.text === "string" && !!part.text.trim()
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

export function assistantMessageFailure(info: unknown): { reason: string; details?: string; cancelled: boolean } | undefined {
  if (!isRecord(info) || info.role !== "assistant" || !info?.error) return undefined
  const error = info.error
  if (isRecord(error)) {
    const reason = [isRecord(error.data) && error.data.message, error.message, error.name]
      .find((value): value is string => typeof value === "string" && !!value.trim())?.trim()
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
export function assistantStructuredResponseText(info: unknown): string | undefined {
  if (!isRecord(info) || info.role !== "assistant" || info.structured === undefined) return undefined
  return JSON.stringify(info.structured, null, 2)
}

export function structuredResponseDisplayKey(messageID: string): string {
  return JSON.stringify(["structured-response", messageID])
}

function hasHabitGuardReview(info: unknown): boolean {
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
export function isCollapsedExecutionMessagePart(part: unknown): boolean {
  const type = messagePartType(part)
  if (type === "patch") return isRecord(part) && Array.isArray(part.files) && part.files.length > 0
  return type === "tool"
}

/** Visible message content that forms a narrative section outside execution details. */
function messagePartHasNarrativeContent(part: unknown): boolean {
  if (messagePartType(part) === "patch") return false
  return messagePartHasDisplayContent(part) && !isCollapsedExecutionMessagePart(part)
}

export interface MessagePartRenderRun {
  kind: "body" | "execution"
  parts: CardPart[]
  startIndex: number
}

/** Stable task user-interface identity for one adjacent execution run.
 * Later tool or reasoning parts may extend the run, so only its canonical
 * first part owns the key. */
export function executionDisclosureKey(parts: CardPart[]): string {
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

/** Stable conversation-scoped disclosure identity for an individual tool event
 * inside an expanded multi-tool execution run. Distinct from the parent run's
 * `executionDisclosureKey` so the first tool never collides with its group. */
export function executionToolDisclosureKey(part: CardPart): string {
  const id = String(part?.id || "")
  const orderKey = requireTimelineOrderKey(part?.orderKey, `execution tool disclosure part ${id}`)
  const [, , , , domain, canonicalID] = orderKey.split(":")
  return domain === "part" && canonicalID ? `execution-tool:v1:part:${canonicalID}` : `execution-tool:${orderKey}`
}

/** Whether a non-execution part produces visible content in the collapsed
 * transcript. Tool-only message boundaries and empty display parts are
 * transparent so they cannot fragment one visually consecutive execution run. */
function messagePartHasCollapsedBodyContent(parts: CardPart[], index: number): boolean {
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
export function partitionMessagePartRenderRuns(parts: CardPart[], collapseWorkDetails: boolean): MessagePartRenderRun[] {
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
function boundaryMessageHasNarrativeContent(parts: CardPart[], boundaryIndex: number): boolean {
  const source = Array.isArray(parts) ? parts : []
  if (!isBoundaryMessagePart(source[boundaryIndex])) return false
  for (let index = boundaryIndex + 1; index < source.length; index += 1) {
    const part = source[index]
    if (isBoundaryMessagePart(part)) break
    if (messagePartHasNarrativeContent(part)) return true
  }
  return false
}
