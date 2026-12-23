import { asSchema, type ModelMessage, type Tool as AITool } from "ai"
import { COMPUTER_TOOL, isComputerOutput } from "@/provider/computer-tool"
import { Token } from "@/util/token"
import { readModelImageDimensions } from "./model-image-input"

/** One deterministic estimate for ordinary, compaction and final transformed requests. */
export namespace RequestBudget {
  interface CachedToolPayloadEstimate {
    readonly name: string
    readonly description: string
    readonly inputSchema: unknown
    readonly payloadText: string
    readonly chars: number
    readonly tokensEst: number
  }

  const toolPayloadEstimateCache = new WeakMap<object, CachedToolPayloadEstimate>()

  /** Single-source WeakMap-cached tool payload text, char count, and token estimate. */
  export function cachedToolPayload(name: string, item: AITool): CachedToolPayloadEstimate {
    const description =
      typeof (item as { description?: unknown }).description === "string"
        ? (item as { description: string }).description
        : ""
    const inputSchema = (item as { inputSchema?: unknown }).inputSchema
    if (item && typeof item === "object") {
      const cached = toolPayloadEstimateCache.get(item as object)
      if (cached && cached.name === name && cached.description === description && cached.inputSchema === inputSchema) {
        return cached
      }
    }
    let schemaText = ""
    if (inputSchema !== undefined && inputSchema !== null) {
      try {
        const jsonSchemaPayload = asSchema(inputSchema as never).jsonSchema
        schemaText = JSON.stringify(jsonSchemaPayload ?? {})
      } catch {
        schemaText = ""
      }
    }
    const payloadText = `${description}${schemaText}`
    const entry: CachedToolPayloadEstimate = {
      name,
      description,
      inputSchema,
      payloadText,
      chars: name.length + payloadText.length,
      tokensEst: Token.estimate(name) + Token.estimate(description) + Token.estimate(schemaText),
    }
    if (item && typeof item === "object") {
      toolPayloadEstimateCache.set(item as object, entry)
    }
    return entry
  }

  export function estimateToolPayload(tools: Record<string, AITool>): { chars: number; tokensEst: number } {
    let chars = 0
    let tokensEst = 0
    for (const [name, item] of Object.entries(tools)) {
      const cached = cachedToolPayload(name, item)
      chars += cached.chars
      tokensEst += cached.tokensEst
    }
    return { chars, tokensEst }
  }

  type MediaKind = "image" | "pdf" | "audio" | "video" | "file"

  export type ModelMessagePayloadEstimate = {
    messagePayloadChars: number
    /** Script-aware token estimate for the same serialized payload. `chars` stays
     *  for operator-facing diagnostics; every budget comparison uses this. */
    messagePayloadTokensEst: number
    mediaCounts: Record<MediaKind, number>
    mediaTokensEst: number
  }

  const DOCUMENT_TOKENS_PER_PART = 3_200
  const MEDIA_TOKENS_PER_PART: Record<MediaKind, number> = {
    image: 1_600,
    pdf: DOCUMENT_TOKENS_PER_PART,
    file: DOCUMENT_TOKENS_PER_PART,
    audio: 1_600,
    video: 1_600,
  }

  // Current screenshots are working state. Share a further two image slots
  // across all historical browser and desktop results in the request.
  export const HISTORICAL_SCREENSHOT_TOKENS = 2 * MEDIA_TOKENS_PER_PART.image

  export function historicalScreenshotBudget() {
    const latest = new Set<string>()
    let remaining = HISTORICAL_SCREENSHOT_TOKENS
    return (surface: string, sessionId?: string, tabId?: string, active = true) => {
      const key = JSON.stringify([surface, sessionId, tabId])
      if (active && !latest.has(key)) {
        latest.add(key)
        return true
      }
      if (remaining < MEDIA_TOKENS_PER_PART.image) return false
      remaining -= MEDIA_TOKENS_PER_PART.image
      return true
    }
  }

  function mediaKindFromMime(mime: unknown): MediaKind | undefined {
    if (typeof mime !== "string") return undefined
    const normalized = mime.toLowerCase()
    if (normalized === "image" || normalized === "audio" || normalized === "video") return normalized
    if (normalized.startsWith("image/")) return "image"
    if (normalized === "application/pdf") return "pdf"
    if (normalized.startsWith("audio/")) return "audio"
    if (normalized.startsWith("video/")) return "video"
    return undefined
  }

  function mediaKindFromDataUrl(value: unknown): MediaKind | undefined {
    if (typeof value !== "string" || !value.startsWith("data:")) return undefined
    const match = /^data:([^;,]+)/i.exec(value)
    return mediaKindFromMime(match?.[1])
  }

  function fileMediaKind(part: Record<string, unknown>): MediaKind {
    const byMime = mediaKindFromMime(part.mediaType ?? part.mime)
    if (byMime) return byMime
    if (part.type === "pdf") return "pdf"

    return (
      mediaKindFromDataUrl(part.url) ??
      mediaKindFromDataUrl(part.data) ??
      mediaKindFromDataUrl(part.image) ??
      mediaKindFromDataUrl(part.media) ??
      "file"
    )
  }

  /** Ordinary JSON, including literal data URLs, stays text. The native
   * computer result has one additional, protocol-defined image slot. */
  function contentMediaKind(part: Record<string, unknown>): MediaKind | undefined {
    switch (part.type) {
      case "image":
      case "image-data":
      case "image-url":
      case "image-file-id":
      case "image-file-reference":
        return "image"
      case "file":
      case "reasoning-file":
      case "file-data":
      case "file-url":
      case "file-id":
      case "file-reference":
        return fileMediaKind(part)
    }
  }

  interface JsonScriptCounts {
    chars: number
    dense: number
    latin: number
  }

  function addJsonEscapedString(str: string, counts: JsonScriptCounts): void {
    counts.chars += 2
    counts.latin += 2
    const len = str.length
    for (let i = 0; i < len; ) {
      const code = str.charCodeAt(i)
      if (code >= 0xd800 && code <= 0xdbff && i + 1 < len) {
        const next = str.charCodeAt(i + 1)
        if (next >= 0xdc00 && next <= 0xdfff) {
          const cp = str.codePointAt(i)!
          counts.chars += 2
          if (Token.isDenseScript(cp)) counts.dense += 1
          else counts.latin += 1
          i += 2
          continue
        }
      }
      if (code >= 0xd800 && code <= 0xdfff) {
        // Lone surrogate serializes as \ud800 (6 ASCII chars).
        counts.chars += 6
        counts.latin += 6
        i += 1
        continue
      }
      if (code === 34 || code === 92 || code === 8 || code === 9 || code === 10 || code === 12 || code === 13) {
        counts.chars += 2
        counts.latin += 2
        i += 1
        continue
      }
      if (code < 0x20) {
        counts.chars += 6
        counts.latin += 6
        i += 1
        continue
      }
      counts.chars += 1
      if (Token.isDenseScript(code)) counts.dense += 1
      else counts.latin += 1
      i += 1
    }
  }

  // Decode only the leading header bytes (64 KiB covers PNG IHDR, WebP, and JPEG SOF after EXIF).
  const IMAGE_HEADER_BYTE_LIMIT = 65_536
  const IMAGE_HEADER_BASE64_CHARS = 87_384

  function imageHeaderBytes(raw: unknown): Buffer | undefined {
    if (typeof raw === "string") {
      let base64: string | undefined
      if (raw.startsWith("data:")) {
        const marker = raw.indexOf(";base64,")
        if (marker < 0) return undefined
        base64 = raw.slice(marker + 8, marker + 8 + IMAGE_HEADER_BASE64_CHARS)
      } else if (
        raw.length >= 24 &&
        !raw.startsWith("http://") &&
        !raw.startsWith("https://") &&
        !raw.startsWith("/") &&
        !raw.startsWith("file://")
      ) {
        base64 = raw.slice(0, IMAGE_HEADER_BASE64_CHARS)
      }
      if (!base64) return undefined
      const aligned = base64.length - (base64.length % 4)
      if (aligned < 16) return undefined
      return Buffer.from(base64.slice(0, aligned), "base64")
    }
    if (raw instanceof Uint8Array) {
      return Buffer.from(raw.buffer, raw.byteOffset, Math.min(raw.byteLength, IMAGE_HEADER_BYTE_LIMIT))
    }
    if (raw instanceof ArrayBuffer) {
      return Buffer.from(raw, 0, Math.min(raw.byteLength, IMAGE_HEADER_BYTE_LIMIT))
    }
    return undefined
  }

  function estimateImageTokensFromValue(raw: unknown): number {
    const header = imageHeaderBytes(raw)
    if (!header) return MEDIA_TOKENS_PER_PART.image
    const dimensions = readModelImageDimensions(header)
    if (!dimensions) return MEDIA_TOKENS_PER_PART.image
    const patchTokens = Math.ceil(Math.ceil(dimensions.width / 32) * Math.ceil(dimensions.height / 32) * 1.2)
    return Math.max(MEDIA_TOKENS_PER_PART.image, patchTokens)
  }

  function estimateImagePartTokens(part: Record<string, unknown>): number {
    return estimateImageTokensFromValue(part.data ?? part.image ?? part.url ?? part.media)
  }

  /** Single-source token weight for a persisted or wire media/file part. */
  export function estimateMediaPartTokens(part: Record<string, unknown>): number {
    const kind = contentMediaKind(part) ?? fileMediaKind(part)
    if (kind === "image") return estimateImagePartTokens(part)
    return MEDIA_TOKENS_PER_PART[kind]
  }

  type MessagePosition = "message" | "part" | "tool-output"

  function measureJsonValue(
    value: unknown,
    media?: { root: "message" | "part"; counts: ModelMessagePayloadEstimate["mediaCounts"]; tokensEst: number },
  ): JsonScriptCounts {
    const counts: JsonScriptCounts = { chars: 0, dense: 0, latin: 0 }
    const active = new WeakSet<object>()

    const addAscii = (count: number) => {
      counts.chars += count
      counts.latin += count
    }

    const jsonValue = (raw: unknown, key: string | number): unknown => {
      if (!raw || typeof raw !== "object" || !("toJSON" in raw) || typeof raw.toJSON !== "function") return raw
      try {
        return raw.toJSON(String(key))
      } catch {
        return "[Unserializable]"
      }
    }

    const visit = (current: unknown, position?: MessagePosition): void => {
      if (current && typeof current === "object" && active.has(current)) {
        addJsonEscapedString("[Circular]", counts)
        return
      }
      if (current === null || current === undefined) {
        addAscii(4)
        return
      }
      const kind = typeof current
      if (kind === "boolean") {
        addAscii(current ? 4 : 5)
        return
      }
      if (kind === "number") {
        addAscii(Number.isFinite(current as number) ? String(current).length : 4)
        return
      }
      if (kind === "bigint") {
        addAscii((current as bigint).toString().length + 2)
        return
      }
      if (kind === "string") {
        addJsonEscapedString(current as string, counts)
        return
      }
      if (Array.isArray(current)) {
        active.add(current)
        addAscii(1)
        for (let i = 0; i < current.length; i += 1) {
          if (i > 0) addAscii(1)
          visit(jsonValue(current[i], i), position)
        }
        addAscii(1)
        active.delete(current)
        return
      }
      if (kind === "object") {
        const record = current as Record<string, unknown>
        active.add(record)
        const mediaKind = position === "part" ? contentMediaKind(record) : undefined
        if (media && mediaKind) {
          media.counts[mediaKind]++
          media.tokensEst += mediaKind === "image" ? estimateImagePartTokens(record) : MEDIA_TOKENS_PER_PART[mediaKind]
        }
        addAscii(1)
        let emitted = 0
        for (const [key, raw] of Object.entries(record)) {
          // Skip transport bytes before invoking a Buffer's toJSON.
          const child = mediaKind && (key === "data" || key === "image" || key === "url")
            ? `[${mediaKind} bytes omitted from text-token estimate]`
            : jsonValue(raw, key)
          if (child === undefined || typeof child === "function" || typeof child === "symbol") continue
          if (emitted > 0) addAscii(1)
          addJsonEscapedString(key, counts)
          addAscii(1)
          if (position === "message" && key === "content") visit(child, "part")
          else if (position === "part" && record.type === "tool-result" && key === "output") {
            if (media && record.toolName === COMPUTER_TOOL && isComputerOutput(child)) {
              media.counts.image++
              media.tokensEst += estimateImageTokensFromValue(child.value.output.imageUrl)
              visit({ ...child, value: { ...child.value, output: { ...child.value.output, imageUrl: "[image]" } } })
            } else visit(child, "tool-output")
          }
          else if (position === "tool-output" && record.type === "content" && key === "value") visit(child, "part")
          else visit(child)
          emitted += 1
        }
        addAscii(1)
        active.delete(record)
        return
      }
      addAscii(4)
    }

    visit(jsonValue(value, ""), media?.root)
    return counts
  }

  /**
   * Measure escaped JSON without materializing the whole string.
   * Cycles and BigInt use the same representation as token budgeting.
   */
  export function estimateJsonValueChars(value: unknown): number {
    return measureJsonValue(value).chars
  }

  /**
   * JSON token estimator sharing the script-density rules of message budgeting.
   */
  export function estimateJsonValueTokens(value: unknown): number {
    const counts = measureJsonValue(value)
    return Token.estimateCounts({ dense: counts.dense, latin: counts.latin })
  }

  /**
   * Estimate text-token pressure without treating inline media bytes as text.
   * Native file and media inputs may carry bytes as data URLs or raw base64.
   * Preserve their metadata and budget the content separately from prose.
   */
  function estimateModelPayload(value: unknown, root: "message" | "part"): ModelMessagePayloadEstimate {
    const mediaCounts: Record<MediaKind, number> = {
      image: 0,
      pdf: 0,
      file: 0,
      audio: 0,
      video: 0,
    }

    const media = { root, counts: mediaCounts, tokensEst: 0 }
    const counts = measureJsonValue(value, media)
    const messagePayloadTokensEst = Token.estimateCounts({ dense: counts.dense, latin: counts.latin })

    return { messagePayloadChars: counts.chars, messagePayloadTokensEst, mediaCounts, mediaTokensEst: media.tokensEst }
  }

  export function estimateModelMessagePayload(messages: ModelMessage[]): ModelMessagePayloadEstimate {
    return estimateModelPayload(messages, "message")
  }

  /** One diagnostic row, excluding the enclosing message and its separators. */
  export function estimateContentPart(part: string | Exclude<ModelMessage["content"], string>[number]) {
    const { messagePayloadChars, messagePayloadTokensEst, mediaTokensEst } = estimateModelPayload(part, "part")
    return { chars: messagePayloadChars, tokensEst: messagePayloadTokensEst + mediaTokensEst, mediaTokensEst }
  }

  export function estimateSystemPayload(system: readonly string[]): { chars: number; tokensEst: number } {
    let chars = 0
    let tokensEst = 0
    for (const text of system) {
      chars += text.length
      tokensEst += Token.estimate(text)
    }
    return { chars, tokensEst }
  }

  export function estimate(input: {
    system?: readonly string[]
    messages: ModelMessage[]
    tools?: Record<string, AITool>
  }) {
    const messages = estimateModelMessagePayload(input.messages)
    const tools = estimateToolPayload(input.tools ?? {})
    const systemTokensEst = estimateSystemPayload(input.system ?? []).tokensEst
    return {
      ...messages,
      systemTokensEst,
      toolSchemaTokensEst: tools.tokensEst,
      totalTokensEst: systemTokensEst + tools.tokensEst + messages.messagePayloadTokensEst + messages.mediaTokensEst,
    }
  }
}
