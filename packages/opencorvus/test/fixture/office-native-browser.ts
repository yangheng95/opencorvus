import path from "node:path"
import { createRequire } from "node:module"
import { Process } from "../../src/util/process"
import { declareNativeTaskProcessDeployment } from "../../src/runtime/task-process-deployment"

// Prepare the pinned document-rendering browser in each isolated native checker.
export async function prepareNativeOfficeBrowser(cwd: string): Promise<void> {
  const sourceRequire = createRequire(import.meta.url)
  const playwright = sourceRequire.resolve("playwright")
  const cli = path.join(path.dirname(sourceRequire.resolve("playwright/package.json")), "cli.js")
  declareNativeTaskProcessDeployment()
  console.log("Preparing the pinned Chromium used by native Office qualification")
  await Process.runHost(["node", cli, "install", "chromium"], {
    cwd,
    timeoutMs: 240_000,
    inactivityTimeoutMs: 180_000,
    maxOutputBytes: 8 * 1024 * 1024,
  })
  const browser = await Process.runHost(
    ["node", "-e", "process.stdout.write(require(process.argv[1]).chromium.executablePath())", playwright],
    { cwd, timeoutMs: 30_000 },
  )
  process.env.OPENCORVUS_BROWSER_EXECUTABLE = browser.stdout.toString().trim()
}
