// ── API Client ──
// Provides server URL detection, auth headers,
// and typed helpers for the OpenCorvus overlay.
//
// Internally everything HTTP-shaped routes through `HostTransport.request`
// so this module stays identical under the Tauri overlay and standalone
// browser/Vite host. Public callers stay on the same chokepoint.

import { DEFAULT_SERVER } from "./default-server"
import { base64ToUint8, joinServerBaseUrl } from "@opencorvus-ai/transport-protocol"
import { getHostTransport } from "./host-transport-runtime"
import { resourceAbortReason, shareResourceRead, type SharedResourceRead } from "./shared-resource-read"
import type { ResponseKind, TransportRequest, TransportResponse } from "./host-transport"
import { bytesToArrayBuffer } from "../utils/binary"
import {
  ApiAuthorityChangedError,
  assertApiAuthorityCurrent,
  captureApiAuthority,
  getServerUrl,
  isApiAuthorityCurrent,
  onAuthChange,
  requestTarget,
  splitPathQuery,
  type ApiAuthority,
} from "./api-state"

export { DEFAULT_SERVER }
export {
  ApiAuthorityChangedError,
  assertApiAuthorityCurrent,
  captureApiAuthority,
  isApiAuthorityCurrent,
  renewApiAuthority,
  ProjectDirectoryRequiredError,
  apiHeaders,
  apiUrl,
  configure,
  getServerUrl,
  onAuthChange,
  queryWithDirectory,
} from "./api-state"
export type { ApiAuthority, ApiAuthorityOutcome } from "./api-state"

/**
 * Build a TransportRequest body from a legacy RequestInit.body. Most callers
 * pass JSON.stringify(...) bodies + Content-Type header, so we detect that
 * and forward the parsed value to keep host transports JSON-aware.
 */
function bodyFromInit(init?: RequestInit) {
  if (!init?.body) return undefined as undefined
  if (typeof init.body === "string") {
    const ct = pickHeader(init.headers, "Content-Type") || pickHeader(init.headers, "content-type") || ""
    if (ct.toLowerCase().startsWith("application/json")) {
      try {
        return { kind: "json" as const, value: JSON.parse(init.body) }
      } catch {
        // Fall through to text — non-JSON content typed as JSON is a caller bug,
        // surface as text rather than swallowing.
      }
    }
    return { kind: "text" as const, value: init.body }
  }
  if (init.body instanceof FormData) return { kind: "form" as const, value: init.body }
  if (init.body instanceof Uint8Array) return { kind: "binary" as const, value: init.body }
  if (init.body instanceof ArrayBuffer) return { kind: "binary" as const, value: new Uint8Array(init.body) }
  // Other BodyInit shapes (Blob, ReadableStream) are not used by the
  // overlay today; throw rather than silently dropping them.
  throw new Error(`apiJson: unsupported body type ${(init.body as object)?.constructor?.name ?? typeof init.body}`)
}

function pickHeader(h: HeadersInit | undefined, name: string): string | undefined {
  if (!h) return undefined
  if (h instanceof Headers) return h.get(name) ?? undefined
  if (Array.isArray(h)) {
    const found = h.find(([k]) => k.toLowerCase() === name.toLowerCase())
    return found?.[1]
  }
  const obj = h as Record<string, string>
  for (const [k, v] of Object.entries(obj)) {
    if (k.toLowerCase() === name.toLowerCase()) return v
  }
  return undefined
}

function methodFromInit(init?: RequestInit): "GET" | "POST" | "PUT" | "PATCH" | "DELETE" {
  const m = (init?.method ?? "GET").toUpperCase()
  if (m === "GET" || m === "POST" || m === "PUT" || m === "PATCH" || m === "DELETE") return m
  throw new Error(`apiJson: unsupported HTTP method ${m}`)
}

function headersFromInit(init?: RequestInit): Record<string, string> | undefined {
  const h = init?.headers
  if (!h) return undefined
  if (h instanceof Headers) {
    const out: Record<string, string> = {}
    h.forEach((v, k) => {
      out[k] = v
    })
    return out
  }
  if (Array.isArray(h)) return Object.fromEntries(h)
  return { ...(h as Record<string, string>) }
}

/**
 * Lower-level companion to `apiJson`: returns the full TransportResponse
 * (status, headers, parsed body) so callers that need 304 / 409 / ETag /
 * raw bytes can stay on the HostTransport chokepoint without falling
 * back to direct `fetch`. Use this only when you need status or headers;
 * `apiJson` is still the preferred surface for plain JSON.
 */
export interface ApiRequestInit extends RequestInit {
  authority?: ApiAuthority
  responseKind?: ResponseKind
  timeoutMilliseconds?: number | null
}

export async function apiRequest<T = unknown>(path: string, init?: ApiRequestInit): Promise<TransportResponse<T>> {
  const authority = init?.authority ?? captureApiAuthority()
  assertApiAuthorityCurrent(authority)
  const transport = getHostTransport()
  const method = methodFromInit(init)
  const { pathOnly, query } = requestTarget(path, method)
  let response: TransportResponse<T>
  try {
    response = await transport.request<T>({
      authority,
      path: pathOnly,
      query,
      method,
      body: bodyFromInit(init),
      headers: headersFromInit(init),
      signal: init?.signal ?? undefined,
      timeoutMilliseconds: init?.timeoutMilliseconds,
      responseKind: init?.responseKind ?? "json",
    })
  } catch (error) {
    if (error instanceof ApiAuthorityChangedError) throw error
    assertApiAuthorityCurrent(authority, { phase: "transport_failure", cause: error })
    throw error
  }
  assertApiAuthorityCurrent(authority, { phase: "response", response })
  return response
}

/**
 * Shared non-2xx error projection for JSON and binary response readers.
 * Carries the status, request path, and one decoded public response body
 * so callers that need the original failure detail can
 * pattern-match (`err instanceof ApiError && err.status === 400 → form
 * field error`). The `message` is pre-rendered for `console.error` /
 * direct toast use, prefering common server-error fields (message,
 * error, detail) before falling back to JSON.stringify, so the previous
 * "API 400: config" stub never re-occurs.
 */
export class ApiError extends Error {
  readonly status: number
  readonly path: string
  readonly body: unknown
  readonly requestID: string | undefined
  readonly method: NonNullable<TransportRequest["method"]>
  constructor(
    status: number,
    path: string,
    body: unknown,
    responseHeaders: Readonly<Record<string, string>>,
    method: NonNullable<TransportRequest["method"]>,
  ) {
    const decodedBody = materializeApiErrorBody(body)
    super(formatApiErrorMessage(status, path, decodedBody))
    this.name = "ApiError"
    this.status = status
    this.path = path
    this.body = decodedBody
    this.requestID = pickHeader(responseHeaders, "x-opencorvus-request-id")?.trim() || undefined
    this.method = method
  }

  get summary(): string {
    return formatApiErrorMessage(this.status, undefined, this.body)
  }
}

function materializeApiErrorBody(body: unknown): unknown {
  if (!(body instanceof Uint8Array)) return body
  const text = new TextDecoder().decode(body).trim()
  if (!text) return ""
  try {
    return JSON.parse(text)
  } catch {
    return text
  }
}

type ApiErrorListener = (error: ApiError) => void
const apiErrorListeners = new Set<ApiErrorListener>()

export function onApiError(listener: ApiErrorListener): () => void {
  apiErrorListeners.add(listener)
  return () => apiErrorListeners.delete(listener)
}

function publishApiError(error: ApiError, authority: ApiAuthority): void {
  for (const listener of apiErrorListeners) {
    if (!isApiAuthorityCurrent(authority)) return
    try {
      listener(error)
    } catch (listenerError) {
      console.error("[api] error listener failed", listenerError)
    }
  }
}

function formatApiErrorMessage(status: number, path: string | undefined, body: unknown): string {
  const detail = pickServerErrorDetail(body)
  const prefix = `API ${status}${path === undefined ? "" : ` ${path}`}`
  return detail ? `${prefix}: ${detail}` : prefix
}

function pickServerErrorDetail(body: unknown): string {
  if (body == null) return ""
  if (typeof body === "string") return body.trim()
  if (typeof body !== "object") return String(body)
  const obj = body as Record<string, unknown>
  // Hono / OpenAPI helpers tend to use one of these. Order matters: hono's
  // HTTPException default uses `message`, our errors() helper sometimes
  // uses `error`, RFC 7807 / generic frameworks use `detail`.
  for (const key of ["message", "error", "detail"]) {
    const v = obj[key]
    if (typeof v === "string" && v.trim()) return v.trim()
  }
  const namedErrorData = obj.data
  if (namedErrorData && typeof namedErrorData === "object" && !Array.isArray(namedErrorData)) {
    const message = (namedErrorData as Record<string, unknown>).message
    if (typeof message === "string" && message.trim()) return message.trim()
  }
  try {
    return JSON.stringify(body)
  } catch {
    return ""
  }
}

export interface ApiJsonInit extends RequestInit {
  authority?: ApiAuthority
  timeoutMilliseconds?: number | null
}

/**
 * Opt one lifecycle mutation into server-owned request settlement. The server
 * response, or an explicit caller signal, is the only truthful completion
 * boundary for operations that await execution results or stop live execution
 * before committing data.
 */
export function serverSettledRequest(init: ApiJsonInit): ApiJsonInit {
  return { ...init, timeoutMilliseconds: null }
}

// The default keeps existing untyped callers source-compatible while typed
// service wrappers bind generated API response contracts at the request edge.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function apiJson<T = any>(path: string, init?: ApiJsonInit): Promise<T> {
  const authority = init?.authority ?? captureApiAuthority()
  assertApiAuthorityCurrent(authority)
  const method = methodFromInit(init)
  const res = await apiRequest<T>(path, { ...init, authority, method, responseKind: "json" })
  assertApiAuthorityCurrent(authority, { phase: "response", response: res })
  if (!res.ok) {
    const error = new ApiError(res.status, path, res.body, res.headers, method)
    publishApiError(error, authority)
    assertApiAuthorityCurrent(authority, { phase: "response", response: res })
    throw error
  }
  return res.body
}

export function mergeAbortSignals(a: AbortSignal, b: AbortSignal): AbortSignal {
  if (a.aborted) return a
  if (b.aborted) return b
  const controller = new AbortController()
  const listenerOptions = { once: true, signal: controller.signal }
  a.addEventListener("abort", () => controller.abort(a.reason), listenerOptions)
  b.addEventListener("abort", () => controller.abort(b.reason), listenerOptions)
  return controller.signal
}

function errorMessage(error: unknown): string {
  if (error instanceof Error && error.message) return error.message
  return String(error)
}

export async function apiJsonWithTimeout<T = unknown>(
  path: string,
  timeoutMilliseconds: number,
  init?: ApiJsonInit,
): Promise<T> {
  const timeoutSignal = AbortSignal.timeout(timeoutMilliseconds)
  const signal = init?.signal ? mergeAbortSignals(init.signal, timeoutSignal) : timeoutSignal
  try {
    return (await apiJson(path, { ...init, signal })) as T
  } catch (error) {
    if (error instanceof ApiError || error instanceof ApiAuthorityChangedError) throw error
    throw new Error(`${path}: ${errorMessage(error)}`, {
      cause: error instanceof Error ? error : undefined,
    })
  }
}

// ── Resource URL resolution ──
// Server-side writers (AttachmentStore, etc.) persist URLs as
// server-relative paths like "/attachment/<projectID>/<sha>.<ext>". These
// cannot be dropped into <img src> / <a href> as-is: the browser resolves
// them against window.location.origin, which differs from the API server
// origin under Tauri (tauri://localhost) or any non-/ui deployment. Below
// is the single entry point for converting persisted resource URLs into
// something the webview can actually fetch.

/**
 * Resolve a persisted resource URL to an absolute URL the webview can load.
 *
 * - data: / blob: / http(s): / file: URLs are returned unchanged.
 * - Server-relative paths (leading "/") are prefixed with the configured
 *   serverUrl. The `directory` query parameter is deliberately NOT injected —
 *   attachment URLs carry `projectID` in their path and do not need Instance
 *   context; other resource routes are expected to follow the same discipline.
 * - Anything else is returned unchanged so callers can detect bare names.
 */
export function resolveResourceUrl(raw: string): string {
  if (!raw) return raw
  if (/^(?:data|blob|https?|file):/i.test(raw)) return raw
  if (raw.startsWith("/")) {
    return joinServerBaseUrl(getServerUrl(), raw).toString()
  }
  return raw
}

// ── Blob object URL cache ──
//
// The naive implementation of `fetchResourceAsObjectUrl` coupled the blob
// URL's lifetime to the lifetime of the rendering component (via
// `URL.revokeObjectURL` in an onCleanup). In practice overlay components
// remount often — the Conversation tree is re-derived whenever upstream
// state flushes — and each remount forced a full re-fetch of an
// already-loaded image while the stale blob URL was revoked, producing
// visible flicker.
//
// Decoupling: one module-level map uses the persisted URL and, for host-relative
// resources, its API authority. The cache owns the blob's lifetime; component mounts
// only read from it. When the cache grows past its cap, it evicts the
// least-recently-used entry and revokes its blob URL at eviction time —
// no per-component cleanup needed.
//
// `Map` iteration order equals insertion order, so "touch-on-read" + eviction
// of the first key gives LRU behaviour without an extra data structure.

const BLOB_CACHE_MAX = 256
// audit-2026-04-29 W2-P4 — limit concurrent in-flight fetches so a component
// mounting 1000 thumbnails doesn't queue 1000 promises, each holding megabytes
// of image-binary closure state. 64 is twice the typical viewport thumbnail
// count.
const BLOB_INFLIGHT_MAX = 64
type CachedResource = { readonly url: string; readonly blob: Blob }
type CachedBlob = { readonly authority?: ApiAuthority } & (
  | { readonly url: string; readonly blob: Blob; readonly error?: never }
  | { readonly url?: never; readonly blob?: never; readonly error: ApiError }
)
const blobCache = new Map<string, CachedBlob>()
const blobByObjectUrl = new Map<string, Blob>()
const blobInFlight = new Map<string, SharedResourceRead<CachedResource>>()
const blobInFlightWaiters: Array<() => void> = []

/** Decode an RFC 2397 `data:` URL directly in memory without a CSP-sensitive `fetch("data:...")`. */
export function decodeDataUrlToBytes(dataUrl: string): { bytes: Uint8Array; mime: string } {
  if (!/^data:/i.test(dataUrl)) {
    throw new TypeError("Invalid data URL: missing data: scheme")
  }
  const comma = dataUrl.indexOf(",")
  if (comma < 0) {
    throw new TypeError("Invalid data URL: missing comma separator")
  }
  const meta = dataUrl.slice(5, comma)
  const rawPayload = dataUrl.slice(comma + 1)
  const parts = meta.split(";")
  const isBase64 = parts.length >= 2 && parts[parts.length - 1]!.trim().toLowerCase() === "base64"
  const mimeParts = isBase64 ? parts.slice(0, -1) : parts
  const mime = mimeParts.join(";").trim() || "text/plain;charset=US-ASCII"
  if (isBase64) {
    const percentDecoded = rawPayload.includes("%")
      ? rawPayload.replace(/%([0-9a-fA-F]{2})/g, (_, hex: string) => String.fromCharCode(parseInt(hex, 16)))
      : rawPayload
    const normalized = /[\t\n\f\r ]/.test(percentDecoded)
      ? percentDecoded.replace(/[\t\n\f\r ]+/g, "")
      : percentDecoded
    return { bytes: base64ToUint8(normalized), mime }
  }
  const encoder = new TextEncoder()
  const chunks: Uint8Array[] = []
  let totalLength = 0
  let cursor = 0
  for (let i = 0; i < rawPayload.length; i++) {
    if (
      rawPayload.charCodeAt(i) === 37 &&
      i + 2 < rawPayload.length &&
      /^[0-9a-fA-F]{2}$/.test(rawPayload.slice(i + 1, i + 3))
    ) {
      if (i > cursor) {
        const segment = encoder.encode(rawPayload.slice(cursor, i))
        chunks.push(segment)
        totalLength += segment.byteLength
      }
      chunks.push(Uint8Array.of(parseInt(rawPayload.slice(i + 1, i + 3), 16)))
      totalLength += 1
      i += 2
      cursor = i + 1
    }
  }
  if (cursor < rawPayload.length) {
    const tail = encoder.encode(rawPayload.slice(cursor))
    chunks.push(tail)
    totalLength += tail.byteLength
  }
  const bytes = new Uint8Array(totalLength)
  let offset = 0
  for (const chunk of chunks) {
    bytes.set(chunk, offset)
    offset += chunk.byteLength
  }
  return { bytes, mime }
}

export function decodeDataUrlToBlob(dataUrl: string): Blob {
  const { bytes, mime } = decodeDataUrlToBytes(dataUrl)
  return new Blob([bytesToArrayBuffer(bytes)], { type: mime })
}

function revokeCachedEntry(cached: CachedBlob | undefined): void {
  if (!cached?.url) return
  blobByObjectUrl.delete(cached.url)
  URL.revokeObjectURL(cached.url)
}

function storeCachedBlob(key: string, blob: Blob, authority?: ApiAuthority): CachedResource {
  const objectUrl = URL.createObjectURL(blob)
  evictToFitOne()
  const previous = blobCache.get(key)
  if (previous?.url && previous.url !== objectUrl) revokeCachedEntry(previous)
  blobCache.set(key, { url: objectUrl, blob, authority })
  blobByObjectUrl.set(objectUrl, blob)
  return { url: objectUrl, blob }
}

export function captureResourceAuthority(raw: string, authority?: ApiAuthority): ApiAuthority | undefined {
  if (/^(?:data|blob|file|https?):/i.test(raw)) return undefined
  const captured = authority ?? captureApiAuthority()
  assertApiAuthorityCurrent(captured)
  return captured
}

function resourceCacheKey(raw: string, authority?: ApiAuthority): string {
  return authority ? JSON.stringify([authority.revision, raw]) : raw
}

onAuthChange(() => {
  for (const [key, cached] of blobCache) {
    if (cached.authority && !isApiAuthorityCurrent(cached.authority)) {
      blobCache.delete(key)
      revokeCachedEntry(cached)
    }
  }
})

function touchCache(key: string, cached: CachedBlob): void {
  blobCache.delete(key)
  blobCache.set(key, cached)
}

/**
 * audit-2026-04-29 W2-P4 — evict BEFORE inserting, never after. The
 * pre-fix `set; evictIfNeeded()` pattern allowed the cache to reach
 * size 257 between the two statements. Concurrent resolve-and-set
 * across many promises could push it transiently much higher.
 */
function evictToFitOne(): void {
  while (blobCache.size >= BLOB_CACHE_MAX) {
    const oldest = blobCache.keys().next().value
    if (oldest === undefined) return
    const cached = blobCache.get(oldest)
    blobCache.delete(oldest)
    revokeCachedEntry(cached)
  }
}

async function reserveInFlightSlot(signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) throw resourceAbortReason(signal)
  if (blobInFlight.size < BLOB_INFLIGHT_MAX) return
  return new Promise<void>((resolve, reject) => {
    let settled = false
    let onAbort: (() => void) | undefined
    const cleanup = () => {
      if (signal && onAbort) signal.removeEventListener("abort", onAbort)
    }
    const complete = () => {
      if (settled) return
      settled = true
      cleanup()
      resolve()
    }
    if (signal) {
      onAbort = () => {
        if (settled) return
        settled = true
        const index = blobInFlightWaiters.indexOf(complete)
        if (index >= 0) blobInFlightWaiters.splice(index, 1)
        cleanup()
        reject(resourceAbortReason(signal))
      }
      signal.addEventListener("abort", onAbort, { once: true })
    }
    blobInFlightWaiters.push(complete)
  })
}

function releaseInFlightSlot(): void {
  const next = blobInFlightWaiters.shift()
  if (next) next()
}

/**
 * Synchronous cache peek. Returns the blob object URL already materialised
 * for this raw resource URL, or `undefined` if nothing is cached. Callers
 * that are allowed to render cached media immediately can pass this to
 * `createResource`'s `initialValue`; staged or lazy renderers must peek only
 * after their reveal gate opens, so a warm cache cannot bypass their frame
 * budget.
 */
export function peekResourceObjectUrl(raw: string): string | undefined {
  if (!raw) return undefined
  const key = resourceCacheKey(raw, captureResourceAuthority(raw))
  const cached = blobCache.get(key)
  if (cached) touchCache(key, cached)
  return cached?.url
}

export function peekResourceBlob(raw: string): Blob | undefined {
  if (!raw) return undefined
  if (/^blob:/i.test(raw)) return blobByObjectUrl.get(raw)
  const key = resourceCacheKey(raw, captureResourceAuthority(raw))
  const cached = blobCache.get(key)
  if (cached) touchCache(key, cached)
  return cached?.blob
}

async function fetchResourceEntry(
  raw: string,
  options: { signal?: AbortSignal; authority?: ApiAuthority; reuseRenditionError?: boolean } = {},
): Promise<CachedResource> {
  const signal = options.signal
  if (signal?.aborted) throw resourceAbortReason(signal)
  const authority = captureResourceAuthority(raw, options.authority)
  const key = resourceCacheKey(raw, authority)
  const cached = blobCache.get(key)
  if (cached?.url && cached.blob) {
    touchCache(key, cached)
    return { url: cached.url, blob: cached.blob }
  }
  if (/^blob:/i.test(raw)) {
    const known = blobByObjectUrl.get(raw)
    if (known) return { url: raw, blob: known }
  }
  let inFlight = blobInFlight.get(key)
  if (!inFlight || inFlight.signal.aborted) {
    // A virtualized image can remount every time following the live edge
    // changes the visible range. Only an explicit retry needs a new decode.
    if (cached?.error && options.reuseRenditionError) {
      touchCache(key, cached)
      throw cached.error
    }
    if (cached?.error) blobCache.delete(key)
    inFlight = createBlobInFlightEntry(raw, key, authority)
    blobInFlight.set(key, inFlight)
  }
  return inFlight.read(signal)
}

/**
 * Fetch a persisted resource and return a blob object URL. Used when the
 * webview needs to display a resource via <img src> / <a href>: a raw
 * server-relative URL cannot carry Authorization headers on native-element
 * loads, and in cross-origin webview contexts (Tauri) it would resolve to
 * the wrong origin. Routing through `fetch` with `apiHeaders()` gets both.
 *
 * The returned URL is owned by the module-level cache — callers MUST NOT
 * `URL.revokeObjectURL` it. Blobs are revoked on LRU eviction.
 *
 * Concurrent calls for the same resource authority share a single in-flight fetch, so
 * two components mounting at the same moment don't double the network
 * traffic. Throws on network / HTTP errors — no fallback to the raw URL,
 * since that would silently mask origin / auth mistakes.
 */
export async function fetchResourceAsObjectUrl(
  raw: string,
  options: { signal?: AbortSignal; authority?: ApiAuthority; reuseRenditionError?: boolean } = {},
): Promise<string> {
  return (await fetchResourceEntry(raw, options)).url
}

/**
 * Fetch a persisted resource and return its materialized `Blob` directly.
 * Shares the same authority-scoped cache and in-flight deduplication as
 * `fetchResourceAsObjectUrl` while avoiding a second `fetch("blob:...")` or
 * `fetch("data:...")` round-trip that macOS WKWebView CSP can block.
 */
export async function fetchResourceAsBlob(
  raw: string,
  options: { signal?: AbortSignal; authority?: ApiAuthority; reuseRenditionError?: boolean } = {},
): Promise<Blob> {
  const signal = options.signal
  if (signal?.aborted) throw resourceAbortReason(signal)
  if (/^data:/i.test(raw)) {
    return decodeDataUrlToBlob(raw)
  }
  if (/^blob:/i.test(raw)) {
    const known = blobByObjectUrl.get(raw)
    if (known) return known
    const res = await fetch(raw, { signal })
    if (!res.ok) throw new Error(`resource ${res.status}: ${raw}`)
    return await res.blob()
  }
  return (await fetchResourceEntry(raw, options)).blob
}

function createBlobInFlightEntry(
  raw: string,
  key: string,
  authority?: ApiAuthority,
): SharedResourceRead<CachedResource> {
  let slotReserved = false
  const entry = shareResourceRead<CachedResource>(async (signal) => {
    // audit-2026-04-29 W2-P4 — bound concurrent fetches so a render
    // burst of 1000 thumbnails doesn't queue 1000 in-flight promises
    // each holding a closure over the transport request.
    await reserveInFlightSlot(signal)
    slotReserved = true
    const transport = getHostTransport()
    try {
      if (authority) assertApiAuthorityCurrent(authority)
      if (/^data:/i.test(raw)) {
        return storeCachedBlob(key, decodeDataUrlToBlob(raw))
      }
      if (/^blob:/i.test(raw)) {
        const known = blobByObjectUrl.get(raw)
        if (known) return { url: raw, blob: known }
      }
      // Resource URLs may already be absolute (server-relative paths
      // start with "/" — those go through transport; blob:/http(s):/
      // file: URLs short-circuit to plain fetch since transport can't
      // proxy arbitrary external schemes).
      if (/^(?:blob|file|https?):/i.test(raw)) {
        const res = await fetch(raw, { signal })
        if (!res.ok) throw new Error(`resource ${res.status}: ${raw}`)
        const blob = await res.blob()
        return storeCachedBlob(key, blob)
      }
      const { pathOnly, query } = splitPathQuery(raw.replace(/^\/+/, ""))
      const method = "GET" as const
      const res = await transport.request<Uint8Array>({
        authority,
        path: pathOnly,
        query,
        method,
        responseKind: "binary",
        signal,
      })
      if (authority) assertApiAuthorityCurrent(authority, { phase: "response", response: res })
      if (!res.ok) {
        const error = new ApiError(res.status, raw, res.body, res.headers, method)
        const body = error.body
        if (authority && !signal.aborted && res.status === 500 && body && typeof body === "object" &&
          "name" in body && body.name === "AttachmentImageRenditionError") {
          evictToFitOne()
          blobCache.set(key, { error, authority })
        }
        throw error
      }
      const ct = res.headers["content-type"] || res.headers["Content-Type"] || "application/octet-stream"
      const blob = new Blob([bytesToArrayBuffer(res.body as Uint8Array)], { type: ct })
      return storeCachedBlob(key, blob, authority)
    } catch (error) {
      if (error instanceof ApiAuthorityChangedError) throw error
      if (authority) assertApiAuthorityCurrent(authority, { phase: "transport_failure", cause: error })
      throw error
    } finally {
      if (slotReserved) releaseInFlightSlot()
    }
  })
  const forget = () => {
    if (blobInFlight.get(key) === entry) blobInFlight.delete(key)
  }
  entry.promise.then(forget, forget)
  return entry
}
