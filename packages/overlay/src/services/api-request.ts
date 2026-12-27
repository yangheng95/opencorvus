import { getHostTransport } from "./host-transport-runtime"
import type { ResponseKind, TransportRequest, TransportResponse } from "./host-transport"
import {
  ApiAuthorityChangedError, assertApiAuthorityCurrent, captureApiAuthority, isApiAuthorityCurrent,
  requestTarget, type ApiAuthority,
} from "./api-state"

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

export function isRequestInterruption(error: unknown): boolean {
  return error instanceof TypeError || (error instanceof Error &&
    (error.name === "AbortError" || error.name === "TimeoutError" || error.name === "NetworkError"))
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

// Callers bind the response contract or narrow unknown data at the request boundary.
export async function apiJson<T = unknown>(path: string, init?: ApiJsonInit): Promise<T> {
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
  return AbortSignal.any([a, b])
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
  try {
    return await apiJson<T>(path, { ...init, timeoutMilliseconds })
  } catch (error) {
    if (error instanceof ApiError || error instanceof ApiAuthorityChangedError) throw error
    throw new Error(`${path}: ${errorMessage(error)}`, {
      cause: error instanceof Error ? error : undefined,
    })
  }
}
