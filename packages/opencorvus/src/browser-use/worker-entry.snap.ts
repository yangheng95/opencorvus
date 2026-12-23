import { normalizeOrigin } from "./security"
import type { ManagedTab } from "./worker-entry.model"
import type { Page } from "playwright-core"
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
  tab.snapshotRefs = undefined
  tab.previousView = undefined
}

function extractAriaRefs(aria: string): Set<string> {
  const refs = new Set<string>()
  for (const match of aria.matchAll(/\[ref=([A-Za-z0-9_-]+)\]/g)) {
    if (match[1]) refs.add(match[1])
  }
  return refs
}

async function clickPointWithModifiers(
  page: Page,
  x: number,
  y: number,
  button: "left" | "right" | "middle" | undefined,
  modifiers: readonly string[] | undefined,
  signal: AbortSignal,
) {
  const resolvedButton = button ?? "left"
  if (!modifiers?.length) {
    await page.mouse.click(x, y, { button: resolvedButton })
    return
  }
  const pressed: string[] = []
  try {
    for (const key of new Set(modifiers)) {
      signal.throwIfAborted()
      await page.keyboard.down(key)
      pressed.push(key)
    }
    signal.throwIfAborted()
    await page.mouse.click(x, y, { button: resolvedButton })
  } finally {
    for (const key of pressed.reverse()) {
      await page.keyboard.up(key).catch(() => {})
    }
  }
}

export { invalidateSnapshot, extractAriaRefs, safeOrigin, assertCaptureStillCurrent, clickPointWithModifiers }
