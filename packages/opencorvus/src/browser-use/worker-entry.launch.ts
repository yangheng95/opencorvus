import type { PlaywrightBrowser } from "./worker-entry.model"
import { isolatedBrowsers } from "./worker-entry.registry"
import { BrowserRuntime } from "../browser/runtime/index"

function shouldRunHeadless(explicit?: boolean, env: NodeJS.ProcessEnv = process.env): boolean {
  if (typeof explicit === "boolean") return explicit
  if (env.BROWSER_HEADLESS === "true" || env.OPENCORVUS_BROWSER_HEADLESS === "1") return true
  if (env.BROWSER_HEADLESS === "false" || env.OPENCORVUS_BROWSER_HEADLESS === "0") return false
  return true
}

async function ensureIsolatedBrowser(headlessOverride?: boolean): Promise<PlaywrightBrowser> {
  const headless = shouldRunHeadless(headlessOverride)
  const slot = isolatedBrowsers[headless ? "headless" : "headed"]
  if (slot.browser?.isConnected()) return slot.browser
  if (slot.launch) return slot.launch
  slot.launch = BrowserRuntime.launchPlaywrightBrowserInNodeProcess({
    headless,
  }).then((browser) => {
    browser.on("disconnected", () => {
      if (slot.browser === browser) slot.browser = undefined
    })
    slot.browser = browser
    return browser
  })
  try {
    return await slot.launch
  } finally {
    slot.launch = undefined
  }
}

export { ensureIsolatedBrowser, shouldRunHeadless }
