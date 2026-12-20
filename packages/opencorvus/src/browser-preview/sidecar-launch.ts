import { BrowserRuntime } from "@/browser/runtime"
import type { BrowserNodeSidecarAuthority } from "@/browser/runtime/node-executor"
import { activeExecutionCapsuleRuntimeFact } from "@/execution-capsule/runtime"

/** Browser launch follows the same execution descriptor as the Node sidecar.
 * Only a host or native execution may inspect host browser installations. */
export async function sidecarLaunchOptions(kind: BrowserNodeSidecarAuthority["kind"], timeoutMs: number) {
  const capsule = kind === "task" ? await activeExecutionCapsuleRuntimeFact() : undefined
  const executablePath = capsule ? capsule.browserExecutablePath : await BrowserRuntime.findBrowserExecutable()
  return BrowserRuntime.launchOptions({ executablePath, headless: true, timeoutMs })
}
