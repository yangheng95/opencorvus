import { normalizeOrigin } from "./security"
import type { ManagedTab } from "./worker-entry.model"
import { BrowserUseError } from "./protocol"

function safeOrigin(url: string): string {
  try {
    return normalizeOrigin(url)
  } catch {
    return url || "about:blank"
  }
}

function assertCaptureStillCurrent(tab: ManagedTab, navigation: number) {
  if (tab.navigation !== navigation || tab.page.isClosed()) {
    throw new BrowserUseError("STALE_SNAPSHOT", "The page changed during capture. Observe again.")
  }
}

function invalidateSnapshot(tab: ManagedTab) {
  tab.latestSnapshotId = undefined
  tab.previousView = undefined
}

export { invalidateSnapshot, safeOrigin, assertCaptureStillCurrent }
