import { APICallError, StreamProviderError, TypeValidationError } from "ai"
import { decodeProviderStreamError } from "@opencorvus-ai/transport-protocol"
import { STATUS_CODES } from "http"
import { createScanner, parseTree, type Node as JSONNode } from "jsonc-parser"
import { iife } from "@/util/iife"

export namespace ProviderError {
  const SENSITIVE_PROVIDER_HEADER_NAME =
    /(?:^|[-_])(?:authorization|proxy[-_]?authorization|cookie|set[-_]?cookie|password|passwd|secret|token|api[-_]?key|access[-_]?key|private[-_]?key|client[-_]?secret|credential|oauth|code|state)(?:[-_]|$)/i

  const STRUCTURED_CREDENTIAL_FIELD_NAMES = new Set([
    "authorization",
    "proxyauthorization",
    "cookie",
    "setcookie",
    "password",
    "passwd",
    "secret",
    "token",
    "apikey",
    "authtoken",
    "accesstoken",
    "refreshtoken",
    "idtoken",
    "accesskey",
    "privatekey",
    "clientsecret",
    "credential",
    "oauth",
  ])

  export function isCredentialKey(name: string): boolean {
    const words = name.replace(/([a-z0-9])([A-Z])/g, "$1_$2")
    const compact = name.replace(/[-_ ]/g, "")
    return (
      (isStructuredCredentialField(name) && name.toLowerCase() !== "oauth") ||
      /(?:^|[-_ ])(?:key|token|secret|password|passwd|credentials?|bearer|authorization|cookie|pat)$/i.test(words) ||
      /(?:password|passwd|secret|apikey|authtoken|accesstoken|refreshtoken|clientsecret|privatekey)$/i.test(compact)
    )
  }

  export function isStructuredCredentialField(name: string): boolean {
    return STRUCTURED_CREDENTIAL_FIELD_NAMES.has(name.replace(/[-_ ]/g, "").toLowerCase())
  }

  const HEADER_CONTAINER_FIELD_NAMES = new Set(["headers", "requestheaders", "responseheaders"])

  function isHeaderContainerField(name: string | undefined): boolean {
    if (!name) return false
    return HEADER_CONTAINER_FIELD_NAMES.has(name.replace(/[-_ ]/g, "").toLowerCase())
  }

  const SENSITIVE_COMMENT_FIELD_NAME =
    /\b(?:authorization|password|passwd|secret|token|api[-_ ]?key|auth[-_ ]?token|access[-_ ]?(?:key|token)|refresh[-_ ]?token|id[-_ ]?token|private[-_ ]?key|client[-_ ]?secret|credential|oauth)\b/i
  // jsonc-parser exposes SyntaxKind as an ambient const enum, which cannot be
  // imported under verbatimModuleSyntax. These are its stable scanner values.
  const JSONC_LINE_COMMENT_TRIVIA = 12
  const JSONC_BLOCK_COMMENT_TRIVIA = 13
  const JSONC_EOF = 17

  export function redactSensitiveProviderText(input: string): string {
    return input
      .replace(/\*{4}[0-9A-Fa-f]{4,}\b/g, "****<redacted>")
      .replace(
        /\b((?:authorization|proxy[-_ ]?authorization|cookie|set[-_ ]?cookie|x[-_][a-z0-9_-]*(?:token|secret|credential|oauth|code|state)|api[-_ ]?key|auth[-_ ]?token|password|passwd|secret|token|access[-_ ]?(?:key|token)|refresh[-_ ]?token|id[-_ ]?token|private[-_ ]?key|client[-_ ]?secret|credential|oauth)["']?\s*[:=]\s*)"[^"\r\n]*"/gi,
        '$1"<redacted>"',
      )
      .replace(
        /\b((?:authorization|proxy[-_ ]?authorization|cookie|set[-_ ]?cookie|x[-_][a-z0-9_-]*(?:token|secret|credential|oauth|code|state)|api[-_ ]?key|auth[-_ ]?token|password|passwd|secret|token|access[-_ ]?(?:key|token)|refresh[-_ ]?token|id[-_ ]?token|private[-_ ]?key|client[-_ ]?secret|credential|oauth)["']?\s*[:=]\s*)'[^'\r\n]*'/gi,
        "$1'<redacted>'",
      )
      .replace(
        /\b((?:authorization|proxy[-_ ]?authorization)["']?\s*[:=]\s*)(?:[A-Za-z][A-Za-z0-9._-]*\s+)?[^,;\s"'}]+/gi,
        "$1<redacted>",
      )
      .replace(
        /\b((?:cookie|set[-_ ]?cookie|x[-_][a-z0-9_-]*(?:token|secret|credential|oauth|code|state))["']?\s*[:=]\s*)(?:bearer\s+)?[^,;\s"'}]+/gi,
        "$1<redacted>",
      )
      .replace(
        /\b((?:x[-_]?api[-_ ]?key|auth[-_ ]?token|api[-_ ]?key|password|passwd|secret|token|access[-_ ]?(?:key|token)|refresh[-_ ]?token|id[-_ ]?token|private[-_ ]?key|client[-_ ]?secret|credential|oauth)["']?\s*[:=]\s*["']?)[^,;\s"'&}]+/gi,
        "$1<redacted>",
      )
      .replace(/\b((?:bearer|basic)\s+)[A-Za-z0-9._~+/=-]+/gi, "$1<redacted>")
      .replace(/\bsk-ant-[A-Za-z0-9_-]{16,}\b/g, "<redacted>")
      .replace(/\bsk-(?:proj-)?[A-Za-z0-9_-]{20,}\b/g, "<redacted>")
      .replace(/\bgh[pousr]_[A-Za-z0-9]{20,}\b/g, "<redacted>")
      .replace(/\bgithub_pat_[A-Za-z0-9_]{20,}\b/g, "<redacted>")
      .replace(/\bAKIA[0-9A-Z]{16}\b/g, "<redacted>")
  }

  function redactSensitiveProviderValueAtField(
    input: unknown,
    parentField: string | undefined,
    ancestors: Set<object>,
  ): unknown {
    if (typeof input === "string") {
      if (/^[a-z][\w+.-]*:\/\//i.test(input)) return redactSensitiveProviderURL(input)
      return redactSensitiveProviderPayloadAtField(input, parentField)
    }
    if (!input || typeof input !== "object") return input
    if (ancestors.has(input)) return "[Circular]"
    ancestors.add(input)
    try {
      if (Array.isArray(input)) {
        return input.map((value) => redactSensitiveProviderValueAtField(value, parentField, ancestors))
      }
      return Object.fromEntries(
        Object.entries(input as Record<string, unknown>).map(([name, value]) => [
          name,
          isStructuredCredentialField(name) ||
          isCredentialKey(name) ||
          (isHeaderContainerField(parentField) &&
            ((typeof value === "string" && value.length > 0) || SENSITIVE_PROVIDER_HEADER_NAME.test(name)))
            ? "<redacted>"
            : redactSensitiveProviderValueAtField(value, name, ancestors),
        ]),
      )
    } finally {
      ancestors.delete(input)
    }
  }

  export function redactSensitiveProviderValue(input: unknown, parentField?: string): unknown {
    return redactSensitiveProviderValueAtField(input, parentField, new Set<object>())
  }

  type TextReplacement = { offset: number; length: number; text: string }

  function jsonStringReplacement(node: JSONNode, value: string): TextReplacement {
    return { offset: node.offset, length: node.length, text: JSON.stringify(value) }
  }

  function looksLikeJsonOrComment(input: string): boolean {
    let i = 0
    const len = input.length
    while (i < len) {
      const code = input.charCodeAt(i)
      if (code === 32 || code === 9 || code === 10 || code === 13 || code === 0xfeff) {
        i += 1
        continue
      }
      if (code === 123 || code === 91 || code === 34) return true // { [ "
      if (code === 47 && i + 1 < len) {
        const next = input.charCodeAt(i + 1)
        return next === 47 || next === 42 // // or /*
      }
      return false
    }
    return false
  }

  function redactSensitiveJSONPayload(input: string, depth: number, rootContainerField?: string): string | undefined {
    if (!looksLikeJsonOrComment(input)) return undefined
    const errors: Array<{ error: number; offset: number; length: number }> = []
    const root = parseTree(input, errors, { allowTrailingComma: true, disallowComments: false })
    if (!root || errors.length > 0) return undefined
    const replacements: TextReplacement[] = []
    const scanner = createScanner(input, false)
    for (let token = scanner.scan(); token !== JSONC_EOF; token = scanner.scan()) {
      if (token !== JSONC_LINE_COMMENT_TRIVIA && token !== JSONC_BLOCK_COMMENT_TRIVIA) continue
      const comment = input.slice(scanner.getTokenOffset(), scanner.getTokenOffset() + scanner.getTokenLength())
      if (!SENSITIVE_COMMENT_FIELD_NAME.test(comment)) continue
      replacements.push({
        offset: scanner.getTokenOffset(),
        length: scanner.getTokenLength(),
        text: token === JSONC_LINE_COMMENT_TRIVIA ? "// <redacted>" : "/* <redacted> */",
      })
    }
    const visit = (node: JSONNode, parentField?: string) => {
      if (node.type === "object") {
        for (const property of node.children ?? []) {
          const [nameNode, valueNode] = property.children ?? []
          if (!nameNode || !valueNode || typeof nameNode.value !== "string") continue
          const name = nameNode.value
          if (
            isStructuredCredentialField(name) ||
            (isHeaderContainerField(parentField) && SENSITIVE_PROVIDER_HEADER_NAME.test(name))
          ) {
            replacements.push(jsonStringReplacement(valueNode, "<redacted>"))
            continue
          }
          visit(valueNode, name)
        }
        return
      }
      if (node.type === "array") {
        for (const child of node.children ?? []) visit(child, parentField)
        return
      }
      if (node.type !== "string" || typeof node.value !== "string") return
      const looksLikeJSONContainer = /^\s*[\[{]/.test(node.value)
      if (looksLikeJSONContainer && depth >= 8) {
        replacements.push(jsonStringReplacement(node, "<redacted>"))
        return
      }
      const nested = looksLikeJsonOrComment(node.value)
        ? redactSensitiveJSONPayload(node.value, depth + 1, parentField)
        : undefined
      const redacted = nested ?? redactSensitiveProviderText(node.value)
      if (redacted !== node.value) replacements.push(jsonStringReplacement(node, redacted))
    }
    visit(root, rootContainerField)
    if (replacements.length === 0) return input
    replacements.sort((left, right) => left.offset - right.offset || right.length - left.length)
    const chunks: string[] = []
    let cursor = 0
    for (const replacement of replacements) {
      if (replacement.offset < cursor) continue
      if (replacement.offset > cursor) chunks.push(input.slice(cursor, replacement.offset))
      chunks.push(replacement.text)
      cursor = replacement.offset + replacement.length
    }
    if (cursor < input.length) chunks.push(input.slice(cursor))
    return chunks.join("")
  }

  function redactSensitiveProviderPayloadAtField(input: string, parentField?: string): string {
    const structured = redactSensitiveJSONPayload(input, 0, parentField)
    if (structured !== undefined) return structured
    return redactSensitiveProviderText(input)
  }

  export function redactSensitiveProviderPayload(input: string): string {
    return redactSensitiveProviderPayloadAtField(input)
  }

  export function redactSensitiveProviderHeaders(
    input: Record<string, string> | undefined,
  ): Record<string, string> | undefined {
    if (!input) return undefined
    return Object.fromEntries(
      Object.entries(input).map(([name, value]) => [
        name,
        SENSITIVE_PROVIDER_HEADER_NAME.test(name) ? "<redacted>" : redactSensitiveProviderText(value),
      ]),
    )
  }

  export function safeProviderErrorDiagnostic(input: unknown): unknown {
    if (!APICallError.isInstance(input)) return input
    return {
      type: input.name,
      message: redactSensitiveProviderText(input.message),
      stack: input.stack ? redactSensitiveProviderText(input.stack) : undefined,
      statusCode: input.statusCode,
      isRetryable: input.isRetryable,
      responseHeaders: redactSensitiveProviderHeaders(input.responseHeaders),
      responseBody: input.responseBody ? redactSensitiveProviderText(input.responseBody) : undefined,
      url: redactSensitiveProviderURL(input.url),
    }
  }

  export function isSensitiveURLQueryParam(name: string): boolean {
    return (
      SENSITIVE_PROVIDER_HEADER_NAME.test(name) ||
      isCredentialKey(name) ||
      /^(?:sig|signature|auth|jwt)$/i.test(name)
    )
  }

  function decodeUrlComponentSafe(value: string): string {
    try {
      return decodeURIComponent(value)
    } catch {
      return value
    }
  }

  export function urlContainsRedactedSecret(input: string, sentinel = "<redacted>"): boolean {
    if (!/^[a-z][\w+.-]*:\/\//i.test(input)) return false
    try {
      const url = new URL(input)
      if (url.username && decodeUrlComponentSafe(url.username).trim() === sentinel) return true
      if (url.password && decodeUrlComponentSafe(url.password).trim() === sentinel) return true
      for (const [name, value] of url.searchParams.entries()) {
        if (isSensitiveURLQueryParam(name) && value.trim() === sentinel) return true
      }
      return false
    } catch {
      return false
    }
  }

  export function redactSensitiveProviderURL(input: string): string {
    try {
      const url = new URL(input)
      let changed = false
      if (url.username || url.password) {
        url.username = "<redacted>"
        url.password = "<redacted>"
        changed = true
      }
      for (const name of [...url.searchParams.keys()]) {
        if (!isSensitiveURLQueryParam(name)) continue
        url.searchParams.set(name, "<redacted>")
        changed = true
      }
      if (url.hash) {
        const fragment = url.hash.slice(1)
        const hasSensitiveFragment =
          /(?:^|[#&])(?:token|access_token|refresh_token|id_token|secret|api_key|apikey|client_secret|password|passwd|auth_token|code)=/i.test(
            url.hash,
          ) ||
          [...new URLSearchParams(fragment).keys()].some((name) => isSensitiveURLQueryParam(name))
        if (hasSensitiveFragment) {
          url.hash = ""
          changed = true
        }
      }
      return changed ? url.toString() : redactSensitiveProviderText(input)
    } catch {
      return input.includes("@") ? "<redacted>" : redactSensitiveProviderText(input)
    }
  }

  // Adapted from overflow detection patterns in:
  // https://github.com/badlogic/pi-mono/blob/main/packages/ai/src/utils/overflow.ts
  const OVERFLOW_PATTERNS = [
    /prompt is too long/i, // Anthropic
    /input is too long for requested model/i, // Amazon Bedrock
    /exceeds the context window/i, // OpenAI (Completions + Responses API message text)
    /maximum context length/i, // OpenAI-compatible gateways
    /context length exceeded/i, // OpenAI-compatible gateways
    /input token count.*exceeds the maximum/i, // Google (Gemini)
    /input length.*exceed/i, // Generic provider wording
    /maximum prompt length is \d+/i, // xAI (Grok)
    /prompt.*exceed.*limit/i, // OpenAI-compatible gateways
    /reduce the length of the messages/i, // Groq
    /maximum context length is \d+ tokens/i, // OpenRouter, DeepSeek
    /too many tokens/i, // Mistral and OpenAI-compatible gateways
    /exceeds the available context size/i, // llama.cpp server
    /greater than the context length/i, // LM Studio
    /context window exceeds limit/i, // MiniMax
    /exceeded model token limit/i, // Kimi For Coding, Moonshot
    /range of input length should be \[\d+,\s*\d+\]/i, // Alibaba Coding Plan
    /context[_ ]length[_ ]exceeded/i, // Generic fallback
  ]

  const OVERFLOW_CODES = new Set([
    "context_length_exceeded",
    "context_overflow",
    "prompt_too_long",
    "input_too_long",
    "tokens_exceeded",
    "max_tokens_exceeded",
  ])

  const HARD_QUOTA_EXHAUSTED_CODES = new Set([
    "insufficient_quota",
    "billing_hard_limit_reached",
    "credits_exhausted",
  ])

  const QUOTA_EXHAUSTED_CODES = new Set([
    ...HARD_QUOTA_EXHAUSTED_CODES,
    "quota_exceeded",
    "usage_quota_exceeded",
  ])

  const HARD_QUOTA_EXHAUSTED_PATTERNS = [
    /credit balance/i,
    /billing.*hard.*limit/i,
  ]

  const QUOTA_EXHAUSTED_PATTERNS = [
    /usage allocated quota exceeded/i,
    /insufficient quota/i,
    /quota exceeded/i,
    /credit balance/i,
    /billing.*limit/i,
  ]

  const TRANSIENT_RATE_WINDOW_PATTERN =
    /\bper\s+(?:minute|min|second|sec)\b|\b(?:rpm|tpm)\b|tokens\s+per\s+min|requests\s+per\s+min/i

  const TRANSIENT_QUOTA_METRIC_PATTERN =
    /per[_ ]?(?:minute|min|second|sec)|requestsperminute|tokensperminute|\b(?:rpm|tpm)\b/i

  const LONG_QUOTA_WINDOW_PATTERN =
    /per[_ -]?(?:day|month|week|year)|requests[_ -]?per[_ -]?day|tokens[_ -]?per[_ -]?day|\b(?:daily|monthly|weekly|rpd|tpd)\b/i

  const MAX_TRANSIENT_RETRY_DELAY_MS = 5 * 60_000
  const RETRY_AFTER_MS_RE = /^\d+(?:\.\d+)?$/
  const RETRY_AFTER_SECONDS_RE = /^\d+$/
  // RFC 9110 §5.6.7 HTTP-date formats: IMF-fixdate, obsolete RFC 850, and ANSI C asctime.
  const HTTP_DATE_RE =
    /^(?:(?:Mon|Tue|Wed|Thu|Fri|Sat|Sun), \d{2} (?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec) \d{4} \d{2}:\d{2}:\d{2} GMT|(?:Monday|Tuesday|Wednesday|Thursday|Friday|Saturday|Sunday), \d{2}-(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)-\d{2} \d{2}:\d{2}:\d{2} GMT|(?:Mon|Tue|Wed|Thu|Fri|Sat|Sun) (?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec) (?: \d|\d{2}) \d{2}:\d{2}:\d{2} \d{4})$/
  const PROTOBUF_DURATION_RE = /^(\d+(?:\.\d+)?)(ms|s)$/
  const RETRY_IN_PHRASE_RE =
    /\bretry\s+(?:in|after)\s+((?:\d+(?:\.\d+)?\s*(?:d(?:ays?)?|h(?:(?:ou)?rs?)?|m(?:in(?:ute)?s?)?|ms|s(?:ec(?:ond)?s?)?)\s*)+)/i
  const DURATION_TOKEN_RE = /(\d+(?:\.\d+)?)\s*(ms|d(?:ays?)?|h(?:(?:ou)?rs?)?|m(?:in(?:ute)?s?)?|s(?:ec(?:ond)?s?)?)/gi

  /**
   * Parse RFC 9110 `Retry-After` (delta-seconds or HTTP-date) and provider
   * `retry-after-ms` headers into milliseconds. Returns `undefined` when absent,
   * malformed, or non-positive.
   */
  export function parseRetryAfterHeaderMs(headers?: Record<string, string>, now = Date.now()): number | undefined {
    if (!headers) return undefined
    let retryAfterMsRaw: string | undefined
    let retryAfterRaw: string | undefined
    for (const [key, value] of Object.entries(headers)) {
      const lower = key.toLowerCase()
      if (lower === "retry-after-ms") retryAfterMsRaw = value
      else if (lower === "retry-after") retryAfterRaw = value
    }
    if (retryAfterMsRaw !== undefined) {
      const trimmed = retryAfterMsRaw.trim()
      if (RETRY_AFTER_MS_RE.test(trimmed)) {
        const parsed = Number(trimmed)
        if (Number.isFinite(parsed) && parsed > 0) return Math.ceil(parsed)
      }
    }
    if (retryAfterRaw !== undefined) {
      const trimmed = retryAfterRaw.trim()
      if (trimmed.length > 0) {
        if (RETRY_AFTER_SECONDS_RE.test(trimmed)) {
          const numericSeconds = Number(trimmed)
          if (!Number.isFinite(numericSeconds) || numericSeconds <= 0) return undefined
          const ms = numericSeconds * 1_000
          return Number.isFinite(ms) ? Math.ceil(ms) : undefined
        }
        if (HTTP_DATE_RE.test(trimmed)) {
          const dateMs = Date.parse(trimmed)
          if (Number.isFinite(dateMs)) {
            const delta = dateMs - now
            return delta > 0 ? Math.ceil(delta) : undefined
          }
        }
      }
    }
    return undefined
  }

  function parseProtobufDurationMs(raw: string): number | undefined {
    const match = PROTOBUF_DURATION_RE.exec(raw.trim())
    if (!match) return undefined
    const amount = Number(match[1])
    if (!Number.isFinite(amount) || amount <= 0) return undefined
    const ms = match[2] === "ms" ? amount : amount * 1_000
    return Number.isFinite(ms) ? Math.ceil(ms) : undefined
  }

  function parseRetryDelayFromTextMs(text: string): number | undefined {
    const phrase = RETRY_IN_PHRASE_RE.exec(text)
    if (!phrase?.[1]) return undefined
    let totalMs = 0
    for (const match of phrase[1].matchAll(DURATION_TOKEN_RE)) {
      const value = Number(match[1])
      const unit = match[2]!.toLowerCase()
      if (!Number.isFinite(value) || value < 0) return undefined
      if (unit === "ms") totalMs += value
      else if (unit.startsWith("d")) totalMs += value * 86_400_000
      else if (unit.startsWith("h")) totalMs += value * 3_600_000
      else if (unit.startsWith("m")) totalMs += value * 60_000
      else if (unit.startsWith("s")) totalMs += value * 1_000
    }
    return Number.isFinite(totalMs) && totalMs > 0 ? Math.ceil(totalMs) : undefined
  }

  function parseRetryInfoDelayMs(sources: Record<string, unknown>[]): number | undefined {
    let maxDelay: number | undefined
    for (const source of sources) {
      const details = source.details
      if (!Array.isArray(details)) continue
      for (const entry of details) {
        const record = errorObject(entry)
        if (!record) continue
        const detailType = stringValue(record["@type"]) ?? ""
        if (!detailType.includes("RetryInfo")) continue
        const delay = stringValue(record.retryDelay)
        const parsed = delay ? parseProtobufDurationMs(delay) : undefined
        if (parsed !== undefined) {
          maxDelay = maxDelay === undefined ? parsed : Math.max(maxDelay, parsed)
        }
      }
    }
    return maxDelay
  }

  /**
   * Single-source provider retry delay extractor across HTTP headers
   * (`Retry-After-Ms`, `Retry-After`), structured `google.rpc.RetryInfo`, and
   * textual `retry in/after <duration>` hints.
   */
  export function parseProviderRetryDelayMs(input: {
    responseHeaders?: Record<string, string>
    responseBody?: string
    message?: string
    now?: number
  }): number | undefined {
    const headerDelay = parseRetryAfterHeaderMs(input.responseHeaders, input.now)
    if (headerDelay !== undefined) return headerDelay
    const body = json(input.responseBody)
    const sources = errorSources(body)
    const retryInfoDelay = parseRetryInfoDelayMs(sources)
    if (retryInfoDelay !== undefined) return retryInfoDelay
    const messages = [
      input.message,
      ...sources.flatMap((source) => [stringValue(source.message), stringValue(source.error)]),
    ].filter((value): value is string => !!value)
    for (const text of messages) {
      const parsed = parseRetryDelayFromTextMs(text)
      if (parsed !== undefined) return parsed
    }
    return undefined
  }

  const PAYLOAD_SIZE_CODES = new Set(["request_too_large", "payload_too_large"])
  const RATE_LIMIT_CODES = new Set(["rate_limit_exceeded", "rate_limit_error", "too_many_requests"])

  function isOpenAiErrorRetryable(e: APICallError) {
    const status = e.statusCode
    if (!status) return e.isRetryable
    // openai sometimes returns 404 for models that are actually available
    return status === 404 || e.isRetryable
  }

  // Providers not reliably handled in this function:
  // - z.ai: can accept overflow silently (needs token-count/context-window checks)
  function isOverflow(message: string) {
    if (OVERFLOW_PATTERNS.some((p) => p.test(message))) return true

    // Providers/status patterns handled outside of regex list:
    // - Cerebras: often returns "400 (no body)" / "413 (no body)"
    // - Mistral: often returns "400 (no body)" / "413 (no body)"
    return /^4(00|13)\s*(status code)?\s*\(no body\)/i.test(message)
  }

  function stringValue(input: unknown) {
    return typeof input === "string" ? input : undefined
  }

  function errorObject(input: unknown) {
    if (!input || typeof input !== "object" || Array.isArray(input)) return undefined
    return input as Record<string, unknown>
  }

  function errorSources(body: unknown): Record<string, unknown>[] {
    const root = errorObject(body)
    if (!root) return []
    const nested = errorObject(root.error)
    return nested ? [nested, root] : [root]
  }

  function isPayloadOrRateLimitNotOverflow(input: {
    statusCode?: number
    body?: unknown
    message?: string
  }): boolean {
    const sources = errorSources(input.body)
    const messages = [
      input.message,
      ...sources.flatMap((source) => [stringValue(source.message), stringValue(source.error)]),
    ].filter((value): value is string => !!value)

    if (input.statusCode === 413) {
      if (input.message && /^413\s*(status code)?\s*\(no body\)/i.test(input.message)) return false
      for (const source of sources) {
        const code = stringValue(source.code)?.toLowerCase()
        const type = stringValue(source.type)?.toLowerCase()
        if ((code && PAYLOAD_SIZE_CODES.has(code)) || (type && PAYLOAD_SIZE_CODES.has(type))) return true
      }
      if (
        messages.some((value) =>
          /request[_ ]too[_ ]large|payload too large|entity too large|exceeds the maximum size|maximum.*size|bytes|\b\d+\s*(?:kb|mb|gb)\b/i.test(
            value,
          ),
        )
      ) {
        return true
      }
    }

    if (input.statusCode === 429) {
      for (const source of sources) {
        const code = stringValue(source.code)?.toLowerCase()
        const type = stringValue(source.type)?.toLowerCase()
        if ((code && RATE_LIMIT_CODES.has(code)) || (type && RATE_LIMIT_CODES.has(type))) return true
      }
      if (messages.some((value) => TRANSIENT_RATE_WINDOW_PATTERN.test(value) || /rate[\s_-]?limit/i.test(value))) {
        return true
      }
    }

    return false
  }

  function overflowSignal(body: unknown) {
    const sources = errorSources(body)
    if (sources.length === 0) return undefined
    for (const source of sources) {
      const code = stringValue(source.code)?.toLowerCase()
      const type = stringValue(source.type)?.toLowerCase()
      if ((code && OVERFLOW_CODES.has(code)) || (type && OVERFLOW_CODES.has(type))) {
        return stringValue(source.message) ?? "Input exceeds context window of this model"
      }
    }
    for (const source of sources) {
      const message = stringValue(source.message) ?? stringValue(source.error)
      if (message && isOverflow(message)) return message
    }
    return undefined
  }

  export function isContextOverflowError(input: {
    statusCode?: number
    responseBody?: string
    message?: string
  }): boolean {
    const body = json(input.responseBody)
    if (isPayloadOrRateLimitNotOverflow({ statusCode: input.statusCode, body, message: input.message })) {
      return false
    }
    if (overflowSignal(body)) return true
    if (input.message && isOverflow(input.message)) return true
    if (input.responseBody && isOverflow(input.responseBody)) return true
    return false
  }

  function isTransientRateWindow(
    sources: Record<string, unknown>[],
    messages: string[],
    retryDelayMs: number | undefined,
  ): boolean {
    let sawShortRetryInfo = false
    let sawTransientViolation = false
    for (const source of sources) {
      const details = source.details
      if (!Array.isArray(details)) continue
      for (const entry of details) {
        const record = errorObject(entry)
        if (!record) continue
        const detailType = stringValue(record["@type"]) ?? ""
        if (detailType.includes("RetryInfo")) {
          sawShortRetryInfo = true
        }
        if (detailType.includes("QuotaFailure") && Array.isArray(record.violations)) {
          for (const violation of record.violations) {
            const violationRecord = errorObject(violation)
            if (!violationRecord) continue
            const fields = [
              stringValue(violationRecord.quotaMetric),
              stringValue(violationRecord.quotaId),
              stringValue(violationRecord.description),
            ].filter((value): value is string => !!value)
            if (fields.some((field) => LONG_QUOTA_WINDOW_PATTERN.test(field))) return false
            if (fields.some((field) => TRANSIENT_QUOTA_METRIC_PATTERN.test(field))) sawTransientViolation = true
          }
        }
      }
    }
    if (messages.some((value) => LONG_QUOTA_WINDOW_PATTERN.test(value))) return false
    if (retryDelayMs !== undefined && retryDelayMs > MAX_TRANSIENT_RETRY_DELAY_MS) return false
    if (sawTransientViolation || sawShortRetryInfo) return true
    if (retryDelayMs !== undefined && retryDelayMs <= MAX_TRANSIENT_RETRY_DELAY_MS) return true
    return messages.some((value) => TRANSIENT_RATE_WINDOW_PATTERN.test(value))
  }

  export function quotaExhaustedSignal(input: {
    statusCode?: number
    responseHeaders?: Record<string, string>
    responseBody?: string
    message?: string
  }): string | undefined {
    if (input.statusCode !== 429) return undefined

    const body = json(input.responseBody)
    const sources = errorSources(body)
    const messages = [
      input.message,
      ...sources.flatMap((source) => [stringValue(source.message), stringValue(source.error)]),
    ].filter((value): value is string => !!value)

    for (const source of sources) {
      const code = stringValue(source.code)?.toLowerCase()
      const type = stringValue(source.type)?.toLowerCase()
      if ((code && HARD_QUOTA_EXHAUSTED_CODES.has(code)) || (type && HARD_QUOTA_EXHAUSTED_CODES.has(type))) {
        return stringValue(source.message) ?? input.message ?? "Provider quota exhausted."
      }
    }
    const hardMatched = messages.find((value) => HARD_QUOTA_EXHAUSTED_PATTERNS.some((pattern) => pattern.test(value)))
    if (hardMatched) return hardMatched

    const retryDelayMs = parseProviderRetryDelayMs({
      responseHeaders: input.responseHeaders,
      responseBody: input.responseBody,
      message: input.message,
    })
    if (isTransientRateWindow(sources, messages, retryDelayMs)) return undefined

    for (const source of sources) {
      const code = stringValue(source.code)?.toLowerCase()
      const type = stringValue(source.type)?.toLowerCase()
      if ((code && QUOTA_EXHAUSTED_CODES.has(code)) || (type && QUOTA_EXHAUSTED_CODES.has(type))) {
        return stringValue(source.message) ?? input.message ?? "Provider quota exhausted."
      }
    }

    const matched = messages.find((value) => QUOTA_EXHAUSTED_PATTERNS.some((pattern) => pattern.test(value)))
    return matched
  }

  function message(e: APICallError) {
    return iife(() => {
      const msg = e.message
      if (msg === "") {
        if (e.responseBody) return e.responseBody
        if (e.statusCode) {
          const err = STATUS_CODES[e.statusCode]
          if (err) return err
        }
        return "Unknown error"
      }

      if (!e.responseBody || (e.statusCode && msg !== STATUS_CODES[e.statusCode])) {
        return msg
      }

      try {
        const body = JSON.parse(e.responseBody)
        const error = errorObject(body.error)
        const errMsg = stringValue(body.message) ?? stringValue(error?.message) ?? stringValue(body.error)
        if (errMsg) {
          return `${msg}: ${errMsg}`
        }
      } catch {}

      return `${msg}: ${e.responseBody}`
    }).trim()
  }

  function json(input: unknown) {
    if (typeof input === "string") {
      try {
        const result = JSON.parse(input)
        if (result && typeof result === "object") return result
        return undefined
      } catch {
        return undefined
      }
    }
    if (typeof input === "object" && input !== null) {
      return input
    }
    return undefined
  }

  export type ParsedStreamError =
    | {
        type: "context_overflow"
        message: string
        responseBody: string
      }
    | {
        type: "api_error"
        message: string
        isRetryable: boolean
        responseBody: string
      }

  export function parseStreamError(input: unknown): ParsedStreamError | undefined {
    const decoded = decodeProviderStreamError(StreamProviderError.isInstance(input) ? {
      type: "error",
      error: { type: input.type, code: input.code, message: input.message },
      data: input.data,
    } : TypeValidationError.isInstance(input) ? input.value : input)
    if (!decoded) return
    const body = decoded.body
    const responseBody = redactSensitiveProviderPayload(JSON.stringify(body))

    const overflow = overflowSignal(body)
    if (overflow) {
      return {
        type: "context_overflow",
        message: redactSensitiveProviderText(overflow),
        responseBody,
      }
    }

    switch (decoded.code) {
      case "insufficient_quota":
        return {
          type: "api_error",
          message: "Quota exceeded. Check your plan and billing details.",
          isRetryable: false,
          responseBody,
        }
      case "usage_not_included":
        return {
          type: "api_error",
          message: "To use Codex with your ChatGPT plan, upgrade to Plus: https://chatgpt.com/explore/plus.",
          isRetryable: false,
          responseBody,
        }
      case "invalid_prompt":
        return {
          type: "api_error",
          message:
            decoded.message
              ? redactSensitiveProviderText(decoded.message)
              : "Invalid prompt.",
          isRetryable: false,
          responseBody,
        }
    }
    return {
      type: "api_error",
      message: redactSensitiveProviderText(decoded.message ?? decoded.code ?? decoded.type!),
      // This is a declared protocol code, not a match on the human message.
      // The activity owner still decides whether its attempt can be replayed.
      isRetryable:
        (decoded.code === "server_is_overloaded" &&
          (decoded.type === undefined || decoded.type === "service_unavailable_error")) ||
        decoded.type === "overloaded_error" ||
        decoded.code === "overloaded_error" ||
        decoded.code === "stream_interrupted",
      responseBody,
    }
  }

  export type ParsedAPICallError =
    | {
        type: "context_overflow"
        message: string
        responseBody?: string
      }
    | {
        type: "api_error"
        message: string
        statusCode?: number
        isRetryable: boolean
        responseHeaders?: Record<string, string>
        responseBody?: string
        metadata?: Record<string, string>
      }

  export function parseAPICallError(input: { providerID: string; error: APICallError }): ParsedAPICallError {
    const body = json(input.error.responseBody)
    const rawMessage = message(input.error)
    const m = redactSensitiveProviderText(rawMessage)
    const excludedFromOverflow = isPayloadOrRateLimitNotOverflow({
      statusCode: input.error.statusCode,
      body,
      message: rawMessage,
    })
    const overflow = excludedFromOverflow ? undefined : overflowSignal(body)
    if (overflow) {
      return {
        type: "context_overflow",
        message: redactSensitiveProviderText(overflow),
        responseBody: input.error.responseBody ? redactSensitiveProviderText(input.error.responseBody) : undefined,
      }
    }

    const quota = quotaExhaustedSignal({
      statusCode: input.error.statusCode,
      responseHeaders: input.error.responseHeaders,
      responseBody: input.error.responseBody,
      message: m,
    })
    if (!excludedFromOverflow && isOverflow(m)) {
      return {
        type: "context_overflow",
        message: m,
        responseBody: input.error.responseBody ? redactSensitiveProviderText(input.error.responseBody) : undefined,
      }
    }

    const retryAfterMs = parseProviderRetryDelayMs({
      responseHeaders: input.error.responseHeaders,
      responseBody: input.error.responseBody,
      message: rawMessage,
    })
    const metadataEntries: Record<string, string> = {}
    if (input.error.url) metadataEntries.url = redactSensitiveProviderURL(input.error.url)
    if (retryAfterMs !== undefined) {
      metadataEntries.retryAfterMs = String(retryAfterMs)
      metadataEntries.retryAt = new Date(Date.now() + retryAfterMs).toISOString()
    }
    const metadata = Object.keys(metadataEntries).length > 0 ? metadataEntries : undefined
    return {
      type: "api_error",
      message: m,
      statusCode: input.error.statusCode,
      isRetryable: quota
        ? false
        : input.providerID.startsWith("openai")
          ? isOpenAiErrorRetryable(input.error)
          : input.error.isRetryable,
      responseHeaders: redactSensitiveProviderHeaders(input.error.responseHeaders),
      responseBody: input.error.responseBody ? redactSensitiveProviderText(input.error.responseBody) : undefined,
      metadata,
    }
  }
}
