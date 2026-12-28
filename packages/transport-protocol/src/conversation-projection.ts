import { markdownPreviewText } from "@opencorvus-ai/util/markdown-preview"

// ── Attachment resource variants ──

export const SCREENSHOT_BROWSER_THUMBNAIL_VARIANT = "screenshot-browser-thumbnail" as const
export const ATTACHMENT_IMAGE_PREVIEW_VARIANT = "image-preview" as const
export const ATTACHMENT_IMAGE_DISPLAY_VARIANT = "image-display" as const
export const ATTACHMENT_IMAGE_VARIANTS = [
  ATTACHMENT_IMAGE_DISPLAY_VARIANT,
  ATTACHMENT_IMAGE_PREVIEW_VARIANT,
  SCREENSHOT_BROWSER_THUMBNAIL_VARIANT,
] as const
export type AttachmentImageVariant = (typeof ATTACHMENT_IMAGE_VARIANTS)[number]

// ── Conversation message part projection ──

export const CONVERSATION_DISPLAY_MESSAGE_PART_TYPES = [
  "text",
  "part-error",
  "reasoning",
  "source-url",
  "source-document",
  "source-file",
  "tool",
  "patch",
  "file",
  "interactive-artifact",
  "interaction-question",
  "interaction-permission",
  "subtask",
] as const

export const CONVERSATION_SEPARATOR_MESSAGE_PART_TYPES = ["boundary"] as const

export type ConversationDisplayMessagePartType = (typeof CONVERSATION_DISPLAY_MESSAGE_PART_TYPES)[number]
export type ConversationSeparatorMessagePartType = (typeof CONVERSATION_SEPARATOR_MESSAGE_PART_TYPES)[number]

/** Maximum number of real persisted part facts carried by one child-session
 * progress card. This is deliberately smaller than a transcript: exact
 * session history remains owned by the session conversation route. */
export const CONVERSATION_AGENT_ACTIVITY_LIMIT = 24 as const
export const CONVERSATION_ACTIVITY_ITEM_BYTES = 2048
const ACTIVITY_WINDOW_BYTES = 8192
const activityEncoder = new TextEncoder()

function activityBytes(value: unknown) {
  return activityEncoder.encode(JSON.stringify(value)).byteLength
}

export function conversationActivityWindow(sorted: ConversationAgentActivityItem[]) {
  let bytes = 2
  let start = sorted.length
  while (start > 0 && sorted.length - start < CONVERSATION_AGENT_ACTIVITY_LIMIT) {
    bytes += activityBytes(sorted[start - 1]) + (start < sorted.length ? 1 : 0)
    if (bytes > ACTIVITY_WINDOW_BYTES) break
    start--
  }
  return sorted.slice(start)
}

/** Message observations do not establish a queued or running execution. */
export const CONVERSATION_AGENT_ACTIVITY_STATUSES = [
  "unobserved",
  "pending",
  "running",
  "idle",
  "completed",
  "error",
  "skipped",
] as const
export type ConversationAgentActivityStatus = (typeof CONVERSATION_AGENT_ACTIVITY_STATUSES)[number]

interface ConversationAgentActivityBase {
  id: string
  messageID: string
  orderKey: string
}

export type ConversationAgentActivityItem =
  | (ConversationAgentActivityBase & {
      type: "text"
      text: string
    })
  | (ConversationAgentActivityBase & {
      type: "tool"
      tool: string
      callID?: string
      state: Record<string, unknown>
    })
  | (ConversationAgentActivityBase & {
      type: "patch"
      files: unknown[]
    })
  | (ConversationAgentActivityBase & {
      type: "file"
      filename: string
    })
  | (ConversationAgentActivityBase & {
      type: "part-error"
      title?: string
      message: string
    })
  | (ConversationAgentActivityBase & {
      type: "source-url"
      sourceId: string
      url: string
      title?: string
    })
  | (ConversationAgentActivityBase & {
      type: "source-document"
      sourceId: string
      mediaType: string
      title: string
      filename?: string
    })
  | (ConversationAgentActivityBase & {
      type: "source-file"
      sourceId: string
      path: string
      title: string
      range?: { startLine: number; endLine: number }
    })

function compactConversationAgentActivityText(value: unknown, limit: number): string {
  const text = String(value ?? "")
    .replace(/\s+/g, " ")
    .trim()
  if (text.length <= limit) return text
  let end = Math.max(0, limit - 3)
  const previous = text.charCodeAt(end - 1)
  const next = text.charCodeAt(end)
  if (previous >= 0xd800 && previous <= 0xdbff && next >= 0xdc00 && next <= 0xdfff) end--
  return `${text.slice(0, end).trim()}...`
}

function boundedConversationAgentActivityValue(value: unknown, depth = 0): unknown {
  if (typeof value === "string") return compactConversationAgentActivityText(value, 360)
  if (typeof value === "number" || typeof value === "boolean" || value == null) return value
  if (depth >= 3) {
    if (Array.isArray(value)) return `[${value.length} nested items]`
    if (typeof value === "object") return "{nested value}"
    return compactConversationAgentActivityText(value, 160)
  }
  if (Array.isArray(value)) {
    return value.slice(0, 8).map((item) => boundedConversationAgentActivityValue(item, depth + 1))
  }
  if (typeof value !== "object") return compactConversationAgentActivityText(value, 160)
  const result: Record<string, unknown> = {}
  for (const key of Object.keys(value as Record<string, unknown>)
    .slice(0, 6)) {
    if (key.length > 80) continue
    result[key] = boundedConversationAgentActivityValue((value as Record<string, unknown>)[key], depth + 1)
  }
  return result
}

function conversationSourceIdentityText(value: unknown): string {
  return typeof value === "string" && value.trim().length > 0 ? value : ""
}

/** Project one visible persisted part into the compact child-progress
 * contract. Transcript-only parts (reasoning, interactions, boundaries, and
 * control markers) intentionally return null. */
export function projectConversationAgentActivityPart(value: unknown): ConversationAgentActivityItem | null {
  const item = activityPreview(value)
  // Source locators are indivisible. A full citation can use the available
  // window, including its array delimiters. Text and tools keep the item cap.
  if (item && (item.type === "source-url" || item.type === "source-file" || item.type === "source-document"))
    return activityBytes([item]) <= ACTIVITY_WINDOW_BYTES ? item : null
  return item && activityBytes(item) <= CONVERSATION_ACTIVITY_ITEM_BYTES ? item : null
}

function activityPreview(value: unknown): ConversationAgentActivityItem | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null
  const part = value as Record<string, unknown>
  const id = typeof part.id === "string" ? part.id.trim() : ""
  const messageID = typeof part.messageID === "string" ? part.messageID.trim() : ""
  const orderKey = typeof part.orderKey === "string" ? part.orderKey.trim() : ""
  if (!id || !messageID || !orderKey) return null
  const base = { id, messageID, orderKey }
  if (part.type === "text") {
    // Interpret the complete original before bounding: a Markdown destination
    // cut in half cannot be recovered by a later presentation reader.
    const text = compactConversationAgentActivityText(markdownPreviewText(String(part.text ?? "")), 360)
    return text ? { ...base, type: "text", text } : null
  }
  if (part.type === "tool") {
    const tool = compactConversationAgentActivityText(part.tool, 120)
    if (!tool) return null
    const original = part.state && typeof part.state === "object" && !Array.isArray(part.state)
      ? part.state as Record<string, unknown>
      : {}
    const state: Record<string, unknown> = {}
    // Spend one shared budget in display order. Key count and recursion
    // limits alone can multiply the size of a nested input by several orders.
    for (const key of ["status", "title", "time", "input", "failure", "metadata", "output", "raw"]) {
      if (!(key in original)) continue
      const preview = boundedConversationAgentActivityValue(original[key])
      if (activityBytes({ ...state, [key]: preview }) <= 1100) state[key] = preview
    }
    const callID = compactConversationAgentActivityText(part.callID, 120)
    return {
      ...base,
      type: "tool",
      tool,
      ...(callID ? { callID } : {}),
      state,
    }
  }
  if (part.type === "patch") {
    const files = Array.isArray(part.files) ? part.files.slice(0, 4).map(file =>
      compactConversationAgentActivityText(typeof file === "string" ? file : file?.file ?? file?.path ?? file?.filename, 96),
    ).filter(Boolean) : []
    return files.length > 0 ? { ...base, type: "patch", files } : null
  }
  if (part.type === "file") {
    const filename = compactConversationAgentActivityText(part.filename ?? part.name ?? part.url, 180)
    return filename ? { ...base, type: "file", filename } : null
  }
  if (part.type === "part-error") {
    const title = compactConversationAgentActivityText(part.title, 160)
    const message = compactConversationAgentActivityText(part.message ?? part.title, 360)
    return message
      ? {
          ...base,
          type: "part-error",
          ...(title ? { title } : {}),
          message,
        }
      : null
  }
  if (part.type === "source-url") {
    const sourceId = conversationSourceIdentityText(part.sourceId)
    const url = conversationSourceIdentityText(part.url)
    const title = compactConversationAgentActivityText(part.title, 240)
    return sourceId && /^https?:\/\//i.test(url)
      ? { ...base, type: "source-url", sourceId, url, ...(title ? { title } : {}) }
      : null
  }
  if (part.type === "source-document") {
    const sourceId = conversationSourceIdentityText(part.sourceId)
    const mediaType = conversationSourceIdentityText(part.mediaType)
    const title = compactConversationAgentActivityText(part.title, 240)
    const filename = conversationSourceIdentityText(part.filename)
    return sourceId && mediaType && title
      ? {
          ...base,
          type: "source-document",
          sourceId,
          mediaType,
          title,
          ...(filename ? { filename } : {}),
        }
      : null
  }
  if (part.type === "source-file") {
    const sourceId = conversationSourceIdentityText(part.sourceId)
    const path = conversationSourceIdentityText(part.path)
    const title = compactConversationAgentActivityText(part.title, 240)
    const rawRange = part.range && typeof part.range === "object" ? (part.range as Record<string, unknown>) : undefined
    const startLine = typeof rawRange?.startLine === "number" ? rawRange.startLine : undefined
    const endLine = typeof rawRange?.endLine === "number" ? rawRange.endLine : undefined
    const range =
      startLine !== undefined && endLine !== undefined &&
      Number.isSafeInteger(startLine) && Number.isSafeInteger(endLine) &&
      startLine >= 1 && endLine >= startLine
        ? { startLine, endLine }
        : undefined
    return sourceId && path && title
      ? { ...base, type: "source-file", sourceId, path, title, ...(range ? { range } : {}) }
      : null
  }
  return null
}

export interface ConversationInteractiveArtifactMessagePart {
  type: "interactive-artifact"
  artifactID: string
}

export function parseConversationInteractiveArtifactMessagePart(
  value: unknown,
): ConversationInteractiveArtifactMessagePart {
  if (!value || typeof value !== "object") throw new Error("conversation interactive artifact part must be an object")
  const part = value as Record<string, unknown>
  if (part.type !== "interactive-artifact") {
    throw new Error("conversation interactive artifact part type must be interactive-artifact")
  }
  const artifactID = typeof part.artifactID === "string" ? part.artifactID.trim() : ""
  if (!artifactID) throw new Error("conversation interactive artifact part artifactID is required")
  for (const forbidden of ["url", "html", "payload", "renderer", "sandboxPermissions"]) {
    if (forbidden in part) {
      throw new Error(`conversation interactive artifact part must not contain ${forbidden}`)
    }
  }
  return {
    type: "interactive-artifact",
    artifactID,
  }
}

export function isConversationDisplayMessagePartType(type: string): type is ConversationDisplayMessagePartType {
  return (CONVERSATION_DISPLAY_MESSAGE_PART_TYPES as readonly string[]).includes(type)
}

export function isConversationRenderableMessagePartType(
  type: string,
): type is ConversationDisplayMessagePartType | ConversationSeparatorMessagePartType {
  return (
    isConversationDisplayMessagePartType(type) ||
    (CONVERSATION_SEPARATOR_MESSAGE_PART_TYPES as readonly string[]).includes(type)
  )
}
