import type { PersistedOverlaySettings } from "./persisted-overlay-settings"
import { saveSettings, setSettingsStore } from "../store/settings"
import { applyZoom, sanitizeZoom } from "./theme"

let zoomPreferenceGeneration = 0

function writeZoom(value: number): void {
  setSettingsStore("zoom", value)
  applyZoom(value)
}

/**
 * Apply and durably persist the latest UI zoom level.
 * Returns false when a newer selection superseded this operation.
 */
export async function applyZoomPreference(value: number | string): Promise<boolean> {
  const generation = ++zoomPreferenceGeneration
  const ownsOperation = () => generation === zoomPreferenceGeneration
  const next = sanitizeZoom(value)
  let confirmed: Readonly<PersistedOverlaySettings> | undefined

  writeZoom(next)
  try {
    await saveSettings({
      overrides: { zoom: next },
      onFailure(failure) {
        confirmed = failure.confirmed
      },
    })
  } catch (error) {
    if (!ownsOperation()) return false
    if (confirmed) writeZoom(confirmed.zoom)
    throw error
  }
  return ownsOperation()
}
