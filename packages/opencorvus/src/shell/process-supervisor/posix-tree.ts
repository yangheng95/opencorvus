import { posixProcessTree } from "@opencorvus-ai/util/posix-process-tree"
import { type ChildProcess } from "node:child_process"
import { TERMINATION_EXIT_TIMEOUT_MS } from "./contracts"
import { terminateWindowsProcessTree } from "./windows-helper"

export const SIGKILL_TIMEOUT_MS = 200
export async function terminateProcessTree(pid: number, label = `process ${pid}`): Promise<void> {
  if (!Number.isInteger(pid) || pid <= 0) throw new Error(`${label} has invalid process id ${pid}`)
  if (process.platform === "win32") {
    await terminateWindowsProcessTree(pid, label)
    return
  }
  await posixProcessTree(pid, label).terminate(SIGKILL_TIMEOUT_MS)
}

export async function terminateOwnedChildProcessTree(
  proc: ChildProcess,
  label: string,
  opts: { gracefulTimeoutMs?: number } = {},
): Promise<void> {
  const pid = proc.pid
  if (!pid) return
  if (process.platform === "win32") {
    await terminateWindowsProcessTree(pid, label)
    return
  }

  await posixProcessTree(pid, label).terminate(opts.gracefulTimeoutMs ?? TERMINATION_EXIT_TIMEOUT_MS, proc)
}
