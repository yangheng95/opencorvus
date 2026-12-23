import { protocolCapabilities, supportsExplicitPromptCaching } from "./protocol-resolver"
import type { ModelMessage } from "ai"
import type { ToolResultOutput } from "@ai-sdk/provider-utils"
import {
  attachmentNameFromUrl,
  MCP_TOOL_RESULT_METADATA_FIELD,
  mcpToolResultMetadata,
} from "@opencorvus-ai/transport-protocol"
import { mergeDeep, unique } from "remeda"
import type { ProviderModel } from "./model-schema"
import { baseMediaType, mediaInputModality } from "@opencorvus-ai/util/mime"
import { type AdmitInput, createImageProjection, projectInputs } from "@/session/model-image-projection"
import { ModelImagePreparationError, prepareModelImageInput } from "@/session/model-image-input"
import { assertValidDataUrlBase64, decodeDataUrlBase64Bytes, decodeRawBase64Payload } from "@/session/text-mime"
import { normalizeVendorMessages } from "./vendor-messages"
import { optionKeys } from "./transform-options"

/** Whether the target Provider SDK and wire protocol natively accept a trailing
 *  `role: "system"` (or `"developer"`) message after `user`/`tool` conversation turns.
 *  Moving per-turn volatile runtime context after conversation history keeps the entire
 *  `tools + staticSystem + messages[0..N-1]` prefix byte-identical across turns without
 *  synthesizing any fake `user` messages. */
export function supportsTrailingSystemMessage(model: ProviderModel): boolean {
  return protocolCapabilities(model).supportsTrailingSystemMessage
}

// System updates always keep their own role. For protocols that allow
// it, moving them behind the conversation also preserves the cached prefix.
function relocateVolatileSystemToTail(msgs: ModelMessage[], model: ProviderModel): ModelMessage[] {
  if (!supportsTrailingSystemMessage(model) || msgs[1]?.role !== "system") return msgs
  const last = msgs.at(-1)
  if (last?.role !== "user" && last?.role !== "tool") return msgs
  const firstTurn = msgs.findIndex((msg) => msg.role !== "system")
  if (firstTurn < 2) return msgs
  return [msgs[0]!, ...msgs.slice(firstTurn), ...msgs.slice(1, firstTurn)]
}

function hasExplicitCacheControl(providerOptions: unknown): boolean {
  if (!providerOptions || typeof providerOptions !== "object" || Array.isArray(providerOptions)) return false
  const record = providerOptions as Record<string, unknown>
  const anthropic = record.anthropic as Record<string, unknown> | undefined
  if (anthropic?.cacheControl !== undefined || anthropic?.cache_control !== undefined) return true
  const bedrock = record.bedrock as Record<string, unknown> | undefined
  if (bedrock?.cachePoint !== undefined) return true
  const openrouter = record.openrouter as Record<string, unknown> | undefined
  if (openrouter?.cacheControl !== undefined || openrouter?.cache_control !== undefined) return true
  const compatible = record.openaiCompatible as Record<string, unknown> | undefined
  if (compatible?.cache_control !== undefined || compatible?.cacheControl !== undefined) return true
  return false
}

function countMessageCacheMarkers(msg: ModelMessage): number {
  let count = hasExplicitCacheControl(msg.providerOptions) ? 1 : 0
  if (Array.isArray(msg.content)) {
    for (const part of msg.content) {
      if (part && typeof part === "object" && "providerOptions" in part && hasExplicitCacheControl(part.providerOptions)) {
        count++
      }
    }
  }
  return count
}

function applyCaching(msgs: ModelMessage[], model: ProviderModel): ModelMessage[] {
  // Four breakpoints at most across the entire request (including any
  // pre-existing message-level or part-level cache markers).
  const existingMarkers = msgs.reduce((sum, msg) => sum + countMessageCacheMarkers(msg), 0)
  let remainingBudget = Math.max(0, 4 - existingMarkers)
  if (remainingBudget === 0) return msgs

  let leadingSystemCount = 0
  while (msgs[leadingSystemCount]?.role === "system") leadingSystemCount++
  const stableSystem: ModelMessage | undefined = leadingSystemCount > 0 ? msgs[0] : undefined
  const leadingVolatileSystem: ModelMessage | undefined =
    leadingSystemCount > 1 ? msgs[leadingSystemCount - 1] : undefined
  const systemEdges: ModelMessage[] = [
    ...(stableSystem ? [stableSystem] : []),
    ...(leadingVolatileSystem ? [leadingVolatileSystem] : []),
  ]
  const final = msgs.filter((msg) => msg.role !== "system").slice(-2)

  const systemOptions = {
    anthropic: {
      cacheControl: { type: "ephemeral", ttl: "1h" },
    },
    openrouter: {
      cacheControl: { type: "ephemeral" },
    },
    bedrock: {
      cachePoint: { type: "default" },
    },
    openaiCompatible: {
      cache_control: { type: "ephemeral" },
    },
  }

  const tailOptions = {
    anthropic: {
      cacheControl: { type: "ephemeral" },
    },
    openrouter: {
      cacheControl: { type: "ephemeral" },
    },
    bedrock: {
      cachePoint: { type: "default" },
    },
    openaiCompatible: {
      cache_control: { type: "ephemeral" },
    },
  }

  const optionsByMessage = new Map<ModelMessage, NonNullable<ModelMessage["providerOptions"]>>()
  for (const msg of unique([...systemEdges, ...final])) {
    if (remainingBudget <= 0) break
    if (countMessageCacheMarkers(msg) > 0) continue
    optionsByMessage.set(msg, msg === stableSystem ? systemOptions : tailOptions)
    remainingBudget--
  }
  if (optionsByMessage.size === 0) return msgs

  return msgs.map((msg) => {
    const opts = optionsByMessage.get(msg)
    if (!opts) return msg
    const useMessageLevelOptions =
      model.api.protocol === "anthropic-messages" || model.api.protocol === "bedrock-converse"
    const shouldUseContentOptions = !useMessageLevelOptions && Array.isArray(msg.content) && msg.content.length > 0

    if (shouldUseContentOptions) {
      const lastContent = msg.content[msg.content.length - 1]
      if (lastContent && typeof lastContent === "object" && "providerOptions" in lastContent) {
        const nextContent = [...msg.content]
        nextContent[nextContent.length - 1] = {
          ...lastContent,
          providerOptions: mergeDeep(lastContent.providerOptions ?? {}, opts),
        }
        return { ...msg, content: nextContent } as ModelMessage
      }
    }

    return { ...msg, providerOptions: mergeDeep(msg.providerOptions ?? {}, opts) } as ModelMessage
  })
}

function extractDataUrlMime(imageStr: string | undefined): string | undefined {
  if (!imageStr || !imageStr.startsWith("data:")) return undefined
  const semi = imageStr.indexOf(";", 5)
  const comma = imageStr.indexOf(",", 5)
  const end = semi !== -1 && (comma === -1 || semi < comma) ? semi : comma
  if (end === -1) return imageStr.slice(5) || undefined
  return imageStr.slice(5, end) || undefined
}

// Most historical parts already have their final wire shape.
function mapChanged<T>(items: T[], project: (item: T) => T): T[] {
  let result = items
  for (let i = 0; i < items.length; i++) {
    const next = project(items[i])
    if (next === items[i]) continue
    if (result === items) result = items.slice()
    result[i] = next
  }
  return result
}

function projectParts(msgs: ModelMessage[], model: ProviderModel): ModelMessage[] {
  return mapChanged(msgs, (msg) => {
    if (msg.role === "tool") {
      const content = mapChanged(msg.content, (part) => {
        if (part.type !== "tool-result") return part
        const output = encodeMcpToolResultMetadata(part.output)
        return output === part.output ? part : { ...part, output }
      })
      return content === msg.content ? msg : { ...msg, content }
    }
    if (msg.role !== "user" || !Array.isArray(msg.content)) return msg

    const content = mapChanged(msg.content, (part) => {
      if (part.type !== "file" && part.type !== "image") return part

      let imageStr: string | undefined
      if (part.type === "image") {
        imageStr = typeof part.image === "string" ? part.image : part.image instanceof URL ? part.image.href : undefined
        if (imageStr && imageStr.startsWith("data:")) {
          assertValidDataUrlBase64(imageStr, "ProviderTransform image input")
        }
      }

      const mime =
        part.type === "image"
          ? ((part as { mediaType?: string }).mediaType ?? extractDataUrlMime(imageStr))
          : (part.mediaType ?? (part as { mime?: string }).mime)
      if (!mime) return part
      const filename = part.type === "file" ? part.filename : undefined
      const modality = mediaInputModality(mime)
      if (!modality) return part
      if (model.capabilities.input[modality]) return part

      const name = filename ? `"${filename}"` : modality
      return {
        type: "text" as const,
        text: `ERROR: Cannot read ${name} (this model does not support ${modality} input). Inform the user.`,
      }
    })

    return content === msg.content ? msg : { ...msg, content }
  })
}

function filePartMime(part: { mediaType?: unknown; mime?: unknown }): string | undefined {
  if (typeof part.mediaType === "string" && part.mediaType.length > 0) return part.mediaType
  if (typeof part.mime === "string" && part.mime.length > 0) return part.mime
  return undefined
}

type FilePreparation = (admit?: AdmitInput) => Promise<{ part: unknown; note?: string }>

function planLocalFile(
  part: unknown,
  projection: ReturnType<typeof createImageProjection>,
): FilePreparation | undefined {
  if (!part || typeof part !== "object" || Array.isArray(part)) return
  const record = part as Record<string, unknown>
  if (record.type !== "file") return
  const mime = filePartMime(record)
  if (!mime) return
  const { signal } = projection.batch
  const mediaType = mediaInputModality(mime) ? baseMediaType(mime) : mime

  // Data fields carry raw base64. URL fields carry a complete data URL.
  // Keep the media type and bytes from the same preparation operation.
  const source = typeof record.filename === "string" ? record.filename : undefined
  async function materialize(field: "data" | "url", bytes: Buffer, verifiedURL?: string) {
    signal.throwIfAborted()
    const prepared = await prepareModelImageInput(
      {
        mime: mediaType,
        bytes,
        source: source ?? verifiedURL ?? "inline file data URL",
        verifiedURL,
        needsImage: projection.needsImage,
      },
      signal,
    )
    signal.throwIfAborted()
    const payload = projection.encode(prepared.bytes)
    const value = field === "data" ? payload : `data:${prepared.mime};base64,${payload}`
    return { part: { ...record, [field]: value, mediaType: prepared.mime }, note: prepared.note }
  }

  const inline = source ?? "inline file data URL"
  for (const field of ["data", "url"] as const) {
    const value = record[field]
    if (typeof value === "string" && value.startsWith("data:")) {
      return async (admit) => {
        await admit?.acquire()
        return materialize(field, decodeDataUrlBase64Bytes(value, `ProviderTransform file.${field} ${inline}`))
      }
    }
  }
  for (const field of ["data", "url"] as const) {
    const value = record[field]
    if (typeof value !== "string" || !value) continue
    if (attachmentNameFromUrl(value)) {
      const file = { url: value, mime }
      projection.observe(file)
      return async (admit) => {
        const { reference, bytes } = await projection.readOriginal(file, admit)
        return materialize(field, bytes, reference.url)
      }
    }
    if (field === "data" && !/^https?:\/\//i.test(value)) {
      return async (admit) => {
        await admit?.acquire()
        return materialize(field, decodeRawBase64Payload(value, `ProviderTransform file.data ${inline}`))
      }
    }
  }
}

async function inlineLocalAttachments(msgs: ModelMessage[], signal?: AbortSignal): Promise<ModelMessage[]> {
  let projection: ReturnType<typeof createImageProjection> | undefined
  const groups: { index: number; parts: readonly unknown[]; plans: (FilePreparation | undefined)[] }[] = []
  for (const [index, msg] of msgs.entries()) {
    if (
      !Array.isArray(msg.content) ||
      !msg.content.some((part) => part && typeof part === "object" && (part as { type?: unknown }).type === "file")
    ) {
      continue
    }
    signal?.throwIfAborted()
    const images = (projection ??= createImageProjection(signal))
    const plans = msg.content.map((part) => planLocalFile(part, images))
    if (plans.some(Boolean)) groups.push({ index, parts: msg.content, plans })
  }
  if (!projection || !groups.length) return msgs
  const out = msgs.slice()
  for (const { index, parts, plans } of groups) {
    projection.batch.signal.throwIfAborted()
    const resolved = await projectInputs(projection.batch, plans, async (prepare, i, admit) => {
      if (!prepare) return { part: parts[i], note: undefined }
      try {
        return await prepare(admit)
      } catch (error) {
        if (!(error instanceof ModelImagePreparationError)) throw error
        return { part: { type: "text", text: error.message }, note: undefined }
      }
    })
    const content: unknown[] = []
    for (const next of resolved) {
      content.push(next.part)
      if (next.note) content.push({ type: "text", text: next.note })
    }
    out[index] = { ...msgs[index]!, content } as ModelMessage
  }
  return out
}

function encodeMcpToolResultMetadata(output: ToolResultOutput): ToolResultOutput {
  const carrier =
    output.type === "content" ? output.value.find((part) => mcpToolResultMetadata(part.providerOptions)) : output
  if (!carrier) return output
  const mcpResult = mcpToolResultMetadata(carrier.providerOptions)
  if (!mcpResult) return output
  const providerOptions = { ...carrier.providerOptions }
  delete providerOptions[MCP_TOOL_RESULT_METADATA_FIELD]
  const remainingOptions = Object.keys(providerOptions).length ? providerOptions : undefined
  const status = `MCP isError=${mcpResult.is_error}`
  const framed = (text: string) => (text.length ? `${status}\n\n${text}` : status)
  switch (output.type) {
    case "text":
    case "error-text":
      return { ...output, value: framed(output.value), providerOptions: remainingOptions }
    case "content": {
      const parts = output.value.map((part) =>
        part === carrier ? { ...part, providerOptions: remainingOptions } : part,
      )
      const firstText = parts.findIndex((part) => part.type === "text")
      return {
        ...output,
        value:
          firstText === -1
            ? [{ type: "text", text: status }, ...parts]
            : parts.map((part, index) =>
                index === firstText && part.type === "text" ? { ...part, text: framed(part.text) } : part,
              ),
      }
    }
    case "json":
    case "error-json":
      return {
        ...output,
        value: { [MCP_TOOL_RESULT_METADATA_FIELD]: mcpResult, output: output.value },
        providerOptions: remainingOptions,
      }
    case "execution-denied":
      return { ...output, reason: framed(output.reason ?? ""), providerOptions: remainingOptions }
  }
}

export async function message(msgs: ModelMessage[], model: ProviderModel, signal?: AbortSignal) {
  signal?.throwIfAborted()
  msgs = projectParts(msgs, model)
  msgs = await inlineLocalAttachments(msgs, signal)
  signal?.throwIfAborted()
  msgs = normalizeVendorMessages(msgs, model)
  msgs = relocateVolatileSystemToTail(msgs, model)
  if (supportsExplicitPromptCaching(model)) {
    msgs = applyCaching(msgs, model)
  }

  // Project original provider metadata without mutating the stored receipt.
  const { source, key } = optionKeys(model)
  if (key !== source && model.api.npm !== "@ai-sdk/azure") {
    const remap = <T extends object>(item: T): T => {
      if (!("providerOptions" in item)) return item
      const opts = item.providerOptions as ModelMessage["providerOptions"]
      if (!opts || !Object.hasOwn(opts, source)) return item
      const { [source]: value, ...rest } = opts
      return { ...item, providerOptions: { ...rest, [key]: value } }
    }

    msgs = mapChanged(msgs, (msg) => {
      const next = remap(msg)
      if (!Array.isArray(msg.content)) return next
      const content = mapChanged<Exclude<ModelMessage["content"], string>[number]>(msg.content, remap)
      return content === msg.content ? next : ({ ...next, content } as ModelMessage)
    })
  }

  return msgs
}
