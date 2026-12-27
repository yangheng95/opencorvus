import { type ComposerIntent } from "../composer-intent"
import { isNonBlankString } from "./value"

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
  locale: "en-US" | "zh-CN"
  directory?: string
  workspaceTaskID?: string
  workspaceDirectory?: string
  desktopNotifications: boolean
  lastSelectedModel?: string
  lastSelectedVariant?: string
  projectComposerIntents?: ProjectComposerIntent[]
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
  "lastSelectedVariant",
  "projectComposerIntents",
] as const

export type OverlaySettingsField = (typeof OVERLAY_PERSISTED_SETTINGS_KEYS)[number]

const SERVER_BASE_URL_MESSAGES = {
  invalid_port: "Server URL port must be positive.",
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
  if (url.port === "0") throw new ServerBaseUrlError("invalid_port")
  return url
}

/** Interpret a server-relative target beneath the parsed base's own authority. */
export function joinServerBaseUrl(value: string, target: string): URL {
  const base = parseServerBaseUrl(value)
  base.pathname = `${base.pathname.replace(/\/+$/, "")}/`
  return new URL(`./${target.replace(/^\/+/, "")}`, base)
}

const MAXIMUM_UNSIGNED_32_BIT_INTEGER = 0xffff_ffff

export function isOptionalPositiveUnsigned32BitInteger(value: unknown): boolean {
  return (
    value === undefined ||
    (typeof value === "number" && Number.isInteger(value) && value > 0 && value <= MAXIMUM_UNSIGNED_32_BIT_INTEGER)
  )
}

function isOptionalNonBlankString(value: unknown): boolean {
  return value === undefined || isNonBlankString(value)
}

export function isProjectComposerIntent(value: unknown): value is ProjectComposerIntent {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false
  const entry = value as Record<string, unknown>
  return (
    Object.keys(entry).every((key) =>
      ["serverUrl", "directory", "productPillar", "conversationTarget"].includes(key),
    ) &&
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
    (settings.locale === "en-US" || settings.locale === "zh-CN") &&
    isOptionalNonBlankString(settings.directory) &&
    isOptionalNonBlankString(settings.workspaceTaskID) &&
    isOptionalNonBlankString(settings.workspaceDirectory) &&
    typeof settings.desktopNotifications === "boolean" &&
    isOptionalNonBlankString(settings.lastSelectedModel) &&
    isOptionalNonBlankString(settings.lastSelectedVariant) &&
    (settings.projectComposerIntents === undefined ||
      (Array.isArray(settings.projectComposerIntents) &&
        settings.projectComposerIntents.every(isProjectComposerIntent)))
  )
}

export interface OverlaySettingsMutation {
  payload: OverlayPersistedSettings
  fields: readonly OverlaySettingsField[]
  projectComposerIntent?: ProjectComposerIntent
}
