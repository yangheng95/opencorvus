import { BrowserRuntime } from "./index"
import { resolveTaskProcessExecution } from "@/engine/task-execution-capsule-binding"
import { activeExecutionCapsuleRuntimeFact, ExecutionCapsuleRuntimeUnavailableError } from "@/execution-capsule/runtime"
import type { BrowserNodeSidecarAuthority } from "./node-executor"

/** The deployment descriptor owns Chrome for capsule jobs. A fully bound
 * Task also validates its immutable execution identity before discovery. */
export async function sidecarLaunchOptions(
  authority: BrowserNodeSidecarAuthority["kind"] | { taskID: string; cwd: string },
  timeoutMs: number,
  options?: { args?: string[]; proxy?: BrowserRuntime.BrowserProxyConfig },
) {
  const execution = typeof authority === "string" ? undefined : await resolveTaskProcessExecution(authority)
  const capsule = authority === "task" || execution?.kind === "task_capsule"
    ? await activeExecutionCapsuleRuntimeFact() : undefined
  if (execution?.kind === "task_capsule" && !capsule)
    throw new ExecutionCapsuleRuntimeUnavailableError("Browser Capsule runtime is unavailable")
  if (capsule && (options?.proxy?.username || options?.proxy?.password))
    throw new ExecutionCapsuleRuntimeUnavailableError("Task Browser Capsule does not expose proxy credentials to model-controlled processes")
  const executablePath = capsule ? capsule.browserExecutablePath : await BrowserRuntime.findBrowserExecutable()
  return BrowserRuntime.launchOptions({
    executablePath, headless: true, timeoutMs, args: options?.args, proxyServer: options?.proxy?.server,
  })
}
