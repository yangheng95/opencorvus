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

export async function terminateWindowsProcessTree(pid: number, label: string) {
  const helper = resolveWindowsHelper()
  await runWindowsProcessTreeCleanup(helper, pid, label)
}

async function runWindowsProcessTreeCleanup(helper: string, pid: number, label: string) {
  const proc = spawn(helper, ["--kill-tree", String(pid)], {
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
    const code = await awaitWithTimeout(
      exited,
      TERMINATION_CLEANUP_TIMEOUT_MS,
      `${label} Windows process tree cleanup timed out after ${TERMINATION_CLEANUP_TIMEOUT_MS}ms`,
    )
    if (code !== 0) {
      const detail = [stderr, stdout].filter(Boolean).join("\n").trim()
      throw new Error(detail || `${label} Windows process tree cleanup failed with exit code ${code}`)
    }
  } catch (error) {
    void exited.catch(() => undefined)
    proc.kill("SIGKILL")
    proc.stdout?.destroy()
    proc.stderr?.destroy()
    proc.unref()
    throw error
  }
}
