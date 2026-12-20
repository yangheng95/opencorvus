import { z } from "zod"
import { type ComposerIntent } from "./composer-intent"

// ── Host native commands ──

export const PROJECT_EDITOR_IDS = ["vscode", "pycharm", "webstorm", "intellij", "cursor"] as const

export type ProjectEditorID = (typeof PROJECT_EDITOR_IDS)[number]

export const OVERLAY_THEME_IDS = ["dark", "light", "system"] as const

export type OverlayThemeID = (typeof OVERLAY_THEME_IDS)[number]

export const WORK_LEDGER_ORGANIZATIONS = ["by-project", "one-list"] as const
export type WorkLedgerOrganization = (typeof WORK_LEDGER_ORGANIZATIONS)[number]

export const WORK_LEDGER_SORTS = ["priority", "updated", "manual"] as const
export type WorkLedgerSort = (typeof WORK_LEDGER_SORTS)[number]

export interface ProjectComposerIntent extends ComposerIntent {
  serverUrl: string
  directory: string
}

export interface OverlayPersistedSettings {
  serverUrl: string
  autoServer: boolean
  password: string
  username: string
  projectEditor: ProjectEditorID
  initGit: boolean
  sidebarCollapsed: boolean
  sidebarWidth?: number
  rightDockWidth?: number
  workLedgerOrganization: WorkLedgerOrganization
  workLedgerSort: WorkLedgerSort
  zoom: number
  theme: OverlayThemeID
  locale: string
  directory?: string
  workspaceTaskID?: string
  workspaceDirectory?: string
  desktopNotifications: boolean
  lastSelectedModel?: string
  projectComposerIntents?: ProjectComposerIntent[]
}

export type HostPermission = "granted" | "denied" | "default" | "unsupported"

/** Composer attachment cardinality is one shared client/server data contract. */
export const COMPOSER_FILE_ATTACHMENT_LIMIT = 10
export const COMPOSER_FOLDER_ATTACHMENT_LIMIT = 3
export const LOCAL_DIRECTORY_REFERENCE_MIME = "application/x-directory"
export const DIRECTORY_REFERENCE_MIME = "application/vnd.opencorvus.directory-reference+json"
export const DirectoryReferenceManifestSchema = z.object({
  version: z.literal(1),
  kind: z.literal("directory"),
  path: z.string().min(1),
}).strict()

export const LOCAL_FILE_CONTEXT_METADATA_KEY = "local_file_context"
export const LocalFileContextMetadataSchema = z.object({
  version: z.literal(1),
  captureID: z.string().min(1),
  kind: z.enum(["file", "directory"]),
}).strict()
export type LocalFileContextMetadata = z.infer<typeof LocalFileContextMetadataSchema>

export const RUNTIME_CONTEXT_METADATA_KEY = "runtime_context"
export const RuntimeContextMetadataSchema = z.object({
  version: z.literal(1),
  kind: z.enum(["calendar", "skills_catalog", "skills_delta", "continued_user_input", "project_memory"]),
  snapshot: z.string().min(1),
}).strict()
export type RuntimeContextMetadata = z.infer<typeof RuntimeContextMetadataSchema>

export interface BrowserPreviewNativeBounds {
  x: number
  y: number
  width: number
  height: number
}

export const BROWSER_PREVIEW_NATIVE_NAVIGATION_ACTIONS = ["back", "forward", "reload"] as const
export type BrowserPreviewNativeNavigationAction = (typeof BROWSER_PREVIEW_NATIVE_NAVIGATION_ACTIONS)[number]

export interface BrowserPreviewNativeSelection {
  x: number
  y: number
  width: number
  height: number
  label: string
  tagName?: string
  selector?: string
  jsPath?: string
  domPath?: string
  textPreview?: string
  role?: string
  accessibleName?: string
  pageUrl?: string
  pageTitle?: string
  sourceHint?: string
  computedColor?: string
  computedFont?: string
  anchorX?: number
  anchorY?: number
  capturedAt?: number
}

/**
 * Localized labels passed into the injected guest comment panel so its DOM
 * overlay renders in the overlay's active language.
 */
export interface BrowserPreviewNativeSelectionLabels {
  page: string
  target: string
  source: string
  color: string
  font: string
  placeholder: string
  cancel: string
  send: string
  label: string
  annotate: string
  contextHint: string
}

/**
 * Resolved semantic colors copied from the active Overlay client into the
 * injected Browser annotation runtime. The guest WebView cannot inherit CSS
 * custom properties from its parent document, so this is the single palette
 * bridge rather than a second theme definition.
 */
export interface BrowserPreviewNativeSelectionPalette {
  surface: string
  surfaceInset: string
  surfaceHover: string
  text: string
  textMuted: string
  border: string
  accent: string
  accentDim: string
  accentRing: string
  shadow: string
}

export interface BrowserPreviewNativeSelectionPresentation {
  labels: BrowserPreviewNativeSelectionLabels
  palette: BrowserPreviewNativeSelectionPalette
}

/**
 * Discriminated result returned by `browserPreview.selection.take`.
 * - `kind: "waiting"` — no selection yet, keep polling.
 * - `kind: "comment"` — user wrote a comment in the injected panel; host writes it to the composer.
 * - `kind: "canceled"` — user exited selection mode.
 */
export type BrowserPreviewNativeSelectionResult =
  | { kind: "waiting" }
  | { kind: "comment"; selection: BrowserPreviewNativeSelection; comment: string }
  | { kind: "canceled" }

export interface BrowserPreviewNativePage {
  url: string
  title: string
  annotationRequested: boolean
  interactionReady: boolean
}

export type NativeCommand =
  | { kind: "expertSquadInstallHandoff.current" }
  | { kind: "expertSquadInstallHandoff.acknowledge"; raw: string }
  | { kind: "open-url"; url: string }
  | { kind: "open-path"; path: string }
  | { kind: "file.save"; filename: string; bytes: Uint8Array }
  | {
      kind: "browserPreview.sync"
      surfaceID: string
      scopeKey: string
      mountGeneration: string
      mountUrl: string
      bounds: BrowserPreviewNativeBounds
    }
  | {
      kind: "browserPreview.navigate"
      surfaceID: string
      scopeKey: string
      action: BrowserPreviewNativeNavigationAction
    }
  | { kind: "browserPreview.navigateUrl"; surfaceID: string; scopeKey: string; url: string }
  | { kind: "browserPreview.close"; surfaceID: string; scopeKey: string }
  | { kind: "browserPreview.destroy"; surfaceID: string; mountGeneration: string }
  | {
      kind: "browserPreview.selection.setEnabled"
      surfaceID: string
      scopeKey: string
      enabled: true
      presentation: BrowserPreviewNativeSelectionPresentation
    }
  | {
      kind: "browserPreview.selection.setEnabled"
      surfaceID: string
      scopeKey: string
      enabled: false
      presentation?: BrowserPreviewNativeSelectionPresentation
    }
  | { kind: "browserPreview.selection.take"; surfaceID: string; scopeKey: string }
  | { kind: "browserPreview.currentPage"; surfaceID: string; scopeKey: string }
  | { kind: "browserPreview.setZoom"; surfaceID: string; scopeKey: string; factor: number }
  | { kind: "clipboard.readText" }
  | { kind: "clipboard.writeText"; text: string }
  | { kind: "settings.load" }
  | {
      kind: "settings.save"
      payload: OverlayPersistedSettings
      fields: readonly OverlaySettingsField[]
      projectComposerIntent?: ProjectComposerIntent
    }
  | { kind: "menu.refresh" }
  | { kind: "server.info" }
  | { kind: "server.restart" }
  | { kind: "devtools.toggle" }
  | { kind: "desktopUpdate.check" }
  | { kind: "desktopUpdate.download"; expectedVersion: string }
  | { kind: "desktopUpdate.install"; expectedVersion: string }
  | { kind: "window.quit" }
  | { kind: "workspace.pickDir"; start?: string }
  | { kind: "workspace.openProjectEditor"; editor: ProjectEditorID; path: string; line?: number; column?: number }
  | { kind: "notification.permission" }
  | { kind: "notification.requestPermission" }
  | { kind: "notification.send"; title: string; body?: string; tag?: string }

export type NativeCommandKind = NativeCommand["kind"]

/**
 * Every NativeCommandKind, in the union's declaration order.
 *
 * Each host declares its capability matrix as `Record<NativeCommandKind, boolean>`,
 * so the compiler already forces every host to answer for every command. This array
 * is the ordered companion for callers that need to *enumerate* the kinds rather than
 * look one up. It lives beside the union so that no second, hand-maintained copy has
 * to be kept in sync: the assertion below turns a forgotten entry into a compile
 * error instead of a runtime surprise.
 */
export const NATIVE_COMMAND_KINDS = [
  "expertSquadInstallHandoff.current",
  "expertSquadInstallHandoff.acknowledge",
  "open-url",
  "open-path",
  "file.save",
  "browserPreview.sync",
  "browserPreview.navigate",
  "browserPreview.navigateUrl",
  "browserPreview.close",
  "browserPreview.destroy",
  "browserPreview.selection.setEnabled",
  "browserPreview.selection.take",
  "browserPreview.currentPage",
  "browserPreview.setZoom",
  "clipboard.readText",
  "clipboard.writeText",
  "settings.load",
  "settings.save",
  "menu.refresh",
  "server.info",
  "server.restart",
  "devtools.toggle",
  "desktopUpdate.check",
  "desktopUpdate.download",
  "desktopUpdate.install",
  "window.quit",
  "workspace.pickDir",
  "workspace.openProjectEditor",
  "notification.permission",
  "notification.requestPermission",
  "notification.send",
] as const satisfies readonly NativeCommandKind[]

type AssertNever<T extends never> = T

/** Compile error when a NativeCommand member is missing from NATIVE_COMMAND_KINDS. */
type _NativeCommandKindsAreExhaustive = AssertNever<Exclude<NativeCommandKind, (typeof NATIVE_COMMAND_KINDS)[number]>>

export function isBrowserPreviewSurfaceID(value: unknown): value is string {
  return typeof value === "string" && /^[A-Za-z0-9_:-]{1,160}$/.test(value)
}

function isNonBlankString(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0
}

function isHttpBrowserPreviewUrl(value: unknown): value is string {
  if (!isNonBlankString(value)) return false
  try {
    const url = new URL(value)
    return url.protocol === "http:" || url.protocol === "https:"
  } catch {
    return false
  }
}

const BROWSER_PREVIEW_NATIVE_SELECTION_LABEL_KEYS = [
  "page",
  "target",
  "source",
  "color",
  "font",
  "placeholder",
  "cancel",
  "send",
  "label",
  "annotate",
  "contextHint",
] as const

const BROWSER_PREVIEW_NATIVE_SELECTION_PALETTE_KEYS = [
  "surface",
  "surfaceInset",
  "surfaceHover",
  "text",
  "textMuted",
  "border",
  "accent",
  "accentDim",
  "accentRing",
  "shadow",
] as const

function isBrowserPreviewNativeSelectionLabels(value: unknown): value is BrowserPreviewNativeSelectionLabels {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false
  const labels = value as Record<string, unknown>
  const keys = Object.keys(labels)
  return (
    keys.length === BROWSER_PREVIEW_NATIVE_SELECTION_LABEL_KEYS.length &&
    keys.every((key) => (BROWSER_PREVIEW_NATIVE_SELECTION_LABEL_KEYS as readonly string[]).includes(key)) &&
    BROWSER_PREVIEW_NATIVE_SELECTION_LABEL_KEYS.every((key) => isNonBlankString(labels[key]))
  )
}

function isBrowserPreviewNativeSelectionPalette(value: unknown): value is BrowserPreviewNativeSelectionPalette {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false
  const palette = value as Record<string, unknown>
  const keys = Object.keys(palette)
  return (
    keys.length === BROWSER_PREVIEW_NATIVE_SELECTION_PALETTE_KEYS.length &&
    keys.every((key) => (BROWSER_PREVIEW_NATIVE_SELECTION_PALETTE_KEYS as readonly string[]).includes(key)) &&
    BROWSER_PREVIEW_NATIVE_SELECTION_PALETTE_KEYS.every((key) => isNonBlankString(palette[key]))
  )
}

function isBrowserPreviewNativeSelectionPresentation(
  value: unknown,
): value is BrowserPreviewNativeSelectionPresentation {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false
  const presentation = value as Record<string, unknown>
  const keys = Object.keys(presentation)
  return (
    keys.length === 2 &&
    keys.includes("labels") &&
    keys.includes("palette") &&
    isBrowserPreviewNativeSelectionLabels(presentation["labels"]) &&
    isBrowserPreviewNativeSelectionPalette(presentation["palette"])
  )
}

export const OVERLAY_PERSISTED_SETTINGS_KEYS = [
  "serverUrl",
  "autoServer",
  "password",
  "username",
  "projectEditor",
  "initGit",
  "sidebarCollapsed",
  "sidebarWidth",
  "rightDockWidth",
  "workLedgerOrganization",
  "workLedgerSort",
  "zoom",
  "theme",
  "locale",
  "directory",
  "workspaceTaskID",
  "workspaceDirectory",
  "desktopNotifications",
  "lastSelectedModel",
  "projectComposerIntents",
] as const

export type OverlaySettingsField = (typeof OVERLAY_PERSISTED_SETTINGS_KEYS)[number]

const SERVER_BASE_URL_MESSAGES = {
  malformed: "Server URL is not a valid absolute URL.",
  unsupported_protocol: "Server URL must use HTTP or HTTPS.",
  query: "Server URL must not include a query.",
  fragment: "Server URL must not include a fragment.",
  user_info: "Use the username and password fields instead of credentials in the server URL.",
} as const

export class ServerBaseUrlError extends Error {
  override readonly name = "ServerBaseUrlError"

  constructor(readonly reason: keyof typeof SERVER_BASE_URL_MESSAGES) {
    super(SERVER_BASE_URL_MESSAGES[reason])
  }
}

/** Operational admission; persisted documents retain their original readable identity. */
export function parseServerBaseUrl(value: string): URL {
  let url: URL
  try {
    url = new URL(value.trim())
  } catch {
    throw new ServerBaseUrlError("malformed")
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") throw new ServerBaseUrlError("unsupported_protocol")
  // Empty delimiters are still URL components. Clearing each parsed component
  // detects their presence without parsing the operator's input a second way.
  const components = new URL(url)
  components.search = ""
  if (components.href !== url.href) throw new ServerBaseUrlError("query")
  components.hash = ""
  if (components.href !== url.href) throw new ServerBaseUrlError("fragment")
  if (url.username || url.password) throw new ServerBaseUrlError("user_info")
  return url
}

/** Interpret a server-relative target beneath the parsed base's own authority. */
export function joinServerBaseUrl(value: string, target: string): URL {
  const base = parseServerBaseUrl(value)
  base.pathname = `${base.pathname.replace(/\/+$/, "")}/`
  return new URL(`./${target.replace(/^\/+/, "")}`, base)
}

const MAXIMUM_UNSIGNED_32_BIT_INTEGER = 0xffff_ffff

function isOptionalPositiveUnsigned32BitInteger(value: unknown): boolean {
  return (
    value === undefined ||
    (typeof value === "number" && Number.isInteger(value) && value > 0 && value <= MAXIMUM_UNSIGNED_32_BIT_INTEGER)
  )
}

function isOptionalNonBlankString(value: unknown): boolean {
  return value === undefined || isNonBlankString(value)
}

function isProjectComposerIntent(value: unknown): value is ProjectComposerIntent {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false
  const entry = value as Record<string, unknown>
  return (
    Object.keys(entry).every((key) => ["serverUrl", "directory", "productPillar", "conversationTarget"].includes(key)) &&
    isNonBlankString(entry.serverUrl) &&
    isNonBlankString(entry.directory) &&
    (entry.productPillar === "code" || entry.productPillar === "work") &&
    (entry.conversationTarget === "chat" || entry.conversationTarget === "mission")
  )
}

export function isOverlayPersistedSettings(value: unknown): value is OverlayPersistedSettings {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false
  const settings = value as Record<string, unknown>
  if (Object.keys(settings).some((key) => !(OVERLAY_PERSISTED_SETTINGS_KEYS as readonly string[]).includes(key))) {
    return false
  }
  return (
    isNonBlankString(settings.serverUrl) &&
    typeof settings.autoServer === "boolean" &&
    typeof settings.password === "string" &&
    typeof settings.username === "string" &&
    (PROJECT_EDITOR_IDS as readonly unknown[]).includes(settings.projectEditor) &&
    typeof settings.initGit === "boolean" &&
    typeof settings.sidebarCollapsed === "boolean" &&
    isOptionalPositiveUnsigned32BitInteger(settings.sidebarWidth) &&
    isOptionalPositiveUnsigned32BitInteger(settings.rightDockWidth) &&
    (WORK_LEDGER_ORGANIZATIONS as readonly unknown[]).includes(settings.workLedgerOrganization) &&
    (WORK_LEDGER_SORTS as readonly unknown[]).includes(settings.workLedgerSort) &&
    typeof settings.zoom === "number" &&
    Number.isFinite(settings.zoom) &&
    settings.zoom >= 0.8 &&
    settings.zoom <= 1.6 &&
    (OVERLAY_THEME_IDS as readonly unknown[]).includes(settings.theme) &&
    isNonBlankString(settings.locale) &&
    isOptionalNonBlankString(settings.directory) &&
    isOptionalNonBlankString(settings.workspaceTaskID) &&
    isOptionalNonBlankString(settings.workspaceDirectory) &&
    typeof settings.desktopNotifications === "boolean" &&
    isOptionalNonBlankString(settings.lastSelectedModel) &&
    (settings.projectComposerIntents === undefined ||
      (Array.isArray(settings.projectComposerIntents) &&
        settings.projectComposerIntents.every(isProjectComposerIntent)))
  )
}

export interface NativeNotificationCapabilities {
  /** A tag replaces an earlier notification only on hosts implementing that operation. */
  readonly notificationReplacementTag: boolean
}

export function parseNativeCommand(value: unknown, capabilities: NativeNotificationCapabilities): NativeCommand {
  if (!isNativeCommand(value)) throw new TypeError("Invalid native command payload")
  if (value.kind === "notification.send" && value.tag !== undefined && !capabilities.notificationReplacementTag) {
    throw new TypeError("This host does not support notification replacement tags")
  }
  return value
}

export function isNativeCommand(value: unknown): value is NativeCommand {
  if (!value || typeof value !== "object") return false
  const obj = value as Record<string, unknown>
  switch (obj["kind"]) {
    case "expertSquadInstallHandoff.current":
      return true
    case "expertSquadInstallHandoff.acknowledge":
      return isNonBlankString(obj["raw"])
    case "open-url":
      return typeof obj["url"] === "string"
    case "open-path":
      return typeof obj["path"] === "string"
    case "file.save":
      return isNonBlankString(obj["filename"]) && obj["bytes"] instanceof Uint8Array
    case "browserPreview.sync":
      return (
        isBrowserPreviewSurfaceID(obj["surfaceID"]) &&
        isNonBlankString(obj["scopeKey"]) &&
        isNonBlankString(obj["mountGeneration"]) &&
        isHttpBrowserPreviewUrl(obj["mountUrl"]) &&
        isBrowserPreviewNativeBounds(obj["bounds"])
      )
    case "browserPreview.navigate":
      return (
        isBrowserPreviewSurfaceID(obj["surfaceID"]) &&
        isNonBlankString(obj["scopeKey"]) &&
        (BROWSER_PREVIEW_NATIVE_NAVIGATION_ACTIONS as readonly string[]).includes(obj["action"] as string)
      )
    case "browserPreview.navigateUrl":
      return (
        isBrowserPreviewSurfaceID(obj["surfaceID"]) && isNonBlankString(obj["scopeKey"]) && isHttpBrowserPreviewUrl(obj["url"])
      )
    case "browserPreview.close":
      return isBrowserPreviewSurfaceID(obj["surfaceID"]) && isNonBlankString(obj["scopeKey"])
    case "browserPreview.destroy":
      return isBrowserPreviewSurfaceID(obj["surfaceID"]) && isNonBlankString(obj["mountGeneration"])
    case "browserPreview.selection.setEnabled":
      return (
        isBrowserPreviewSurfaceID(obj["surfaceID"]) &&
        isNonBlankString(obj["scopeKey"]) &&
        ((obj["enabled"] === true && isBrowserPreviewNativeSelectionPresentation(obj["presentation"])) ||
          (obj["enabled"] === false &&
            (obj["presentation"] === undefined || isBrowserPreviewNativeSelectionPresentation(obj["presentation"]))))
      )
    case "browserPreview.selection.take":
      return isBrowserPreviewSurfaceID(obj["surfaceID"]) && isNonBlankString(obj["scopeKey"])
    case "browserPreview.currentPage":
      return isBrowserPreviewSurfaceID(obj["surfaceID"]) && isNonBlankString(obj["scopeKey"])
    case "browserPreview.setZoom":
      return (
        isBrowserPreviewSurfaceID(obj["surfaceID"]) &&
        isNonBlankString(obj["scopeKey"]) &&
        typeof obj["factor"] === "number" &&
        Number.isFinite(obj["factor"]) &&
        obj["factor"] >= 0.25 &&
        obj["factor"] <= 5
      )
    case "settings.load":
    case "clipboard.readText":
      return true
    case "clipboard.writeText":
      return typeof obj["text"] === "string" && obj["text"].length > 0
    case "settings.save": {
      if (!isOverlayPersistedSettings(obj["payload"])) return false
      if (
        !Array.isArray(obj["fields"]) ||
        obj["fields"].length === 0 ||
        obj["fields"].some((field) => !(OVERLAY_PERSISTED_SETTINGS_KEYS as readonly unknown[]).includes(field))
      ) return false
      const projectIntent = obj["projectComposerIntent"]
      if (obj["fields"].includes("projectComposerIntents")) {
        if (!isProjectComposerIntent(projectIntent)) return false
        if (!obj["payload"].projectComposerIntents?.some((entry) =>
          entry.serverUrl === projectIntent.serverUrl &&
          entry.directory === projectIntent.directory &&
          entry.productPillar === projectIntent.productPillar &&
          entry.conversationTarget === projectIntent.conversationTarget
        )) return false
      } else if (projectIntent !== undefined) {
        return false
      }
      try {
        parseServerBaseUrl(obj["payload"].serverUrl)
        return true
      } catch {
        return false
      }
    }
    case "menu.refresh":
    case "server.info":
    case "server.restart":
    case "devtools.toggle":
    case "desktopUpdate.check":
    case "window.quit":
    case "notification.permission":
    case "notification.requestPermission":
      return true
    case "desktopUpdate.download":
    case "desktopUpdate.install":
      return isNonBlankString(obj["expectedVersion"])
    case "workspace.pickDir":
      return obj["start"] === undefined || typeof obj["start"] === "string"
    case "workspace.openProjectEditor":
      return (
        (PROJECT_EDITOR_IDS as readonly string[]).includes(obj["editor"] as string) &&
        typeof obj["path"] === "string" &&
        isOptionalPositiveUnsigned32BitInteger(obj["line"]) &&
        isOptionalPositiveUnsigned32BitInteger(obj["column"]) &&
        // A column without a line cannot be honoured by any editor launcher.
        (obj["column"] === undefined || obj["line"] !== undefined)
      )
    case "notification.send":
      return (
        typeof obj["title"] === "string" &&
        (obj["body"] === undefined || typeof obj["body"] === "string") &&
        (obj["tag"] === undefined || typeof obj["tag"] === "string")
      )
    default:
      return false
  }
}

function isBrowserPreviewNativeBounds(value: unknown): value is BrowserPreviewNativeBounds {
  if (!value || typeof value !== "object") return false
  const obj = value as Record<string, unknown>
  return (
    finiteNumber(obj["x"]) &&
    finiteNumber(obj["y"]) &&
    finiteNumber(obj["width"]) &&
    finiteNumber(obj["height"]) &&
    (obj["width"] as number) > 0 &&
    (obj["height"] as number) > 0
  )
}

function finiteNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value)
}

// ── Body encoding helpers (Buffer-free; works in both webview + node) ──

export { encodeBasicAuthHeader, uint8ToBase64 } from "@opencorvus-ai/util/base64"

/**
 * Decode a base64 string. Wraps the engine's `atob` so a
 * malformed payload surfaces a typed `Error` instead of a
 * platform-specific `InvalidCharacterError` that the consumer's
 * try/catch may not recognise (audit-2026-04-29 transport F4).
 */
export function base64ToUint8(b64: string): Uint8Array {
  let bin: string
  try {
    bin = atob(b64)
  } catch (err) {
    throw new Error(`base64ToUint8: invalid base64 payload (${err instanceof Error ? err.message : String(err)})`)
  }
  const out = new Uint8Array(bin.length)
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i)
  return out
}

export interface DesktopUpdateInfo {
  currentVersion: string
  available: boolean
  version?: string
  notes?: string
  publicationDate?: string
  downloadedBytes?: number
}

export interface DesktopUpdateProgress {
  version: string
  downloadedBytes: number
  totalBytes?: number
  finished: boolean
}

function requiredBytes(value: unknown, label: string): number {
  const bytes = optionalUpdateBytes(value, label)
  if (bytes === undefined) throw new DesktopUpdatePayloadError(label)
  return bytes
}

export function parseDesktopUpdateProgress(value: unknown): DesktopUpdateProgress {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new DesktopUpdatePayloadError("progress")
  }
  const input = value as Record<string, unknown>
  if (typeof input.finished !== "boolean") throw new DesktopUpdatePayloadError("finished")
  return {
    version: requiredUpdateText(input.version, "version"),
    downloadedBytes: requiredBytes(input.downloadedBytes, "downloadedBytes"),
    totalBytes: optionalUpdateBytes(input.totalBytes, "totalBytes"),
    finished: input.finished,
  }
}

export class DesktopUpdatePayloadError extends Error {}

function requiredUpdateText(value: unknown, label: string): string {
  if (typeof value !== "string" || !value.trim()) throw new DesktopUpdatePayloadError(label)
  return value.trim()
}

function optionalString(value: unknown, label: string): string | undefined {
  if (value === undefined || value === null) return undefined
  return requiredUpdateText(value, label)
}

function optionalText(value: unknown, label: string): string | undefined {
  if (value === undefined || value === null) return undefined
  if (typeof value !== "string") throw new DesktopUpdatePayloadError(label)
  return value.trim() || undefined
}

function optionalUpdateBytes(value: unknown, label: string): number | undefined {
  if (value === undefined || value === null) return undefined
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0) {
    throw new DesktopUpdatePayloadError(label)
  }
  return value
}

function parseDesktopUpdateInfo(value: unknown): DesktopUpdateInfo {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new DesktopUpdatePayloadError("response")
  }
  const input = value as Record<string, unknown>
  const available = input.available
  if (typeof available !== "boolean") throw new DesktopUpdatePayloadError("available")
  const parsed: DesktopUpdateInfo = {
    currentVersion: requiredUpdateText(input.currentVersion, "currentVersion"),
    available,
    version: optionalString(input.version, "version"),
    notes: optionalText(input.notes, "notes"),
    publicationDate: optionalString(input.publicationDate, "publicationDate"),
    downloadedBytes: optionalUpdateBytes(input.downloadedBytes, "downloadedBytes"),
  }
  if (available && !parsed.version) throw new DesktopUpdatePayloadError("version")
  return parsed
}

const NATIVE_SELECTION_TEXT_KEYS = [
  "tagName",
  "selector",
  "jsPath",
  "domPath",
  "textPreview",
  "role",
  "accessibleName",
  "pageUrl",
  "pageTitle",
  "sourceHint",
  "computedColor",
  "computedFont",
] as const

const NATIVE_SELECTION_NUMBER_KEYS = ["anchorX", "anchorY", "capturedAt"] as const
const NATIVE_SELECTION_KEYS = [
  "x",
  "y",
  "width",
  "height",
  "label",
  ...NATIVE_SELECTION_TEXT_KEYS,
  ...NATIVE_SELECTION_NUMBER_KEYS,
] as const

function truncateCodePoints(value: string, maximum: number): string {
  return Array.from(value).slice(0, maximum).join("")
}

function parseNativeSelection(value: unknown): BrowserPreviewNativeSelection | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null
  const selection = value as Record<string, unknown>
  if (Object.keys(selection).some((key) => !(NATIVE_SELECTION_KEYS as readonly string[]).includes(key))) return null
  if (
    typeof selection.x !== "number" ||
    !Number.isFinite(selection.x) ||
    typeof selection.y !== "number" ||
    !Number.isFinite(selection.y) ||
    typeof selection.width !== "number" ||
    !Number.isFinite(selection.width) ||
    selection.width <= 0 ||
    typeof selection.height !== "number" ||
    !Number.isFinite(selection.height) ||
    selection.height <= 0 ||
    typeof selection.label !== "string" ||
    !selection.label.trim()
  ) {
    return null
  }
  const result: BrowserPreviewNativeSelection = {
    x: selection.x,
    y: selection.y,
    width: selection.width,
    height: selection.height,
    label: truncateCodePoints(selection.label.trim(), 200),
  }
  for (const key of NATIVE_SELECTION_TEXT_KEYS) {
    const candidate = selection[key]
    if (candidate === undefined) continue
    if (typeof candidate !== "string") return null
    const normalized = candidate.trim()
    if (normalized) result[key] = truncateCodePoints(normalized, 500)
  }
  for (const key of NATIVE_SELECTION_NUMBER_KEYS) {
    const candidate = selection[key]
    if (candidate === undefined) continue
    if (typeof candidate !== "number" || !Number.isFinite(candidate)) return null
    result[key] = candidate
  }
  return result
}

function decodePreviewSelection(result: unknown): BrowserPreviewNativeSelectionResult {
  if (result === null) return { kind: "waiting" }
  if (!result || typeof result !== "object" || Array.isArray(result)) {
    throw new TypeError("browser preview selection result kind is invalid")
  }
  const r = result as Record<string, unknown>
  if (r.kind === "canceled" && Object.keys(r).length === 1) return { kind: "canceled" }
  if (r.kind === "comment") {
    const keys = Object.keys(r)
    if (keys.length !== 3 || !keys.includes("kind") || !keys.includes("selection") || !keys.includes("comment")) {
      throw new TypeError("browser preview selection comment result is invalid")
    }
    const selection = parseNativeSelection(r.selection)
    if (selection && typeof r.comment === "string" && r.comment.trim().length > 0) {
      return { kind: "comment", selection, comment: truncateCodePoints(r.comment.trim(), 2000) }
    }
    throw new TypeError("browser preview selection comment result is invalid")
  }
  throw new TypeError("browser preview selection result kind is invalid")
}

function decodePreviewPage(result: unknown): BrowserPreviewNativePage | null {
  if (result === null) return null
  if (!result || typeof result !== "object" || Array.isArray(result)) {
    throw new TypeError("browser preview current page result is invalid")
  }
  const page = result as Record<string, unknown>
  const keys = Object.keys(page)
  if (
    keys.length !== 4 ||
    !keys.includes("url") ||
    !keys.includes("title") ||
    !keys.includes("annotationRequested") ||
    !keys.includes("interactionReady") ||
    typeof page.url !== "string" ||
    !page.url.trim() ||
    typeof page.title !== "string" ||
    typeof page.annotationRequested !== "boolean" ||
    typeof page.interactionReady !== "boolean"
  ) {
    throw new TypeError("browser preview current page result is invalid")
  }
  return {
    url: page.url.trim(),
    title: page.title.trim(),
    annotationRequested: page.annotationRequested,
    interactionReady: page.interactionReady,
  }
}

const OverlayServerInfoSchema = z.object({
  url: z.string().url(),
  port: z.number().int().min(1).max(65535),
  pid: z.number().int().positive().max(0xffff_ffff).optional(),
  sidecarLogPath: z.string().min(1).optional(),
}).strict()

const ManagedStartupFailureSchema = z.object({
  executionId: z.string().min(1),
  stage: z.enum(["settings", "prepare", "stop", "spawn", "health"]),
  detail: z.string().min(1),
  logPath: z.string().min(1).optional(),
  recovery: z.discriminatedUnion("kind", [
    z.object({ kind: z.literal("notRequired") }).strict(),
    z.object({ kind: z.literal("stopped") }).strict(),
    z.object({ kind: z.literal("failed"), detail: z.string().min(1) }).strict(),
  ]),
}).strict()

const ManagedServerOutcomeSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("external") }).strict(),
  z.object({ kind: z.literal("ready"), value: OverlayServerInfoSchema }).strict(),
  z.object({ kind: z.literal("failed"), value: ManagedStartupFailureSchema }).strict(),
])

export type OverlayServerInfo = z.infer<typeof OverlayServerInfoSchema>
export type ManagedServerOutcome = z.infer<typeof ManagedServerOutcomeSchema>

function decodeSettings(value: unknown): OverlayPersistedSettings {
  if (!isOverlayPersistedSettings(value)) throw new TypeError("persisted overlay settings payload is invalid")
  return value
}

const booleanResult = z.boolean().parse
const optionalTextResult = z.string().nullable().parse
const permissionResult = z.enum(["granted", "denied", "default", "unsupported"]).parse

// One exhaustive registry owns wire validation and the result type of every host command.
const nativeResultDecoders = {
  "expertSquadInstallHandoff.current": optionalTextResult,
  "expertSquadInstallHandoff.acknowledge": booleanResult,
  "open-url": booleanResult,
  "open-path": booleanResult,
  "file.save": booleanResult,
  "browserPreview.sync": booleanResult,
  "browserPreview.navigate": booleanResult,
  "browserPreview.navigateUrl": booleanResult,
  "browserPreview.close": booleanResult,
  "browserPreview.destroy": booleanResult,
  "browserPreview.selection.setEnabled": booleanResult,
  "browserPreview.selection.take": decodePreviewSelection,
  "browserPreview.currentPage": decodePreviewPage,
  "browserPreview.setZoom": booleanResult,
  "clipboard.readText": z.string().parse,
  "clipboard.writeText": z.nullish(z.never()).transform(() => undefined).parse,
  "settings.load": (value: unknown) => value === null ? null : decodeSettings(value),
  "settings.save": decodeSettings,
  "menu.refresh": booleanResult,
  "server.info": ManagedServerOutcomeSchema.parse,
  "server.restart": ManagedServerOutcomeSchema.parse,
  "devtools.toggle": booleanResult,
  "desktopUpdate.check": parseDesktopUpdateInfo,
  "desktopUpdate.download": parseDesktopUpdateInfo,
  "desktopUpdate.install": booleanResult,
  "window.quit": booleanResult,
  "workspace.pickDir": optionalTextResult,
  "workspace.openProjectEditor": booleanResult,
  "notification.permission": permissionResult,
  "notification.requestPermission": permissionResult,
  "notification.send": booleanResult,
} satisfies Record<NativeCommandKind, (value: unknown) => unknown>

export type NativeResultMap = {
  [K in NativeCommandKind]: ReturnType<(typeof nativeResultDecoders)[K]>
}
export type NativeResult<C extends NativeCommand> = NativeResultMap[C["kind"]]

export function decodeNativeResult<K extends NativeCommandKind>(kind: K, value: unknown): NativeResultMap[K] {
  const decoders: { [P in NativeCommandKind]: (input: unknown) => NativeResultMap[P] } = nativeResultDecoders
  return decoders[kind](value)
}
