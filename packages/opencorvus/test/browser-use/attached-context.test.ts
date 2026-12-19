import { expect, test } from "bun:test"
import { acquireAttachedContext, releaseOwnedBrowserResources } from "@/browser-use/execution"

test("attached sessions release their newly allocated context and preserve borrowed resources", async () => {
  const viewport = { width: 1024, height: 768 }
  const created = { state: "allocated", async close() { this.state = "closed" } }
  const original = { state: "active", async close() { this.state = "closed" } }
  const browser = {
    state: "connected",
    contexts: () => [] as typeof original[],
    async newContext(options: unknown) {
      expect(options).toEqual({ viewport, deviceScaleFactor: 1, acceptDownloads: true })
      return created
    },
    async close() { this.state = "closed" },
  }
  const owned = await acquireAttachedContext(browser, viewport)
  expect(owned).toEqual({ ownsContext: true, ownsBrowser: false, context: created })
  await releaseOwnedBrowserResources({ ...owned, browser })
  browser.contexts = () => [original]
  const borrowed = await acquireAttachedContext(browser, viewport)
  expect(borrowed).toEqual({ ownsContext: false, ownsBrowser: false, context: original })
  await releaseOwnedBrowserResources({ ...borrowed, browser })
  expect([created.state, original.state, browser.state]).toEqual(["closed", "active", "connected"])
})
