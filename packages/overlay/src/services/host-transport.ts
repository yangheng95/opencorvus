/**
 * HostTransport — single cross-host abstraction for everything the
 * overlay UI needs to talk to: HTTP requests, streamed events, and
 * native (host-specific) commands.
 *
 * Runtime implementations:
 *   - tauri-transport.ts: forwards to direct fetch / WebSocket / Tauri
 *     invoke. Default for the desktop overlay window.
 *   - browser mode: reuses the same HTTP/socket transport and stores overlay
 *     settings in browser storage.
 *
 * Selection happens exactly once, at app boot, in `createHostTransport()`.
 * Business code MUST NOT reach for `window.__TAURI__` directly: everything
 * goes through this interface. This is the single chokepoint that keeps the
 * desktop and browser hosts from diverging into two-source business logic.
 */

import type { ParsedStreamEvent, StreamCloseInitiator } from "@opencorvus-ai/transport-protocol"

export interface ApiAuthority {
  readonly revision: number
}

export type HostKind = "tauri" | "browser"

export const DEFAULT_REQUEST_TIMEOUT_MILLISECONDS = 15_000
/** Shared delay for stream owners reopening after transport failure. */
export const STREAM_RECONNECT_DELAY_MS = 3000

// ── Request / Response (HTTP) ──

export type RequestBody =
  | { kind: "none" }
  | { kind: "json"; value: unknown }
  | { kind: "text"; value: string }
  | { kind: "form"; value: FormData }
  | { kind: "binary"; value: Uint8Array; contentType?: string }

export type ResponseKind = "json" | "text" | "binary"

export interface TransportRequest {
  /** One captured connection authority; supplied stale tokens are never renewed. */
  authority?: ApiAuthority
  /**
   * Server-relative path, e.g. `task/abc/conversation`. Leading `/` is
   * stripped. NEVER include scheme/host — those are added by the
   * transport. The bridge in M4 rejects absolute URLs (plan §6.2).
   */
  path: string
  method?: "GET" | "POST" | "PUT" | "PATCH" | "DELETE"
  query?: Record<string, string | number | boolean | undefined | null>
  /** Body. Defaults to no body. */
  body?: RequestBody
  /** Extra headers (Authorization is injected by the transport). */
  headers?: Record<string, string>
  /**
   * What format the caller wants back. JSON is the common case; binary
   * is for `fetchResourceAsObjectUrl` and similar; text is for SSE
   * fallbacks and rare byte-aware paths.
   */
  responseKind?: ResponseKind
  /**
   * Transport request timeout. `undefined` uses the transport default;
   * `null` means the caller owns lifetime through `signal` or through
   * the server response. This is reserved for long-running operations
   * whose correct completion is a single response, such as deleting a
   * large Windows worktree.
   */
  timeoutMilliseconds?: number | null
  /** Optional abort signal. */
  signal?: AbortSignal
}

export interface TransportResponse<T = unknown> {
  status: number
  ok: boolean
  headers: Record<string, string>
  body: T
}

// ── Streaming (SSE) ──

export interface StreamOpenRequest {
  authority?: ApiAuthority
  /** Same path semantics as TransportRequest.path. */
  path: string
  /**
   * Defaults to "GET" for classic SSE endpoints. Use "POST" with a
   * body for streaming-RPC routes like /panel/message/stream where
   * the request payload is sent as JSON and the response is an SSE
   * stream (text/event-stream over POST).
   */
  method?: "GET" | "POST"
  query?: Record<string, string | number | boolean | undefined | null>
  headers?: Record<string, string>
  /** Optional request body — only meaningful when method is "POST". */
  body?: RequestBody
  /** Optional abort signal for upstream cancellation. */
  signal?: AbortSignal
}

export class StreamRejection extends Error {
  constructor(
    readonly phase: "admission" | "response",
    readonly status: number,
    readonly statusText: string,
    readonly responseMessage: string,
  ) {
    super(`Stream ${phase} ${status} ${statusText}: ${responseMessage}`)
    this.name = "StreamRejection"
  }
}

/** Only a Session route's own missing-resource response retires its reader. */
export function isMissingSessionStream(error: unknown): boolean {
  if (!(error instanceof StreamRejection) || error.phase !== "response" || error.status !== 404) return false
  try {
    const body: unknown = JSON.parse(error.responseMessage)
    return !!body && typeof body === "object" && "name" in body && body.name === "NotFoundError"
  } catch {
    return false
  }
}

export interface StreamCloseInfo {
  readonly rejection?: StreamRejection
  readonly authority: ApiAuthority
  readonly current: boolean
}

export interface StreamHandlers {
  onOpen?: () => void
  /** Each event's decoded `data` field. */
  onEvent: (data: string, parsed?: ParsedStreamEvent) => void
  onError?: (err: Error) => void
  /** Fires on disconnect for any reason (server close, network, abort). */
  onClose?: (reason: string, info?: StreamCloseInfo) => void
}

export interface StreamHandle {
  close(initiator: StreamCloseInitiator): void
}

export function transportRequestSignal(
  input: Pick<TransportRequest, "signal" | "timeoutMilliseconds">,
): AbortSignal | undefined {
  if (input.timeoutMilliseconds === null) return input.signal
  const deadline = AbortSignal.timeout(input.timeoutMilliseconds ?? DEFAULT_REQUEST_TIMEOUT_MILLISECONDS)
  return input.signal ? AbortSignal.any([input.signal, deadline]) : deadline
}

// ── Native (host-specific) commands ──
//
// Discriminated union of every host-specific command the overlay
// expects. New commands MUST extend this union:
// adding an ad-hoc Tauri invoke without listing it here is a violation
// of the single-chokepoint contract.

export type {
  BrowserPreviewNativeBounds,
  BrowserPreviewNativeNavigationAction,
  BrowserPreviewNativePage,
  BrowserPreviewNativeSelection,
  BrowserPreviewNativeSelectionLabels,
  BrowserPreviewNativeSelectionPalette,
  BrowserPreviewNativeSelectionPresentation,
  BrowserPreviewNativeSelectionResult,
  NativeCommand,
  NativeCommandKind,
  NativeResult,
  ProjectEditorID,
} from "@opencorvus-ai/transport-protocol"
export { NATIVE_COMMAND_KINDS, PROJECT_EDITOR_IDS } from "@opencorvus-ai/transport-protocol"

import { PROJECT_EDITOR_IDS } from "@opencorvus-ai/transport-protocol"
import type { NativeCommand, NativeCommandKind, NativeNotificationCapabilities, NativeResult, ProjectEditorID } from "@opencorvus-ai/transport-protocol"

type NativeCommandCapabilities = Readonly<Record<NativeCommandKind, boolean>>

interface HostUiCapabilities extends NativeNotificationCapabilities {
  /** Whether Ctrl/Cmd zoom shortcuts should be owned by the overlay. */
  readonly overlayZoomHotkeys: boolean
  /** Whether a missing workspace should be entered manually instead of through a host picker. */
  readonly manualWorkspacePathEntry: boolean
  /**
   * Whether opening an external URL has to happen inside a user gesture.
   * A browser only permits `window.open` during transient activation, so any
   * flow that reaches for one after an await has already lost the right to.
   * Desktop hosts hand the URL to the OS and have no such window.
   */
  readonly externalUrlNeedsUserGesture: boolean
  /** Whether desktop notification delivery requires a host permission grant. */
  readonly desktopNotificationsRequirePermission: boolean
  /** Project editors that this host can launch through workspace.openProjectEditor. */
  readonly projectEditors: readonly ProjectEditorID[]
}

export interface HostCapabilities {
  readonly nativeCommands: NativeCommandCapabilities
  readonly ui: HostUiCapabilities
}

declare global {
  // Set before the main document loads by the compiled Tauri host.
  var __OPENCORVUS_DEVTOOLS__: boolean | undefined
}

const TAURI_NATIVE_COMMANDS: NativeCommandCapabilities = {
  "expertSquadInstallHandoff.current": true,
  "expertSquadInstallHandoff.acknowledge": true,
  "open-url": true,
  "open-path": true,
  "file.save": true,
  "browserPreview.sync": true,
  "browserPreview.navigate": true,
  "browserPreview.navigateUrl": true,
  "browserPreview.close": true,
  "browserPreview.destroy": true,
  "browserPreview.selection.setEnabled": true,
  "browserPreview.selection.take": true,
  "browserPreview.currentPage": true,
  "browserPreview.setZoom": true,
  "clipboard.readText": true,
  "clipboard.writeText": true,
  "settings.load": true,
  "settings.save": true,
  "menu.refresh": true,
  "server.info": true,
  "server.restart": true,
  get "devtools.toggle"() {
    return globalThis.__OPENCORVUS_DEVTOOLS__ === true
  },
  "desktopUpdate.check": true,
  "desktopUpdate.download": true,
  "desktopUpdate.install": true,
  "window.new": true,
  "window.quit": true,
  "workspace.pickDir": true,
  "workspace.openProjectEditor": true,
  "notification.permission": true,
  "notification.requestPermission": true,
  "notification.send": true,
}

const BROWSER_NATIVE_COMMANDS: NativeCommandCapabilities = {
  "expertSquadInstallHandoff.current": false,
  "expertSquadInstallHandoff.acknowledge": false,
  "open-url": true,
  "open-path": false,
  "file.save": false,
  "browserPreview.sync": false,
  "browserPreview.navigate": false,
  "browserPreview.navigateUrl": false,
  "browserPreview.close": false,
  "browserPreview.destroy": false,
  "browserPreview.selection.setEnabled": false,
  "browserPreview.selection.take": false,
  "browserPreview.currentPage": false,
  "browserPreview.setZoom": false,
  "clipboard.readText": false,
  "clipboard.writeText": true,
  "settings.load": true,
  "settings.save": true,
  "menu.refresh": false,
  "server.info": false,
  "server.restart": false,
  "devtools.toggle": false,
  "desktopUpdate.check": false,
  "desktopUpdate.download": false,
  "desktopUpdate.install": false,
  "window.new": false,
  "window.quit": false,
  "workspace.pickDir": false,
  "workspace.openProjectEditor": false,
  "notification.permission": true,
  "notification.requestPermission": true,
  "notification.send": true,
}

export const HOST_CAPABILITIES: Readonly<Record<HostKind, HostCapabilities>> = {
  tauri: {
    nativeCommands: TAURI_NATIVE_COMMANDS,
    ui: {
      overlayZoomHotkeys: true,
      manualWorkspacePathEntry: false,
      externalUrlNeedsUserGesture: false,
      desktopNotificationsRequirePermission: true,
      notificationReplacementTag: false,
      projectEditors: PROJECT_EDITOR_IDS,
    },
  },
  browser: {
    nativeCommands: BROWSER_NATIVE_COMMANDS,
    ui: {
      overlayZoomHotkeys: false,
      manualWorkspacePathEntry: true,
      externalUrlNeedsUserGesture: true,
      desktopNotificationsRequirePermission: true,
      notificationReplacementTag: true,
      projectEditors: [],
    },
  },
} as const

export class UnsupportedNativeCommandError extends Error {
  override readonly name: string = "UnsupportedNativeCommandError"
  constructor(
    public readonly host: HostKind,
    public readonly command: NativeCommand,
  ) {
    super(`Native command "${command.kind}" is not available in host "${host}".`)
  }
}

// ── The interface ──

export interface HostTransport {
  readonly kind: HostKind
  readonly capabilities: HostCapabilities
  /**
   * Issue a single HTTP request. The transport handles Authorization
   * header injection and base-URL resolution.
   */
  request<T = unknown>(input: TransportRequest): Promise<TransportResponse<T>>
  /**
   * Open a streaming connection. The handle's `close()` aborts cleanly.
   * Streams do NOT auto-reconnect (plan §5.5): UI store decides on
   * reconnect policy and presents a visible disconnected state.
   */
  openStream(input: StreamOpenRequest, handlers: StreamHandlers): StreamHandle
  /**
   * Run a host-specific native command. Tauri transport maps each
   * command to its underlying Tauri invoke; browser mode rejects commands
   * that have no browser implementation.
   */
  native<C extends NativeCommand>(command: C): Promise<NativeResult<C>>
}

/**
 * Type-narrowing helper: `nativeUnsupported(this.kind, cmd)` is the
 * canonical way for a transport to reject a command. Keeping it as a
 * helper keeps the throw site visibly intentional in code review.
 */
export function nativeUnsupported(host: HostKind, command: NativeCommand): never {
  throw new UnsupportedNativeCommandError(host, command)
}
