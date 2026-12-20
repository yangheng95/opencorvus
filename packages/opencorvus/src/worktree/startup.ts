import { Shell } from "@/shell/shell"
import { Process } from "../util/process"
import { ProjectGitLock } from "@/worktree/git-lock"
import { log } from "./lifecycle-hooks"
import { errorText } from "./git-operations"

const START_TIMEOUT_MS = 120_000
const START_OUTPUT_BYTES = 1024 * 1024

async function runStartCommand(directory: string, cmd: string, signal?: AbortSignal) {
  const lease = ProjectGitLock.requireOwned().signal
  const command = process.platform === "win32" ? ["cmd", "/c", cmd] : [Shell.acceptable(), "-c", cmd]
  return Process.runHost(command, {
    cwd: directory,
    abort: signal ? AbortSignal.any([signal, lease]) : lease,
    timeoutMs: START_TIMEOUT_MS,
    maxOutputBytes: START_OUTPUT_BYTES,
    nothrow: true,
  })
}

type StartKind = "project" | "worktree"

export async function runStartScript(directory: string, cmd: string, kind: StartKind, signal?: AbortSignal) {
  signal?.throwIfAborted()
  const text = cmd.trim()
  if (!text) return true

  const ran = await runStartCommand(directory, text, signal)
  signal?.throwIfAborted()
  if (ran.code === 0) return true

  log.error("worktree start command failed", {
    kind,
    directory,
    message: errorText(ran),
  })
  return false
}
