import { asSchema, type ModelMessage, type Tool as AITool } from "ai"
import { Token } from "@/util/token"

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

  function mediaKindFromMime(mime: unknown): MediaKind | undefined {
    if (typeof mime !== "string") return undefined
    const normalized = mime.toLowerCase()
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

  function mediaKindFromPart(part: Record<string, unknown>): MediaKind | undefined {
    const byMime = mediaKindFromMime(part.mediaType ?? part.mime)
    if (byMime) return byMime

    const type = typeof part.type === "string" ? part.type.toLowerCase() : ""
    if (type === "image" || type === "image-data") return "image"
    if (type === "pdf") return "pdf"

    return (
      mediaKindFromDataUrl(part.url) ??
      mediaKindFromDataUrl(part.data) ??
      mediaKindFromDataUrl(part.image) ??
      mediaKindFromDataUrl(part.media)
    )
  }

  function isMediaPayloadField(key: string): boolean {
    return key === "url" || key === "data" || key === "image" || key === "media"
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

  /** Single-source token weight for a persisted or wire media/file part. */
  export function estimateMediaPartTokens(part: Record<string, unknown>): number {
    const kind = mediaKindFromPart(part) ?? "file"
    return MEDIA_TOKENS_PER_PART[kind]
  }

  function measureJsonValue(value: unknown): JsonScriptCounts {
    const counts: JsonScriptCounts = { chars: 0, dense: 0, latin: 0 }
    const active = new WeakSet<object>()

    const addAscii = (count: number) => {
      counts.chars += count
      counts.latin += count
    }

    const visit = (rawValue: unknown): void => {
      let current = rawValue
      if (current && typeof current === "object") {
        if (active.has(current)) {
          addJsonEscapedString("[Circular]", counts)
          return
        }
        if (typeof (current as { toJSON?: unknown }).toJSON === "function") {
          try {
            current = (current as { toJSON(): unknown }).toJSON()
          } catch {
            addJsonEscapedString("[Unserializable]", counts)
            return
          }
        }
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
          const item = current[i]
          if (item === undefined || typeof item === "function" || typeof item === "symbol") {
            addAscii(4)
          } else {
            visit(item)
          }
        }
        addAscii(1)
        active.delete(current)
        return
      }
      if (kind === "object") {
        const record = current as Record<string, unknown>
        active.add(record)
        addAscii(1)
        let emitted = 0
        for (const [key, child] of Object.entries(record)) {
          if (child === undefined || typeof child === "function" || typeof child === "symbol") continue
          if (emitted > 0) addAscii(1)
          addJsonEscapedString(key, counts)
          addAscii(1)
          visit(child)
          emitted += 1
        }
        addAscii(1)
        active.delete(record)
        return
      }
      addAscii(4)
    }

    visit(value)
    return counts
  }

  /**
   * Zero-allocation, cycle-safe, BigInt-safe JSON character length estimator
   * sharing the exact walker used for token budgeting.
   */
  export function estimateJsonValueChars(value: unknown): number {
    return measureJsonValue(value).chars
  }

  /**
   * Zero-allocation, cycle-safe, BigInt-safe JSON token estimator sharing the
   * same script-density rules as `estimateModelMessagePayload`.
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
  export function estimateModelMessagePayload(messages: ModelMessage[]): ModelMessagePayloadEstimate {
    const mediaCounts: Record<MediaKind, number> = {
      image: 0,
      pdf: 0,
      file: 0,
      audio: 0,
      video: 0,
    }

    // Only SDK content parts are file transports. Arbitrary tool arguments and
    // JSON results can have the same type/data fields and still cost text tokens.
    const files = new Set<object>()
    for (const message of messages) {
      if (typeof message.content === "string") continue
      for (const part of message.content) {
        if (part.type === "file") files.add(part)
        if (part.type !== "tool-result" || part.output.type !== "content") continue
        for (const item of part.output.value) {
          if (item.type === "file-data") files.add(item)
        }
      }
    }

    // Single-pass zero-clone estimator: walks the message graph once and
    // accumulates exact JSON character and script-density counts without
    // allocating a cloned message tree or giant concatenated JSON string.
    const counts: JsonScriptCounts = { chars: 0, dense: 0, latin: 0 }

    const addAscii = (count: number) => {
      counts.chars += count
      counts.latin += count
    }

    const addJsonString = (str: string) => addJsonEscapedString(str, counts)

    const active = new WeakSet<object>()
    const visit = (rawValue: unknown): void => {
      let value = rawValue
      if (value && typeof value === "object") {
        if (active.has(value)) {
          addJsonString("[Circular]")
          return
        }
        if (typeof (value as { toJSON?: unknown }).toJSON === "function") {
          value = (value as { toJSON(): unknown }).toJSON()
        }
      }
      if (value === null) {
        addAscii(4)
        return
      }
      const kind = typeof value
      if (kind === "boolean") {
        addAscii(value ? 4 : 5)
        return
      }
      if (kind === "number") {
        addAscii(Number.isFinite(value as number) ? String(value).length : 4)
        return
      }
      if (kind === "bigint") {
        addAscii((value as bigint).toString().length + 2)
        return
      }
      if (kind === "string") {
        const dataUrlKind = mediaKindFromDataUrl(value)
        if (dataUrlKind) {
          mediaCounts[dataUrlKind]++
          addJsonString(`[${dataUrlKind} data URL omitted from text-token estimate]`)
          return
        }
        addJsonString(value as string)
        return
      }
      if (Array.isArray(value)) {
        active.add(value)
        addAscii(1) // [
        for (let i = 0; i < value.length; i += 1) {
          if (i > 0) addAscii(1) // ,
          const item = value[i]
          if (item === undefined || typeof item === "function" || typeof item === "symbol") {
            addAscii(4) // null
          } else {
            visit(item)
          }
        }
        addAscii(1) // ]
        active.delete(value)
        return
      }
      if (kind === "object") {
        const record = value as Record<string, unknown>
        active.add(record)
        const mediaKind = mediaKindFromPart(record) ?? (files.has(record) ? "file" : undefined)
        if (mediaKind) mediaCounts[mediaKind]++

        addAscii(1) // {
        let emitted = 0
        for (const [key, child] of Object.entries(record)) {
          if (mediaKind && isMediaPayloadField(key)) {
            if (emitted > 0) addAscii(1) // ,
            addJsonString(key)
            addAscii(1) // :
            addJsonString(`[${mediaKind} bytes omitted from text-token estimate]`)
            emitted += 1
            continue
          }
          let effectiveChild = child
          if (
            effectiveChild &&
            typeof effectiveChild === "object" &&
            typeof (effectiveChild as { toJSON?: unknown }).toJSON === "function"
          ) {
            effectiveChild = (effectiveChild as { toJSON(): unknown }).toJSON()
          }
          if (
            effectiveChild === undefined ||
            typeof effectiveChild === "function" ||
            typeof effectiveChild === "symbol"
          ) {
            continue
          }
          if (emitted > 0) addAscii(1) // ,
          addJsonString(key)
          addAscii(1) // :
          visit(effectiveChild)
          emitted += 1
        }
        addAscii(1) // }
        active.delete(record)
        return
      }
      addAscii(4) // null fallback
    }

    visit(messages)
    const messagePayloadTokensEst = Token.estimateCounts({ dense: counts.dense, latin: counts.latin })

    const mediaTokensEst = Object.entries(mediaCounts).reduce(
      (sum, [kind, count]) => sum + MEDIA_TOKENS_PER_PART[kind as MediaKind] * count,
      0,
    )

    return { messagePayloadChars: counts.chars, messagePayloadTokensEst, mediaCounts, mediaTokensEst }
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
