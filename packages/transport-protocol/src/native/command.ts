import { parseHttpDestinationUrl } from "@opencorvus-ai/util/http-url"
import {
  type BrowserPreviewNativeBounds,
  type BrowserPreviewNativeNavigationAction,
  type BrowserPreviewNativeSelectionPresentation,
  isBrowserPreviewSurfaceID,
  isHttpBrowserPreviewUrl,
  isBrowserPreviewNativeBounds,
  BROWSER_PREVIEW_NATIVE_NAVIGATION_ACTIONS,
  isBrowserPreviewNativeSelectionPresentation,
} from "./preview"
import {
  type OverlaySettingsMutation,
  type ProjectEditorID,
  isOverlayPersistedSettings,
  OVERLAY_PERSISTED_SETTINGS_KEYS,
  isProjectComposerIntent,
  parseServerBaseUrl,
  PROJECT_EDITOR_IDS,
  isOptionalPositiveUnsigned32BitInteger,
} from "./settings"
import { isNonBlankString } from "./value"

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
  | ({ kind: "settings.save" } & OverlaySettingsMutation)
  | { kind: "menu.refresh" }
  | { kind: "server.info" }
  | { kind: "server.restart" }
  | { kind: "devtools.toggle" }
  | { kind: "desktopUpdate.check" }
  | { kind: "desktopUpdate.download"; expectedVersion: string }
  | { kind: "desktopUpdate.install"; expectedVersion: string }
  | { kind: "window.new" }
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
  "window.new",
  "window.quit",
  "workspace.pickDir",
  "workspace.openProjectEditor",
  "notification.permission",
  "notification.requestPermission",
  "notification.send",
] as const satisfies readonly NativeCommandKind[]

type AssertNever<T extends never> = T

/** Compile error when a NativeCommand member is missing from NATIVE_COMMAND_KINDS. */
export type NativeCommandKindsAreExhaustive = AssertNever<Exclude<NativeCommandKind, (typeof NATIVE_COMMAND_KINDS)[number]>>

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
    case "open-url": {
      const url = parseHttpDestinationUrl(obj["url"])
      return !!url && !url.username && !url.password
    }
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
        isBrowserPreviewSurfaceID(obj["surfaceID"]) &&
        isNonBlankString(obj["scopeKey"]) &&
        isHttpBrowserPreviewUrl(obj["url"])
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
      )
        return false
      const projectIntent = obj["projectComposerIntent"]
      if (obj["fields"].includes("projectComposerIntents")) {
        if (!isProjectComposerIntent(projectIntent)) return false
        if (
          !obj["payload"].projectComposerIntents?.some(
            (entry) =>
              entry.serverUrl === projectIntent.serverUrl &&
              entry.directory === projectIntent.directory &&
              entry.productPillar === projectIntent.productPillar &&
              entry.conversationTarget === projectIntent.conversationTarget,
          )
        )
          return false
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
    case "window.new":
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
