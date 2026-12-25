import {
  parsePersistedOverlaySettings,
  replaceProjectComposerIntent,
  validateOverlaySettings,
  type PersistedOverlaySettings,
} from "./persisted-overlay-settings"
import {
  joinServerBaseUrl,
  type OverlaySettingsField,
  type OverlaySettingsMutation,
  type ProjectComposerIntent,
} from "@opencorvus-ai/transport-protocol"
import { openBrowserRecord, type BrowserRecord } from "./browser-record-storage"
import { t } from "../utils/i18n"

let settingsRecord: Promise<BrowserRecord<PersistedOverlaySettings | null>> | undefined

function browserSettingsRecord(): Promise<BrowserRecord<PersistedOverlaySettings | null>> {
  if (settingsRecord) return settingsRecord
  const opening = openBrowserRecord<PersistedOverlaySettings | null>({
    name: "opencorvus-settings",
    store: "settings",
    key: "overlay",
    initialValue: () => null,
    upgrade: {
      version: 3,
      migrate: (saved) => (saved === null ? null : parsePersistedOverlaySettings(saved)),
    },
  })
  settingsRecord = opening
  void opening.catch(() => {
    if (settingsRecord === opening) settingsRecord = undefined
  })
  return opening
}

export async function loadBrowserOverlaySettings(): Promise<PersistedOverlaySettings | null> {
  return (await browserSettingsRecord()).read()
}

const CONNECTION_FIELDS: readonly OverlaySettingsField[] = ["serverUrl", "autoServer", "username", "password"]
const CONNECTION_SCOPED_FIELDS: readonly OverlaySettingsField[] = [
  "directory",
  "workspaceTaskID",
  "workspaceDirectory",
  "lastSelectedModel",
  "lastSelectedVariant",
]

export function concurrentConnectionChange(): DOMException {
  return new DOMException(t("settings.concurrent_connection_changed"), "InvalidStateError")
}

export function mergeBrowserOverlaySettings(
  previous: PersistedOverlaySettings | null,
  input: PersistedOverlaySettings,
  fields: readonly OverlaySettingsField[],
  projectComposerIntent?: ProjectComposerIntent,
): PersistedOverlaySettings {
  const settings = validateOverlaySettings(input)
  const requestedServer = joinServerBaseUrl(settings.serverUrl, "")
  const current = previous ?? settings
  const selected = new Set(fields)
  if (selected.delete("projectComposerIntents") !== (projectComposerIntent !== undefined)) {
    throw new TypeError("A project composer setting requires its authored project intent")
  }
  if (selected.has("serverUrl")) {
    for (const field of CONNECTION_FIELDS) selected.add(field)
  } else {
    const editingWorkspace = fields.some((field) => CONNECTION_SCOPED_FIELDS.includes(field))
    const editingConnection = fields.some((field) => CONNECTION_FIELDS.includes(field))
    const credentialsChanged = current.username !== settings.username || current.password !== settings.password
    if (
      (editingWorkspace && credentialsChanged) ||
      ((editingConnection || editingWorkspace) &&
        joinServerBaseUrl(current.serverUrl, "").href !== requestedServer.href)
    ) {
      throw concurrentConnectionChange()
    }
  }
  const patch = Object.fromEntries([...selected].map((field) => [field, settings[field]]))
  const next = { ...current, ...patch }
  if (projectComposerIntent) {
    next.projectComposerIntents = replaceProjectComposerIntent(
      current.projectComposerIntents ?? [],
      projectComposerIntent,
    )
  }
  return validateOverlaySettings(next)
}

export async function saveBrowserOverlaySettings({
  payload,
  fields,
  projectComposerIntent,
}: OverlaySettingsMutation): Promise<PersistedOverlaySettings> {
  const storage = await browserSettingsRecord()
  const outcome = await storage.write((previous) => {
    const settings = mergeBrowserOverlaySettings(previous, payload, fields, projectComposerIntent)
    return { records: settings, value: settings }
  })
  return outcome.value
}
