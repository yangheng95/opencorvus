import { protocolCapabilities } from "./protocol-resolver"
/**
 * Vendor-specific message normalization registry.
 *
 * Design (per specs/current/architecture/06-provider.md Path 3): vendor-specific behavior
 * belongs in vendor modules, not in the shared transform layer. Each entry
 * is a pure function keyed by a model-matcher predicate. Adding a new
 * vendor's quirk means appending one entry here — `ProviderTransform.message()`
 * stays a vendor-agnostic dispatcher.
 *
 * Two stages:
 *
 *   1. PRE_NORMALIZERS — run in array order, every matching entry applies.
 *      Used for cross-cutting cleanup (e.g. Anthropic rejects empty-content
 *      messages, which is a preprocessing step that composes with whatever
 *      terminal normalization follows).
 *
 *   2. TERMINAL_NORMALIZERS — first match wins, returns the final message
 *      shape. Used when the vendor has a self-contained tool-call format
 *      that conflicts with other normalizers (Claude vs Mistral tool IDs,
 *      interleaved reasoning for Qwen-style models).
 */
import type { ModelMessage } from "ai"
import type { ProviderModel } from "./model-schema"

type NormalizeMessages = (msgs: ModelMessage[], model: ProviderModel) => ModelMessage[]

interface NormalizerEntry {
  /** Human-readable tag (used only in errors/logs). */
  tag: string
  /** Model matcher — returns true if this normalizer should apply. */
  match: (model: ProviderModel) => boolean
  /** Pure transform. */
  normalize: NormalizeMessages
}

// ────────── individual normalizers ──────────

function hasPreservedReasoningMetadata(part: { providerOptions?: Record<string, unknown> }): boolean {
  const opts = part.providerOptions
  if (!opts || typeof opts !== "object") return false
  for (const namespace of Object.values(opts)) {
    if (!namespace || typeof namespace !== "object" || Array.isArray(namespace)) continue
    const record = namespace as Record<string, unknown>
    if (
      (typeof record.signature === "string" && record.signature.length > 0) ||
      (typeof record.redactedData === "string" && record.redactedData.length > 0)
    ) {
      return true
    }
  }
  return false
}

const anthropicFilterEmpty: NormalizeMessages = (msgs) => {
  // Anthropic rejects messages whose content is empty string or whose content
  // array has no non-empty text/reasoning parts. Preserve empty-text reasoning
  // blocks that carry a signed thinking signature or redacted_thinking payload.
  return msgs
    .map((msg) => {
      if (typeof msg.content === "string") {
        if (msg.content === "") return undefined
        return msg
      }
      if (!Array.isArray(msg.content)) return msg
      const filtered = msg.content.filter((part) => {
        if (part.type === "text") return part.text !== ""
        if (part.type === "reasoning") return part.text !== "" || hasPreservedReasoningMetadata(part)
        return true
      })
      if (filtered.length === 0) return undefined
      return { ...msg, content: filtered }
    })
    .filter((msg): msg is ModelMessage => msg !== undefined && msg.content !== "")
}

const claudeSanitizeToolCallIds: NormalizeMessages = (msgs) => {
  // Claude tool IDs must be [a-zA-Z0-9_-]; replace everything else with `_`.
  const toolCallIDs = uniqueToolCallIDs(msgs)
  const normalizedIDs = normalizeUniqueToolCallIDs(toolCallIDs, claudeToolCallIDCandidate)
  return msgs.map((msg) => {
    if ((msg.role === "assistant" || msg.role === "tool") && Array.isArray(msg.content)) {
      return {
        ...msg,
        content: msg.content.map((part) => {
          const toolCallId = toolPartCallID(part)
          if (toolCallId) {
            return { ...part, toolCallId: normalizedIDs.get(toolCallId) ?? claudeToolCallIDCandidate(toolCallId) }
          }
          return part
        }),
      }
    }
    return msg
  })
}

function claudeToolCallIDCandidate(toolCallID: string): string {
  return toolCallID.replace(/[^a-zA-Z0-9_-]/g, "_") || "call"
}

function isTextOnlyAssistant(msg: ModelMessage) {
  if (msg.role !== "assistant") return false
  if (typeof msg.content === "string") return msg.content.length > 0
  if (!Array.isArray(msg.content) || msg.content.length === 0) return false
  return msg.content.every((part) => part.type === "text" && part.text.length > 0)
}

const mistralToolCallIdPadAndSeq: NormalizeMessages = (msgs) => {
  // Mistral tool IDs must be exactly 9 alphanumeric characters; pad/truncate.
  const toolCallIDs = uniqueToolCallIDs(msgs)
  const normalizedIDs = normalizeUniqueToolCallIDs(toolCallIDs, mistralToolCallIDCandidate, mistralCollisionToolCallID)
  return msgs.map((msg) => {
    if ((msg.role === "assistant" || msg.role === "tool") && Array.isArray(msg.content)) {
      return {
        ...msg,
        content: msg.content.map((part) => {
          const toolCallId = toolPartCallID(part)
          if (toolCallId) {
            return { ...part, toolCallId: normalizedIDs.get(toolCallId) ?? mistralToolCallIDCandidate(toolCallId) }
          }
          return part
        }),
      }
    }
    return msg
  })
}

function uniqueToolCallIDs(msgs: ModelMessage[]): string[] {
  const seen = new Set<string>()
  const result: string[] = []
  for (const msg of msgs) {
    if ((msg.role !== "assistant" && msg.role !== "tool") || !Array.isArray(msg.content)) continue
    for (const part of msg.content) {
      const toolCallId = toolPartCallID(part)
      if (!toolCallId || seen.has(toolCallId)) continue
      seen.add(toolCallId)
      result.push(toolCallId)
    }
  }
  return result
}

function toolPartCallID(part: unknown): string | undefined {
  if (!part || typeof part !== "object" || Array.isArray(part)) return undefined
  const record = part as Record<string, unknown>
  if (record.type !== "tool-call" && record.type !== "tool-result") return undefined
  return typeof record.toolCallId === "string" && record.toolCallId.length > 0 ? record.toolCallId : undefined
}

function normalizeUniqueToolCallIDs(
  originals: string[],
  candidateFor: (toolCallID: string) => string,
  collisionCandidateFor: (toolCallID: string, salt: number) => string = defaultCollisionToolCallID,
): Map<string, string> {
  const normalized = new Map<string, string>()
  const ownerByNormalized = new Map<string, string>()

  for (const original of originals) {
    let candidate = candidateFor(original)
    if (ownerByNormalized.has(candidate) && ownerByNormalized.get(candidate) !== original) {
      for (let salt = 0; ; salt += 1) {
        candidate = collisionCandidateFor(original, salt)
        const owner = ownerByNormalized.get(candidate)
        if (!owner || owner === original) break
      }
    }
    normalized.set(original, candidate)
    ownerByNormalized.set(candidate, original)
  }

  return normalized
}

function defaultCollisionToolCallID(toolCallID: string, salt: number): string {
  return `${claudeToolCallIDCandidate(toolCallID)}_${stableBase36(`${toolCallID}:${salt}`).slice(0, 6)}`
}

function mistralToolCallIDCandidate(toolCallID: string): string {
  return toolCallID
    .replace(/[^a-zA-Z0-9]/g, "")
    .substring(0, 9)
    .padEnd(9, "0")
}

function mistralCollisionToolCallID(toolCallID: string, salt: number): string {
  const prefix = toolCallID
    .replace(/[^a-zA-Z0-9]/g, "")
    .substring(0, 4)
    .padEnd(4, "0")
  return `${prefix}${stableBase36(`${toolCallID}:${salt}`).slice(0, 5).padStart(5, "0")}`.substring(0, 9)
}

function stableBase36(value: string): string {
  let hash = 2_166_136_261
  for (let i = 0; i < value.length; i += 1) {
    hash ^= value.charCodeAt(i)
    hash = Math.imul(hash, 16_777_619) >>> 0
  }
  return hash.toString(36)
}

const claudeDropAssistantPrefillTail: NormalizeMessages = (msgs) => {
  // Claude-like providers reject assistant prefill: the request must end in a
  // user/tool turn, not a text-only assistant narration tail.
  const last = msgs[msgs.length - 1]
  if (!last) return msgs
  if (!isTextOnlyAssistant(last)) return msgs
  return msgs.slice(0, -1)
}

const claudeNormalize: NormalizeMessages = (msgs, model) => {
  return claudeDropAssistantPrefillTail(claudeSanitizeToolCallIds(msgs, model), model)
}

const interleavedReasoning: NormalizeMessages = (msgs, model) => {
  // For models that carry reasoning inline in the assistant message via a
  // provider-specific field (DeepSeek/Qwen/Kimi: reasoning_content, etc.),
  // extract reasoning parts into that field and strip them from the content array.
  const representation = protocolCapabilities(model).reasoning.representation
  const field =
    representation === "reasoning-content"
      ? "reasoning_content"
      : representation === "reasoning-details"
        ? "reasoning_details"
        : undefined
  if (!field) return msgs
  return msgs.map((msg) => {
    if (msg.role === "assistant" && typeof msg.content === "string") {
      const existingReasoningText = msg.providerOptions?.openaiCompatible?.[field]
      if (existingReasoningText === undefined && representation === "reasoning-content") {
        return {
          ...msg,
          providerOptions: {
            ...msg.providerOptions,
            openaiCompatible: {
              ...msg.providerOptions?.openaiCompatible,
              [field]: "",
            },
          },
        }
      }
      return msg
    }
    if (msg.role === "assistant" && Array.isArray(msg.content)) {
      const contentWithInlineThink = msg.content
      const reasoningParts = contentWithInlineThink.filter((part) => part.type === "reasoning")
      const reasoningText = reasoningParts.map((part) => part.text).join("")
      const existingReasoningText = msg.providerOptions?.openaiCompatible?.[field]
      const filteredContent = contentWithInlineThink.filter((part) => part.type !== "reasoning")
      const hasToolCalls = filteredContent.some((part) => part.type === "tool-call")
      const requiresReasoningField = representation === "reasoning-content"
      if (reasoningParts.length === 0 && existingReasoningText === undefined && !hasToolCalls && !requiresReasoningField) {
        return msg
      }

      return {
        ...msg,
        content: filteredContent,
        providerOptions: {
          ...msg.providerOptions,
          openaiCompatible: {
            ...msg.providerOptions?.openaiCompatible,
            [field]: reasoningParts.length > 0 ? reasoningText : (existingReasoningText ?? ""),
          },
        },
      }
    }
    return msg
  })
}

// ────────── registries ──────────

const PRE_NORMALIZERS: NormalizerEntry[] = [
  {
    tag: "anthropic-filter-empty",
    match: (m) => m.api.protocol === "anthropic-messages",
    normalize: anthropicFilterEmpty,
  },
]

const TOOL_ID_NORMALIZERS: NormalizerEntry[] = [
  {
    tag: "claude-tool-ids",
    match: (m) => m.api.protocol === "anthropic-messages" || m.api.id.toLowerCase().includes("claude"),
    normalize: claudeNormalize,
  },
  {
    tag: "mistral-tool-ids-and-seq",
    match: (m) =>
      m.providerID === "mistral" ||
      m.api.id.toLowerCase().includes("mistral") ||
      m.api.id.toLowerCase().includes("devstral"),
    normalize: mistralToolCallIdPadAndSeq,
  },
]

const REASONING_NORMALIZERS: NormalizerEntry[] = [
  {
    tag: "interleaved-reasoning",
    match: (m) => m.api.protocol === "openai-chat" && m.api.npm !== "@openrouter/ai-sdk-provider",
    normalize: interleavedReasoning,
  },
]

/**
 * Apply vendor-specific message normalization across three orthogonal stages:
 *   1. `PRE_NORMALIZERS`: cross-cutting message cleanup (all matching apply).
 *   2. `TOOL_ID_NORMALIZERS`: mutually exclusive vendor tool-call ID / prefill rules
 *      (first match wins: Claude vs Mistral).
 *   3. `REASONING_NORMALIZERS`: orthogonal inline reasoning field extraction
 *      (e.g. `reasoning_content` on OpenAI-compatible gateways), independent of
 *      tool-call ID normalization so Claude/Mistral models with interleaved
 *      reasoning are never short-circuited.
 */
export function normalizeVendorMessages(msgs: ModelMessage[], model: ProviderModel): ModelMessage[] {
  let current = msgs
  for (const entry of PRE_NORMALIZERS) {
    if (entry.match(model)) current = entry.normalize(current, model)
  }
  for (const entry of TOOL_ID_NORMALIZERS) {
    if (entry.match(model)) {
      current = entry.normalize(current, model)
      break
    }
  }
  for (const entry of REASONING_NORMALIZERS) {
    if (entry.match(model)) current = entry.normalize(current, model)
  }
  return current
}
