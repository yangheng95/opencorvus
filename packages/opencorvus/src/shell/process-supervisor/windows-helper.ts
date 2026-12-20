import path from "node:path"
import { spawn, spawnSync } from "node:child_process"
import { windowsSupervisorBuildDirectory } from "@/util/windows-supervisor-build"
import { Filesystem } from "@/util/filesystem"
import { which } from "@/util/which"
import { TERMINATION_CLEANUP_TIMEOUT_MS } from "./contracts"
import { awaitWithTimeout } from "./settlement"

type WindowsHelperBinding = {
  path?: string
  resolution?: Promise<string | undefined>
}
const windowsHelperBinding: WindowsHelperBinding = {}
export async function terminateWindowsProcessTree(pid: number, label: string) {
  const helper = await resolveWindowsHelper()
  if (!helper) {
    throw new Error("Windows process supervisor helper is required for process-tree cleanup")
  }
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

export async function resolveWindowsHelper(): Promise<string | undefined> {
  const binding = windowsHelperBinding
  if (binding.path) return binding.path
  const resolution = binding.resolution ?? resolveWindowsHelperUnbound()
  binding.resolution = resolution
  try {
    const helper = await resolution
    if (helper) binding.path = helper
    return helper
  } finally {
    if (binding.resolution === resolution) binding.resolution = undefined
  }
}

async function resolveWindowsHelperUnbound(): Promise<string | undefined> {
  const envPath = process.env.OPENCORVUS_PROCESS_SUPERVISOR
  if (envPath && Filesystem.stat(envPath)?.size) return envPath

  const execDir = path.dirname(process.execPath)
  const packagedCandidates = [
    path.join(execDir, exe),
    path.join(execDir, "bin", exe),
    path.join(path.dirname(execDir), exe),
    path.join(path.dirname(execDir), "bin", exe),
  ]
  for (const candidate of packagedCandidates) {
    if (Filesystem.stat(candidate)?.size) return candidate
  }

  const manifest = path.resolve(import.meta.dir, "../../../native/process-supervisor/Cargo.toml")
  const targetDir = windowsSupervisorBuildDirectory(manifest)
  const candidate = path.join(targetDir, "debug", exe)
  if (Filesystem.stat(candidate)?.size) return candidate
  return buildLocalWindowsHelper(manifest, targetDir)
}

const exe = "opencorvus-process-supervisor.exe"

function buildLocalWindowsHelper(manifest: string, targetDir: string): string {
  if (!Filesystem.stat(manifest)?.size) {
    throw new Error(`Windows process supervisor source manifest is missing: ${manifest}`)
  }
  const cargo = which("cargo")
  if (!cargo) throw new Error("Cargo is required to build the Windows process supervisor helper")
  const result = spawnSync(cargo, ["build", "--manifest-path", manifest, "--target-dir", targetDir], {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    windowsHide: true,
  })
  if (result.error) {
    throw new Error(`Failed to start Cargo for the Windows process supervisor helper: ${result.error.message}`, {
      cause: result.error,
    })
  }
  if (result.status !== 0) {
    const details = [result.stderr, result.stdout]
      .map((value) => value?.trim())
      .filter(Boolean)
      .join("\n")
    throw new Error(
      `Cargo failed to build the Windows process supervisor helper (exit=${result.status}, signal=${result.signal})${
        details ? `\n${details}` : ""
      }`,
    )
  }
  const debug = path.join(targetDir, "debug", exe)
  if (!Filesystem.stat(debug)?.size) {
    throw new Error(`Cargo completed without producing the Windows process supervisor helper: ${debug}`)
  }
  return debug
}
