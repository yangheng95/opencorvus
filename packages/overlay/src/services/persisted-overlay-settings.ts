import {
  isOverlayPersistedSettings,
  type OverlayPersistedSettings,
  type ProjectComposerIntent,
} from "@opencorvus-ai/transport-protocol"
import { projectDirectoryKey } from "../utils/project-directory"

export type PersistedOverlaySettings = OverlayPersistedSettings

export function parsePersistedOverlaySettings(value: unknown): PersistedOverlaySettings {
  // v4 upgrades the two legacy locale IDs before validating the entire record.
  if (value && typeof value === "object" && !Array.isArray(value) && "locale" in value) {
    if (value.locale === "en" || value.locale === "zh") {
      value = { ...value, locale: value.locale === "en" ? "en-US" : "zh-CN" }
    }
  }
  // v3 retires the unused preference. Never overwrite the actual launcher choice.
  if (value && typeof value === "object" && !Array.isArray(value) && "preferredProjectEditor" in value) {
    const { preferredProjectEditor: _retired, ...current } = value
    value = current
  }
  if (value && typeof value === "object" && !Array.isArray(value) && "theme" in value) {
    switch (value.theme) {
      case "vscode-dark":
      case "graphite-violet":
        return validateOverlaySettings({ ...value, theme: "dark" })
      case "ivory":
      case "sage":
      case "mist-blue":
        return validateOverlaySettings({ ...value, theme: "light" })
    }
  }
  return validateOverlaySettings(value)
}

export function validateOverlaySettings(value: unknown): PersistedOverlaySettings {
  if (!isOverlayPersistedSettings(value)) throw new TypeError("persisted overlay settings payload is invalid")
  return value
}

export function projectComposerIntentKey({ serverUrl, directory }: Pick<ProjectComposerIntent, "serverUrl" | "directory">): string {
  return JSON.stringify([serverUrl.trim().replace(/\/+$/, ""), projectDirectoryKey(directory)])
}

export function replaceProjectComposerIntent(
  entries: readonly ProjectComposerIntent[],
  replacement: ProjectComposerIntent,
): ProjectComposerIntent[] {
  const key = projectComposerIntentKey(replacement)
  return [...entries.filter((entry) => projectComposerIntentKey(entry) !== key), replacement]
}
