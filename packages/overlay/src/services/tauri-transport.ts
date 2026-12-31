/**
 * tauri-transport — HostTransport implementation for the Tauri overlay
 * window and browser. HTTP requests, ticket-authenticated WebSocket streams
 * and native invocations share the existing API authority configuration.
 */

import {
  decodeNativeResult,
  parseNativeCommand,
  type NativeResult,
} from "@opencorvus-ai/transport-protocol"
import type { InvokeArgs, InvokeOptions } from "@tauri-apps/api/core"
import type { EventCallback, UnlistenFn } from "@tauri-apps/api/event"
import type { Window as TauriWindow } from "@tauri-apps/api/window"
import { applyBody, buildUrl, ensureAuthChangeSubscribed, openSocketStream } from "./tauri-stream"
import {
  ApiAuthorityChangedError,
  apiHeaders as apiHeadersFromState,
  assertApiAuthorityCurrent,
  captureApiAuthority,
  isApiAuthorityCurrent,
} from "./api-state"
import type {
  HostTransport,
  NativeCommand,
  ResponseKind,
  StreamHandle,
  StreamHandlers,
  StreamOpenRequest,
  TransportRequest,
  TransportResponse,
} from "./host-transport"
import { HOST_CAPABILITIES, nativeUnsupported, StreamRejection, transportRequestSignal } from "./host-transport"
import type { HostKind } from "./host-transport"
import { externalUrl } from "../utils/external-url"
import { secureContextFailure } from "../utils/secure-context"
import { concurrentConnectionChange, loadBrowserOverlaySettings, saveBrowserOverlaySettings } from "./overlay-settings-storage"
import {
  classifyTransportFailureLogLevel,
  isBackendKnownOffline,
  requestOfflineProbe,
} from "./stream-reconnect"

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

function headersToObject(headers: Headers): Record<string, string> {
  const out: Record<string, string> = {}
  headers.forEach((value, key) => {
    out[key] = value
  })
  return out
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
      const method = input.method ?? "GET"
      const url = buildUrl(input.path, input.query, undefined, method)
      const signal = transportRequestSignal(input)
      const init: RequestInit = applyBody(
        {
          method,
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
        const level = classifyTransportFailureLogLevel({
          origin: url.origin,
          authorityRevision: authority.revision,
          status: responseStatus,
          aborted: evidence.aborted,
          offline: isBackendKnownOffline(),
        })
        if (responseStatus === undefined && !evidence.aborted && !isBackendKnownOffline() && url.pathname !== "/global/health") {
          requestOfflineProbe()
        }
        if (level === "debug") console.debug("[transport.http.failure]", JSON.stringify(evidence))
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
      let rejection: StreamRejection | undefined
      handlers = {
        onOpen: () => {
          if (isApiAuthorityCurrent(authority)) consumer.onOpen?.()
        },
        onEvent: (data, parsed) => {
          if (isApiAuthorityCurrent(authority)) consumer.onEvent(data, parsed)
        },
        onError: (error) => {
          if (error instanceof StreamRejection) rejection = error
          if (isApiAuthorityCurrent(authority)) consumer.onError?.(error)
        },
        // Close settles the original owner even when its UI/retry authority retired.
        onClose: (reason) => consumer.onClose?.(reason, { authority, current: isApiAuthorityCurrent(authority), rejection }),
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
    case "window.new":
      return native.invoke("overlay_new_window")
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
