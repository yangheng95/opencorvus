import { sleepAbortable } from "@/util/abort"
import { AsyncLruCache } from "@/util/lru-cache"
import { BrowserNodeSidecarError, runTaskBrowserNodeSidecar } from "@/browser/runtime/node-executor"
import { isLoopbackHost } from "@/browser/network-policy"

// https://fetch.spec.whatwg.org/#port-blocking
// Node's task probe rejects these before connecting, even on loopback.
const FETCH_BLOCKED_PORTS = new Set([
  0, 1, 7, 9, 11, 13, 15, 17, 19, 20, 21, 22, 23, 25, 37, 42, 43, 53, 69, 77, 79, 87, 95, 101, 102, 103, 104, 109, 110,
  111, 113, 115, 117, 119, 123, 135, 137, 139, 143, 161, 179, 389, 427, 465, 512, 513, 514, 515, 526, 530, 531, 532,
  540, 548, 554, 556, 563, 587, 601, 636, 989, 990, 993, 995, 1719, 1720, 1723, 2049, 3659, 4045, 4190, 5060, 5061,
  6000, 6566, 6665, 6666, 6667, 6668, 6669, 6679, 6697, 10080,
])

export function browserPreviewPortError(url: string): string | undefined {
  const port = new URL(url).port
  if (port && FETCH_BLOCKED_PORTS.has(Number(port))) {
    return `Fetch blocks preview port ${port}. Configure the server and preview URL to use the same permitted port.`
  }
}

const PREVIEW_TARGET_REACHABILITY_REQUEST_TIMEOUT_MS = 1_000
const PREVIEW_TARGET_REACHABILITY_TIMEOUT_MS = 5_000
/**
 * The supervised Node sidecar bounds process/output inactivity and owns child
 * cleanup. HTTP reachability has the separate one-second request deadline.
 */
const PREVIEW_TARGET_PROBE_DEADLINE_MS = 10_000
const PREVIEW_TARGET_REACHABILITY_INTERVAL_MS = 250
// A Task checkpoint can stop a service immediately after a successful probe.
// Only concurrent readers of the same execution scope can share a check.
const pendingProbes = new AsyncLruCache<string, boolean>(0)

function canonicalProbeUrl(raw: string): string {
  const url = new URL(raw)
  url.hash = ""
  return url.href
}

export function isLoopbackBrowserPreviewUrl(raw: string): boolean {
  try {
    const url = new URL(raw)
    return isLoopbackHost(url.hostname)
  } catch {
    return false
  }
}

export async function isBrowserPreviewTargetVisible(input: {
  url: string
  taskID?: string
  cwd?: string
  signal?: AbortSignal
}): Promise<boolean> {
  input.signal?.throwIfAborted()
  if (!isLoopbackBrowserPreviewUrl(input.url)) return true
  const url = canonicalProbeUrl(input.url)
  if (input.signal) return probeBrowserPreviewUrl(url, input)
  const key = JSON.stringify([input.taskID, input.cwd, url])
  return pendingProbes.load(key, () => probeBrowserPreviewUrl(url, input))
}

export async function waitForBrowserPreviewUrlReachable(
  url: string,
  input: {
    timeoutMs?: number
    intervalMs?: number
    isRunning?: () => boolean
    taskID?: string
    cwd?: string
    signal?: AbortSignal
  } = {},
): Promise<boolean> {
  input.signal?.throwIfAborted()
  const timeoutMs = input.timeoutMs ?? PREVIEW_TARGET_REACHABILITY_TIMEOUT_MS
  const intervalMs = input.intervalMs ?? PREVIEW_TARGET_REACHABILITY_INTERVAL_MS
  const deadline = Date.now() + timeoutMs
  while (Date.now() <= deadline) {
    if (input.isRunning && !input.isRunning()) return false
    if (await probeBrowserPreviewUrl(url, input)) return input.isRunning?.() ?? true
    await sleepAbortable(Math.min(intervalMs, deadline - Date.now()), input.signal)
    input.signal?.throwIfAborted()
  }
  return false
}

async function probeBrowserPreviewUrl(
  url: string,
  task: { taskID?: string; cwd?: string; signal?: AbortSignal },
): Promise<boolean> {
  task.signal?.throwIfAborted()
  if (!task.taskID) return probeBrowserPreviewUrlDirect(url, task.signal)
  return probeBrowserPreviewUrlInTask(url, { taskID: task.taskID, cwd: task.cwd, signal: task.signal })
}

async function probeBrowserPreviewUrlDirect(url: string, owner?: AbortSignal): Promise<boolean> {
  const deadline = AbortSignal.timeout(PREVIEW_TARGET_REACHABILITY_REQUEST_TIMEOUT_MS)
  const signal = owner ? AbortSignal.any([owner, deadline]) : deadline
  try {
    const response = await fetch(url, { method: "GET", cache: "no-store", signal })
    await response.body?.cancel().catch(() => undefined)
    owner?.throwIfAborted()
    return response.status >= 200 && response.status < 400
  } catch {
    owner?.throwIfAborted()
    return false
  }
}

async function probeBrowserPreviewUrlInTask(
  url: string,
  task: { taskID: string; cwd?: string; signal?: AbortSignal },
): Promise<boolean> {
  if (!task.cwd) throw new Error(`Task ${task.taskID} Browser preview liveness requires an exact cwd`)
  const sidecar = await runTaskBrowserNodeSidecar<{ reachable: boolean }>(
    { taskID: task.taskID, cwd: task.cwd },
    {
      signal: task.signal,
      script: [
        "const input=JSON.parse(Buffer.from(process.argv[2],'base64').toString('utf8'));",
        "fetch(input.url,{method:'GET',cache:'no-store',signal:AbortSignal.timeout(input.timeoutMs)})",
        ".then(async response=>{await response.body?.cancel();process.stdout.write(JSON.stringify({reachable:response.status>=200&&response.status<400}))},",
        "()=>process.stdout.write(JSON.stringify({reachable:false})));",
      ].join(""),
      payload: { url, timeoutMs: PREVIEW_TARGET_REACHABILITY_REQUEST_TIMEOUT_MS },
      inactivityTimeoutMs: PREVIEW_TARGET_PROBE_DEADLINE_MS,
      label: `Task ${task.taskID} Browser preview liveness`,
    },
  )
  if (sidecar.exitCode !== 0 || typeof sidecar.result?.reachable !== "boolean") {
    throw new BrowserNodeSidecarError(
      "invalid_json",
      `Task ${task.taskID} Browser preview liveness returned an invalid result (exit=${sidecar.exitCode}). stderr=${sidecar.stderr}`,
      {
        stderr: sidecar.stderr,
        stdout: JSON.stringify(sidecar.result),
      },
    )
  }
  return sidecar.result.reachable
}
