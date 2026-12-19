// Chromium belongs to a separate Node.js client, never to BrowserUseService.
// Only synthetic profile data is created on an ephemeral loopback origin.
export const launch = String.raw`
const { chromium } = require("playwright")
const path = require("node:path")
const fs = require("node:fs/promises")
const [dir, profile, ...urls] = process.argv.slice(1)
;(async () => {
  const downloadsPath = path.join(profile, "downloads")
  await fs.mkdir(path.join(profile, "Default"), { recursive: true })
  await fs.writeFile(path.join(profile, "Default", "Preferences"), JSON.stringify({
    download: { default_directory: downloadsPath, prompt_for_download: false }
  }))
  const context = await chromium.launchPersistentContext(profile, {
    headless: false, viewport: null, downloadsPath,
    args: ["--site-per-process", "--disable-extensions-except=" + dir, "--load-extension=" + dir],
  })
  try {
    // Undo Playwright's allowAndName override. Exercise Chromium's normal download path.
    const launcher = await context.browser().newBrowserCDPSession()
    await launcher.send("Browser.setDownloadBehavior", { behavior: "default" })
    await launcher.detach()
    // The launcher must leave modal decisions to the extension's client.
    context.on("dialog", () => {})
    const page = context.pages()[0]
    const originals = [page]
    await page.goto(urls[0])
    for (const url of urls.slice(1)) {
      const other = await context.newPage()
      originals.push(other)
      await other.goto(url)
    }
    await page.bringToFront()
    const worker = context.serviceWorkers()[0] || await context.waitForEvent("serviceworker", { timeout: 15000 })
    if (!worker.url().startsWith("chrome-extension://")) throw new Error("Expected extension service worker")
    const sleeping = urls.find(url => url.endsWith("/sleeping"))
    if (sleeping) await worker.evaluate(async url => {
      const tab = (await chrome.tabs.query({})).find(t => t.url === url)
      await chrome.tabs.discard(tab.id)
    }, sleeping)
    console.log("ready")
    for await (const chunk of process.stdin) {
      if (chunk.toString().trim() === "viewport") {
        console.log(JSON.stringify(await page.evaluate(() => ({ width: innerWidth, height: innerHeight }))))
      } else if (chunk.toString().trim() === "check") {
        console.log(JSON.stringify({ pages: context.pages().length, original: originals.every(item => context.pages().includes(item)), url: page.url() }))
      }
    }
  } finally { await context.close() }
})().catch(error => { console.error(error.message); process.exitCode = 1 })
`
