import type { BrowserPreviewViewportID } from "@/browser-preview/viewport"
import { BrowserPreviewRegionIdentity, browserPreviewRegionIdentityKey } from "@/browser-preview/region-schema"

export function parseVisualQaReferenceRegionKey(
  key: string,
): { viewportID: BrowserPreviewViewportID; stateID: string; regionID: string } | { issue: string } {
  try {
    const [viewportID, stateID, regionID] = BrowserPreviewRegionIdentity.parse(JSON.parse(key))
    return { viewportID, stateID, regionID }
  } catch {
    return { issue: `reference region ${key} must be a JSON tuple [viewport_id, state_id, region_id]` }
  }
}

export function normalizeVisualQaReferenceRegionKey(key: string, context: string): string {
  const parsed = parseVisualQaReferenceRegionKey(key)
  if ("issue" in parsed) throw new Error(`${context}: ${parsed.issue}`)
  return browserPreviewRegionIdentityKey({
    viewport_id: parsed.viewportID,
    state_id: parsed.stateID,
    region_id: parsed.regionID,
  })
}
