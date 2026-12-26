/**
 * tauri-transport — HostTransport implementation for the Tauri overlay
 * window and browser. HTTP requests, ticket-authenticated WebSocket streams
 * and native invocations share the existing API authority configuration.
 */

import {
  joinServerBaseUrl,
  decodeNativeResult,
  parseNativeCommand,
  type NativeResult,
  STREAM_INSTANCE_QUERY_KEY,
  STREAM_SOCKET_PATH,
  STREAM_SOCKET_PROTOCOL,
  STREAM_SOCKET_TICKET_PREFIX,
  STREAM_SOCKET_TARGET_HEADER,
  STREAM_SOCKET_METHOD_HEADER,
  STREAM_SOCKET_OPEN_TIMEOUT_MS,
  createStreamSocketDecoder,
  decodeStreamSocketAdmission,
  STREAM_FAILURE_PROVENANCE,
  STREAM_LIFECYCLE_EVENT_NAME,
  STREAM_LIFECYCLE_PROTOCOL,
} from "@opencorvus-ai/transport-protocol"
import type { InvokeArgs, InvokeOptions } from "@tauri-apps/api/core"
import type { EventCallback, UnlistenFn } from "@tauri-apps/api/event"
import type { Window as TauriWindow } from "@tauri-apps/api/window"
import type { StreamCloseInitiator, StreamLifecycleEvent } from "@opencorvus-ai/transport-protocol"
import {
  ApiAuthorityChangedError,
  apiHeaders as apiHeadersFromState,
  apiUrl as apiUrlFromState,
  assertApiAuthorityCurrent,
  captureApiAuthority,
  getServerUrl,
  isApiAuthorityCurrent,
  onAuthChange,
} from "./api-state"
import type {
  HostTransport,
  NativeCommand,
  RequestBody,
  ResponseKind,
  StreamHandle,
  StreamHandlers,
  StreamOpenRequest,
  TransportRequest,
  TransportResponse,
} from "./host-transport"
import { HOST_CAPABILITIES, nativeUnsupported, transportRequestSignal } from "./host-transport"
import type { HostKind } from "./host-transport"
import { externalUrl } from "../utils/external-url"
import { secureContextFailure } from "../utils/secure-context"
import { concurrentConnectionChange, loadBrowserOverlaySettings, saveBrowserOverlaySettings } from "./overlay-settings-storage"
import { randomUUID } from "../utils/random-id"

type TauriScope = {
  window?: Pick<typeof import("@tauri-apps/api/window"), "getCurrentWindow">
  event?: Pick<typeof import("@tauri-apps/api/event"), "listen">
  core?: Pick<typeof import("@tauri-apps/api/core"), "invoke">
}

export function tauriScope(): TauriScope | undefined {
  return (globalThis.window as Window & { __TAURI__?: TauriScope } | undefined)?.__TAURI__
}

/**
 * Tauri window-handle accessor — the ONE place in the overlay that touches
 * `window.__TAURI__.window`. The native close lifecycle and the mutually
 * exclusive Windows/Linux application controls share this boundary so host
 * internals do not leak across UI components. Returns null when the Tauri
 * runtime is not present.
 */
export function getTauriWindowHandle(): TauriWindow | null {
  const getCurrent = tauriScope()?.window?.getCurrentWindow
  if (typeof getCurrent !== "function") return null
  try {
    return getCurrent() ?? null
  } catch {
    return null
  }
}

export function tauriEventApiAvailable(): boolean {
  return typeof tauriScope()?.event?.listen === "function"
}

/**
 * Typed event-listener boundary for messages emitted by the Rust host. Like
 * `getTauriWindowHandle` and `invokeTauri`, this keeps global Tauri internals
 * out of application components.
 */
export async function listenTauriEvent<T>(
  eventName: string,
  handler: EventCallback<T>,
): Promise<UnlistenFn> {
  const eventApi = tauriScope()?.event
  if (typeof eventApi?.listen !== "function") {
    throw new Error(`Tauri event API unavailable for ${eventName}`)
  }
  return eventApi.listen(eventName, handler)
}

/**
 * Wrapper for `window.__TAURI__.core.invoke`. This is now the SOLE
 * place in the entire overlay codebase that calls a Tauri invoke —
 * all business code goes through `host.native(...)` (CLAUDE.md §二-7,
 * §二-8). Throws if the runtime is missing so the caller surface
 * reports unsupported native commands explicitly.
 */
function invokeTauri(
  command: string,
  args?: InvokeArgs,
  options?: InvokeOptions,
): Promise<unknown> {
  const fn = tauriScope()?.core?.invoke
  if (typeof fn !== "function") {
    throw new Error(`Tauri runtime unavailable for ${command}`)
  }
  return options ? fn(command, args, options) : fn(command, args)
}

function webNotificationApiAvailable(): boolean {
  return typeof window !== "undefined" && "Notification" in window
}

function webNotificationPermission(): "granted" | "denied" | "default" | "unsupported" {
  if (!webNotificationApiAvailable()) return "unsupported"
  return Notification.permission
}

async function webRequestNotificationPermission(): Promise<"granted" | "denied" | "default" | "unsupported"> {
  if (!webNotificationApiAvailable()) return "unsupported"
  return Notification.requestPermission()
}

function webSendNotification({ title, body, tag }: { title: string; body?: string; tag?: string }): void {
  const notification = new Notification(title, { body, tag })
  notification.onclick = () => {
    if (typeof window.focus === "function") window.focus()
    if (typeof notification.close === "function") notification.close()
  }
}

function buildUrl(path: string, query?: TransportRequest["query"], baseUrl?: string): URL {
  // apiUrl already handles serverUrl + ?directory= injection.
  const u = new URL(apiUrlFromState(path, baseUrl))
  if (query) {
    for (const [k, v] of Object.entries(query)) {
      if (v === undefined || v === null) continue
      u.searchParams.set(k, String(v))
    }
  }
  return u
}

function withRequestBody(init: RequestInit, body: BodyInit, defaultMediaType?: string): RequestInit {
  if (!defaultMediaType) return { ...init, body }
  const headers = new Headers(init.headers)
  if (!headers.has("Content-Type")) headers.set("Content-Type", defaultMediaType)
  return { ...init, body, headers }
}

function applyBody(init: RequestInit, body?: RequestBody): RequestInit {
  if (!body || body.kind === "none") return init
  switch (body.kind) {
    case "json":
      return withRequestBody(init, JSON.stringify(body.value), "application/json")
    case "text":
      return withRequestBody(init, body.value, "text/plain;charset=utf-8")
    case "form":
      // FormData sets its own multipart Content-Type with boundary.
      return { ...init, body: body.value }
    case "binary":
      return withRequestBody(init, body.value as unknown as BodyInit, body.contentType)
  }
}

async function readResponse<T>(res: Response, kind: ResponseKind | undefined): Promise<T> {
  switch (kind) {
    case "text":
      return (await res.text()) as unknown as T
    case "binary": {
      const blob = await res.blob()
      const buf = new Uint8Array(await blob.arrayBuffer())
      return buf as unknown as T
    }
    case "json":
    case undefined: {
      // Empty 204/no-content bodies — return undefined so callers don't
      // hit JSON.parse on "".
      const text = await res.text()
      if (!text) return undefined as unknown as T
      return JSON.parse(text) as T
    }
  }
}

async function readErrorResponse<T>(res: Response): Promise<T> {
  const contentType = res.headers.get("content-type")
  try {
    if (contentType?.toLowerCase().includes("application/json")) {
      return await readResponse<T>(res, "json")
    }
    return await readResponse<T>(res, "text")
  } catch {
    return undefined as T
  }
}

/** UI GET and POST streams share one socket; business owners retain reconnect. */
function openSocketStream(input: StreamOpenRequest, handlers: StreamHandlers): StreamHandle {
  const streamID = randomUUID()
  const serverUrl = getServerUrl()
  const admissionUrl = joinServerBaseUrl(serverUrl, STREAM_SOCKET_PATH)
  // The service dispatches this target internally, beneath its own origin.
  const target = buildUrl(input.path, input.query, admissionUrl.origin)
  target.searchParams.set(STREAM_INSTANCE_QUERY_KEY, streamID)
  const dispatchTarget = target.pathname + target.search
  const requestURL = joinServerBaseUrl(serverUrl, dispatchTarget).href
  const controller = new AbortController()
  let socket: WebSocket | undefined
  let closed = false
  let opened = false
  let buffer = ""
  const decoder = new TextDecoder()
  const decodeFrame = createStreamSocketDecoder()
  const lifecycle = (event: StreamLifecycleDetail) => {
    emitStreamLifecycle({
      ...event,
      protocol: STREAM_LIFECYCLE_PROTOCOL,
      streamID,
      timestampMilliseconds: performance.timeOrigin + performance.now(),
      requestURL,
    })
  }
  const close = (reason: string, initiator: StreamCloseInitiator | "transport" = "transport") => {
    if (closed) return
    closed = true
    clearTimeout(timer)
    activeStreamForceClose.delete(forceClose)
    input.signal?.removeEventListener("abort", abort)
    controller.abort()
    socket?.close()
    lifecycle({ phase: "closing", initiator, reason })
    try {
      handlers.onClose?.(reason)
    } catch {}
  }
  const fail = (error: unknown) => {
    if (closed) return
    const cause = error instanceof Error ? error : new Error(String(error))
    lifecycle({ phase: "failed", failureProvenance: STREAM_FAILURE_PROVENANCE, reason: cause.message })
    try {
      handlers.onError?.(cause)
    } catch {}
    close("stream-socket-error")
  }
  const forceClose = () => close("auth-changed")
  const abort = () => close("aborted")
  const timer = setTimeout(() => fail(new Error("stream socket open timeout")), STREAM_SOCKET_OPEN_TIMEOUT_MS)
  ;(timer as { unref?: () => void }).unref?.()
  activeStreamForceClose.add(forceClose)
  const consume = (chunk: string, flush = false) => {
    buffer += chunk
    const blocks = buffer.split(/\r?\n\r?\n/)
    buffer = flush ? "" : blocks.pop() || ""
    for (const block of blocks) {
      if (closed) return
      const data = block
        .split(/\r?\n/)
        .filter((line) => line.startsWith("data:"))
        .map((line) => line.slice(5).replace(/^ /, ""))
        .join("\n")
      if (data) {
        try {
          handlers.onEvent(data)
        } catch {}
      }
    }
  }
  if (input.signal?.aborted) abort()
  else input.signal?.addEventListener("abort", abort, { once: true })
  if (!closed)
    void (async () => {
      const init = applyBody(
        {
          method: "POST",
          headers: {
            ...apiHeadersFromState(),
            ...(input.headers ?? {}),
            [STREAM_SOCKET_METHOD_HEADER]: input.method ?? "GET",
            [STREAM_SOCKET_TARGET_HEADER]: dispatchTarget,
          },
          signal: controller.signal,
        },
        input.body,
      )
      const response = await fetch(admissionUrl.href, init)
      if (closed) {
        await response.body?.cancel()
        return
      }
      if (!response.ok) throw new Error("Stream admission " + response.status + ": " + (await response.text()))
      const { ticket } = decodeStreamSocketAdmission(await response.json())
      if (closed) return
      const endpoint = new URL(admissionUrl)
      endpoint.protocol = endpoint.protocol === "https:" ? "wss:" : "ws:"
      socket = new WebSocket(endpoint.toString(), [STREAM_SOCKET_PROTOCOL, STREAM_SOCKET_TICKET_PREFIX + ticket])
      socket.binaryType = "arraybuffer"
      socket.addEventListener("message", (event) => {
        if (closed) return
        try {
          const control = decodeFrame(event.data)
          if (control.type === "data") {
            consume(decoder.decode(control.bytes, { stream: true }))
            return
          }
          if (control.type === "response") {
            if (!control.streaming) return
            opened = true
            clearTimeout(timer)
            lifecycle({ phase: "opened" })
            try {
              handlers.onOpen?.()
            } catch {}
          } else if (control.type === "error") fail(new Error(control.message))
          else if (control.type === "end") {
            consume(decoder.decode(), true)
            close("stream-done")
          }
        } catch (error) {
          fail(error)
        }
      })
      socket.addEventListener("error", () => fail(new Error("stream socket connection error")))
      socket.addEventListener("close", () => {
        if (!closed) fail(new Error(opened ? "stream socket disconnected" : "stream socket closed before response"))
      })
    })().catch(fail)
  return {
    close(initiator) {
      close(initiator, initiator)
    },
  }
}

function headersToObject(headers: Headers): Record<string, string> {
  const out: Record<string, string> = {}
  headers.forEach((value, key) => {
    out[key] = value
  })
  return out
}

/**
 * audit-2026-04-29 W2-V1 — module-level set of "force close on auth
 * change" thunks. Every stream opened via this transport registers a
 * thunk that closes itself with reason "auth-changed". When the user
 * rotates the sidecar password (configure({password})), api.ts fires
 * its auth-change event and we drain the set. Close delivers the retired
 * authority to the original owner; only a current business owner may reconnect.
 *
 * Each socket admission and canonical request belong to that captured
 * authority, so retired readers settle before business owners reconnect.
 */
const activeStreamForceClose = new Set<() => void>()
let streamLifecycleSequence = 0

type UnsequencedStreamLifecycleEvent = StreamLifecycleEvent extends infer Event
  ? Event extends StreamLifecycleEvent
    ? Omit<Event, "sequence">
    : never
  : never

type StreamLifecycleDetail = UnsequencedStreamLifecycleEvent extends infer Event
  ? Event extends UnsequencedStreamLifecycleEvent
    ? Omit<Event, "protocol" | "streamID" | "timestampMilliseconds" | "requestURL">
    : never
  : never

function emitStreamLifecycle(event: UnsequencedStreamLifecycleEvent): void {
  globalThis.dispatchEvent(
    new CustomEvent(STREAM_LIFECYCLE_EVENT_NAME, {
      detail: { ...event, sequence: ++streamLifecycleSequence },
    }),
  )
}

let authChangeUnsubscribe: (() => void) | undefined

function ensureAuthChangeSubscribed(): void {
  if (authChangeUnsubscribe) return
  authChangeUnsubscribe = onAuthChange(() => {
    // Drain a snapshot so newly-opened streams (created during the
    // close cascade by the business reconnect) aren't immediately
    // re-closed.
    const snapshot = [...activeStreamForceClose]
    activeStreamForceClose.clear()
    for (const fn of snapshot) {
      try {
        fn()
      } catch {}
    }
  })
}

export interface BrowserHostOperations {
  openExternal(href: string, target: "_blank", features: "noopener,noreferrer"): void
  writeClipboard(text: string): Promise<void>
  notificationPermission: typeof webNotificationPermission
  requestNotificationPermission: typeof webRequestNotificationPermission
  deliverNotification: typeof webSendNotification
}

export interface NativeHostOperations {
  invoke: typeof invokeTauri
  listen: typeof listenTauriEvent
}

const browserOperations: BrowserHostOperations = {
  openExternal: (href, target, features) => { window.open(href, target, features) },
  writeClipboard(text) {
    if (!navigator.clipboard?.writeText) throw new Error(secureContextFailure("secure_context.subject.clipboard"))
    return navigator.clipboard.writeText(text)
  },
  notificationPermission: webNotificationPermission,
  requestNotificationPermission: webRequestNotificationPermission,
  deliverNotification: webSendNotification,
}

export function createTauriTransport(
  kind: Extract<HostKind, "tauri" | "browser"> = "tauri",
  operations: { browser?: Partial<BrowserHostOperations>; native?: Partial<NativeHostOperations> } = {},
): HostTransport & Pick<NativeHostOperations, "listen"> {
  const browser = { ...browserOperations, ...operations.browser }
  const native = { invoke: invokeTauri, listen: listenTauriEvent, ...operations.native }
  ensureAuthChangeSubscribed()
  return {
    kind,
    capabilities: HOST_CAPABILITIES[kind],
    listen: native.listen,
    async request<T = unknown>(input: TransportRequest): Promise<TransportResponse<T>> {
      const authority = input.authority ?? captureApiAuthority()
      assertApiAuthorityCurrent(authority)
      const url = buildUrl(input.path, input.query)
      const signal = transportRequestSignal(input)
      const init: RequestInit = applyBody(
        {
          method: input.method ?? "GET",
          headers: { ...apiHeadersFromState(), ...(input.headers ?? {}) },
          signal,
        },
        input.body,
      )
      let response: TransportResponse<T>
      const startedAt = performance.now()
      let failurePhase: "fetch" | "response_body" = "fetch"
      let responseStatus: number | null = null
      let responseRequestID: string | null = null
      try {
        const res = await fetch(url.toString(), init)
        failurePhase = "response_body"
        responseStatus = res.status
        responseRequestID = res.headers.get("x-opencorvus-request-id")
        const body =
          res.ok || input.responseKind === "binary"
            ? await readResponse<T>(res, input.responseKind)
            : await readErrorResponse<T>(res)
        response = {
          status: res.status,
          ok: res.ok,
          headers: headersToObject(res.headers),
          body,
        }
      } catch (error) {
        if (error instanceof ApiAuthorityChangedError) throw error
        assertApiAuthorityCurrent(authority, { phase: "transport_failure", cause: error })
        const evidence = {
          host: kind,
          method: init.method,
          origin: url.origin,
          path: url.pathname,
          phase: failurePhase,
          status: responseStatus,
          requestID: responseRequestID,
          responseKind: input.responseKind ?? "json",
          authorityRevision: authority.revision,
          aborted: signal?.aborted ?? false,
          durationMs: Math.round(performance.now() - startedAt),
          errorKind:
            error instanceof DOMException
              ? "DOMException"
              : error instanceof SyntaxError
                ? "SyntaxError"
                : error instanceof TypeError
                  ? "TypeError"
                  : error instanceof Error
                    ? "Error"
                    : typeof error,
        }
        if (evidence.aborted) console.debug("[transport.http.failure]", JSON.stringify(evidence))
        else console.warn("[transport.http.failure]", JSON.stringify(evidence))
        throw error
      }
      assertApiAuthorityCurrent(authority, { phase: "response", response })
      return response
    },
    openStream(input: StreamOpenRequest, handlers: StreamHandlers): StreamHandle {
      const authority = input.authority ?? captureApiAuthority()
      assertApiAuthorityCurrent(authority)
      const consumer = handlers
      handlers = {
        onOpen: () => {
          if (isApiAuthorityCurrent(authority)) consumer.onOpen?.()
        },
        onEvent: (data) => {
          if (isApiAuthorityCurrent(authority)) consumer.onEvent(data)
        },
        onError: (error) => {
          if (isApiAuthorityCurrent(authority)) consumer.onError?.(error)
        },
        // Close settles the original owner even when its UI/retry authority retired.
        onClose: (reason) => consumer.onClose?.(reason, { authority, current: isApiAuthorityCurrent(authority) }),
      }
      return openSocketStream(input, handlers)
    },
    async native<C extends NativeCommand>(command: C): Promise<NativeResult<C>> {
      const capabilities = HOST_CAPABILITIES[kind]
      if (!capabilities.nativeCommands[command.kind]) return nativeUnsupported(kind, command)
      parseNativeCommand(command, capabilities.ui)
      return decodeNativeResult(command.kind, await dispatchNative(kind, command, browser, native))
    },
  }
}

// Only this wire boundary handles untrusted host return values.
async function dispatchNative(
  kind: HostKind, command: NativeCommand, browser: BrowserHostOperations, native: NativeHostOperations,
): Promise<unknown> {
  if (kind === "browser") {
    switch (command.kind) {
      case "settings.load":
        return loadBrowserOverlaySettings()
      case "settings.save":
        return saveBrowserOverlaySettings(command)
      case "open-url": {
        // Validated first: unlike the desktop's OS opener, a page has no
        // backstop against a javascript: or data: URL.
        //
        // The return value is deliberately ignored. `window.open` returns
        // null whenever `noopener` or `noreferrer` is set — by spec, on
        // success as much as on failure — so it cannot distinguish an
        // opened tab from a blocked one, and treating null as failure
        // would report every successful open as an error.
        browser.openExternal(externalUrl(command.url).href, "_blank", "noopener,noreferrer")
        return true
      }
      case "clipboard.writeText":
        return browser.writeClipboard(command.text)
      case "notification.permission":
        return browser.notificationPermission()
      case "notification.requestPermission":
        return browser.requestNotificationPermission()
      case "notification.send":
        if (browser.notificationPermission() !== "granted") return false
        browser.deliverNotification({ title: command.title, body: command.body, tag: command.tag })
        return true
      default:
        return nativeUnsupported("browser", command)
    }
  }
  switch (command.kind) {
    case "expertSquadInstallHandoff.current":
      return native.invoke("overlay_expert_squad_install_handoff_current")
    case "expertSquadInstallHandoff.acknowledge":
      return native.invoke("overlay_expert_squad_install_handoff_acknowledge", { raw: command.raw })
    case "open-url":
      return native.invoke("overlay_open_url", { url: externalUrl(command.url).href })
    case "open-path":
      return native.invoke("overlay_open_path", { path: command.path })
    case "file.save":
      return native.invoke("overlay_save_file", command.bytes, {
        headers: { "x-opencorvus-filename": encodeURIComponent(command.filename) },
      })
    case "browserPreview.sync":
      return native.invoke("overlay_browser_preview_sync", {
        surfaceId: command.surfaceID,
        scopeKey: command.scopeKey,
        mountGeneration: command.mountGeneration,
        mountUrl: command.mountUrl,
        bounds: command.bounds,
      })
    case "browserPreview.navigate":
      return native.invoke("overlay_browser_preview_navigate", {
        surfaceId: command.surfaceID,
        scopeKey: command.scopeKey,
        action: command.action,
      })
    case "browserPreview.navigateUrl":
      return native.invoke("overlay_browser_preview_navigate_url", {
        surfaceId: command.surfaceID,
        scopeKey: command.scopeKey,
        url: command.url,
      })
    case "browserPreview.close":
      return native.invoke("overlay_browser_preview_close", {
        surfaceId: command.surfaceID,
        scopeKey: command.scopeKey,
      })
    case "browserPreview.destroy":
      return native.invoke("overlay_browser_preview_destroy", { surfaceId: command.surfaceID, mountGeneration: command.mountGeneration })
    case "browserPreview.selection.setEnabled":
      return native.invoke("overlay_browser_preview_selection_set_enabled", {
        surfaceId: command.surfaceID,
        scopeKey: command.scopeKey,
        enabled: command.enabled,
        presentation: command.presentation ?? null,
      })
    case "browserPreview.selection.take":
      return native.invoke("overlay_browser_preview_selection_take", {
        surfaceId: command.surfaceID,
        scopeKey: command.scopeKey,
      })
    case "browserPreview.currentPage":
      return native.invoke("overlay_browser_preview_current_page", {
        surfaceId: command.surfaceID,
        scopeKey: command.scopeKey,
      })
    case "browserPreview.setZoom":
      return native.invoke("overlay_browser_preview_set_zoom", {
        surfaceId: command.surfaceID,
        scopeKey: command.scopeKey,
        factor: command.factor,
      })
    case "clipboard.readText":
      return native.invoke("overlay_clipboard_read_text")
    case "clipboard.writeText":
      return native.invoke("overlay_clipboard_write_text", { text: command.text })
    case "settings.load":
      return native.invoke("overlay_settings_load")
    case "settings.save": {
      const { payload, fields, projectComposerIntent } = command
      try {
        return await native.invoke("overlay_settings_save", { mutation: { payload, fields, projectComposerIntent } })
      } catch (error) {
        if (error === "settings.concurrent_connection_changed") throw concurrentConnectionChange()
        throw error
      }
    }
    case "menu.refresh":
      return native.invoke("overlay_menu_refresh")
    case "server.info":
      return native.invoke("overlay_server_info")
    case "server.restart":
      return native.invoke("overlay_server_restart")
    case "devtools.toggle":
      return native.invoke("overlay_toggle_devtools")
    case "desktopUpdate.check":
      return native.invoke("overlay_desktop_update_check")
    case "desktopUpdate.download":
      return native.invoke("overlay_desktop_update_download", { expectedVersion: command.expectedVersion })
    case "desktopUpdate.install":
      return native.invoke("overlay_desktop_update_install", { expectedVersion: command.expectedVersion })
    case "window.quit":
      return native.invoke("overlay_quit")
    case "workspace.pickDir":
      return native.invoke("overlay_pick_dir", { start: command.start || undefined })
    case "workspace.openProjectEditor":
      return native.invoke("overlay_open_project_editor", {
        editor: command.editor,
        path: command.path,
        line: command.line,
        column: command.column,
      })
    case "notification.permission":
      return native.invoke("overlay_notification_permission")
    case "notification.requestPermission":
      return native.invoke("overlay_notification_request_permission")
    case "notification.send": {
      if ((await native.invoke("overlay_notification_permission")) !== "granted") return false
      return native.invoke("overlay_notification_send", { title: command.title, body: command.body })
    }
    default: {
      // Exhaustiveness — TypeScript narrows `command` to `never` here.
      // If a new NativeCommand kind is added without a case above, the
      // type-checker rejects this default.
      const _exhaustive: never = command
      void _exhaustive
      return nativeUnsupported("tauri", command)
    }
  }
}
