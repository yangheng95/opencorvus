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
import { bytesToArrayBuffer } from "../utils/binary"
import {
  ApiAuthorityChangedError,
  assertApiAuthorityCurrent,
  captureApiAuthority,
  getServerUrl,
  isApiAuthorityCurrent,
  onAuthChange,
  splitPathQuery,
  type ApiAuthority,
} from "./api-state"
import { ApiError } from "./api-request"

export {
  ApiError, apiRequest, apiJson, apiJsonWithTimeout, isRequestInterruption, mergeAbortSignals,
  onApiError, serverSettledRequest, type ApiRequestInit, type ApiJsonInit,
} from "./api-request"
export { DEFAULT_SERVER }
export {
  ApiAuthorityChangedError,
  assertApiAuthorityCurrent,
  captureApiAuthority,
  isApiAuthorityCurrent,
  renewApiAuthority,
  apiHeaders,
  apiUrl,
  configure,
  getServerUrl,
  onAuthChange,
} from "./api-state"
export type { ApiAuthority } from "./api-state"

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
  // A transport can settle after its last reader left and a retry claimed the same key.
  function assertOwner() {
    entry.signal.throwIfAborted()
    if (blobInFlight.get(key) !== entry) throw new DOMException("Resource read superseded", "AbortError")
    if (authority) assertApiAuthorityCurrent(authority)
  }
  function publish(blob: Blob): CachedResource {
    assertOwner()
    return storeCachedBlob(key, blob, authority)
  }
  const entry: SharedResourceRead<CachedResource> = shareResourceRead(async (signal) => {
    // audit-2026-04-29 W2-P4 — bound concurrent fetches so a render
    // burst of 1000 thumbnails doesn't queue 1000 in-flight promises
    // each holding a closure over the transport request.
    await reserveInFlightSlot(signal)
    try {
      assertOwner()
      if (blobCache.get(key)?.error) blobCache.delete(key)
      if (/^data:/i.test(raw)) {
        return publish(decodeDataUrlToBlob(raw))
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
        return publish(await res.blob())
      }
      const { pathOnly, query } = splitPathQuery(raw.replace(/^\/+/, ""))
      const method = "GET" as const
      const res = await getHostTransport().request<Uint8Array>({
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
        if (authority && res.status === 500 && body && typeof body === "object" &&
          "name" in body && body.name === "AttachmentImageRenditionError") {
          assertOwner()
          evictToFitOne()
          blobCache.set(key, { error, authority })
        }
        throw error
      }
      const ct = res.headers["content-type"] || res.headers["Content-Type"] || "application/octet-stream"
      const blob = new Blob([bytesToArrayBuffer(res.body as Uint8Array)], { type: ct })
      return publish(blob)
    } catch (error) {
      if (error instanceof ApiAuthorityChangedError) throw error
      if (authority) assertApiAuthorityCurrent(authority, { phase: "transport_failure", cause: error })
      throw error
    } finally {
      releaseInFlightSlot()
    }
  })
  const forget = () => {
    if (blobInFlight.get(key) === entry) blobInFlight.delete(key)
  }
  entry.promise.then(forget, forget)
  return entry
}
