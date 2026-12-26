import { processSettlementDeadline } from "@opencorvus-ai/util/process"
import path from "node:path"
import { existsSync } from "node:fs"
import { windowsSupervisorBuildDirectory } from "@/util/windows-supervisor-build"
import { spawn } from "node:child_process"
import { resolveWindowsProcessSupervisor } from "@opencorvus-ai/util/windows-supervisor-receipts"
import { TERMINATION_CLEANUP_TIMEOUT_MS } from "./contracts"
import { awaitWithTimeout } from "./settlement"

export function resolveWindowsHelper() {
  return resolveWindowsProcessSupervisor(() => {
    const manifest = path.resolve(import.meta.dir, "../../../native/process-supervisor/Cargo.toml")
    if (existsSync(manifest)) return path.join(windowsSupervisorBuildDirectory(manifest), "published")
  })
}

export type ProcessIdentity = { pid: number; processInstanceID: string }

export async function terminateWindowsProcessTree(
  owner: ProcessIdentity | number,
  label: string,
  deadline = processSettlementDeadline(TERMINATION_CLEANUP_TIMEOUT_MS),
) {
  // A PID alone cannot authorize a destructive operation. Never obtain
  // replacement evidence at cleanup time.
  const ticks = typeof owner === "object" && /^win32:([1-9]\d*)$/.exec(owner.processInstanceID)?.[1]
  if (typeof owner === "number" || !ticks || !Number.isSafeInteger(owner.pid) || owner.pid <= 0) {
    throw Object.assign(new Error(label + " requires an observed Windows process instance"), {
      code: "owner_identity_required",
    })
  }
  const helper = resolveWindowsHelper()
  const timeout = `${label} Windows process tree cleanup deadline exceeded`
  if (!Number.isSafeInteger(deadline) || deadline <= Date.now()) throw new Error(timeout)
  const proc = spawn(helper, ["--kill-tree", String(owner.pid), "--creation-time", ticks, "--deadline-ms", String(deadline)], {
    stdio: ["ignore", "pipe", "pipe"],
    windowsHide: true,
  })
  let stdout = ""
  let stderr = ""
  proc.stdout?.setEncoding("utf8")
  proc.stderr?.setEncoding("utf8")
  proc.stdout?.on("data", (chunk) => {
    stdout += chunk
  })
  proc.stderr?.on("data", (chunk) => {
    stderr += chunk
  })

  let exitCode: number | null = null
  let exitSignal: NodeJS.Signals | null = null
  const exited = new Promise<number>((resolve, reject) => {
    proc.once("exit", (code, signal) => {
      exitCode = code
      exitSignal = signal
    })
    proc.once("close", (code, signal) => resolve(code ?? exitCode ?? (signal || exitSignal ? 1 : 0)))
    proc.once("error", reject)
  })
  try {
    const code = await awaitWithTimeout(exited, Math.max(0, deadline - Date.now()), timeout)
    if (code === 126) {
      throw Object.assign(new Error(label + ": owner_identity_mismatch"), { code: "owner_identity_mismatch" })
    }
    if (code !== 0) {
      const detail = [stderr, stdout].filter(Boolean).join("\n").trim()
      throw new Error(detail || `${label} Windows process tree cleanup failed with exit code ${code}`)
    }
  } catch (error) {
    void exited.catch(() => undefined)
    if (exitCode === null && exitSignal === null) proc.kill("SIGKILL")
    proc.stdout?.destroy()
    proc.stderr?.destroy()
    proc.unref()
    throw error
  }
}
